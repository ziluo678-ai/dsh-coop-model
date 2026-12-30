// 设置 → 协作模型：选主/副模型，再配置四档思考强度映射（关闭/低/高/最高）。
// 纯手写客户端 chunk，格式与官方客户端插件一致；不需要构建。
window.__ModuleLoader__.load({
  id: 'dsh-coop-model',
  factory(require) {
    const React = require('react')
    const { useEffect, useState } = React
    const h = React.createElement

    const API = '/dsh-coop-model/api'

    const C = {
      text: 'var(--dsw-alias-label-primary, #e8e8ee)',
      sub: 'var(--dsw-alias-label-secondary, #b8b8c4)',
      faint: 'var(--dsw-alias-label-tertiary, #8d8d9c)',
      border: 'var(--dsw-alias-border-primary, rgba(255,255,255,.12))',
      bg: 'var(--dsw-alias-bg-secondary, #191920)',
      input: 'var(--dsw-alias-bg-primary, #101016)',
      accent: 'var(--dsw-alias-brand-primary, #6aa9ff)',
      danger: 'var(--dsw-alias-state-error-primary, #ff6b6b)',
      ok: 'var(--dsw-alias-state-success-primary, #59d18b)',
    }

    const S = {
      page: { maxWidth: '780px', color: C.text },
      lead: { fontSize: '12px', color: C.sub, lineHeight: 1.8, marginBottom: '14px' },
      card: { border: '1px solid ' + C.border, borderRadius: '12px', padding: '14px', background: C.bg, marginBottom: '12px' },
      title: { fontSize: '13px', fontWeight: 700, color: C.text, marginBottom: '4px' },
      tierTitle: { fontSize: '13px', fontWeight: 700, color: C.text, marginBottom: '2px', display: 'flex', alignItems: 'center', gap: '8px' },
      chip: { fontSize: '11px', fontWeight: 400, color: C.sub, border: '1px solid ' + C.border, borderRadius: '999px', padding: '1px 8px' },
      hint: { fontSize: '11px', color: C.faint, lineHeight: 1.7, marginBottom: '10px' },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '10px' },
      select: { width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid ' + C.border, background: C.input, color: C.text, fontSize: '12px' },
      note: { fontSize: '12px', color: C.ok, marginTop: '10px', minHeight: '18px' },
      error: { fontSize: '12px', color: C.danger, marginTop: '6px' },
      btn: { border: '1px solid ' + C.border, background: 'transparent', color: C.text, borderRadius: '8px', padding: '7px 12px', fontSize: '12px', cursor: 'pointer' },
      primary: { border: '1px solid ' + C.accent, background: C.accent, color: '#08111f', borderRadius: '8px', padding: '7px 12px', fontSize: '12px', cursor: 'pointer', fontWeight: 700 },
      check: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: C.text, cursor: 'pointer' },
    }

    const SEP = '\u0000'
    const DEFAULT_MODELS = {
      planner: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
      executor: { provider: 'deepseek-official', model: 'deepseek-flash' },
    }
    const EMPTY_STRENGTHS = { off: { planner: '', executor: '' }, low: { planner: '', executor: '' }, high: { planner: '', executor: '' }, max: { planner: '', executor: '' } }
    const FALLBACK_TIERS = [
      { id: 'off', name: '关闭', label: '关闭（off）', hint: '最低思考强度，适合省钱/快速回答' },
      { id: 'low', name: '低', label: '低（low）', hint: '轻量思考' },
      { id: 'high', name: '高', label: '高（high）', hint: '默认档，质量与成本平衡' },
      { id: 'max', name: '最高', label: '最高（max）', hint: '最大思考强度，复杂任务' },
    ]

    const keyOf = (route) => route.provider + SEP + route.model
    const parseKey = (key) => {
      const i = key.indexOf(SEP)
      return i < 0 ? { provider: '', model: '' } : { provider: key.slice(0, i), model: key.slice(i + 1) }
    }

    async function api(path, init) {
      const res = await fetch(API + path, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init && init.headers ? init.headers : {}) },
      })
      let data = null
      try { data = await res.json() } catch {}
      if (!res.ok || !data || data.ok === false) {
        throw new Error((data && data.error) || ('HTTP ' + res.status))
      }
      return data
    }

    function RouteSelect({ label, value, catalog, disabled, onChange }) {
      const currentKey = keyOf(value)
      let found = false
      const groups = catalog.map((group) => {
        const options = group.models.map((model) => {
          const k = group.provider + SEP + model.id
          if (k === currentKey) found = true
          return h('option', { key: k, value: k }, model.name + ' · ' + group.name)
        })
        return h('optgroup', { key: group.provider, label: group.name }, options)
      })
      if (!found) {
        groups.unshift(h('optgroup', { key: '__current', label: '当前选择' },
          h('option', { value: currentKey }, value.provider + ' / ' + value.model + '（不在可用列表中）'),
        ))
      }
      return h('select', {
        style: { ...S.select, marginBottom: '10px' },
        value: currentKey,
        disabled: Boolean(disabled),
        'aria-label': label,
        onChange: (e) => onChange(parseKey(e.target.value)),
      }, groups)
    }

    function StrengthSelect({ label, value, efforts, disabled, onChange }) {
      const hasValue = typeof value === 'string' && value.length > 0
      const known = !hasValue || efforts.some(e => e.id === value)
      const options = [h('option', { key: '__auto', value: '' }, '自动（按档位名/档位顺序映射）')]
      if (hasValue && !known) {
        options.push(h('option', { key: '__missing', value }, value + '（该模型不支持）'))
      }
      for (const e of efforts) {
        options.push(h('option', { key: e.id, value: e.id }, e.name + '（' + e.id + '）'))
      }
      return h('div', { style: { minWidth: 0 } },
        h('div', { style: { fontSize: '12px', color: C.sub, marginBottom: '6px' } }, label),
        h('select', {
          style: S.select,
          value: hasValue ? value : '',
          disabled: Boolean(disabled) || efforts.length === 0,
          'aria-label': label,
          onChange: (e) => onChange(e.target.value),
        }, options),
        efforts.length === 0 ? h('div', { style: { fontSize: '11px', color: C.faint, marginTop: '4px' } }, '该模型未声明思考强度，不会向它传 strength') : null,
      )
    }

    function Page() {
      const [settings, setSettings] = useState(null)
      const [catalog, setCatalog] = useState([])
      const [tiers, setTiers] = useState(FALLBACK_TIERS)
      const [efforts, setEfforts] = useState({ planner: [], executor: [] })
      const [loading, setLoading] = useState(true)
      const [saving, setSaving] = useState(false)
      const [note, setNote] = useState('')
      const [error, setError] = useState('')
      const [strengthOpen, setStrengthOpen] = useState(false)

      const applyState = (data) => {
        if (data && data.settings) setSettings(data.settings)
        if (data && Array.isArray(data.catalog)) setCatalog(data.catalog)
        if (data && Array.isArray(data.tiers) && data.tiers.length > 0) setTiers(data.tiers)
        if (data && data.efforts) setEfforts({ planner: data.efforts.planner || [], executor: data.efforts.executor || [] })
      }

      const load = async () => {
        setLoading(true); setError('')
        try {
          applyState(await api('/state'))
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setLoading(false)
        }
      }

      useEffect(() => { load() }, [])

      const refreshEfforts = async (side, route) => {
        try {
          const data = await api('/efforts?provider=' + encodeURIComponent(route.provider) + '&model=' + encodeURIComponent(route.model))
          setEfforts((cur) => ({ ...cur, [side]: data.efforts || [] }))
        } catch {
          setEfforts((cur) => ({ ...cur, [side]: [] }))
        }
      }

      const updateModel = (side, route) => {
        setNote('')
        setSettings((cur) => (cur ? { ...cur, [side]: route } : cur))
        void refreshEfforts(side, route)
      }

      const updateStrength = (tier, side, value) => {
        setNote('')
        setSettings((cur) => {
          if (!cur) return cur
          const strengths = { ...cur.strengths, [tier]: { ...cur.strengths[tier], [side]: value } }
          return { ...cur, strengths }
        })
      }

      const updateGate = (value) => {
        setNote('')
        setSettings((cur) => (cur ? { ...cur, smartGate: value } : cur))
      }

      const save = async () => {
        if (!settings) return
        setSaving(true); setError(''); setNote('')
        try {
          const payload = { planner: settings.planner, executor: settings.executor, strengths: settings.strengths, smartGate: settings.smartGate }
          const data = await api('/settings', { method: 'POST', body: JSON.stringify(payload) })
          applyState(data)
          setNote('已保存并立即生效：对话里选中某一档时，主/副模型各按这一档配的思考强度思考。')
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setSaving(false)
        }
      }

      const reset = async () => {
        setSaving(true); setError(''); setNote('')
        try {
          const data = await api('/settings', {
            method: 'POST',
            body: JSON.stringify({ planner: DEFAULT_MODELS.planner, executor: DEFAULT_MODELS.executor, strengths: EMPTY_STRENGTHS, smartGate: true }),
          })
          applyState(data)
          setNote('已恢复默认：主模型 deepseek-v4-pro、副模型 deepseek-flash，四档思考强度全部自动，开启智能判断。')
        } catch (e) {
          setError(e.message || String(e))
        } finally {
          setSaving(false)
        }
      }

      const busy = loading || saving
      return h('div', { style: S.page },
        h('div', { style: S.lead },
          '「协作模型」是模型选择器里的一个特殊模型：主模型先规划（以 thinking 显示），副模型在同一会话、同一窗口接手执行。这里先选定主/副模型，再用「四档思考强度映射」决定对话里选中的推理等级（关闭 / 低 / 高 / 最高）分别对应主模型和副模型多强的思考。',
        ),

        error ? h('div', { style: { ...S.error, marginBottom: '10px' }, role: 'alert' }, error) : null,

        settings ? h('div', null,
          h('div', { style: S.card },
            h('div', { style: S.title }, '主模型（规划，不执行工具）'),
            h('div', { style: S.hint }, '每轮需要规划时由它产出计划，以 thinking 形式显示在这条回复开头。'),
            h(RouteSelect, {
              label: '选择主模型',
              value: settings.planner,
              catalog, disabled: busy,
              onChange: (route) => updateModel('planner', route),
            }),
          ),
          h('div', { style: S.card },
            h('div', { style: S.title }, '副模型（接手执行）'),
            h('div', { style: S.hint }, '真正动手的模型：读写文件、跑命令、调用工具都在它身上，沿用当前会话的工具与权限。'),
            h(RouteSelect, {
              label: '选择副模型',
              value: settings.executor,
              catalog, disabled: busy,
              onChange: (route) => updateModel('executor', route),
            }),
          ),

          h('div', { style: S.card },
            h('button', {
              type: 'button',
              'aria-expanded': strengthOpen,
              onClick: () => setStrengthOpen((v) => !v),
              style: {
                display: 'flex', alignItems: 'center', gap: '8px', width: '100%',
                border: 'none', background: 'transparent', padding: 0, cursor: 'pointer',
                textAlign: 'left', color: C.text, font: 'inherit',
              },
            },
              h('span', { style: { fontSize: '11px', color: C.sub, transform: strengthOpen ? 'rotate(90deg)' : 'none', transition: 'transform .15s' } }, '▸'),
              h('span', { style: { ...S.title, marginBottom: 0 } }, '四档思考强度映射'),
              h('span', { style: { ...S.chip, marginLeft: 'auto' } }, strengthOpen ? '收起' : '展开'),
            ),
            !strengthOpen ? h('div', { style: { ...S.hint, marginTop: '8px', marginBottom: 0 } },
              '点击展开，逐档指定主/副模型的思考强度。当前：' +
              tiers.map((t) => t.name + '（主 ' + (settings.strengths[t.id].planner || '自动') + ' / 副 ' + (settings.strengths[t.id].executor || '自动') + '）').join(' · '),
            ) : h('div', null,
              h('div', { style: { ...S.hint, marginTop: '8px' } }, '对话中的推理等级固定四档；每一档都可以分别指定主模型、副模型使用多强的思考强度（选项来自各自模型支持的等级）。留「自动」时按档位名/档位顺序映射。'),
              tiers.map((tier) => {
              const chosen = settings.strengths[tier.id] || { planner: '', executor: '' }
              return h('div', { key: tier.id, style: { borderTop: '1px solid ' + C.border, paddingTop: '10px', marginTop: '10px' } },
                h('div', { style: S.tierTitle },
                  h('span', null, '档位 · ' + tier.label),
                  h('span', { style: S.chip }, tier.hint),
                ),
                h('div', { style: { ...S.hint, marginTop: '6px' } }, '对话里选「' + (tier.name || tier.label) + '」时使用的思考强度：'),
                h('div', { style: S.grid2 },
                  h(StrengthSelect, {
                    label: '主模型思考强度',
                    value: chosen.planner,
                    efforts: efforts.planner,
                    disabled: busy,
                    onChange: (v) => updateStrength(tier.id, 'planner', v),
                  }),
                  h(StrengthSelect, {
                    label: '副模型思考强度',
                    value: chosen.executor,
                    efforts: efforts.executor,
                    disabled: busy,
                    onChange: (v) => updateStrength(tier.id, 'executor', v),
                  }),
                ),
              )
            }),
            ),
          ),

          h('div', { style: S.card },
            h('div', { style: S.title }, '智能判断'),
            h('div', { style: S.hint }, '由副模型快速判断一条用户消息是否真的需要主模型规划：寒暄、确认、简单问答直接跳过规划，省钱省时间；判断请求只带最后一条用户消息、不提供工具、不携带会话前缀，不影响缓存命中。'),
            h('label', { style: S.check },
              h('input', {
                type: 'checkbox',
                checked: settings.smartGate !== false,
                disabled: busy,
                onChange: (e) => updateGate(e.target.checked),
              }),
              h('span', null, '简单消息跳过规划（推荐开启）'),
            ),
          ),

          h('div', { style: S.row },
            h('button', { type: 'button', style: S.primary, disabled: busy, onClick: save }, saving ? '保存中…' : '保存并生效'),
            h('button', { type: 'button', style: S.btn, disabled: busy, onClick: reset }, '恢复默认'),
            h('button', { type: 'button', style: S.btn, disabled: busy, onClick: load }, '刷新'),
          ),
          h('div', { style: S.note }, note),
          h('div', { style: { ...S.hint, marginTop: '10px', marginBottom: 0 } },
            '当前：主 ' + settings.planner.provider + '/' + settings.planner.model + ' → 副 ' + settings.executor.provider + '/' + settings.executor.model + '；强度映射：' +
            tiers.map((t) => t.id + '（主 ' + (settings.strengths[t.id].planner || '自动') + ' / 副 ' + (settings.strengths[t.id].executor || '自动') + '）').join('；'),
          ),
        ) : h('div', { style: S.hint }, loading ? '正在加载…' : '暂无配置'),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'coop-model',
          order: 15,
          label: () => '协作模型',
        }, Page))
      },
    }
  },
})
