/**
 * dsh-coop-model — 「协作模式」特殊模型（单会话、同窗口、透明交接）。
 *
 * 对外是一个普通 LLM provider（coop/coop-auto），出现在模型选择器里；
 * 内部把每个请求拆成两段：
 *   1) 判断 + 规划：智能分流（简单消息直接跳过规划），需要时由主模型产出计划；
 *   2) 执行：计划以仅本轮请求可见的尾巴消息交给执行模型，执行模型的流原样转发。
 * 规划结果不会以独立消息落库，而是作为 thinking 块放在执行模型这一步回复的最前面。
 * 每个用户回合只规划一次；工具循环的后续步骤直接走执行模型。
 *
 * 缓存命中率设计：
 *   - 不改系统提示、不改写/重排历史内容；规划指令与计划都只追加在请求最末尾；
 *   - 规划请求与执行请求共享同一前缀（system + history + tools），仅尾巴不同；
 *   - 历史只追加；仅修正 cooper 自己的来源元数据以便执行模型原生回放；
 *   - 智能分流的判断请求是独立的小请求，不携带会话前缀，不干扰主请求缓存。
 *
 * 不走子代理：不创建会话、不调用 subagent/fork/spawn，一切都在当前会话里完成。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'coop-model'
export const inject = ['llm']

const PROVIDER = 'coop'
const MODEL = 'coop-auto'
const MODEL_NAME = '协作模型'
const API_PREFIX = '/dsh-coop-model/api'
const SETTINGS_FILE = join(homedir(), '.dsh', 'coop-model', 'settings.json')
const LOG_TAG = '[coop-model]'

// 四档思考强度映射：对话中选择的推理等级决定主模型（规划）与副模型（执行）各自的思考强度。
const TIERS = ['off', 'low', 'high', 'max']
const TIER_META = Object.freeze({
  off: Object.freeze({ name: '关闭', label: '关闭（off）', hint: '最低思考强度，适合省钱/快速回答' }),
  low: Object.freeze({ name: '低', label: '低（low）', hint: '轻量规划与执行' }),
  high: Object.freeze({ name: '高', label: '高（high）', hint: '默认档，质量与成本平衡' }),
  max: Object.freeze({ name: '最高', label: '最高（max）', hint: '最大思考强度，复杂任务' }),
})
const DEFAULT_PAIR = Object.freeze({
  planner: Object.freeze({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }),
  executor: Object.freeze({ provider: 'deepseek-official', model: 'deepseek-flash' }),
})
// 每档的思考强度：存模型自己的 effort id；空字符串表示「自动」（按档位名/档位序列映射）。
const DEFAULT_STRENGTH = Object.freeze({ planner: '', executor: '' })
const DEFAULTS = Object.freeze({
  planner: DEFAULT_PAIR.planner,
  executor: DEFAULT_PAIR.executor,
  strengths: Object.freeze({ off: DEFAULT_STRENGTH, low: DEFAULT_STRENGTH, high: DEFAULT_STRENGTH, max: DEFAULT_STRENGTH }),
  smartGate: true,
  planningTimeoutMs: 60000,
  gateTimeoutMs: 12000,
  planMaxChars: 6000,
  plannerMaxTokens: 8192,
})

const PLAN_HEADER = '【协作规划（由主模型生成，仅供你内部执行参考，不要原样复述给用户）】'
const PLAN_FOOTER = '【规划结束】'
const PLANNING_DIRECTIVE = [
  '【系统指令：本轮你只负责规划，不负责执行】',
  '请根据上面的完整对话与当前任务，为接下来的执行模型产出一份简明、可执行的计划：',
  '1. 用简短条目列出关键步骤、要动到的文件/命令/风险点与验收点；',
  '2. 不要调用任何工具，也不要输出工具调用（即使上下文中带有工具定义）；',
  '3. 只输出计划正文，不要复述用户请求、不要寒暄；',
  '4. 任务简单时一两句执行要点即可。',
].join('\n')

const GATE_PROMPT_PREFIX = [
  '你是「协作模式」的分流判断器。判断用户这条消息是否值得先让主模型做一份执行规划，再交给执行模型动手。',
  '需要规划（PLAN）：需求较复杂、需要多步操作、改代码/重构/排查/调研/设计方案，或需要拆解任务。',
  '不需要规划（SKIP）：寒暄、确认、简短追问、简单问答、一句话能答完的小事、只需一个直接操作的小改动。',
  '只输出一个词：PLAN 或 SKIP，不要解释。',
  '用户消息：',
  '<<<',
].join('\n')

// ---------------------------------------------------------------------------
// 设置读写
// ---------------------------------------------------------------------------

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function pickRoute(value, fallback) {
  if (value && typeof value === 'object'
    && typeof value.provider === 'string' && value.provider.length > 0 && value.provider !== PROVIDER
    && typeof value.model === 'string' && value.model.length > 0) {
    return { provider: value.provider, model: value.model }
  }
  return { provider: fallback.provider, model: fallback.model }
}

function normalizeStrength(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeSettings(input, fallback = DEFAULTS) {
  const src = input && typeof input === 'object' ? input : {}
  const strengths = {}
  for (const tier of TIERS) {
    const raw = src.strengths && typeof src.strengths === 'object' ? src.strengths[tier] : undefined
    const fb = fallback.strengths?.[tier] ?? DEFAULT_STRENGTH
    strengths[tier] = {
      planner: normalizeStrength(raw?.planner ?? fb.planner),
      executor: normalizeStrength(raw?.executor ?? fb.executor),
    }
  }
  return {
    planner: pickRoute(src.planner, fallback.planner),
    executor: pickRoute(src.executor, fallback.executor),
    strengths,
    smartGate: typeof src.smartGate === 'boolean' ? src.smartGate : fallback.smartGate,
    planningTimeoutMs: clampInt(src.planningTimeoutMs, fallback.planningTimeoutMs, 1000, 600000),
    gateTimeoutMs: clampInt(src.gateTimeoutMs, fallback.gateTimeoutMs, 1000, 120000),
    planMaxChars: clampInt(src.planMaxChars, fallback.planMaxChars, 200, 40000),
    plannerMaxTokens: clampInt(src.plannerMaxTokens, fallback.plannerMaxTokens, 64, 65536),
  }
}

/** 对话中的推理等级 → 四档之一；未知回退到 high。 */
function tierOf(_settings, effort) {
  return TIERS.includes(effort) ? effort : 'high'
}

