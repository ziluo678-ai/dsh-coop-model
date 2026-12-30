<!-- markdownlint-disable MD033 MD041 -->
<div align="center">

# 🐋 dsh-coop-model · 协作模型

[![DSH](https://img.shields.io/badge/DSH-%5E0.4.0--rc.2-4c6ef5?style=flat-square)](https://github.com/deepseek-ai)
[![Release](https://img.shields.io/github/v/release/ziluo678-ai/dsh-coop-model?style=flat-square&color=2f9e44)](https://github.com/ziluo678-ai/dsh-coop-model/releases)
[![License](https://img.shields.io/github/license/ziluo678-ai/dsh-coop-model?style=flat-square&color=f08c00)](./LICENSE)

**在 DeepSeek Harness（DSH）里，让主模型先想，副模型动手 —— 同一个会话、同一个窗口、透明交接。**

> 一个模型选择器里的特殊模型：选中它，主模型先行规划（以 thinking 呈现），副模型在同一上下文里接手执行；不走子代理，不新建会话。

[简体中文](#简体中文) · [English](#english)

</div>

---

<a id="简体中文"></a>

## 简体中文

### 为什么是「协作模型」？

单模型跑复杂任务时，**规划**和**执行**往往抢同一份注意力：一边想方案一边调工具，容易跑偏、漏步骤，或者在小改动上过度思考。传统做法是开子代理（subagent / fork）——但子代理意味着**新会话、新上下文、重新打包历史**，不仅贵，还丢掉了当前会话的实时状态，聊天窗口里还会多出一堆分叉。

**dsh-coop-model 把两件事拆开、又把它们留在同一个窗口里：**

- **主模型只负责规划**：看完整上下文，产出一份可执行的计划，不调用任何工具；
- **副模型负责动手**：带着这份计划，在同一会话、同一上下文、同一套工具与权限里继续干活；
- **交接完全透明**：计划不是独立消息，而是以 thinking 块的形式出现在当步回复最前面，紧接着一行可见的交接标识，然后才是副模型的内容；
- **对缓存友好**：不改系统提示、不改写或重排历史，只追加尾巴，尽量保住前缀缓存命中率。

### 特性一览

| | 特性 | 说明 |
| --- | --- | --- |
| 🧠 | **主模型规划** | 每轮需要时由主模型产出一份简明可执行的计划；规划失败、超时或为空时静默降级为直接执行，不打断对话 |
| 🖐️ | **副模型同窗接手** | 执行发生在当前会话里：历史、工具、权限、附件全部沿用，不创建子代理、不 fork、不新开窗口 |
| 💭 | **规划以 thinking 显示** | 计划作为当步回复的第一个 reasoning 块注入；块首尾标注主/副模型的 `provider/model` |
| 🔁 | **交接标识** | 规划 thinking 之后、副模型内容之前插入一行可见标识：`—— 主模型 X 规划完成 · 副模型 Y 接手 ——` |
| ⚡ | **智能分流** | 先用副模型的最低思考档判断这条消息是否需要规划：寒暄、确认、简单问答直接跳过，省钱省时间（可关） |
| 🎚️ | **四档思考强度映射** | 对话里选的推理等级（关闭 / 低 / 高 / 最高）分别决定主模型、副模型各自的思考强度；留「自动」按档位名/顺序映射 |
| 🧷 | **单回合只规划一次** | 以 `sessionId + 最后一条真实 user 消息 id` 为回合锚点；工具循环的后续步骤不重复规划，runtime-context 注入消息不会被误当成用户发言 |
| 🪶 | **缓存友好** | 历史只追加不改写；规划指令与计划只加在请求末尾；辅助调用（标题、摘要、分流）不携带会话前缀 |
| 🎛️ | **设置页即改即生效** | 设置 → 协作模型：选主/副模型、展开四档强度映射（默认折叠）、开关智能判断；保存即生效，无需重启 |
| 🔀 | **真正的模型自由组合** | DeepSeek / MiniMax 等任何已接入 DSH 的模型都可以当主模型或副模型；四档强度下拉来自各自模型真实声明的 `reasoning.efforts` |
| 🛡️ | **安全与健壮** | 递归保护（主/副不能选协作模型自己）、路由与强度合法性校验、跨模型回放签名自动降级、规划超时不二次重试 |

### 和子代理 / 普通模型有什么不同？

| | 协作模型（本插件） | 子代理 / fork | 普通单模型 |
| --- | --- | --- | --- |
| 会话与窗口 | 同一会话、同一窗口 | 新建会话 / 分叉 | 同一会话 |
| 上下文 | 完整复用当前历史 | 重新打包一份 | 完整复用 |
| 工具与权限 | 沿用当前会话 | 另行配置 | 沿用 |
| 规划可见性 | thinking 块 + 交接标识 | 独立消息 / 折叠卡片 | 无独立规划 |
| 前缀缓存 | 历史只追加，尽量保命中 | 前缀重建 | 正常命中 |
| 主/副模型 | 可自由搭配，各自强度独立 | 通常同一模型体系 | 单一模型 |

### 工作流程

```mermaid
flowchart TD
    U["用户消息"] --> G{"智能分流<br/>需要规划？"}
    G -- "跳过（简单消息）" --> E1["副模型直接接手"]
    G -- "需要" --> P["主模型产出计划<br/>（不调用工具）"]
    P --> I["计划作为 thinking 块注入<br/>+ 交接标识"]
    I --> E2["副模型在同一会话执行<br/>（工具循环、多步调用）"]
    E2 --> T["工具循环后续步骤<br/>不再重复规划"]
    T --> E2
    E2 --> R["最终回复"]
```

**一次触发规划的回合长这样：**

```text
[thinking] 【协作规划 · 主模型 minimax-cn/MiniMax-M4】
           1. ……计划正文……
           【规划结束 · 以下由副模型 deepseek-official/deepseek-flash 接手执行】

—— 主模型 minimax-cn/MiniMax-M4 规划完成 · 副模型 deepseek-official/deepseek-flash 接手 ——

[副模型的思考、工具调用与正文……]
```

> 说明：交接标识是一行可见的普通文本，作为当步回复内容的一部分保存在会话历史里；智能分流跳过规划或规划失败降级的回合不会出现规划块和交接标识。

### 四档思考强度映射

主/副模型只在设置页选定一组：**主模型 = 规划，副模型 = 执行**。对话中的推理等级固定四档：

| 档位 | id | 含义 |
| --- | --- | --- |
| 关闭 | `off` | 最低思考强度，适合省钱 / 快速回答 |
| 低 | `low` | 轻量规划与执行 |
| 高 | `high`（默认） | 质量与成本平衡 |
| 最高 | `max` | 最大思考强度，复杂任务 |

在「设置 → 协作模型 → 四档思考强度映射」（**默认折叠**，点击展开）里，每一档可以分别指定主模型、副模型各使用多强的思考强度：

- 下拉选项来自各自模型声明的 `reasoning.efforts`；
- 留「自动」时：优先取同名档位，若模型没有同名档位则按「四档序列 ↔ 模型档位序列」的比例映射；模型不声明任何思考强度时不传该参数；
- 智能分流的判断请求固定用副模型的最低档；
- 模型选择器里每一档的描述会显示当前映射出来的「规划强度 / 执行强度」；
- 能力取交集、上下文窗口取两者较小值；执行模型的 `systemPromptUpdate / toolUpdate` 能力透传。

### 智能分流

每条用户消息会先经过一次**独立的小请求**：只带最后一条用户消息（最多 4000 字）、不提供工具、不携带会话前缀，让副模型以最低思考档回答 `PLAN` 或 `SKIP`。

- 寒暄、确认、简短追问、一句话能答完的小事 → 跳过规划，直接由副模型回答；
- 需求复杂、多步操作、改代码 / 排查 / 调研 / 设计方案 → 进入规划；
- 很短且明显是寒暄的消息会先由本地规则直接判定 `SKIP`，连判断请求都不发；
- 判断请求失败时按「需要规划」处理；
- 可在设置页关闭（关闭后除本地规则外都按需要规划处理）。

### 缓存命中率设计

大模型应用里，改前缀 = 缓存全失效。本插件刻意做的取舍：

- **不改系统提示**、不改写或重排历史内容；
- **规划指令与计划只追加在请求最末尾**（执行模型看到的计划是最后一条 user 消息的一部分）；
- 规划请求与执行请求使用**同一前缀结构**（system + 历史 + tools），仅末尾不同；当主/副模型是同一路由时直接共享前缀缓存（不同模型之间的缓存本来不互通）；
- 仅对协作模型自己产生的历史助手消息修正来源元数据（换成当前执行模型），以保留执行模型的原生回放；若历史来自**另一个执行模型**，其 thinking 签名不可移植，回放元数据会被丢弃而不是改标冒用；
- 智能分流请求、标题 / 压缩摘要等辅助调用不携带会话前缀，也不套用对话档位强度。

### 安装

**环境要求**：DSH `^0.4.0-rc.2`（`package.json` 的 `engines.dsh` 已声明）。桌面端 profile 推荐直接在 `~/.dsh/profiles/desktop` 中安装。

**方式 A：Release 压缩包**

1. 从 [Releases](https://github.com/ziluo678-ai/dsh-coop-model/releases) 下载最新的 `dsh-coop-model-<version>.zip` 并解压到任意目录（例如 `D:/plugins/dsh-coop-model`）。
2. 编辑 profile 的 `package.json`（`~/.dsh/profiles/desktop/package.json`）：
   - `dependencies` 加入：`"dsh-coop-model": "link:<插件目录绝对路径>"`；
   - `dsh.profile.bundles` 加入：`"dsh-coop-model"`。
3. 在 profile 的 `node_modules` 下建立指向插件目录的链接（Windows 用目录联接 `New-Item -ItemType Junction`，或在 profile 目录执行 `pnpm install`）。
4. 重启 DSH。

**方式 B：本地 clone**

```powershell
# 以桌面端 profile 为例（路径按实际改）
git clone https://github.com/ziluo678-ai/dsh-coop-model.git D:/plugins/dsh-coop-model
# 然后把 link:D:/plugins/dsh-coop-model 写进 profile 的 package.json 并建立链接，步骤同方式 A
```

修改 profile 前建议备份 `package.json` 与 `pnpm-lock.yaml`。

**卸载**：删掉 profile `package.json` 里 `dependencies` 和 `dsh.profile.bundles` 的 `dsh-coop-model` 条目、移除 `node_modules` 下的链接，重启 DSH；可选删除 `~/.dsh/coop-model/settings.json`。

### 快速上手

1. 重启后打开 **设置 → 协作模型**：选择主模型（规划）与副模型（执行）。默认是 `deepseek-official/deepseek-v4-pro` 与 `deepseek-official/deepseek-flash`。
2. 需要的话展开 **四档思考强度映射**，为每一档挑主/副模型各自的思考强度；不需要就保持「自动」。
3. 点 **保存并生效**（立即生效，无需重启）。
4. 新建或打开会话，在模型选择器里选 **协作模型**（带「协作」徽标），推理等级选「高」，发一条稍复杂的请求。
5. 观察回复：开头出现带主/副模型标注的规划 thinking 块，紧接一行交接标识，后面是副模型（执行模型）的思考、工具调用与正文。

### 配置

**图形界面**：设置 → 协作模型（保存即生效）。

**配置文件**：`~/.dsh/coop-model/settings.json`（不存在时用默认值）：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `planner` | `deepseek-official / deepseek-v4-pro` | 主模型（规划），`{ provider, model }` |
| `executor` | `deepseek-official / deepseek-flash` | 副模型（执行），`{ provider, model }` |
| `strengths` | 四档均为空串 | `{ off, low, high, max } × { planner, executor }`，空串 = 自动映射 |
| `smartGate` | `true` | 智能分流开关 |
| `planningTimeoutMs` | `60000` | 规划请求超时（毫秒，1000–600000） |
| `gateTimeoutMs` | `12000` | 分流判断超时（毫秒，1000–120000） |
| `planMaxChars` | `6000` | 计划文本最大长度（字符，200–40000） |
| `plannerMaxTokens` | `8192` | 规划请求最大输出 token（64–65536） |

约束：

- 主/副模型必须指向宿主里已注册且存在的路由，且**不能是协作模型自己**（递归保护）；
- 每档配置的主/副思考强度必须属于对应模型声明的 `efforts`，否则保存时设置页会报错并指出哪一档不合法。

示例：

```json
{
  "planner": { "provider": "minimax-cn", "model": "MiniMax-M4" },
  "executor": { "provider": "deepseek-official", "model": "deepseek-flash" },
  "strengths": {
    "off":  { "planner": "low",    "executor": "off" },
    "low":  { "planner": "medium", "executor": "low" },
    "high": { "planner": "max",    "executor": "low" },
    "max":  { "planner": "max",    "executor": "max" }
  },
  "smartGate": true
}
```

### 设置 API

插件通过宿主的 `webServer` 挂载在 `/dsh-coop-model/api` 下（无头环境没有 webServer 时自动跳过挂载，模型本身不受影响）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/state` | 当前设置、默认值、四档元数据、主/副可选强度、可用模型目录 |
| `GET` | `/efforts?provider=&model=` | 查询某个路由可选的思考强度 |
| `POST` | `/settings` | 校验并保存设置（路由形态、非自指、注册存在、强度合法） |

### 技术实现

- **对外**：一个标准 `LlmAdapter`（provider `coop`，模型 `coop-auto`，显示名「协作模型」），把四档 effort 映射为「主/副模型各自的实际 effort」，并暴露能力交集与较小上下文窗口。
- **准入**：`stream` 内完成递归保护、档位判定、辅助调用直通、回合锚点判定、计划缓存查询。
- **规划注入**：首步先产出规划 `reasoning` 块（标注主/副模型），再产出可见交接标识文本块，然后才转发执行模型的流；执行模型的 chunk 索引统一后移并同步补齐 `finish.replayState.blocks`，保证内容块与回放元数据一一对齐。
- **执行请求**：历史中协作模型自己的助手消息只改来源元数据（provider/model），不匹配当前执行模型的回放签名直接丢弃；计划作为最后一条 user 消息追加（带【协作规划】头与【规划结束】尾）。
- **超时与降级**：规划超时 / 失败 / 空计划 / 中止都不重试、不阻塞执行，直接交给副模型；规划模型若回工具调用无文本，才会去掉 tools 再试一次（超时情况不重试）。
- **隔离**：内层执行请求使用派生的独立 `AbortSignal`（仍随外层中断），避免被时间线类插件误认成会话主请求；分流判断请求不携带会话前缀。
- **缓存**：按回合 `planCache`（LRU，最多 24 条）保证同一用户回合只规划一次。
- **设置持久化**：`~/.dsh/coop-model/settings.json`，模块加载时解析路径；设置页保存即更新内存并写盘。

### 已知边界与注意事项

- 仅适配 DSH `^0.4.0-rc.2` 的 `LlmAdapter` 契约；
- 主/副模型为**不同路由**时，规划请求与执行请求只是前缀结构相同，模型侧前缀缓存并不互通；同路由才共享；
- 交接标识会进入助手正文并保存在会话历史中（这是让它在界面中可见的前提）；
- 规划只在「触发规划且规划成功」的回合出现；简单消息被分流跳过、规划失败降级时不会出现规划块与标识；
- 规划模型每次失败会静默降级，不弹错；如果怀疑规划没生效，先确认消息不是简单消息、规划模型路由有效且未超时；
- 规划以 thinking 形式注入会占用执行模型上下文中的少量 token（计划长度受 `planMaxChars` 限制）。

### 常见问题

**Q：为什么选了「协作模型」却看不到规划块？**
A：先看消息是否被智能分流判成了 `SKIP`（寒暄/简单问题会跳过；可在设置里关掉智能分流再试）；再看规划模型是否可用（路由存在、模型名正确、未超时）。

**Q：主模型和副模型能随便选吗？**
A：只要它们已接入 DSH 且不是 `coop` 自己即可；四档强度的下拉选项会自动读取各自模型支持的等级。

**Q：会不会创建子代理、新开会话？**
A：不会。插件只在当前会话的请求上做规划与注入，不调用 subagent / fork / spawn。

**Q：会不会让缓存命中率下降？**
A：设计上尽量保住：不改系统提示、不改写历史，规划与计划只追加在请求末尾；规划请求与执行请求同前缀结构；辅助调用与分流请求不带会话前缀。注意主/副不同模型时模型侧缓存本来就不互通。

**Q：设置保存在哪里？重启会丢吗？**
A：保存在 `~/.dsh/coop-model/settings.json`，重启后保留。

### 更新日志

- **v0.1.3**：按代码审查修复——智能分流不再重复累计 `text-delta` 与 `block-end`（分流恢复生效）；跨模型回放签名直接丢弃不再改标；规划超时不再二次重试；内层执行请求派生独立 signal 避免被 timeline 误判；辅助调用不套档位强度；`listModels` 模态兜底仅 `text`；规划透传 `system`；设置 API 路由形态 / 自指 / 大请求体 / 前缀处理边界修复；`planCache` 改 LRU；README 缓存措辞修正。
- **v0.1.2**：规划 thinking 块之后、副模型内容之前插入一行可见交接标识；回放块同步对齐。
- **v0.1.1**：规划 thinking 块首尾标注主/副模型（`provider/model`），同回合去重兼容旧文本。
- **v0.1.0**：首个版本——协作模型（`coop / coop-auto`）、主模型规划 + thinking 注入、副模型同窗接手、四档思考强度映射、智能分流、设置页「协作模型」（强度映射默认折叠）。

### 许可

[MIT](./LICENSE)

---

<a id="english"></a>

## English

### Why a "co-op model"?

When a single model handles a complex task, **planning** and **execution** compete for the same attention: it plans while calling tools, drifts off track, skips steps, or overthinks trivial edits. The usual answer is a subagent / fork — but that means **a new session, a fresh context, repackaged history**: expensive, disconnected from the live conversation state, and cluttering the window with branches.

**dsh-coop-model splits the two jobs while keeping them in the same window:**

- **The planner model plans** — it sees the full context and produces an actionable plan, without calling any tools;
- **The executor model acts** — it carries that plan into the same session, same context, same tools and permissions;
- **The handoff is transparent** — the plan is not a separate message; it is injected as the leading thinking block of the reply, followed by a one-line visible handoff marker, and then the executor's content;
- **Cache-conscious** — system prompt is untouched, history is never rewritten or reordered, only tail messages are appended.

### Highlights

| | Feature | Details |
| --- | --- | --- |
| 🧠 | **Planner model** | Produces a concise, actionable plan when a turn needs one; planner failure / timeout / empty plan silently degrades to direct execution |
| 🖐️ | **Same-window executor** | Execution happens in the current session: history, tools, permissions and attachments are reused — no subagent, no fork, no new window |
| 💭 | **Plan shown as thinking** | Injected as the first reasoning block of the reply, with the planner/executor `provider/model` labeled at its start and end |
| 🔁 | **Handoff marker** | A visible line between the plan thinking block and the executor's content: `—— Planner X finished · Executor Y takes over ——` |
| ⚡ | **Smart gate** | A small, independent call at the executor's lowest effort decides whether the message needs planning at all; greetings and simple Q&A skip planning to save tokens and time (toggleable) |
| 🎚️ | **Four-tier effort mapping** | The selected reasoning tier (off / low / high / max) sets the planner's and executor's thinking strength independently; "auto" maps by tier name / order |
| 🧷 | **Plan once per turn** | Anchored by `sessionId + last real user message id`; tool-loop steps never re-plan, and runtime-context injections are not mistaken for user messages |
| 🪶 | **Cache-friendly** | Append-only history; planning directive and plan only at the tail; auxiliary calls (title, summary, gate) carry no session prefix |
| 🎛️ | **Live settings page** | Settings → Co-op Model: pick planner/executor, expand the effort mapping (collapsed by default), toggle the smart gate; saving takes effect immediately |
| 🔀 | **Free model pairing** | Any model wired into DSH (DeepSeek, MiniMax, …) can plan or execute; effort dropdowns come from each model's real `reasoning.efforts` |
| 🛡️ | **Safe & robust** | Recursion guard (planner/executor cannot be the co-op model itself), route and effort validation, cross-model replay signature degradation, no double-timeout retry |

### Compared with subagents / a plain model

| | Co-op model (this plugin) | Subagent / fork | Plain single model |
| --- | --- | --- | --- |
| Session & window | Same session, same window | New session / forked branch | Same session |
| Context | Full live history | Repackaged copy | Full live history |
| Tools & permissions | Inherited | Configured separately | Inherited |
| Planning visibility | Thinking block + handoff marker | Separate message / card | No separate plan |
| Prefix cache | Append-only, preserved where possible | Prefix rebuilt | Normal hits |
| Planner / executor | Freely mixed, independent strengths | Usually one model family | Single model |

### How it works

```mermaid
flowchart TD
    U["User message"] --> G{"Smart gate:<br/>needs planning?"}
    G -- "Skip (simple message)" --> E1["Executor answers directly"]
    G -- "Needs planning" --> P["Planner produces a plan<br/>(no tool calls)"]
    P --> I["Plan injected as a thinking block<br/>+ handoff marker"]
    I --> E2["Executor works in the same session<br/>(tool loop, multi-step calls)"]
    E2 --> T["Tool-loop steps<br/>do not re-plan"]
    T --> E2
    E2 --> R["Final reply"]
```

**A turn that triggers planning looks like this:**

```text
[thinking] 【协作规划 · planner minimax-cn/MiniMax-M4】
           1. ...plan body...
           【规划结束 · 以下由副模型 deepseek-official/deepseek-flash 接手执行】

—— 主模型 minimax-cn/MiniMax-M4 规划完成 · 副模型 deepseek-official/deepseek-flash 接手 ——

[executor's thinking, tool calls and reply...]
```

> The handoff marker is one line of plain assistant text, stored as part of the step's reply history. Turns skipped by the smart gate or degraded by a planner failure show neither the plan block nor the marker.

### Four-tier effort mapping

You pick one pair on the settings page: **planner = plans, executor = acts**. The conversation's reasoning level always has four tiers:

| Tier | id | Meaning |
| --- | --- | --- |
| Off | `off` | Lowest thinking strength — cheap, fast answers |
| Low | `low` | Light planning and execution |
| High | `high` (default) | Balanced quality and cost |
| Max | `max` | Maximum thinking strength for hard tasks |

Under **Settings → Co-op Model → Four-tier effort mapping** (**collapsed by default**, click to expand), each tier sets how hard the planner and the executor think:

- Dropdown options come from each model's declared `reasoning.efforts`;
- "Auto" prefers the tier with the same id; otherwise it maps proportionally between the four-tier sequence and the model's own effort list; models declaring no efforts get no effort parameter;
- The gate always uses the executor's lowest effort;
- The model picker shows the currently mapped planner/executor strengths in each tier's description;
- Capabilities are intersected and the context window is the smaller of the two; the executor's `systemPromptUpdate / toolUpdate` capabilities are passed through.

### Smart gate

Every user message first goes through an **independent small request**: only the last user message (up to 4000 chars), no tools, no session prefix, asking the executor at its lowest effort to answer `PLAN` or `SKIP`.

- Greetings, acknowledgements, short follow-ups, one-liner questions → skip planning;
- Complex requests, multi-step operations, coding / debugging / research / design → plan;
- Very short obvious greetings are skipped locally without even sending the gate request;
- Gate failures fall back to "needs planning";
- The gate can be turned off on the settings page.

### Cache-hit design

In LLM apps, changing the prefix invalidates the cache. The plugin deliberately chooses:

- **No system prompt changes**, no rewriting or reordering of history;
- **The planning directive and the plan are appended at the very tail** of the request (the executor sees the plan as part of the final user message);
- Planner and executor requests share the **same prefix structure** (system + history + tools), differing only at the tail; when planner and executor are the same route, they literally share the prefix cache (caches are never shared across different models anyway);
- Only the co-op model's own historical assistant messages get their source metadata rewritten to the current executor to keep native replay; if the history belongs to **a different executor model**, its thinking signatures are not portable, so the replay metadata is dropped rather than relabeled;
- Gate requests and auxiliary calls (titles, compaction summaries) carry no session prefix and do not apply tier effort mappings.

### Installation

**Requirements**: DSH `^0.4.0-rc.2` (declared in `package.json` → `engines.dsh`). For the desktop app, install in the profile at `~/.dsh/profiles/desktop`.

**Option A: release archive**

1. Download the latest `dsh-coop-model-<version>.zip` from [Releases](https://github.com/ziluo678-ai/dsh-coop-model/releases) and extract it anywhere (e.g. `D:/plugins/dsh-coop-model`).
2. Edit the profile's `package.json` (`~/.dsh/profiles/desktop/package.json`):
   - add to `dependencies`: `"dsh-coop-model": "link:<absolute path to plugin folder>"`;
   - add to `dsh.profile.bundles`: `"dsh-coop-model"`.
3. Link the plugin folder into the profile's `node_modules` (on Windows use a directory junction via `New-Item -ItemType Junction`, or run `pnpm install` inside the profile).
4. Restart DSH.

**Option B: clone locally**

```powershell
# Desktop profile example (adjust paths)
git clone https://github.com/ziluo678-ai/dsh-coop-model.git D:/plugins/dsh-coop-model
# Then add link:D:/plugins/dsh-coop-model to the profile's package.json and link node_modules, as in Option A
```

Back up `package.json` and `pnpm-lock.yaml` before editing the profile.

**Uninstall**: remove the `dsh-coop-model` entries from `dependencies` and `dsh.profile.bundles`, remove the link under `node_modules`, and restart DSH; optionally delete `~/.dsh/coop-model/settings.json`.

### Quick start

1. After restarting, open **Settings → Co-op Model** and choose the planner and executor models. Defaults: `deepseek-official/deepseek-v4-pro` and `deepseek-official/deepseek-flash`.
2. Optionally expand **Four-tier effort mapping** and pick each model's strength per tier; leave "Auto" to use the default mapping.
3. Click **Save** (applies immediately, no restart).
4. Open a session, pick **协作模型 / Co-op model** (with the "协作" badge) in the model picker, set the reasoning tier to High, and send a somewhat complex request.
5. Watch the reply: the leading thinking block shows the plan with planner/executor labels, followed by the handoff marker, then the executor's thinking, tool calls and answer.

### Configuration

**GUI**: Settings → Co-op Model (saves and applies immediately).

**Config file**: `~/.dsh/coop-model/settings.json` (defaults apply if absent):

| Field | Default | Description |
| --- | --- | --- |
| `planner` | `deepseek-official / deepseek-v4-pro` | Planner model, `{ provider, model }` |
| `executor` | `deepseek-official / deepseek-flash` | Executor model, `{ provider, model }` |
| `strengths` | empty strings for all tiers | `{ off, low, high, max } × { planner, executor }`; empty = auto mapping |
| `smartGate` | `true` | Smart gate toggle |
| `planningTimeoutMs` | `60000` | Planner timeout in ms (1000–600000) |
| `gateTimeoutMs` | `12000` | Gate timeout in ms (1000–120000) |
| `planMaxChars` | `6000` | Maximum plan length in chars (200–40000) |
| `plannerMaxTokens` | `8192` | Max output tokens for the planner (64–65536) |

Constraints:

- Planner and executor must be registered, existing routes, and **must not be the co-op model itself** (recursion guard);
- Each tier's configured effort must exist in the corresponding model's declared `efforts`; otherwise saving fails with an error naming the invalid tier.

Example:

```json
{
  "planner": { "provider": "minimax-cn", "model": "MiniMax-M4" },
  "executor": { "provider": "deepseek-official", "model": "deepseek-flash" },
  "strengths": {
    "off":  { "planner": "low",    "executor": "off" },
    "low":  { "planner": "medium", "executor": "low" },
    "high": { "planner": "max",    "executor": "low" },
    "max":  { "planner": "max",    "executor": "max" }
  },
  "smartGate": true
}
```

### Settings API

Mounted by the plugin on the host's `webServer` under `/dsh-coop-model/api` (automatically skipped in headless environments without a webServer; the model itself still works):

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/state` | Current settings, defaults, tier metadata, available efforts per side, model catalog |
| `GET` | `/efforts?provider=&model=` | Available reasoning efforts for a route |
| `POST` | `/settings` | Validate and save settings (route shape, non-self, registration, valid efforts) |

### Under the hood

- **As a provider**: a standard `LlmAdapter` (provider `coop`, model `coop-auto`, display name "协作模型"), mapping the four tiers to real effort ids for the planner and executor, exposing intersected capabilities and the smaller context window.
- **In `stream`**: recursion guard, tier resolution, auxiliary-call pass-through, turn-anchor detection and plan cache lookup.
- **Plan injection**: the first step emits the plan `reasoning` block (labeled), then the visible handoff text block, then forwards the executor stream; executor chunk indices are shifted and `finish.replayState.blocks` is extended so content blocks and replay metadata stay aligned one-to-one.
- **Execution request**: historical assistant messages owned by the co-op model only get source metadata rewritten (provider/model); replay signatures from a different executor are dropped; the plan is appended as the final user message wrapped in a 【协作规划】…【规划结束】 envelope.
- **Timeout & degradation**: planner timeouts, failures, empty plans and aborts are not retried and never block execution — the executor simply takes over; only a planner that returns tool calls without text triggers a no-tools retry (never on timeout).
- **Isolation**: the inner execution request uses a derived, independent `AbortSignal` (still aborted with the outer request) so timeline-style plugins do not mistake it for the main session request; gate requests carry no session prefix.
- **Caching**: per-turn `planCache` (LRU, max 24 entries) guarantees a single plan per user turn.
- **Persistence**: `~/.dsh/coop-model/settings.json`; resolved at module load; saving updates memory and disk.

### Known limits & notes

- Targets the DSH `^0.4.0-rc.2` `LlmAdapter` contract only;
- When planner and executor are **different routes**, planner and executor requests only share the same prefix structure — model-side prefix caches do not cross models; same-route pairs share them;
- The handoff marker is visible assistant text and is stored in session history (that is what makes it visible in the UI);
- Plans only appear on turns where planning is triggered and succeeds; gated-skipped or degraded turns show neither the plan block nor the marker;
- Planner failures degrade silently without error dialogs; if planning seems missing, check that the message isn't a trivial gated one and that the planner route is valid and not timing out;
- The injected plan occupies a small amount of the executor's context tokens (bounded by `planMaxChars`).

### FAQ

**Q: I selected the co-op model but see no plan block.**
A: Check whether the smart gate returned `SKIP` (greetings/simple questions skip planning; try disabling the gate), and whether the planner route is available (exists, correct model id, not timing out).

**Q: Can I pair any planner and executor?**
A: Yes — any model wired into DSH except `coop` itself; the per-tier effort dropdowns read each model's declared efforts automatically.

**Q: Does it create subagents or new sessions?**
A: No. The plugin only plans and injects on the current session's request; it never calls subagent / fork / spawn.

**Q: Does it hurt cache hit rates?**
A: It is designed to preserve them: no system prompt changes, no history rewriting, plan and directive appended at the tail, same prefix structure for planner and executor, and no session prefix on gate/auxiliary calls. Note that different planner/executor models never share cache anyway.

**Q: Where are settings stored? Do they survive restarts?**
A: In `~/.dsh/coop-model/settings.json`; persisted across restarts.

### Changelog

- **v0.1.3**: Fixes from code review — smart gate no longer double-counts `text-delta` and `block-end` (gate now actually skips); cross-model replay signatures are dropped instead of relabeled; planner timeouts are not retried; inner execution request uses a derived signal to avoid timeline misidentification; auxiliary calls skip tier effort; `listModels` fallback modalities are `text` only; planning forwards `system`; settings API route-shape / self-reference / oversized-body / prefix-handler boundaries fixed; `planCache` is now LRU; README cache wording corrected.
- **v0.1.2**: Visible one-line handoff marker between the plan thinking block and the executor content; replay blocks aligned.
- **v0.1.1**: Planner/executor `provider/model` labels added to the plan thinking block; per-turn dedupe compatible with unlabeled legacy text.
- **v0.1.0**: Initial release — co-op model (`coop / coop-auto`), planner + thinking injection, same-window executor, four-tier effort mapping, smart gate, settings page (effort mapping collapsed by default).

### License

[MIT](./LICENSE)
