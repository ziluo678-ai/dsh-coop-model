# dsh-coop-model — DSH「协作模式」特殊模型

为 DeepSeek Harness（DSH）增加一个模型选择器里的特殊模型 **协作模型（provider `coop` / model `coop-auto`）**：主模型先做规划，执行模型在同一会话、同一窗口里透明接手；**不启动子代理**，不新建会话，不调用 subagent / fork / spawn。

> 适用宿主：DSH `^0.4.0-rc.2`（`package.json` 的 `engines.dsh` 已声明）。

## 它做什么

选中「协作模型」后，每一轮对话按下面流程走：

1. **智能分流**：默认由执行模型的最低思考档快速判断这条用户消息是否需要规划。寒暄、确认、简单问答直接跳过规划，省钱省时间；可在设置页关闭。
2. **主模型规划**：需要时，主模型根据当前会话上下文产出一份执行计划。
3. **规划以 thinking 显示**：计划会作为当步回复最前面的一个 reasoning（thinking）块注入，看起来就像模型自己先想了计划；块内首尾分别标注「主模型 provider/model」与「副模型 provider/model 接手执行」，一眼能看出是谁在规划、谁在动手。触发规划的回合会在规划 thinking 块之后、副模型内容之前插入一行可见的交接标识：`—— 主模型 X 规划完成 · 副模型 Y 接手 ——`（每个回合只在交接时出现一次）。
4. **执行模型接手**：执行模型在同一会话、同一窗口中带着这份计划继续调用工具完成任务，沿用当前会话的工具与权限。
5. **每轮只规划一次**：以 `sessionId + 最后一条真实 user 消息 id` 为回合锚点；工具循环中的后续步骤不会重复规划（runtime-context 注入消息不会误当锚点）。
6. **静默降级**：规划超时、失败或返回为空时直接交给执行模型执行，不打断对话。

## 四档思考强度映射

主/副模型只在设置页选定一组（主模型 = 规划，副模型 = 执行）。对话中的推理等级固定四档：**关闭（off）/ 低（low）/ 高（high）/ 最高（max）**。

「设置 → 协作模型 → 四档思考强度映射」默认折叠，展开后可为每一档分别指定主模型、副模型各自使用的思考强度（下拉选项来自各自模型真实支持的等级）：

- 留「自动」时按档位名 / 档位顺序映射到模型自己的等级序列；
- 模型不支持思考强度（未声明 `reasoning.efforts`）时，不会给它传该参数；
- 分流判断固定使用执行模型的最低档；
- 模型选择器里每一档的说明会显示当前映射出的规划强度 / 执行强度；
- 主/副模型的能力（推理、工具、图像等）取交集，上下文窗口取较小值；执行模型的 `systemPromptUpdate / toolUpdate` 能力透传。

## 缓存命中率设计

- 不改系统提示、不改写或重排历史；
- 规划指令与计划只追加在请求最末尾；
- 规划请求与执行请求使用同一前缀结构（system + 历史 + tools），仅末尾不同；当主/副模型是同一路由时共享前缀缓存（不同模型之间缓存本来不互通）；
- 分流判断请求（独立小请求）与辅助调用（标题、摘要等）不携带会话前缀、不套用对话档位映射；
- 仅对协作模型自身产生的历史助手消息修正来源元数据（标为执行模型来源），执行模型的原生回放得以保留；
- 智能分流的判断请求是独立小请求：只带最后一条用户消息、不提供工具、不携带会话前缀，不影响主会话缓存。

## 安装

本插件是 DSH bundle 插件（含宿主 `index.js`、设置页 `client.js`、`cordis.patch.yml`）。以桌面端 profile（`~/.dsh/profiles/desktop`）为例：

1. 把 `dsh-coop-model` 目录放到本机任意位置（例如 `D:/plugins/dsh-coop-model`）。
2. 编辑 profile 的 `package.json`：`dependencies` 里加
   `"dsh-coop-model": "link:<插件目录绝对路径>"`，`dsh.profile.bundles` 里加 `"dsh-coop-model"`。
3. 在 profile 的 `node_modules` 下建立指向插件目录的链接（Windows 用目录联接 `mklink /J`，或在 profile 目录执行 `pnpm install`）。
4. 重启 DSH。模型选择器里会出现「协作模型」，设置页会多出「协作模型」页签。

> 修改 profile 前建议先备份 `package.json` / `pnpm-lock.yaml`。卸载时反向操作：删掉 dependencies 与 bundles 里的条目及 `node_modules` 下的链接，再重启。

## 配置

**图形界面**：设置 → 协作模型。可以选主模型（规划）/ 副模型（执行）、展开「四档思考强度映射」逐档配置主/副思考强度、开关智能判断；点「保存并生效」立即生效，无需重启。

**配置文件**：`~/.dsh/coop-model/settings.json`（不存在时使用默认值）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `planner` | `deepseek-official / deepseek-v4-pro` | 主模型（规划） |
| `executor` | `deepseek-official / deepseek-flash` | 副模型（执行） |
| `strengths` | 四档均为空串 | `{off,low,high,max}.{planner,executor}`，空串表示自动映射 |
| `smartGate` | `true` | 简单消息跳过规划 |
| `planningTimeoutMs` | `60000` | 规划请求超时（毫秒） |
| `gateTimeoutMs` | `12000` | 分流判断超时（毫秒） |
| `planMaxChars` | `6000` | 计划文本最大长度 |
| `plannerMaxTokens` | `8192` | 规划请求最大输出 token |

约束：主/副模型必须是宿主里已存在且非协作模型本身的路由（防止递归调用自己）；每档的思考强度必须属于对应模型声明的 `efforts`，否则保存时会被设置页拒绝并提示。

**设置 API**（由插件在宿主的 `webServer` 上挂载，前缀 `/dsh-coop-model/api`）：

- `GET /state`：当前设置、默认值、四档元数据、各模型可选强度、可用模型目录
- `GET /efforts?provider=&model=`：查询某个路由可选的思考强度
- `POST /settings`：校验并保存设置

## 文件结构

- `index.js`：宿主插件（`LlmAdapter` 适配器、规划/分流/注入逻辑、设置 API 与持久化）
- `client.js`：设置页客户端（`settings.section` 页签，纯手写 chunk，无需构建）
- `cordis.patch.yml`：bundle 层插入插件行
- `package.json`：插件清单（`dsh.bundle` / `dsh.client` 声明）

## 许可

[MIT](./LICENSE)