async function loadSavedSettings() {
  try {
    const raw = await readFile(SETTINGS_FILE, 'utf8')
    return normalizeSettings(JSON.parse(raw))
  } catch (error) {
    if (error?.code !== 'ENOENT') console.warn(LOG_TAG, '读取设置失败，使用默认值：', error?.message || error)
    return normalizeSettings({})
  }
}

async function persistSettings(settings) {
  await mkdir(dirname(SETTINGS_FILE), { recursive: true })
  await writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2) + '\n', 'utf8')
}

// ---------------------------------------------------------------------------
// 消息工具（只读，不改原消息对象）
// ---------------------------------------------------------------------------

function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

function userHasImage(message) {
  return Array.isArray(message?.content) && message.content.some(block => block?.type === 'image')
}

function isInjectedUserMessage(message) {
  const kind = message?.source?.kind
  // runtime-context 快照会随环境变化中途插入，不能当作用户发言；其他非 user 来源的注入同理降级。
  return kind === 'runtime-context'
}

function findTurnAnchor(messages) {
  if (!Array.isArray(messages)) return undefined
  const anchorOf = (m, i) => ({ index: i, id: typeof m.id === 'string' ? m.id : undefined, text: textOfContent(m.content).trim(), hasImage: userHasImage(m) })
  // 1) 优先真正的用户消息（source.kind === 'user'）
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.role === 'user' && m.source?.kind === 'user' && typeof m.id === 'string') return anchorOf(m, i)
  }
  // 2) 其次任何非注入的持久化用户消息
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.role === 'user' && typeof m.id === 'string' && !isInjectedUserMessage(m)) return anchorOf(m, i)
  }
  // 3) 最后退回非注入的 user 角色消息（无名请求输入）
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m && m.role === 'user' && !isInjectedUserMessage(m)) return anchorOf(m, i)
  }
  return undefined
}

function turnKeyOf(options, anchor) {
  if (!anchor) return undefined
  const sid = options.sessionId === undefined ? '' : String(options.sessionId)
  if (anchor.id !== undefined) return sid + '|' + anchor.id
  return sid + '|idx' + anchor.index + '|' + anchor.text.slice(0, 80) + '|' + anchor.text.length
}

function historyContainsPlan(messages, anchorIndex, plan, shownPlan) {
  if (!plan) return false
  const norm = (s) => String(s || '').replace(/\s+/g, '')
  const targets = new Set([norm(plan), norm(shownPlan || '')])
  for (let i = anchorIndex + 1; i < messages.length; i++) {
    const m = messages[i]
    if (!m || m.role !== 'assistant') continue
    if (m.source?.kind !== 'model' || m.source?.provider !== PROVIDER) continue
    if (Array.isArray(m.content) && m.content.some(b => b && b.type === 'reasoning' && (b.text === plan || b.text === shownPlan || targets.has(norm(b.text))))) return true
  }
  return false
}

/** 交接处的轻量标识：位于主模型规划（thinking）之后、副模型内容之前，标出谁规划、谁接手。 */
function collabMarkerText(cfg) {
  return `—— 主模型 ${cfg.planner.provider}/${cfg.planner.model} 规划完成 · 副模型 ${cfg.executor.provider}/${cfg.executor.model} 接手 ——`
}

/** 作为 thinking 块显示给用户的规划文本：标出主/副模型，便于一眼看出是谁在规划、谁在接手。 */
function planThinkingText(cfg, plan) {
  return [
    `【协作规划 · 主模型 ${cfg.planner.provider}/${cfg.planner.model}】`,
    plan,
    `【规划结束 · 以下由副模型 ${cfg.executor.provider}/${cfg.executor.model} 接手执行】`,
  ].join('\n')
}

function planInjectionText(plan) {
  return [
    PLAN_HEADER,
    plan,
    PLAN_FOOTER,
    '请直接接手完成上面的任务：按计划推进，按需调用工具；若发现计划与实际情况不符，以实际证据为准自行调整，不必复述计划，也不要提及协作流程。',
  ].join('\n')
}

function rewriteReplayStateForExecutor(replayState, exec) {
  if (!replayState || typeof replayState !== 'object') return replayState
  const response = replayState.response
  if (!response || typeof response !== 'object') return replayState
  try {
    // 跨模型的 thinking 签名不可移植：回放元数据不属于当前执行模型时直接丢弃（内容保留，序列化会自动省略签名）。
    if (response.kind === 'deepseek-messages') {
      return response.model === exec.model ? replayState : undefined
    }
    if (response.kind === 'pi-ai') {
      return response.provider === exec.provider && response.model === exec.model ? replayState : undefined
    }
  } catch { /* fall through */ }
  return replayState
}

function rewriteOwnSource(message, exec) {
  if (!message || message.role !== 'assistant') return message
  const source = message.source
  if (!source || source.kind !== 'model' || source.provider !== PROVIDER) return message
  const replayState = source.replayState === undefined ? undefined : rewriteReplayStateForExecutor(source.replayState, exec)
  return {
    ...message,
    source: {
      kind: 'model',
      provider: exec.provider,
      model: exec.model,
      ...(replayState === undefined ? {} : { replayState }),
    },
  }
}

function withLeadingBlocks(replayState, entries) {
  if (!replayState || typeof replayState !== 'object') return replayState
  if (!Array.isArray(replayState.blocks) || !Array.isArray(entries) || entries.length === 0) return replayState
  return { ...replayState, blocks: [...entries.map(type => ({ type })), ...replayState.blocks] }
}

function offsetChunk(chunk, offset, prependBlockTypes) {
  if (!chunk || typeof chunk !== 'object') return chunk
  const next = { ...chunk }
  if (offset > 0 && typeof next.index === 'number') next.index = next.index + offset
  if (next.type === 'finish' && Array.isArray(prependBlockTypes) && prependBlockTypes.length > 0 && next.replayState !== undefined) {
    next.replayState = withLeadingBlocks(next.replayState, prependBlockTypes)
  }
  return next
}

/**
 * 派生一个独立的 AbortSignal：中断仍随原请求传播，但内层执行请求的 signal 不是外层主请求的同一个实例，
 * 避免时间线等插件把带计划注入的内层请求误认成会话主请求。
 */
function linkSignal(signal) {
  if (!signal) return { signal: undefined, dispose() {} }
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal.reason)
  if (signal.aborted) controller.abort(signal.reason)
  else signal.addEventListener('abort', onAbort, { once: true })
  return {
    signal: controller.signal,
    dispose() { signal.removeEventListener('abort', onAbort) },
  }
}

// ---------------------------------------------------------------------------
// 分流判断（智能闸门）
// ---------------------------------------------------------------------------

const TRIVIAL_PATTERNS = [
  /^(好的?|好|嗯+|哦+|喔|ok|okay|可以|行|继续|谢谢|谢了|多谢|感谢|你好|您好|hi|hello|在吗|收到|明白|知道了|懂了|哈哈+|6+|赞)[!！。.~～\s]*$/i,
]

function quickGateDecision(anchor) {
  if (!anchor) return 'skip'
  if (anchor.hasImage) return 'ask'
  const text = anchor.text
  if (text.length === 0) return 'skip'
  if (/^[\s\p{P}\p{S}]+$/u.test(text)) return 'skip'
  for (const pattern of TRIVIAL_PATTERNS) {
    if (pattern.test(text)) return 'skip'
  }
  return 'ask'
}

function parseGateAnswer(raw) {
  const ans = String(raw || '').trim().toUpperCase()
  if (!ans) return 'plan'
  if (/\bSKIP\b/.test(ans)) return 'skip'
  if (/\bPLAN\b/.test(ans)) return 'plan'
  if (/不需要|无需规划|跳过|不用规划/.test(ans)) return 'skip'
  if (/需要|规划/.test(ans)) return 'plan'
  return 'plan'
}

// ---------------------------------------------------------------------------
// 插件主体
// ---------------------------------------------------------------------------

export async function apply(ctx) {
  let current = await loadSavedSettings()
  const warned = new Set()
  const warnOnce = (key, ...args) => {
    if (warned.has(key)) return
    warned.add(key)
    console.warn(LOG_TAG, ...args)
  }
  const log = (...args) => { console.log(LOG_TAG, ...args) }

  async function resolveUnderlying(route, signal) {
    if (typeof ctx.llm.resolveModelInfo !== 'function') return undefined
    try {
      const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
      return info && typeof info === 'object' ? info : undefined
    } catch (error) {
      warnOnce('resolve:' + route.provider + '/' + route.model, `无法解析模型信息 ${route.provider}/${route.model}：${error?.message || error}`)
      return undefined
    }
  }

  function lowestEffortOf(info) {
    const efforts = info?.reasoning?.efforts
    if (Array.isArray(efforts) && efforts.length > 0 && typeof efforts[0]?.id === 'string') return efforts[0].id
    return undefined
  }

  // ---- 判断：这条用户消息是否需要主模型规划 ----
  async function judgeNeedsPlanning(cfg, anchor, options, signal, gateRoute) {
    const gateInfo = await resolveUnderlying(gateRoute, signal)
    const effort = lowestEffortOf(gateInfo)
    const prompt = [
      GATE_PROMPT_PREFIX,
      anchor.hasImage ? (anchor.text || '（用户只发送了图片）') : anchor.text.slice(0, 4000),
      '>>>',
    ].join('\n')
    const req = {
      provider: gateRoute.provider,
      model: gateRoute.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 32,
      ...(effort === undefined ? {} : { reasoningEffort: effort }),
      signal,
    }
    let text = ''
    let blockEndText = ''
    let ok = false
    for await (const chunk of ctx.llm.stream(req)) {
      if (chunk.type === 'text-delta') text += chunk.text
      else if (chunk.type === 'block-end' && chunk.block?.type === 'text') blockEndText += chunk.block.text
      else if (chunk.type === 'finish') ok = chunk.reason?.kind === 'stop' || chunk.reason?.kind === 'max-tokens'
    }
    // 适配器同时发 text-delta（增量累计=全文）与 block-end（再带全文）：只在没有 delta 时用 block-end 兜底。
    const answer = (text || blockEndText).trim()
    if (!ok && !answer) return 'plan'
    return parseGateAnswer(answer)
  }

  // ---- 规划：主模型产出计划 ----
  async function runPlanner(cfg, options, signal, { withTools = true, reasoningEffort, plannerRoute } = {}) {
    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort(options.signal?.reason)
    if (options.signal) {
      if (options.signal.aborted) controller.abort(options.signal.reason)
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
    const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('planner timeout')) }, cfg.planningTimeoutMs)
    try {
      const messages = [
        ...options.messages,
        { role: 'user', content: [{ type: 'text', text: PLANNING_DIRECTIVE }] },
      ]
      const maxTokens = options.maxTokens === undefined
        ? cfg.plannerMaxTokens
        : Math.min(options.maxTokens, cfg.plannerMaxTokens)
      const req = {
        provider: plannerRoute.provider,
        model: plannerRoute.model,
        ...(options.system === undefined ? {} : { system: options.system }),
        messages,
        maxTokens,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        ...(withTools && options.tools !== undefined ? { tools: options.tools } : {}),
        ...(withTools && options.toolHistory !== undefined ? { toolHistory: options.toolHistory } : {}),
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.stop === undefined ? {} : { stop: options.stop }),
        ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
        signal: controller.signal,
      }
      let text = ''
      let finished = false
      let blockEndText = ''
      for await (const chunk of ctx.llm.stream(req)) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'block-end' && chunk.block?.type === 'text') blockEndText += chunk.block.text
        else if (chunk.type === 'finish') {
          finished = chunk.reason?.kind === 'stop' || chunk.reason?.kind === 'max-tokens'
          if (chunk.reason?.kind === 'error' || chunk.reason?.kind === 'aborted') {
            if (!timedOut && options.signal?.aborted) throw new Error('aborted')
            return { ok: false, text: '', timedOut }
          }
        }
      }
      if (!finished && !text && !blockEndText) return { ok: false, text: '', timedOut }
      return { ok: true, text: (text || blockEndText).trim() }
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (!timedOut) warnOnce('planner:' + plannerRoute.provider + '/' + plannerRoute.model, `规划模型调用失败，跳过规划直接执行：${error?.message || error}`)
      return { ok: false, text: '', timedOut }
    } finally {
      clearTimeout(timer)
      if (options.signal) options.signal.removeEventListener('abort', onAbort)
    }
  }

  // ---- 计划缓存（按用户回合） ----
  const planCache = new Map()
  function rememberPlan(key, entry) {
    if (key === undefined) return
    planCache.set(key, entry)
    while (planCache.size > 24) {
      const first = planCache.keys().next().value
      planCache.delete(first)
    }
  }

  async function decidePlan(cfg, options, anchor, tier) {
    const quick = cfg.smartGate ? quickGateDecision(anchor) : 'ask'
    if (quick === 'skip') {
      log('gate=skip(quick) -> 不规划')
      return { plan: '', gate: 'quick-skip' }
    }
    if (cfg.smartGate && quick === 'ask') {
      const controller = new AbortController()
      let timedOut = false
      const onAbort = () => controller.abort(options.signal?.reason)
      if (options.signal) {
        if (options.signal.aborted) controller.abort(options.signal.reason)
        else options.signal.addEventListener('abort', onAbort, { once: true })
      }
      const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('gate timeout')) }, cfg.gateTimeoutMs)
      let verdict
      try {
        verdict = await judgeNeedsPlanning(cfg, anchor, options, controller.signal, cfg.executor)
      } catch (error) {
        if (options.signal?.aborted) throw error
        warnOnce('gate', `分流判断失败，按需要规划处理：${error?.message || error}`)
        verdict = 'plan'
      } finally {
        clearTimeout(timer)
        if (options.signal) options.signal.removeEventListener('abort', onAbort)
      }
      if (verdict === 'skip') {
        log('gate=skip(judge) -> 不规划')
        return { plan: '', gate: 'judge-skip' }
      }
    }
    // 当前档位的思考强度映射：主模型用这一档配置的规划强度（未配置则自动映射）。
    const plannerEffort = options.signal?.aborted ? undefined : await plannerEffortFor(cfg, tier, options.signal, cfg.strengths[tier]?.planner)
    const plannerRoute = cfg.planner
    let result = await runPlanner(cfg, options, options.signal, { withTools: true, reasoningEffort: plannerEffort, plannerRoute })
    // 规划模型有时会直接吐工具调用而不是文本：去掉工具声明再试一次（仅此时才偏离共享前缀，属兜底路径）。
    if ((!result.ok || result.text.length === 0) && !result.timedOut && Array.isArray(options.tools) && options.tools.length > 0) {
      if (options.signal?.aborted) throw new Error('aborted')
      result = await runPlanner(cfg, options, options.signal, { withTools: false, reasoningEffort: plannerEffort, plannerRoute })
    }
    if (options.signal?.aborted) throw new Error('aborted')
    if (!result.ok || result.text.length === 0) {
      log('planner 无可用计划 -> 直接执行')
      return { plan: '', gate: quick, plannerFailed: true }
    }
    const plan = result.text.length > cfg.planMaxChars ? result.text.slice(0, cfg.planMaxChars) : result.text
    log(`planner=${plannerRoute.provider}/${plannerRoute.model} tier=${tier} planChars=${plan.length}`)
    return { plan, gate: quick }
  }

  // ---- 思考强度（推理等级）映射 ----
  // 协作模型的「推理等级」直接取执行模型的档位；规划模型按同等档位自动映射。
  function effortsOf(info) {
    const efforts = info?.reasoning?.efforts
    return Array.isArray(efforts) && efforts.length > 0 && typeof efforts[0]?.id === 'string' ? efforts : undefined
  }

  function mapEffortId(targetEfforts, sourceEfforts, desired) {
    if (desired === undefined || desired === null || desired === '') return undefined
    if (targetEfforts.some(e => e.id === desired)) return desired
    if (!sourceEfforts || sourceEfforts.length === 0) return undefined
    const sourceIndex = sourceEfforts.findIndex(e => e.id === desired)
    if (sourceIndex < 0) return undefined
    const ratio = sourceEfforts.length === 1 ? 0 : sourceIndex / (sourceEfforts.length - 1)
    const targetIndex = Math.round(ratio * (targetEfforts.length - 1))
    return targetEfforts[targetIndex]?.id
  }

  /**
   * 求某档在两边的实际思考强度 id。
   * chosen 是用户为该档配置的 effort id；为空或该模型不支持时按四档序列自动映射。
   * 模型不支持思考强度（没有 reasoning.efforts）时返回 undefined，不向它传 reasoningEffort。
   */
  function strengthFor(info, tier, chosen) {
    const efforts = effortsOf(info)
    if (!efforts) return undefined
    if (chosen && efforts.some(e => e.id === chosen)) return chosen
    return mapEffortId(efforts, TIERS.map(id => ({ id })), tier)
  }

  async function plannerEffortFor(cfg, tier, signal, chosen) {
    const planInfo = await resolveUnderlying(cfg.planner, signal)
    return strengthFor(planInfo, tier, chosen)
  }

  // ---- 适配器 ----
  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: '协作模式' }
    },

    // LlmAdapter 基类的默认实现（宿主直接调用这些方法，对象字面量必须补齐）
    providerRetryPolicy() {
      return undefined
    },
    imageRequestPricing() {
      return undefined
    },
    imageRequestTarget(_provider, _model, image) {
      return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
    },

    async listModels(provider) {
      let modalities = ['text']
      try {
        const info = await adapter.resolveModel(provider, MODEL)
        if (Array.isArray(info.inputModalities) && info.inputModalities.length > 0) modalities = [...info.inputModalities]
      } catch { /* keep default */ }
      return [{
        provider,
        id: MODEL,
        name: MODEL_NAME,
        description: '四档思考强度映射：主模型先规划并以 thinking 显示、副模型在同一会话接手；对话中所选推理等级决定两者各自的思考强度，可在 设置 → 协作模型 中配置',
        inputModalities: modalities,
        badge: { text: { en: 'Coop', zh: '协作' }, tone: 'info' },
      }]
    },

    async resolveModel(provider, model, signal) {
      const cfg = current
      const [planInfo, execInfo] = await Promise.all([
        resolveUnderlying(cfg.planner, signal),
        resolveUnderlying(cfg.executor, signal),
      ])
      const strengthLabel = (info, side, tier) => {
        const id = strengthFor(info, tier, cfg.strengths[tier]?.[side])
        if (id === undefined) return '不传（该模型不支持思考强度）'
        const list = effortsOf(info) ?? []
        const found = list.find(e => e.id === id)
        return found ? `${found.name}（${found.id}）` : id
      }
      const info = {
        provider,
        id: model,
        name: MODEL_NAME,
        description: `四档思考强度映射：主模型 ${cfg.planner.provider}/${cfg.planner.model} 规划，副模型 ${cfg.executor.provider}/${cfg.executor.model} 接手；对话中所选推理等级决定两者各自的思考强度`,
        // 固定暴露四档，每档说明当前映射出的主/副模型思考强度。
        reasoning: {
          efforts: TIERS.map(tier => ({
            id: tier,
            name: TIER_META[tier].name,
            description: `${TIER_META[tier].hint} · 规划强度 ${strengthLabel(planInfo, 'planner', tier)} / 执行强度 ${strengthLabel(execInfo, 'executor', tier)}`,
          })),
          defaultEffort: 'high',
        },
      }
      const known = [planInfo, execInfo].filter(Boolean)
      const modsList = known.map(i => i.inputModalities).filter(list => Array.isArray(list))
      if (modsList.length > 0) {
        let mods = modsList[0].filter(m => modsList.every(list => list.includes(m)))
        if (mods.length === 0) mods = ['text']
        info.inputModalities = mods
      }
      const windows = []
      for (const i of known) {
        if (Number.isInteger(i.context?.contextWindow) && i.context.contextWindow > 0) windows.push(i.context.contextWindow)
      }
      if (windows.length > 0) info.context = { contextWindow: Math.min(...windows) }
      if (execInfo) {
        if (execInfo.systemPromptUpdate) info.systemPromptUpdate = execInfo.systemPromptUpdate
        if (execInfo.toolUpdate) info.toolUpdate = execInfo.toolUpdate
      }
      return info
    },

    async prepareCall(provider, model, signal) {
      const modelInfo = await adapter.resolveModel(provider, model, signal)
      return { model: modelInfo, stream: options => adapter.stream(options) }
    },

    async *stream(options) {
      const cfg = current
      if (cfg.executor.provider === PROVIDER || cfg.planner.provider === PROVIDER) {
        throw new Error('协作模型不能把自己配置成规划者或执行者（递归保护）')
      }
      // 当前对话选中的思考档位决定主模型与副模型各自的思考强度。
      const tier = tierOf(cfg, options.reasoningEffort)
      const execRoute = cfg.executor
      const execInfo = await resolveUnderlying(execRoute, options.signal)
      const execEffort = strengthFor(execInfo, tier, cfg.strengths[tier]?.executor)
      const withExecOptions = (extra) => {
        const { reasoningEffort: _drop, ...rest } = options
        return {
          ...rest,
          ...(extra ?? {}),
          provider: execRoute.provider,
          model: execRoute.model,
          ...(execEffort === undefined ? {} : { reasoningEffort: execEffort }),
        }
      }
      // 辅助调用（标题、压缩摘要等）不规划，直接交给执行模型，沿用该模型自己的默认思考强度（不套用对话档位映射）。
      if (options.purpose !== undefined) {
        const messages = options.messages.map(m => rewriteOwnSource(m, execRoute))
        const { reasoningEffort: _drop, ...rest } = options
        yield* ctx.llm.stream({ ...rest, messages, provider: execRoute.provider, model: execRoute.model })
        return
      }
      const anchor = findTurnAnchor(options.messages)
      if (!anchor) {
        yield* ctx.llm.stream(withExecOptions())
        return
      }
      const key = turnKeyOf(options, anchor)
      let entry = key === undefined ? undefined : planCache.get(key)
      if (entry !== undefined && key !== undefined) {
        // LRU：最近使用的回合挪到队尾，避免 24 条满了以后还在用的回合被 FIFO 淘汰。
        planCache.delete(key)
        planCache.set(key, entry)
      }
      if (entry === undefined) {
        entry = await decidePlan(cfg, options, anchor, tier)
        rememberPlan(key, entry)
      }
      const plan = typeof entry?.plan === 'string' ? entry.plan : ''
      const shownPlan = plan.length > 0 ? planThinkingText(cfg, plan) : ''
      const planAlreadyInHistory = historyContainsPlan(options.messages, anchor.index, plan, shownPlan)
      const deliverPlan = plan.length > 0 && !planAlreadyInHistory

      // 组装执行请求：历史对象原样保留（只修正协作模型自身来源，保住原生回放），计划只追加尾巴。
      const messages = options.messages.map(m => rewriteOwnSource(m, execRoute))
      if (deliverPlan) {
        messages.push({ role: 'user', content: [{ type: 'text', text: planInjectionText(plan) }] })
      }
      const linked = linkSignal(options.signal)
      const execReq = withExecOptions({ messages, signal: linked.signal })
      // 首步交接：先输出主模型的规划（thinking），紧接着一行可见的交接标识，然后才是副模型的内容。
      let offset = 0
      const prependBlockTypes = []
      if (deliverPlan) {
        yield { type: 'block-start', index: 0, blockType: 'reasoning' }
        yield { type: 'reasoning-delta', index: 0, text: shownPlan }
        yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: shownPlan } }
        prependBlockTypes.push('reasoning')
        const marker = collabMarkerText(cfg)
        yield { type: 'block-start', index: 1, blockType: 'text' }
        yield { type: 'text-delta', index: 1, text: marker }
        yield { type: 'block-end', index: 1, block: { type: 'text', text: marker } }
        prependBlockTypes.push('text')
        offset = 2
      }
      try {
        for await (const chunk of ctx.llm.stream(execReq)) {
          yield offsetChunk(chunk, offset, prependBlockTypes)
        }
      } finally {
        linked.dispose()
      }
    },
  }

  // ---- 注册适配器 ----
  ctx.effect(() => ctx.llm.registerAdapter([PROVIDER], adapter), 'coop-model: register adapter')

  // ---- 设置页 API ----
  function json(res, status, obj) {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(obj))
  }
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = ''
      let settled = false
      req.on('data', (chunk) => {
        if (settled) return
        data += chunk
        if (data.length > 1_000_000) {
          settled = true
          reject(new Error('请求体过大'))
          try { req.destroy() } catch { /* ignore */ }
        }
      })
      req.on('end', () => {
        if (settled) return
        settled = true
        try { resolve(data ? JSON.parse(data) : {}) } catch (error) { reject(error) }
      })
      req.on('error', (error) => {
        if (settled) return
        settled = true
        reject(error)
      })
    })
  }

  async function buildCatalog() {
    const providers = ctx.llm.listProviders().filter(p => p.id !== PROVIDER)
    const catalog = []
    for (const p of providers) {
      try {
        const models = await ctx.llm.listModels(p.id)
        if (models.length === 0) continue
        catalog.push({
          provider: p.id,
          name: p.name || p.id,
          models: models.map(m => ({ id: m.id, name: m.name || m.id })),
        })
      } catch (error) {
        catalog.push({ provider: p.id, name: p.name || p.id, models: [], error: String(error?.message || error) })
      }
    }
    return catalog
  }

  async function validateRoute(route) {
    if (route.provider === PROVIDER) return '协作模型不能选自己'
    const providers = ctx.llm.listProviders()
    if (!providers.some(p => p.id === route.provider)) return `provider "${route.provider}" 未注册`
    try {
      const models = await ctx.llm.listModels(route.provider)
      if (!models.some(m => m.id === route.model)) {
        return `provider "${route.provider}" 没有模型 "${route.model}"（可选：${models.map(m => m.id).join(', ') || '无'}）`
      }
    } catch { /* 列表暂不可用时放行，请求期再报错 */ }
    return undefined
  }

  async function effortsForRoute(route) {
    const info = await resolveUnderlying(route)
    const efforts = effortsOf(info)
    if (!efforts) return []
    return efforts.map(e => ({
      id: e.id,
      name: e.name || e.id,
      ...(e.description ? { description: e.description } : {}),
    }))
  }

  async function buildEfforts(settings) {
    const [planner, executor] = await Promise.all([
      effortsForRoute(settings.planner),
      effortsForRoute(settings.executor),
    ])
    return { planner, executor }
  }

  function routeShapeError(label, value) {
    if (value === undefined) return undefined
    if (!value || typeof value !== 'object'
      || typeof value.provider !== 'string' || value.provider.length === 0
      || typeof value.model !== 'string' || value.model.length === 0) {
      return `${label}路由格式不正确（需要非空的 provider 与 model）`
    }
    if (value.provider === PROVIDER) return `${label}不能选协作模型自己`
    return undefined
  }

  // 注意：前缀路由处理器的第三参由宿主传的是连接对端信息（peer），不是 next 中间件，不能当函数调用。
  const apiHandler = async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (!url.pathname.startsWith(API_PREFIX)) {
      return json(res, 404, { ok: false, error: 'not found' })
    }
    const route = url.pathname.slice(API_PREFIX.length) || '/'
    if (req.method === 'OPTIONS') {
      res.statusCode = 204
      return res.end()
    }
    try {
      if (req.method === 'GET' && route === '/state') {
        return json(res, 200, {
          ok: true,
          settings: current,
          defaults: DEFAULTS,
          tiers: TIERS.map(id => ({ id, ...TIER_META[id] })),
          efforts: await buildEfforts(current),
          catalog: await buildCatalog(),
        })
      }
      if (req.method === 'GET' && route === '/efforts') {
        const provider = url.searchParams.get('provider') || ''
        const model = url.searchParams.get('model') || ''
        const routeValue = { provider, model }
        const routeErr = await validateRoute(routeValue)
        if (routeErr) return json(res, 400, { ok: false, error: routeErr })
        return json(res, 200, { ok: true, efforts: await effortsForRoute(routeValue) })
      }
      if (req.method === 'POST' && route === '/settings') {
        const body = await readBody(req)
        const shapeErr = routeShapeError('主模型', body?.planner) || routeShapeError('副模型', body?.executor)
        if (shapeErr) return json(res, 400, { ok: false, error: shapeErr, settings: current })
        const next = normalizeSettings(body, current)
        let err = await validateRoute(next.planner) || await validateRoute(next.executor)
        if (!err) {
          const [pInfo, eInfo] = await Promise.all([
            resolveUnderlying(next.planner),
            resolveUnderlying(next.executor),
          ])
          const pEfforts = effortsOf(pInfo) ?? []
          const eEfforts = effortsOf(eInfo) ?? []
          for (const tier of TIERS) {
            const label = TIER_META[tier].label
            const chosen = next.strengths[tier]
            if (chosen.planner && !pEfforts.some(e => e.id === chosen.planner)) {
              err = `档位「${label}」的规划强度「${chosen.planner}」不在主模型支持的思考强度里（可选：${pEfforts.map(e => e.id).join(', ') || '该模型不支持'}）`
              break
            }
            if (chosen.executor && !eEfforts.some(e => e.id === chosen.executor)) {
              err = `档位「${label}」的执行强度「${chosen.executor}」不在副模型支持的思考强度里（可选：${eEfforts.map(e => e.id).join(', ') || '该模型不支持'}）`
              break
            }
          }
        }
        if (err) return json(res, 400, { ok: false, error: err, settings: current })
        await persistSettings(next)
        current = next
        return json(res, 200, {
          ok: true,
          settings: current,
          tiers: TIERS.map(id => ({ id, ...TIER_META[id] })),
          efforts: await buildEfforts(current),
          catalog: await buildCatalog(),
        })
      }
      return json(res, 404, { ok: false, error: 'not found' })
    } catch (error) {
      console.warn(LOG_TAG, `http ${req.method} ${route}: ${error?.message || error}`)
      return json(res, 500, { ok: false, error: String(error?.message || error) })
    }
  }

  const mountApi = (host) => {
    try {
      const server = host.webServer
      if (server && typeof server.register === 'function') {
        host.effect(() => server.register({ kind: 'prefix', path: API_PREFIX, handler: apiHandler }), 'coop-model: settings api')
      } else {
        console.warn(LOG_TAG, 'webServer 不可用：设置页 API 没挂上（模型本身仍可用，可用 ~/.dsh/coop-model/settings.json 改配置）')
      }
    } catch (error) {
      console.warn(LOG_TAG, '设置页 API 挂载失败：', error?.message || error)
    }
  }
  // webServer 不是硬依赖：有它才挂设置页 API（桌面/Web 有，无头没有也不影响模型本身）。
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], (sub) => { mountApi(sub) })
    } catch (error) {
      console.warn(LOG_TAG, 'webServer 注入失败：', error?.message || error)
    }
  } else if (ctx.webServer) {
    mountApi(ctx)
  }
}
