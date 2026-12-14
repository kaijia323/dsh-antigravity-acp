# 更新记录

[返回主页](../README.md) · [使用参考](reference.md) · [配置](configuration.md) · [开发与验证](development.md)

记录源码与发布内容，不将本地构建、npm 发布和本机升级混为同一状态。日期采用 Asia/Hong_Kong。更早历史见 [Git 提交记录](https://github.com/KouzakiUmi/dsh-antigravity-acp/commits/main/)。

## 0.3.2-fork.13 · 2026-12-14（kaijia323 fork）

- **按反馈默认关闭静默超时，默认真正不设任何自动时长限制**：`promptIdleTimeoutMs` 默认由 `300000` 改为 `0`，与 `promptTimeoutMs: 0` 一起使默认行为变为「只有用户手动停止或连接异常才结束长回合」。需要上游卡死保护时显式配置 `promptIdleTimeoutMs`（例如 `300000`）即可；该看门狗仍按 ACP 活动重置计时、等待 DSH 工具结果期间暂停计时，并按取消确认链路保留会话。`settings-schema` 与 `configuration.md` / `reference.md` / `claims.md` / `README` 已同步默认值。其余 fork.12 的取消/超时中断恢复与测试不变。

## 0.3.2-fork.12 · 2026-12-14（kaijia323 fork）

- **修复：30 分钟墙钟把仍在推进的长回合整轮掐断。** 根因是 `promptTimeoutMs` 默认 `1800000` 并被直接传给 `session/prompt` 的请求超时：一轮对话里的所有工具调用/续轮共用一个 ACP prompt，所以 30 分钟是整轮墙钟而不是单步超时。真机证据：2026-12-14 DSH 会话 `session-60faf28d` 第 4 轮 10:20:17→10:50:17 正好 30:00 报 `AGY_REQUEST_TIMEOUT`（256 步 / 255 次工具调用），下一轮只能走有界历史重放并出现 `AGY_EMPTY_RESPONSE`；宿主本身没有该时长限制（已核查已安装 DSH 0.3.0-rc.2 的 agent-loop / llm 重试路径）。
- **默认取消整轮总时长上限，改为活动/静默超时**：新增 `promptIdleTimeoutMs`（默认 `300000`，5 分钟）——任何 `session/update`、权限请求或工具调用都会重置计时，连续无 ACP 活动才判卡住；`finish(tool-calls)` 后等待 DSH 执行工具结果期间静默计时暂停（工具可能跑很久）。`promptTimeoutMs` 默认改为 `0`（不设总上限），作为可选的总处理时长上限；等待工具结果期间也暂停并保留剩余预算。标题 / 压缩仍保留 90 秒 / 10 分钟的独立墙钟上限。`0` 现在是「关闭」，不再是立即超时；`AgentLinkRequestOptions.timeoutMs <= 0` 同样关闭传输层 deadline，`session/prompt` 改由 `PromptTurn` 自己的看门狗负责。
- **新错误码与取消语义**：看门狗触发时发 `session/cancel`，以 `AGY_PROMPT_IDLE_TIMEOUT` / `AGY_PROMPT_TIMEOUT` 结束本轮；与用户取消一样等待 `cancelGraceMs` 内的 `cancelled` 应答，不再只在本地立即拒绝 prompt 请求。
- **修复：取消 / 超时后「保留会话」实际不可用，续聊被迫整段重放。** 旧实现中断时仍 `bridge.invalidateRound`（清空 owner/token/tools），下一轮 `usesTools` 守卫直接丢弃带工具会话；在途 prompt 又把磁盘映射删掉，所以下一轮只能有界重放。现在中断确认停止后保留进程、桥授权与会话，映射以 `cancelled: true` 落盘；下一轮（含换 worker / 重启）用 `session/resume` 接回，跳过中断轮 `outputHash` 校验，只发送新增用户输入；DSH 在中断时补记的旧工具结果不再重复投递。宽限内未确认才回收进程并删除中断映射，随后才进入有界重放兜底。`tests/interruption-reuse.test.ts` 用假 AgentLink + 真实 adapter/桥/映射覆盖「用户取消后内存复用」与「静默超时后跨 adapter resume」两条路径。
- **测试与文档**：新增 `prompt-turn.test.ts` 看门狗用例（活动重置、工具等待暂停静默与总时长、剩余预算续计、`0` 关闭、超时发 cancel）、`agent-link.test.ts` 的 `timeoutMs: 0` 用例、`session-map.test.ts` 的 `cancelled` 字段往返、假 AgentLink 的 `interruption-reuse.test.ts`；真机复跑 `tests/real-interrupt-reuse.test.ts` 通过（工具等待 22s > idle 20s 未被误杀；取消确认后下一轮复用会话并再次调用 `echo_probe`），`tests/real-tool-permission.test.ts` 同轮通过；同步 `settings.ts`、`configuration.md`、`reference.md`、`claims.md`（#31 `session/update` 活动、#32 取消后保留桥连接升级为真机实测）与 `development.md`。

## 0.3.2-fork.10 · 2026-12-04 / 2026-12-12（kaijia323 fork）

- **修复：agy 在出口被 Google 地理拒绝时，把 API 错误当成正常回答文本回吐，整轮被当成成功 `stop`。** `agy` 1.5.23 在这种情况下经 `agent_message_chunk` 发出 `⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.`，prompt 本身以 `end_turn`（实测也会以 `max_turn_requests` 收尾）正常应答；旧实现只在「end_turn 且没有可见输出」时报 `AGY_EMPTY_RESPONSE`，于是这段文案被当回答交付，宿主 `llm-retry` 永远收不到 error，一次 400 废掉整轮。标题生成路径同源，会把该文案直接写成会话标题（真实发生过）。
- `src/adapter/prompt-turn.ts` 新增 `AGY_API_LOCATION_UNSUPPORTED`：回合内只统计 `agent_message_chunk` 的可见文本（reasoning 不计入），在 refusal / cancelled / aborted 等错误 stop 之后、空回复判定之前，按 trim + 空白折叠后的**整段**文本匹配固定句式（code 固定 400、句末句号可选、`⚠` / `⚠️` 与 VS16 可省略/保留）。`end_turn` / `max_tokens` / `max_turn_requests` 这类非错误收尾都生效（`max_turn_requests` 不判会漏成 max-tokens 成功收尾），空回复语义仍只在 `end_turn` 且无输出时触发。命中即 `#fail({ code, status: 400 }, clean = true)`：**400 曾以「回答」形式冒充成功，现在转为可行动错误**；默认不自动重试（本 provider 不声明可安全重放的错误码，见 adapter 的重试说明），用户换到 Google 支持地区的出口后自行重试。回答里解释或引用这行文案（含反引号包裹）不会误判；已产出的文本仍照旧流给宿主，不动队列。
- 新增旁路诊断事件：命中时向 `~/.local/state/dsh-antigravity-acp/location-events.jsonl` 追加一行（`DSH_ANTIGRAVITY_LOCATION_EVENTS` 可覆盖；目录 `0700`、文件 `0600`），字段只有 `ts` / `code` / `status` / 固定短描述 / `pid`，不含 prompt、模型输出与会话标识；写失败只丢这一行，不影响回合结果。外部守护可据此把当前出口标记为地区不合格。
- 测试：新增 `tests/prompt-turn.test.ts`（23 例，fake `AgentLink` + 临时事件目录）：单块与多块拆分、首尾换行/CRLF/VS16/句末句号与内部空白归一、反引号包裹与前后解释等负向、code 500 或文案不同不命中、仅思考块仍是 `AGY_EMPTY_RESPONSE`、`max_turn_requests` / `max_tokens` 收尾时同样命中并写事件（正常文本仍是 max-tokens）、aborted 优先不被改写、标题生成一次性请求、续轮复位、事件行追加与脱敏字段、事件写失败仍返回同一 error finish。
- **兼容 DSH 0.3.x（2026-12-12 同期 `main` 支线，分支合并后保留）**：三条 `dsh-*` peer 范围放宽为 `>=0.2.0-rc.1 <0.4.0-0` 并新增 `engines.dsh: ">=0.2.2-alpha.3 <0.4.0-0"`。DSH 的 `evaluatePluginCompatibility` 在存在 `engines.dsh` 时只读它、忽略 peer（按 `includePrerelease: true` 匹配），因此 `0.3.0-alpha.1` 不再被判 incompatible 而 `skipping profile bundle`；peer 的宽范围保留给安装期解析。业务代码未改（`LlmAdapter`、`ctx.subprocess`、`TypertRemoteService` 与 client `inject` 目标在 0.3.0-alpha.1 中无变化）；`tests/manifest-compat.test.ts` 的断言改为覆盖 0.2.x + 0.3.x、排除 0.4.x，并新增 `engines.dsh` 覆盖断言。该支线原验证为 `npm run check` 全绿与 DSH 0.3.0-alpha.1 排练 profile 装入后不再跳过加载。

## 0.3.2-fork.9 · 2026-11-25（kaijia323 fork）

- **修复：MCP 桥的 tool callId 由每桥自增 `dsh-tools-<n>` 改为 `dsh-tools-<randomUUID>`。** DSH PTC 把子调用 id 拼成 `${callId}:ptc:<n>`；桥重建（宿主重启 / 热重载 / `session/resume` / 跨 worker 调度）后自增计数会归零，同一会话日志里出现重复 `subCallId`，下次加载被 `SessionFormatError` 拒载。随机 UUID 保证全会话级唯一，且不含 `:`（不干扰 PTC 分隔符），`src/bridge/mcp-bridge.ts` 同时移除 `#callSeq`。
- 新增回归 `tests/mcp-bridge.test.ts`：两个独立桥实例各派发 3 个子调用（模拟桥重建前后），6 个 callId 互不相交、均可安全拼出唯一的 PTC `subCallId`；同一桥实例连续 5 次调用 callId 互不相同。
- 验证：`npm run check` 全绿（typecheck + 439 passed / 18 skipped 真机套件 + build）；2026-11-26 本机 DSH 0.2.3-alpha.2 真机 GUI 会话 `session-ad54434d`（Gemini 4 Hydrogen / High）：PTC `run_code → read` 子调用成功回传 `package.json` 内容并回答 `0.3.2-fork.9`，同时覆盖 fork.7 权限形状链路；真机 `AGY_REAL_ACP=1` 套件本轮未执行。

## 0.3.2-fork.8 · 2026-11-24（kaijia323 fork）

- **适配 Google 额度池调整：Gemini 4 Argon 并入 `Gemini Models`。** 2026-11-24 实测（隔离账号 acc_1795102134232_2190af30，Google AI Pro，`agy` 1.5.15）：HTTP `retrieveUserQuotaSummary` 与 CLI `agy -p /usage --output-format json` 均只返回两个额度组——`Gemini Models`（`weekly` / `5h`）与 `Claude and GPT models`（`weekly` / `5h`）；HTTP `fetchAvailableModels` 交叉验证 `gemini-4-argon-{low,medium,high}` 的 `quotaInfo`（remainingFraction / resetTime）与其它 Gemini 模型逐字段一致，没有独立 Argon bucket。2026-11-18 历史为三个组（见 claims #19）。
- **默认额度池收敛为 Gemini 与 Claude / GPT 两个**：账号卡片不再出现空的「Gemini 4 Argon」区块或「未知」；药丸与账号卡片里 Argon 默认读取 Gemini 池。若上游仍返回非空独立 Argon 组，则按需保留显示并单独读取，不并入、不污染 Gemini 池；未知型号仍显示「未知」、不借用其它池。设置页模型列表把 Argon 归在 Gemini 组下。
- 同步离线预览夹具（`scripts/preview-kit.mjs` 移除过时的独立 Argon 组，保留 `gemini-4-argon` 模型以展示共用 Gemini 池）与 `README`、`docs/claims.md`、`docs/reference.md`、`docs/configuration.md`、`docs/development.md`。

## 0.3.2-fork.7 · 2026-11-20（kaijia323 fork）

- **修复：换用 1.5.13 `agy acp`（Go）后，任何 MCP 工具调用都会让整轮「运行失败」且用户只看到一句 `AGY_EMPTY_RESPONSE`。** 真机复现（2026-11-20 20:26，会话 `1e99d2c5`，Gemini 4 Neon）：
  1. 1.5.13 的 `session/request_permission` 不再带 `_meta.is_mcp_tool_call` / `_meta.mcp`，改为服务端生成的 `toolCall.name = "mcp_dsh-tools_run_code"`、`title = "Run mcp_dsh-tools_run_code"`（无问号）；旧解析器只认 1.4.0 元数据与旧 `Run <tool>?` 标题，于是把私有桥工具当成原生能力拒绝；
  2. 客户端拒绝授权后服务端立即「工具确认失败」并取消 cascade，回合只剩思考、没有文本 → 插件按设计报 `AGY_EMPTY_RESPONSE`，宿主显示「本轮运行失败」；
  3. 用户看到的现象是「模型没回任何东西」，但根因在权限握手，不在模型。
- 修复 `src/adapter/permission-handoff.ts`：新增对 `mcp_<server>_<tool>` 程序化名称与 `Run ...` 标题的精确匹配（兼容服务端在中间加短哈希的声明形，claims #26）；只认服务端生成字段与当前会话已公布目录，仍不从 `rawInput` 的模型可控字段推路由；指向其它 server 的 `mcp_` 身份一律拒绝。
- 错误信息可诊断：`AGY_EMPTY_RESPONSE` 现在会带「本回合有 N 次未识别的权限/原生请求被拒绝」，并新增 1.5.13 权限形状的真机回归 `tests/real-tool-permission.test.ts`（真机夹具改为与生产一致、不带 `--dangerously-skip-permissions`）。
- 次要：1.5.13 权限提示 `rawInput` 注入的 `toolSummary` 展示字段不再被 schema 预检当成「未声明键」刷警告（它本来就不会进入真正的 `tools/call`）。
- 验证：离线单测覆盖 1.5.13 形状（含短哈希中间段、外部 server 前缀、原生名拒绝、rawInput 信封不参与路由）；真机探针确认授权 → `tool-calls` → 回填 `pong:ping` → `stop`；`npm run check` 全绿。

## 0.3.2-fork.6 · 2026-11-20（kaijia323 fork）

- **修复：access token 每小时过期后额度读取报「access token 已过期且无法取得 OAuth client 元数据（可设 AGY_OAUTH_CLIENT_ID/SECRET）」**。三个叠加原因：
  1. **分块扫描**：1.5.0 Linux `agy_acp_server.par` 已达 **714MB**，超过 V8 单字符串上限（`MAX_STRING_LENGTH` = 536,870,888）；旧实现 `readFile(path, 'latin1')` 抛 `Invalid string length` 后被 `catch` 静默吞掉，client 元数据恒为 undefined。现在按 8MB 块解码、保留 256 字符重叠匹配、按绝对位置去重配对，内存只占一块（真机扫描 714MB 约 0.9–1.1s）；块边界把 id 从数字串中间切断时，剩余尾巴（如 `567890-abc…` 本身也是合法 id 形态）会被判为截断尾巴丢弃，不再产生顶替真 id 的「幻影 id」（fuzz 5000 例与整文本解析 0 差异）；
  2. **安装根不再跟随账号隔离 HOME**：缓存里的官方二进制属于**用户级**目录（`$XDG_CACHE_HOME` / `~/.cache/dsh-antigravity-host`），旧实现用被覆盖的账号 HOME 推 installRoot，扫描必然指向不存在的路径；
  3. **已审计 client 兜底**：环境变量与分发物都拿不到时，回落到 `@cortexkit/antigravity-auth-core` 里已审计的 Antigravity client（设置页 OAuth 登录本就用这一对）；换发被 OAuth 端点拒时给出可行动提示，而不是让用户对着「拿不到元数据」猜。
  4. **提示覆盖与边界**：换发失败按「实际用的 client 是不是已审计那一对」判断（分发物里命中的往往正是这一对），并覆盖 **400/401/403**（Google 对 `invalid_client` / `invalid_grant` 都可能回 400）；`parseOAuthClientFromBinary` 的整文本回退配对语义（最后一条 id 之后没有 secret 时取「首次出现位置最后」的 secret）与分块路径统一，不引入兼容性变化；分块读文件只在 EOF 结束，短读不被误当结尾。
- 额度读取仍只读凭据、不写回登录文件；单测新增跨块边界匹配、幻影 id、隔离 HOME 安装根（注入 `systemHomedir`，旧实现用 `deps.homedir` 推安装根会真实失败）、已审计兜底与 400/401 提示等回归。
- 真机验证：隔离账号 token 过期状态下 `resolveOAuthClient` 返回 `source=binary`，额度快照 `status=ok`（Google AI Pro，3 组额度）。

## 0.3.2-fork.5 · 2026-11-19（kaijia323 fork）

- **修复：切换模型时思考档位（如 `xhigh`）跨模型残留导致 `AGY_EFFORT_UNSUPPORTED`**。
  1. `#reasoningInfo()` 现在按 CLI 目录里该家族真实支持的档位集合过滤（例如 Argon 只有 `low/medium/high`，不再因为 `catalog.json` 曾停在 Hydrogen 的 `xhigh` 就把 `xhigh` 报给 Argon）；
  2. `clampEffort()` 恢复按 `low → medium → high → xhigh → max` 强弱顺序**自动就近收敛**（从 Hydrogen 的 `xhigh` 切到 Argon 时自动收敛到 `high` 并打日志，不再抛 `AGY_EFFORT_UNSUPPORTED` 中断对话）。
- **修复：模型列表只显示当前账号 ACP 会话真正声明支持的模型**。`#foldCatalog()` 与 `mergeModelRows()` 在已观测到 ACP 会话 `configOptions`（或 `catalog.json`）时，只列出当前账号 ACP 实际声明的模型家族，不再把 `cli-models.json` 里当前认证不可用的其它型号（如 `gemini-pro-orchestrator-*`、`claude-*`）混进下拉框；CLI 清单仅用于补齐已支持家族的档位信息或冷启动为空时兜底。
- **修复：选模/档位失败不再误杀健康的 ACP 进程或丢失会话复用**：
  - `#prepareRound()` 在 `session/new` 成功后若选模失败，只关闭刚建的临时会话，不回收整个 `agy_acp_server` 进程；
  - `#resumeSession()` 在 `session/resume` 成功后若选模失败，关闭对端会话并归还磁盘 claim，不伪装成 `AGY_SESSION_UNRECOVERABLE` 触发无意义的重放；
  - `#runNewRound()` 在内存复用会话上切模型失败时归还 claim 并保留原 `reused.route`，用户换回可用模型后下一轮零重放继续。
- **修复：`sessions.lock` 在宿主 `SIGKILL` / 断电崩溃后自动检测死进程 PID 并接管**，避免崩溃残留锁导致跨进程 `session/resume` 永久降级。
- 验证：真机 E2E 验证从 `gemini-4-neon (low)` 就地切到 `gemini-4-argon (xhigh)` 自动收敛为 `high` 并复用同一 ACP 会话完成；离线单测 **418 项全部通过**。

## 0.3.2-fork.4 · 2026-11-19（kaijia323 fork）

- **修复：切换到未观测容量的模型时 DSH 报 `MODEL_SWITCH_COMPACTION_FAILED`**（`no context capacity for antigravity-acp/gemini-4-hydrogen`）。官方 ACP 目录只报告模型 id/名称，真实上下文容量要等会话 `usage_update` 才能观测到；从 DeepSeek（1M）切到从未用过的 `gemini-4-hydrogen` 时 DSH 无法计算压缩目标，直接拒绝切换并保留原模型。现在 `resolveModel()` 对未观测模型给出可配置兜底窗口 `defaultContextWindow`（默认 **1048576**；Claude 家族封顶 **200000**；设 0 恢复旧行为），实测值仍然优先。
- 真机路径：用户先跑 DeepSeek，再切 Gemini 4 Hydrogen → 旧版 100% 失败；新版切换不再因容量缺失被拒。
- 单测：`tests/context-window.test.ts`（默认值、Claude 封顶、0/非法值关闭）。

## 0.3.2-fork.3 · 2026-11-19（kaijia323 fork）

- **新增：有界历史重放兜底（`replayFallback`，默认开启）**。旧行为是会话接不上一律报 `AGY_SESSION_UNRECOVERABLE` 永久失效；现在先照常尝试 `session/resume`，失败（历史被改写、取消/停止后游标失效、映射缺失等）才用 `boundedHistory()` 取**最近若干消息**（默认上限 120000 字符）新建 ACP 会话继续对话，并在日志里写明「按有界历史重放新建会话」。`replayFallback: false` 可恢复旧行为；`replayMaxChars` 调整预算。
- 真机复现（2026-11-19 19:18 会话 `fc799239`）：用户点「停止」中断一轮后，下一轮直接报「没有可用的会话映射」并永久失效。重放兜底后，同类场景会在下一轮自动重建会话继续。
- 真机 E2E（19:22，真实 agy ACP 账号，隔离 HOME）：改写历史触发 resume 失败 → 日志「原 ACP 会话无法接上，按有界历史重放新建会话」→ 该轮 `finish=stop` 正常完成；换 worker / 空闲回收 / 中途改档位三例同时回归通过。
- 说明：取消/停止仍会删除在途游标（本轮历史未落定），这是刻意保留的；区别是下一轮不再永久报错，而是重放恢复。

## 0.3.2-fork.2 · 2026-11-19（kaijia323 fork）

- **修复：换 worker / 映射被删导致的「没有可用的会话映射」永久判死**。连接池把同一对话换到另一个 worker、空闲回收、标题请求占用空闲槽都属正常行为，但 `SessionMapStore.claim()` 在 owner 变化时会**删除磁盘条目**，随后 `session/resume` 拿不到映射 → 报 `AGY_SESSION_UNRECOVERABLE`，且因为不重放历史，该对话永久失效。真机证据：2026-11-19 16:51（`09723820`，空闲 22 分钟）与 17:18/17:22（`eb012b6b`，空闲 32 分钟），`sessions.json` 里两条映射在失败瞬间被删。现在接管只换 owner、**保留条目**，旧 worker 下次处理该会话时只丢内存记录、不改磁盘。
- **修复：失败路径不再删除恢复映射**。`#resumeSession` 校验失败、MCP 桥被其他对话接管、异常终止、链接回收、prompt 构造失败都改为「丢内存 + 保留映射」，下一轮仍可 `session/resume`。仍会删除映射的只剩两处刻意场景：prompt 在途失效（`#advanceSession(settled=false)`，本轮历史尚未落定）与宿主删除 DSH 会话（`releaseConversation`，改为无条件 `purge`，重启后也能删）。会话迁移到其他 worker 时关闭本进程副本（配合已验证的「`session/close` 后可 resume」），避免两个进程同时持有同一 ACP 会话。
- **改进：模型/思考强度变化不再重建会话**。既有 ACP 会话直接 `session/set_config_option` 应用新模型与档位（复用路径新增这一调用）；`session/resume` 不再因路由指纹变化拒绝恢复，恢复后把指纹同步为当前值。system 提示与工具目录在会话创建时固定，沿用原会话——恢复映射优先于「指纹完全一致」。
- **新增单测**：接管不删条目、接管后旧 owner 写入/删除无效、磁盘条目在新 owner 写入前仍在。
- 验证：`npm run check` 通过（typecheck + 412 项单测 + 构建）。
- **真机 E2E（2026-11-19 18:04–18:08，DSH 0.2.2-rc.5 + 真实 agy ACP 1.5.0 账号）**：
  - 跨进程恢复（原有用例）：销毁 adapter 后用新实例 + 同一映射恢复并继续 ✅；
  - 换 worker（新用例，共享 `SessionMapStore`、进程 A 的 ACP 仍存活）：进程 B 接管后 `已恢复 ACP 会话` 并正常继续 ✅；
  - 空闲回收 600ms（新用例）：`关闭 ACP 会话（空闲回收，保留恢复映射）` → 下一轮 `已恢复 ACP 会话` ✅；
  - 中途思考强度 low→high（新用例）：`档位路由 … effort=high` 就地应用、`复用 ACP 会话` 继续 ✅；
  - DSH Web 真机（安装 fork.2 并重启宿主后）：Gemini 4 Neon 会话 2 轮正常，第 2 轮前把推理等级 Extra→High，会话继续并正确回答 ✅。

## 0.3.2-fork.1 · 2026-11-19（kaijia323 fork）

- **修复：DSH 用户插话（`busyEnter: steer`）会杀死会话**。DSH 在回合中途把用户插话作为真实 user 消息追加在工具结果之后；旧实现把它当成「历史被改写」，`#abandonTurn()` 丢会话后因中途没有磁盘映射直接报 `AGY_SESSION_UNRECOVERABLE`（真机 2026-11-19 15:11 复现：会话 `d7bdbc39` 第 18 步作废）。现在 `ContinuationState` 把「user 角色 + id 从未发出」的尾部消息（宿主通知与用户插话）排除在续轮判定之外，并把可投递内容附到最后一条工具结果交给 agent——插话不再丢失，也不会再判死会话。
- **修复：续轮期间的一次性通知被静默吞掉**。子代理完成 / 后台任务完成这类 `tool-jobs`、`subagent-settled` 通知此前在续轮里只被跳过、从未送达模型（`#advanceSession` 又把它们计入已发送），表现为「主代理读不到子代理结果」。现在按 form 跳过可重复的大块上下文（snapshot / catalog / instructions / recall），其余一次性通知与插话统一随工具结果投递（`tailDeliveryNote`）。
- **新增 `sessionTimeoutMs`（默认 120000）**：只作用于 `session/new` 与 `session/resume`。此前二者共用 `requestTimeoutMs=30000`，官方进程冷启动 / 多 worker 并发时子代理会报 `ACP 请求超时（30000ms）: session/new`（真机 2026-11-19 15:07 复现，子代理 `audit-backend`）；现在默认 120 秒，可用普通配置覆盖。
- 真机 E2E（2026-11-19 15:23–15:25，DSH 0.2.2-rc.5 + Gemini 4 Neon）：① 工具执行中插入 steer，回合正常 completed，助手回复 `6 × 7 = 42`；② 默认路由 Gemini 子代理成功启动并返回 `OK`，无 `session/new` 超时。
- 已知残余：会话取消 / worker 回收 / 上游挂起后的「无映射」路径仍按设计报 `AGY_SESSION_UNRECOVERABLE`（本 fork 暂未加入历史重放兜底）。

## 0.3.1 · 2026-11-19

- **删除选择器识别的名字猜测**：`findModelSelector` / `findThoughtLevelSelector` 此前在缺少 `category` 时回退到 `/model/i`、`/thought|effort|reason/i` 的名字匹配。真机确认（`agy acp` 1.5.10）：`session/new` 返回的三个 select（`model` / `thought_level` / `mode`）**全部带 `category`**，不需要猜。现在只认语义标签，缺标签返回 `undefined`，由调用方走「无可选模型 / 无独立档位通道」的显式失败。理由：名字匹配会把别的 select 误认成模型选择器，而错误路由不可逆。
- **档位后缀识别不再写死四个值**：`tierForModelId` 原用 `/-(low|medium|high|xhigh)$/`，官方新增档位时会被当成独立模型显示。改为按 `-` 分段查已知档位名集合，并新增 `registerTierSuffix()`——adapter 每次观测到 `thought_level` 就把 agent 声明的档位名并进集合，于是「有哪些档位」以 agent 为准。
- 新增测试：`model-selector.test.ts`（只认 category、名字误导时以 category 为准、分组展平）、`tier-suffix.test.ts`（新档位无需改代码即可折叠）。

## 0.3.0 · 2026-11-19

- **删除「判定注入块」的逻辑，改用 message id 确认历史身份**。0.2.2–0.2.4 三版都在修同一个枚举不完备的问题（0.2.2 只改比较侧；0.2.3 把 `source.form` 当有限枚举，漏了 `notice`；0.2.4 反转为「默认注入」但仍靠 `kind` 猜测）。根因在指纹只算 `role + content`、不算身份：两条消息文本一样就无法区分「中间插了一条」与「原来那条被改了」，只能靠来源类型去猜。现在指纹改为 `{id, role, content}`，宿主上下文按「`user` 角色 + id 从未发出去过」识别——不需要枚举来源类型，DSH 新增任何来源都自动生效。
- **去重同样改为按 id**：`incrementalMessages()` 不再按 `source.kind` / `source.form` 判断，内容相同但 id 不同的两条消息会被正确视为两条（此前内容去重会把用户重复发送的同一句话吞掉）。
- 依 **DSH 的稳定契约**：`id` 在消息创建时生成一次、写入会话日志、派生历史时原样返回（`dsh-session/src/surface.ts` 的 `case 'user/message': return event.data`），跨进程重启不变。已用真机实验验证：销毁 adapter 后用新实例 + 同一 `sessions.json` 恢复成功（`已恢复 ACP 会话 … 已发送消息=1`）。

## 0.2.4 · 2026-11-19

- **修复：注入块判定改为按来源，不再枚举 `source.form`**。0.2.3 用 `['snapshot','catalog','instructions','recall']` 白名单判断注入块，但 DSH 的 form 取值随版本与插件增长——实测本机历史里还有 `notice`（`tool-jobs` / `model-selection` / `plan-mode` / `ptc-mode` 等，共 143 条）。漏掉的类型会被当成「历史被改写」，整轮报 `AGY_SESSION_UNRECOVERABLE`。真机复现：2026-11-19 12:30 的会话，第 2 轮第 31 步来了一条 `tool-jobs`（后台任务完成通知）后立即失败。现在规则反转为「带 source 且 `kind` 不是 `user`（压缩检查点除外）即为注入」，新出现的来源类型自动落入豁免。
- **去重范围刻意保持不变**：`isInjectedContext()` 放宽只用于续轮与前缀校验；`incrementalMessages()` 的去重仍只针对快照/目录/指令/召回。`notice` 类每条都是一次真实事件通知，去重会让模型漏看「后台任务已完成」，省下的 token 换不来这个风险。带图片的消息同样永不去重（`ptc-mode` 可能是用户上传的图片引用）。

## 0.2.3 · 2026-11-19

- **修复 0.2.2 漏改的另一半：注入块剔除必须两侧对称**。0.2.2 只在 `accepts()` 里剔除注入块，构造函数仍在 `#history` 里保留它们，两个序列长度不等、索引整体错位——首轮请求里只要有一条 `time-context`（DSH standard preset 每步都会注入），之后**每次工具续轮都失败**，整轮报 `AGY_SESSION_UNRECOVERABLE（没有可用的会话映射）`。真机复现：2026-11-19 09:10 的一个新会话，step 1 正常调完 `working_directory`，step 2 立即失败。现在构造与比较共用同一套剔除规则，并补上「构造时历史已有注入块仍能续轮」的回归用例。

## 0.2.2 · 2026-11-18

- **修复：工具循环中途的宿主注入让整轮报 `AGY_SESSION_UNRECOVERABLE`**（真机复现于 2026-11-18 19:20 的会话）。DSH 的 pre-step 会把 `time-context`（默认 600s 墙钟到期）、`runtime-context`、技能目录与工作区指令追加到请求 `messages` 的**最后一条**；续轮判定原先只检查尾部是否连续 tool 结果，末尾一旦是注入块就返回空数组，续轮假失败 → `#abandonTurn()` 丢弃 ACP 会话与磁盘映射 → 下一轮因无映射失败，对话永久失效。现在 `isInjectedContext()` 统一认定注入块：`trailingToolResults()` 先跳过尾部注入块再找工具结果，`ContinuationState.accepts()` 剔除注入块后再比前缀；注入块本身仍正常发给 agent，真实用户消息与模型输出不获得豁免。

## 0.2.1 · 2026-11-18

- **删除全部历史重放路径**：会话接不上一律报 `AGY_SESSION_UNRECOVERABLE`（取消后也一样）——包括删除「用户取消后编辑提示词」的一次性重放例外与 `#cancelledKeys`。取消只保留 ACP 会话、下一轮按增量续上；接不上就请新开会话。原因：重放会把整段 DSH 历史（实测 287 个信封、单条工具结果 2MB）灌给上游，agy 按体积截断成 `<truncated N bytes>`，模型据此推断「会话中断/换了模型」，前几步都在重新对齐。ACP 的 `session/resume` 保持原样（不重放）。
- **删除 `reuseSessions` 配置**：不再有「每轮新会话 + 全量重放」的开关。旧配置里若仍写着该键会被忽略（不再产生重放）。
- **首次聊天不再写「历史重放」说明**：`<dsh-conversation-history>` 只在历史里真有 assistant / tool 轨迹时出现（压缩这类一次性请求），普通首轮只有用户消息与注入块，不再把当前请求误标成「重放」。
- **工具签名块补上 agent 侧的命名约定**：说明工具在 agent 声明里带 `mcp_dsh-tools_<会话后缀>_` 前缀，且声明里可能附加 `toolSummary` 这类 agent 元数据（不会转交 DSH）。此前签名块只写短名与参数，模型会误判「签名里的 bash/edit 没有声明给我」。
- **修复取消标记未清除**：`cancelled` 只豁免一轮输出指纹校验，回合完整交付后清除；此前取消过一次的会话会永久跳过 `outputMatches` 校验。

## 0.2.0 · 2026-11-18

- **进程与会话生命周期改用宿主原生能力**：删除插件自己的进程治理（owner 文件、`isProcessAlive` pid 探测、`cleanupStaleRuntimeDirectories`、`cleanupStalePyiTempDirs`）——启动/终止/退出确认全部交给 `ctx.subprocess` 的 `terminate()` / `waitForExit()`；运行目录只剩「给 PyInstaller 一个可写 TEMP」这一个职责。同时订阅宿主的 `session/disposed` 事件，在 DSH 删除会话时释放对应 ACP 会话与 `sessions.json` 映射，不再由插件猜清理时机。

- **并发模型改为「一对话一进程」，删除容量与队列**：真机探针证明官方 agent 单进程能并发多个会话（5 路并发，含每路 3–4k 输出的长回答），但插件仍按对话分配独立链接——每条链接各自持有 MCP 桥、工具授权代次与 prompt 生命周期，合并成一个进程会让一次卡死带走所有对话。因此删除 `maxConcurrentSessions` / `queueTimeoutMs` 与整个等待队列：不再有「第 3 个对话排队 120 秒后失败」，进程数改为跟随活跃对话数。
- **空闲回收恢复为默认 15 分钟**：早先关闭它是因为回收后要重放整段历史；现在 `session/resume` 已在真机验证（含 `session/close` 之后仍可恢复），回收后不再重放，代价只是一次 resume。会话数量因此不设上限：196 个会话都能接着聊，常驻进程只剩活跃对话。

- **实测：同一账号 5 路并行不触发 429**。用独立 ACP 客户端对真 `agy acp` 1.5.10 跑了两种形态：
  单进程内 5 个会话并发 → 5/5 `end_turn`（5.9–8.9 秒）；5 个进程各 1 会话并发 → 5/5
  `end_turn`（9.1–12.0 秒）。两次都没有 429。结合 11:24–11:28 两路并发零 429 的结果，
  “并行会话数”不是 2026-11-18 00:59 那次 `RESOURCE_EXHAUSTED` 的充分条件；该次成因仍未查明，
  不能拿“降低并发”当结论。实验脚本是临时探针（`/tmp`），未入库。
- **再加一轮长回答并发**：同一进程内 5 个会话同时生成 1200–1800 字长文（实测每路输出 3.0k–3.9k
  tokens、总 11.7k–12.7k），5/5 `end_turn`，耗时 63–72 秒，647 条 `session/update`，仍然零 429。

- **额度失败不再展示上一次的旧值**：服务端不再把上一次成功快照标成 `stale` 继续
  返回，失败就是 `status: "error"`；浏览器端也删掉了同样的合并逻辑。额度要么是
  本次取到的，要么明确报错，不展示可能已经过期的数字。
- **文档同步已删配置**：`autoDownload`、`keepProcessAfterCancel`、`session/load`
  退路这些已经不存在的字段与路径从 `configuration.md` / `reference.md` 移除；
  `resumeSessions` 默认值改为 `true` 并说明它是唯一延续路径。

- **空闲回收默认关闭**（`idleRecycleMs` 默认 `300000` → `0`）：池的上限就是 `maxConcurrentSessions`，常驻内存本来有界（单 worker 实测 250–370 MB，容量 2 合计约 600–800 MB），而回收换来的那点内存要付出三层代价——下一轮冷启动、整段历史全量重放（实测一次 1007 条），以及最坏的情况：模型被重放的历史带回旧任务，把用户的新消息当背景。2026-11-18 12:01 的实例：turn 3 结束 11:55:18，空闲 5 分钟在 12:00:18 回收；用户 12:01 发来订阅链接，会话重建后重放 1007 条，模型在 turn 4 的第一步继续去读自己上一轮的中间产物，CoT 全程没提那条链接。需要内存优先的场景仍可显式设成 300000 之类的值。取消不再回收进程（见下一条）。

- **中断不再销毁会话（真机验证）**：用独立 ACP 客户端对官方 `agy acp` 1.5.10 实测——
  `session/cancel` 后 prompt 返回 `stopReason: "cancelled"`；`session/list` 仍列出该会话；
  `session/resume` 成功；取消确认后**在同一会话立刻再发 prompt 也能正常 `end_turn`**（实测 8.2s）。
  但**不等 `cancelled` 应答就发**会被 agent 明确拒绝：`the running prompt is being cancelled;
  wait for it to finish, then send this prompt again`。所以取消宽限必须等确认，不能提前发；
  取消后编辑提示词仍然只能重建（ACP 没有历史回滚），这是编辑的语义而非回退。

## 0.1.53 · 2026-11-18

- **辅助请求不再扩容新连接**：标题（`session-title`）与压缩（`compaction`）这类一次性请求只复用已经打开的 worker，不再为了它们 `addSlot()`。之前一条新会话的第一条消息会同时触发主回合与自动标题，标题请求比主回合晚零点几秒到达时占掉第二个槽位——一个纯装饰的请求换来一个 300 MB 级的额外进程、一次额外请求和一份额外的账号并发预算，没有必要。**这不是「并发必然 429」的修复**：2026-11-18 00:59 那条链路里主回合 XHigh 连吃 8 次 429、2 分 40 秒失败而标题 Low 正常返回（当时周额度 89%、5 小时窗口 96%），但同一天 11:24–11:28 两个 worker 同账号并发流式生成、零 429，且失败那条在另一条流结束后仍被拒约 2 分半，说明并发不是充分条件，该 429 的触发条件至今未查明。现在辅助请求排队等空闲连接，`dispatch()` 里仍排在所有前台请求之后；等不到就按 `queueTimeoutMs` 超时（标题保留兜底名，不失败整条会话）。前台请求的扩容、会话粘性与工具续轮不变。新增 3 项回归测试（不扩容、复用空闲连接、排队超时丢弃）。

## 0.1.52 · 2026-11-17

- **用上 agent 声明的更多 ACP 能力**：`systemPrompt.append` 时 system prompt 走 `session/new` 的 `_meta`（真机实测 1.5.10 生效，prompt 里不再重复包 `<dsh-system>`）；跨进程恢复优先 `session/resume`（不重放历史），没有该能力才退回 `session/load`；新增配置 `agentMode`，只在会话的 `availableModes` 里声明过时才 `session/set_mode`（可设 `plan`）。
- **修复上下文占用被算成窗口数倍**：ACP `PromptResponse.usage` 的字段是**整段会话累计值**（`inputTokens` = Total input tokens across all turns、`cachedReadTokens` = Total cache read tokens），插件之前把它当本轮 prompt 用量交给宿主，而宿主上下文压力 = `input + cacheRead + cacheWrite`，于是短会话也会显示 60%+，长会话直接冲到数倍窗口被截到 100%（实测同一会话出现 360% / 411%）。现在占用只认 `usage_update.used`（当前上下文 token），并按 `usage_update.size` 夹住上限；没有 `usage_update` 时不上报（宁可没有也不报累计值）。
- 影响：宿主里的「每轮 token 用量」不再有数值——ACP 本来就不提供单轮用量，之前的数字是累计值，属于错误数据。

## 0.1.51 · 2026-11-17

- **修复 Hydrogen 的 xhigh 消失**：`thought_level` 的选项跟随 agent **当前模型**——会话停在 Argon/Claude 时只有 low/medium/high，0.1.50 只按它声明档位，于是 Hydrogen 少了 Extra/`xhigh`。现在把 agent 当前选项与官方 CLI 目录里该家族真实存在的档位取并集（`gemini-4-hydrogen-xhigh`），并按 low → medium → high → xhigh 排序；没有 xhigh 变体的家族不受影响。
- **额度详情搬到设置页**：账号卡片里的额度块改成直接铺开胶囊面板的内容——每个额度组一节，窗口名 + 百分比 + 余量条 + 重置倒计时，末尾是 AI Credits；不再有「详情」折叠，也不需要点开弹层。
- **对话页胶囊改为纯展示**：只显示当前所选模型**所属家族**的额度（族名 + 最低窗口百分比 + 迷你条），不再可点击、没有弹层；Argon 有独立额度组时只读自己的组，不再借用 Gemini 组。缓存的旧值变淡显示。

## 0.1.50 · 2026-11-17

- **恢复思考强度菜单**：撤销 0.1.48 的「不声明 reasoning」——适配器重新按 agent 声明的 `thought_level` 生成 `reasoning.efforts`，`/model` 菜单与模型按钮上重新可以选 Low / Medium / High / Extra，选择写入 `session/set_config_option(thought_level)`；没有独立档位通道的旧 agent 仍退回档位后缀路由。

## 0.1.49 · 2026-11-17

- **修复设置页模型列表按思考档位分行**：设置页的模型列表会额外合并官方 CLI 的原始清单，而那份清单是档位化的（`claude-opus-5-5-high`、“Claude Opus 5.5 (High)”），于是同一个模型按档位显示成多个标签。现在 CLI 行先折叠成家族再合并（ACP 观测到的条目优先），模型页只剩模型；`gpt-oss-120b` 仍按既有约定排除。新增 `mergeModelRows` 与 3 项回归测试。

## 0.1.48 · 2026-11-17

- **模型选择页里不再出现思考强度**：适配器不再向宿主声明 `reasoning` 元数据，`/model` 菜单与模型按钮上都不再有档位一栏，选模型就是选模型；官方 agent 按自己的 `thought_level` 默认档位跑。档位观测与写入路径保留给 API 直调（显式传 `reasoningEffort` 时写入 `thought_level`，仍做就近收敛）。
- **升级须知**：如果某个会话在 0.1.47 里选过思考强度，其已保存的选择里带着旧档位；模型现在不再声明档位后，直接发送会报 `does not support reasoning effort`。在模型选择器里重新点一次该模型即可清掉（同时更新默认选择）。

## 0.1.47 · 2026-11-17

- **思考强度回归模型元数据**：官方 ACP 1.5 起把档位声明成独立的 `thought_level` 配置项（选项随模型变化，Hydrogen 多一档 `xhigh`）。现在 `reasoning.efforts` 直接取 agent 声明的档位与标签，选模只发家族 id，档位另写一次 `session/set_config_option`；请求值不在当前选项里时按 low → medium → high → xhigh 就近收敛。没有 `thought_level` 的旧 agent 才退回「档位后缀」路由。
- **`modelOverrides.effort` 移除**：设置里不再有按模型的默认档位，旧配置文件里残留的 `effort` 键会被忽略；显示名与官方 ID 映射保留。
- **档位随目录落盘**：`catalog.json` 升级到格式 v2，连同 `thoughtLevel`（configId / 选项 / 当前值）一起持久化并在 worker 间共享，重启后首次会话之前菜单就是 agent 上次声明的那一档。

## 0.1.46 · 2026-11-17

- **模型按家族分组**：模型标签按 Gemini / Claude / GPT / Argon / 其它分组展示，仍只做显示 / 隐藏切换。

## 0.1.45 · 2026-11-17

- **模型列表改为 dsh-agy-link 式标签**：模型以可点击标签展示，点击切换显示 / 隐藏；移除搜索、筛选、批量启停、逐模型思考档位 / 显示名 / 官方 ID 编辑器。`modelOverrides` 里已有的档位与映射仍按配置生效，且不会再被 UI 规范化丢掉 `xhigh`。
- **模型目录独立于 ACP**：设置页打开时合并官方 CLI `agy models` 与 ACP 目录，首个聊天前也能看到模型，不再出现模型页空白。

## 0.1.44 · 2026-11-17

- **设置页只保留账号与模型**：账号页移除「额度取数方式」「会话」「连接诊断」三块；账号卡片、自动额度与模型列表是仅剩的界面。`cliQuotaEnabled`、会话恢复/复用、进程回收与诊断只在配置文件或 Host 日志中。

## 0.1.43 · 2026-11-17

- **移除手动连接与预热**：账号卡片不再提供「连接 / 登录 ACP」「立即预热」「取消连接」；ACP 连接改为首次聊天时按需建立，配置项 `autoWarmup` 一并移除，插件加载时不再启动或预读官方进程。
- **额度完全自动**：账号卡片挂载即读取额度，对话药丸详情也移除「刷新额度」按钮；没有额度数据会显示具体错误，而不是要求用户再点一次。

## 0.1.42 · 2026-11-17

- **账号额度自动读取**：账号卡片挂载时自动读取该账号额度，移除「拉取额度」按钮；读取走 Host 按账号缓存，失败保留上次成功快照并标明原因。与药丸共享读取器，不广播其它账号结果。

## 0.1.41 · 2026-11-17

- **系统代理自动检测**：`proxyUrl` 未配置时依次继承 Host 环境变量、Windows 注册表、macOS `scutil`、Linux GNOME 的代理设置；结果缓存 5 分钟。设置页不再显示「出网代理」和「官方 CLI 路径」——前者有配置/环境/系统检测兜底，后者由 `agyCliCandidates` 自动定位。
- **代理模式残留清理**：删除 `acpEnabled` / `generationMode` / `acpOnly` / `modeTag`、无引用的导出与客户端代理账户 codec；高级页并入账号页，分页减为「账号 / 模型」。

## 0.1.40 · 2026-11-17

- **额度失败原因直接可见**：账号卡片的紧凑额度摘要不再只显示「额度读取失败」，而是显示服务返回的具体原因；`agy /usage` / `/credits` 打印 `Authentication required` 时折成「登录失效，或当前网络/代理无法访问 Google」的可行动提示，而不是等满 45 秒后只给一个退出码。

## 0.1.39 · 2026-11-17

- **多账号与面板直接登录**：账号列表持久化在 `~/.antigravity-acp-accounts`（`AGY_ACP_ACCOUNTS_DIR` 可覆盖）。系统账号使用真实 HOME、只读导入本机官方 CLI 登录态且不可删除；`添加账号` / `重新登录` 在设置页直接跑 Google OAuth（PKCE + `127.0.0.1:51121` 回调 + state 校验），把 token 写进该账号隔离 HOME，并按官方 CLI 格式同时生成 ACP server 的 `acp_token.json` / `settings.json`，不要求先安装官方二进制。点「使用此账号」切换当前账号：ACP 启动、只读 CLI 与 HTTP 额度都按账号解析 HOME，下一次 worker 启动时按账号 id / 登录代际回收旧链路，正在跑的回合不受影响。额度缓存按账号隔离，面板可逐账号拉取，药丸跟随当前账号；删除只清理插件创建的隔离目录，当前账号删除后回落到系统账号。Linux 阻断系统 D-Bus、Windows 改 `USERPROFILE` / `HOMEDRIVE`+`HOMEPATH`；macOS 可能仍受系统钥匙串影响，已在配置文档标注。

- **设置页把「连接」与「额度」合并为「账号」页**：参考 dsh-agy-link 的账户卡片，登录 / 预热 / 取消操作与套餐额度、窗口重置时间、AI Credits、`cliQuotaEnabled` 取数开关现在同页展示；额度仍需手动点「拉取额度」，打开页面不会自动查询。分页变为「账号 / 模型 / 高级」，默认停在账号页，Provider 注册状态只在失败时以红色提示；连接状态文案与账号卡片的「使用中 / 未登录」徽标重复，已不再单独显示，连接 / 预热 / 取消直接放在当前账号卡片上。账号卡片的额度改为紧凑摘要：每组一行（组名 + 窗口迷你条 + 百分比），完整窗口 / 重置时间 / AI Credits 收进「详情」折叠，和对话药丸的迷你条口径一致。设置卡片不再渲染灰色说明 / 提示小字（分节描述、字段 hint、账号脚注、额度时间脚注与普通配置字段清单均已移除），额度重置时间与模型元数据处理为正常文本。顺带删除客户端残留的代理额度失效路径（`observeProxyAccount` / `observeMode` 与未定义的 `PROXY_PROVIDER`），并同步离线预览夹具、README 与配置 / 参考文档。

- **移除代理模式**：删除 `src/proxy/` 整条链路（自有 OAuth 登录态、agy 线身份直连 Cloud Code Assist、代理模型适配器、提示词打散、额度取数），以及设置项 `proxyMode` / `cloakSensitiveWords`、代理账户面板、`antigravity-proxy-router` 组件与 `./proxy` 导出。插件现在只有一条路径：官方 ACP。移除原因：真机验证确认 `agy` 的工具是进程内实现、不委托 ACP 客户端能力，而代理模式需要伪装官方客户端线身份，属于违反上游使用条款的做法。

- **`mcpCapabilities` 缺省不再判为「不支持」**：ACP v1 没有要求 agent 声明该字段，而官方 `agy acp`（Antigravity CLI 1.5.x）正是这种情况——`initialize` 不带 `mcpCapabilities`，却会在 `session/new` 里正常接受 `http` `mcpServers`（实测拿到注册后立刻对桥做 `server/discover` → `initialize` → `tools/list`）。原实现按 `!== true` 判死，凡是带工具的新会话都直接抛 `UNSUPPORTED_CAPABILITY`「ACP 服务端未声明 HTTP MCP 支持，无法安全接入 DSH 工具」，把官方 CLI 这条接入路径整条堵死。现在只在服务端**明确声明** `http` / `sse` 为 `false` 时拒绝；图像等其它能力声明的口径不变。
- **OAuth client 元数据优先取已审计的 Antigravity 一份**：官方分发物里同时打包多组 client（实测 agy 1.5.9 Linux 有三组），原实现按位置配对；在真实二进制上选中的那一对换发会被 OAuth 端点回 `invalid_client` / `unauthorized_client`，表现为「换发 access token 失败（HTTP 401）」，随后退回浏览器登录并卡在 `error`（设置页「连接需要检查」）。现在只要分发物里同时存在已审计的 `ANTIGRAVITY_CLIENT_ID` 与 `ANTIGRAVITY_CLIENT_SECRET` 就优先这一对；不在时保留原位置配对，`AGY_OAUTH_CLIENT_ID` / `AGY_OAUTH_CLIENT_SECRET` 的优先级不变。

- **额度请求带上 agy 线身份**：`loadCodeAssist` / `retrieveUserQuotaSummary` 原先只发 `metadata.ideType`，上游回 HTTP 200 但不含 `cloudaicompanionProject`，只在 `ineligibleTiers` 里给 `UNSUPPORTED_CLIENT`，插件因此报 `bad-response: loadCodeAssist 未返回 cloudaicompanionProject`，额度药丸永远为空。现在与代理模式复用同一组 `buildAntigravityHarnessBootstrapHeaders()` 线头（`User-Agent` + `Accept-Encoding`，`Authorization` 仍以显式 Bearer 为准），同一账户可正常读到分组、窗口与剩余百分比。

## 0.1.38 · 2026-11-12

- **无档位模型不再产出非法元数据**：目录里没有思考强度变体的家族 id 之前返回 `reasoning: { efforts: [] }`，宿主把空数组判为 `INVALID_MODEL_REASONING` 并让该模型完全不可用；现在改为省略 `reasoning`（不支持档位就是不声明菜单）。
- **切回 ACP 一定恢复路由**：模式总线的「上次模式」改为按当前配置初始化。此前「加载时已是代理模式、且代理行缺席」时，第一次关闭 `proxyMode` 会被判成没有变化而吞掉广播，ACP 路由永久停在注销状态。
- **设置卡片只编辑即时字段**：宿主只把 volatile 字段投影进设置文档，也会拒绝 `mutate` 非 volatile 路径；卡片原先把并发、二进制与各段超时渲染成输入框，结果是「显示的不是真值、一改就整批保存失败」。这些普通配置现在只在卡片里列出字段名，并指引到普通配置编辑器（保存后由宿主重载生效）。
- **会话选模短路按会话判定**：`session/set_config_option` 的短路不再用连接级选择器的 `currentValue`（它可能来自别的会话或上一次 `session/new`），新会话省略 `configOptions` 时不会再静默跑在 agent 默认模型上。
- **一次性请求不再占死 worker**：标题生成与压缩这类请求的调用方不会回喂工具结果；这类回合收到工具调用时立即以错误结算（而不是 park 等待一次永远不来的回喂），避免 worker 永久 busy、池位不释放。
- **账户串行与失败语义**：并发取凭据时共享换发不再绑定先到者的 `AbortSignal`（一个请求被取消不再把其他等待者判成未登录）；换发失败会在状态里留下可读原因，不再出现「界面已登录、请求说未登录」而没有任何解释。
- **工具结果不再被改写**：历史里出现没有匹配调用的工具结果时明确报错（`INVALID_ARGS`），不再把它当普通用户文本发给上游。
- **错误原因与日志**：上游错误事件（429 / SAFETY / 上下文超限）不再被半截工具调用参数的 `PROTOCOL_DRIFT` 顶掉；代理模式构包失败的异常分类不再一律报成图片准入问题；代理行日志回调补上脱敏。
- **资源回收与缓存自愈**：prompt 构造阶段失败时当场关闭刚建立的 ACP 会话并归还磁盘 claim；同版本二进制缓存损坏时可自愈（清掉损坏目录后重试一次）；流式下载中断上报真实原因（不再用 `arrayBuffer()` 二次失败掩盖）；凭据原子写的临时名改用 UUID + `'wx'`。
- **ACP 单帧上限**：stdout 的行缓冲此前没有上限，对端吐出一条永不换行的超长行（畸形输出或二进制垃圾）会让内存一路增长；现在按 **64 MiB** 判定协议违规并关闭链路（口径对齐社区 magpie / agy bridge 实现），失败原因保留 `AGY_PROTOCOL_VIOLATION` 而不是笼统的「链接关闭」。
- **工具 schema 的两处上游拒绝形态**：① DSH 的工具参数会带同一 schema 内部的本地引用，原实现把 `$ref` 当未知键丢掉，参数结构退化成空对象；现在按 JSON Pointer（`#/properties/…`）、`$defs` / `definitions` 名字展开，引用节点的 `description` 覆盖被引用节点，解析不到时退化为无字段 object，循环引用由深度上限截断。② 对象节点带**兄弟 union**（`{type:object, properties:{…}, oneOf:[{required:[…]}]}`，只表达字段互斥）时，原实现按类型联合会折叠掉整个对象、丢掉 `properties`，上游随即要求 `input_schema.type: object` 而 400；现在保留对象结构并丢弃该 union。两处口径都来自 magpie 直连实现对同一形态的处理（其 issue #4046/#4561）。
- **上游指纹诊断（只读）**：magpie 生态的实测结论是 Antigravity 会把「请求文本里出现已知客户端指纹」（`x-anthropic-billing-header` 计费行、Claude Code / Agent SDK 身份句、`system-directive`、`RFC 2119` 等）的请求统一伪装成 `429 Resource has been exhausted`，换账号与等额度都无效；而 magpie 本体对 Code Assist 反而**保留**计费行（去掉它是为了别的厂商的前缀缓存命中率），两派做法互斥。本包不选边：代理模式只扫描本轮 system 并在命中时记一条诊断（仅规则 id 与次数），**不改写**任何请求内容；命中指纹时若上游回 429，错误文案会直接说明「可能是被拒绝的提示词指纹而不是额度耗尽」（magpie 对同一现象的态度也是如实告知，而不是让用户追着额度跑）。
- **身份指纹打散（可选，默认关闭）**：新增即时开关 `cloakSensitiveWords`。照 magpie 的实测口径（其 `googleTurnsAway` 词表与 `antigravityCloak` 算法，输出逐字符对齐）：命中区间内的 ASCII 词段在首两个字符后各插一个零宽空格，只作用于 system 指令、不改用户消息，去掉零宽即还原原文。属于绕过上游识别，默认关闭。
- **账号被停用不再当作「未授权」**：403 且上游写明 `violation of Terms of Service` / `disabled in this account` 时不再换发登录态重试，直接报 `AGY_ACCOUNT_SUSPENDED` 并说明需要申诉。
- **三路静态审查后的修复**：① 指纹打散改用只降 ASCII 的小写（`toLowerCase` 对 `İ` 这类字符会变长，用降级串的下标切原串会错位，最坏情况是「日志说已打散、文本原样上行」）；② 打散与诊断覆盖整条 system 指令（`options.system` 与 `role: system/developer` 的消息——Codex 的身份句正是以后者进来的），且诊断读的是实际发出的文本、不再与打散状态自相矛盾；③ 429 只有在读到的上游原话确实是 `Resource has been exhausted` 时才做指纹归因，其余如实报限流并带上脱敏后的上游原话；④ 账号停用识别覆盖流内 error 事件与刷新后的第二次 403（payload 保留有界的上游 message）；⑤ 同版本二进制缓存自愈只在 `EEXIST`/`ENOTEMPTY` 时清目录重试，其余错误带原因抛出；⑥ 代理账户副本的原子写与凭据/缓存/会话映射统一用 UUID 临时名，共享换发的 `finally` 先挂 `catch`（不留无 handler 的 rejection），设置卡片的代理专属开关在 ACP 模式隐藏。
- **DSH 兼容性核对**：对本机实机 **dsh 0.2.2-rc.1 / cordis 4.1.0** 逐个核对运行时导出——`LlmAdapter` 方法集、`registerAdapter().replace([])`、`LlmError`、品牌类型构造函数、`settings.describe/mutate`（含非 volatile 拒绝文案）、`attachments` 服务名与 `readImage` / `requestImageDimensions`、Typert 远程注册形状、客户端 `__ModuleLoader__.load` / `$mount` / `settings.section` 槽位——全部存在且签名一致；`cordis` peer 由 `~4.0.4 || 4.0.5-alpha.x` 放宽为 `>=4.0.4 <5` 以覆盖实机的 4.1.0，并删掉客户端 `inject` 里实机不存在的 `@deepseek-ai/dsh-client-ui-slots`。README 兼容性矩阵新增「实机运行时核对」一行。
- **验证**：类型检查、47 个文件 / 843 项测试、构建通过。未在运行中的 Desktop 上实机验收，也未用真实 Google 账户复检。

## 0.1.37 · 2026-11-04

- **AI Credits 未开启时整块隐藏**：药丸展开详情与设置页额度面板中，「用 agy CLI 查询额度」未开启（新错误码 `cli-disabled`）时不再渲染 AI Credits 区块，也不显示占位说明文字；开关已开但 CLI 缺失、CLI 不支持或上游无数据仍显示错误信息，便于排查。删除代理模式详情与设置页共用区块底部「套餐额度属于代理账户……」的整段说明。
- **保存栏样式与面板统一**：设置页 sticky 保存操作不再以整块 `--dsh-surface` 底色呈现，改为与其它面板一致的圆角细边框浅底面板，sticky 层仅保留遮滚动内容的表面底色。
- **验证**：类型检查、44 个文件 / 804+ 项测试、构建与离线预览截图生成通过；README 与参考文档版本行同步 0.1.37。保存栏视觉经脏状态离线渲染核验结构，未在运行中的 Desktop 上实机验收。

## 0.1.36 · 2026-11-04

- **额度查询默认不再调用 agy**：新增即时开关 `cliQuotaEnabled`（默认关闭）。关闭时 ACP 套餐额度走内置 Cloud Code Assist 直连、代理模式走代理账户，两种模式都不 spawn `agy`，AI Credits 不查询。打开并保存后，ACP 模式才运行 `agy -p /usage` 与 `agy -p /credits`；代理模式套餐额度仍用代理账户，只有 AI Credits 调用 `agy -p /credits`。开关翻转后旧额度快照立即失效。
- **设置页精简重排**：分为「连接 / 模型 / 额度 / 高级」，默认只显示当前模式所需的账户与连接操作；删除重复标题，无修改时不显示保存横幅，编辑后仅出现细常驻操作行。模型改为紧凑列表，支持搜索、启停筛选与筛选结果批量启用 / 隐藏；完整 ID、输入能力、显示名和官方映射在单条详情中编辑。高级设置按网络、启动、连接池、超时、会话进程独立展开；所有非活动页仍保留挂载与草稿。
- **模型与账户隔离修复**：ACP 复用会话会识别官方映射 / 默认档位变化并重建；代理目录按账户代际清空，失效后直接重登发布新代际；已有代理账户刷新失败不再静默导入 CLI 的另一账户。
- **额度归因修复**：请求携带期望模式和公开模型，模式不一致时明确拒绝，跨家族映射按实际官方模型选择额度组，迟到模型响应不覆盖新型号。
- **验证**：类型检查、44 个文件 / 804 项测试、构建与离线预览生成通过。未在运行中的 Desktop 上实机验收，也未用真实 Google 账户验证额度来源。

## 0.1.35 · 2026-11-03

本节与下方 0.1.32–0.1.34 三节的源码改动合并为一次 npm 发布：npm 上从 0.1.31 直接到 0.1.35，0.1.32 / 0.1.33 / 0.1.34 不作为独立版本存在。三节保留为源码演进记录。

- **代理模式彻底停用 ACP**：保存 `proxyMode` 即注销 ACP，不再等待代理路由就绪，也不在代理组件缺席、卸载或注册失败时回退。Host 控制层拒绝 ACP 登录与预热，设置页隐藏 ACP 专属控制项；关闭自动预热时也不再预读官方二进制。
- **完整设置与详情布局**：设置页补齐 ACP 二进制、自动下载、版本、额外参数、并发、排队和各类超时控制，额外参数按行编辑；移除代理排除列表控制项。对话药丸保留原尺寸并只显示额度入口，移除并排预热按钮与 ACP 状态轮询；展开详情按组分隔、额度窗口并排，使用细进度条与紧凑 Credits / 刷新区域。
- **验证**：类型检查、44 个文件 / 792 项测试、构建与离线预览生成通过；未安装到运行中的 Desktop，未重新验收真实账户与 GUI。

## 0.1.34 · 2026-11-03

- **无 CLI 的 OAuth 闭环**：CLI 登录文件不存在时直接返回 Google 授权入口。使用实际 OAuth 状态机、真实本地 HTTP 回调、模拟 Google 换码和项目响应，验证 PKCE、真实临时存储、模型目录及服务重建。代理登录、目录、套餐额度与聊天不要求安装 agy CLI；AI Credits 仍来自可选 CLI 账户。
- **登录与取消修复**：显示检查登录态、等待浏览器和完成登录阶段；后台取凭据不覆盖在途授权。取消覆盖授权前换发/项目检测和回调后换码/提交，监听关闭不阻塞重试；拒绝、缺码、过期、端口占用、项目和保存失败分别反馈原因。
- **常驻保存栏**：保存、未保存计数、撤销、刷新、冲突与结果集中到顶部，滚动时保持可见。网络草稿需先保存再连接，取消和退出仍可用；窄屏标题可换行，提示文字适配深浅主题。
- **设置页拉取额度**：新增「套餐额度 → 拉取额度」，打开页面不自动查询。与药丸共享读取器，按实际模式和账户隔离结果，旧请求不广播到新账户；代理药丸在设置页关闭时也跟随账户变化。
- **紧凑药丸**：外观交互参考 dsh-subusage 0.23.0（MIT），取数由本插件负责。正常显示迷你余量条，异常增加简短状态，详情增加关闭按钮；修复共享广播导致刷新按钮持续忙碌。
- **验证**：类型检查、44 个文件 / 793 项测试、构建及 36 组离线 Chrome 布局检查通过。真实 Google 授权、上游生成与安装后 Desktop GUI 尚未验收。

## 0.1.33 · 2026-11-02

- **修复代理模式漏走环境代理**：原生 TLS 之前只读取插件 `proxyUrl`，留空就直连，未继承宿主代理环境。现在 OAuth、项目检测、模型目录、额度与生成统一使用 HTTPS 出网解析：显式配置优先，留空继承 HTTPS / ALL / HTTP 代理；小写变量优先。ACP 既有出网接线保持原状。
- **排除列表生效**：原生 TLS 现在检查 `proxyBypass` / `NO_PROXY`，仅命中目标时绕过出网代理。代理配置或连接失败继续报错。
- **验证**：类型检查、43 个文件 / 772 项测试、构建通过；新增环境代理优先级、OAuth 接线、真实本地 CONNECT 首包及排除列表覆盖。本机无凭据对比：直连约 3.5 秒超时，经本地代理约 170 毫秒收到上游预期的 401；该探针不验证账户授权或模型生成。

## 0.1.32 · 2026-11-02

新增**代理模式**（默认关闭）：bundle 增加第二组件 `antigravity-proxy-router`，开启 `proxyMode` 后模型生成不再经过官方 ACP 进程，而是由插件自持登录态、以 agy CLI 线身份直连 Cloud Code Assist；官方 ACP 路由同时注销，两种模式互斥。

- **模式开关**：`proxyMode`（volatile，默认 `false`）位于设置卡片「运行模式」。保存后仅在代理行取得路由时撤下 ACP；组件缺席、卸载或注册失败时保留 ACP，并解释原因。目录、额度与运行状态统一按实际模式取数，未保存的草稿不冒充已生效模式；代理模式隐藏 ACP 连接与进程操作。
- **OAuth**：代理账户独立于 ACP 登录。连接时先只读导入官方 CLI 登录态（`~/.gemini/antigravity-cli/antigravity-oauth-token`，官方文件保持只读）；无可用登录态时启动 PKCE + loopback 回调（`localhost:51121/oauth-callback`，只绑 127.0.0.1，5 分钟 TTL，state 不匹配不消耗在途 flow）。副本落盘 `proxy-account.json`（原子写、尽力 0600），access 过期用 refresh 换发后只写副本。设置页新增「代理账户」面板（连接 / 取消 / 退出、一次性授权 URL）。
- **线伪装**：复用 `@cortexkit/antigravity-auth-core@3.0.14`（与 dsh-tool-antigravity 0.5.2 同版本）的 agy 头序列、chunked 分帧、OAuth 常量、Gemini/Claude 请求变换与模型注册表；本包新增有界 HTTP/1.1 传输（字面请求字节、chunked/gzip 解码、头/体/帧上限、HTTP CONNECT 代理）。端点白名单仅 Cloud Code Assist 五方法与 Google token 端点；SOCKS 代理在代理模式明确报错。与参考实现的差异：不携带 DSH 归属第二头、单账户不轮转 429。
- **额度监控复用**：额度药丸在代理模式改走代理账户的 `loadCodeAssist` + `retrieveUserQuotaSummary`（同一 agy 线传输，401/403 按 `failure.status` 换发一次重试）；AI Credits 仍走官方 CLI 只读命令。模式切换失效旧模式额度缓存。药丸在代理模式显示「代理」标记并隐藏 ACP 预热按钮。
- **模型目录**：代理路由目录 = core 审计快照 ∩ `fetchAvailableModels` 实况（30s TTL）；刷新失败仅复用同账户已观测目录，无记录则报告错误。模型隐藏、显示名、默认思考档位与映射实际生效，准备与派发使用同一份设置快照。
- **图片输入**：代理模式接受图片（宿主附件服务在场时）：`readImageRequest` 有界投影（单图 4MP / 1MB）转 `inlineData`，整请求 12MB 内联预算，超预算按最旧优先报 `IMAGE_OFFLOAD_REQUIRED` 协商 offload；已 offload 的图片投影为占位文本。附件服务缺席时报 `UNSUPPORTED_MODALITY`，文本能力不受影响。输出含图片的型号（图像生成类）仍不在代理路由内。
- **边界**：代理模式不 spawn 官方进程、无 ACP 会话复用概念；`autoWarmup` 在代理模式下不预热 ACP；429 不做多账户轮转。
- **工具与历史回放修正**：无 ID 的并行工具调用分开组装，避免两份 JSON 参数被拼接后整轮失败；文本与思考块在后续分片收到的签名进入 replay 元数据。
- **设置页目录修正**：代理模式的模型读取与手动刷新走代理行的目录服务，强制刷新绕过目录缓存；切换来源时清空旧目录，迟到结果按当前模式重读。目录服务随代理行依赖卸载清理。
- **HTTPS 代理修正**：先与 HTTPS 代理完成 TLS 握手，再发送 CONNECT；省略代理端口时使用 443。HTTP 代理继续使用原有 CONNECT 流程。
- **登录取消与退出修正**：OAuth 回调后仍可取消 token 交换；退出使在途刷新失效，保存与清除按顺序完成，旧请求不能恢复登录。退出后本次插件生命周期内暂停自动导入，显式连接可重新登录。
- **额度切换修正**：模式切换时清除宿主旧额度与药丸旧快照，立即重取；在途旧请求按当前模式补读。代理模型的 `antigravity-` 前缀正常匹配额度组。
- **修复代理账户服务不可用**：Host 将额度与账户描述符合并为一次 Typert contribution，Client 合并为一次 `$mount`。当前桌面分发包的注册器拒绝同包重复身份；此前第二次注册或挂载会失败。
- **连接闭环修复**：导入后验证/刷新凭据，并沿用参考插件的只读 Cloud Code Assist 项目检测；未返回项目时明确报错，失效登录态允许重新 OAuth。登录完成与退出自动更新模型，状态轮询反映授权失败或过期，授权链接只从显式登录返回。
- **取消与账户隔离修复**：取消/退出抢占在途登录；存储加载单飞并隔离迟到结果，已开始保存的取消提交不残留。删除失败不再报告成功。目录和套餐额度绑定账户代际，同模式重新登录不会展示前账户数据。
- **生成与传输修复**：兼容 Google SSE 错误字段，401/403 首块前换发一次，工具调用配合 `STOP` 正确进入续轮；保留长思考签名与 developer 指令。未完成就断开的响应报错，HTTP chunk 增量解码并校验截断；图片能力与实际附件服务、发送尺寸一致。
- **验证边界**：本地类型检查、**43 个文件 / 766 项隔离测试**与构建通过。覆盖代理账户、设置交互、模型路由、工具续轮、图片、HTTP/SSE、跨账户缓存与模式回退；另使用当前桌面分发包的真实 Core 0.2.1-rc.5 / Cordis 4.0.5 / Typert 依赖验证构建产物加载、单次贡献注册、代理路由及卸载清理。真实 Google 授权、上游生成与 Desktop GUI 未重新验收。

## 0.1.31 · 2026-10-30

一轮可靠性加固，均为既有行为的缺陷修正，不改变对外配置字段与协议契约。

- **额度取数不再可能永久卡住**：HTTP 回退的换发与 Cloud Code Assist 请求此前没有超时。并发刷新会合并到同一个在途 promise 上，一次挂起的请求就让额度药丸永远停在「读取中」，手动刷新也救不回来。现在各有 20 秒上限，超时折叠成可读的失败快照并释放在途状态。
- **401/403 重试改按状态码判断**：此前靠匹配错误文案里的 `HTTP 401` 字符串，文案一改就静默丢掉「换发后再试一次」。`QuotaError` 现在携带 `status`，判断只看状态码；非 401/403 的失败不再触发无谓换发。
- **非法代理不再让插件装载失败**：此前 apply 一开始就同步解析 `proxyUrl`，保存了非法地址后重启宿主，插件加载即失败——而修正它的设置卡片正是本插件贡献的，用户只能手改配置文件。现在装载期只告警并继续加载，真正用到代理时各自失败（启动 ACP 报 `AGY_INVALID_PROXY`）。
- **运行期代理地址变坏按 Promise 拒绝**：插件自身的 `fetch` 与 CLI 取数入口此前会在同步阶段抛错，调用方的 `.catch()` 收不到。现按各自契约返回 rejected promise，由既有的「折叠成可读错误」路径处理。
- **恢复会话失败时归还磁盘 claim**：认领会话映射后若启动失败，所有权会残留到卸载。新增 `SessionMapStore.unclaim`，恢复与建轮两条失败路径都归还，别的 worker 可立即接管仍有效的条目。
- **单条畸形 JSON-RPC 帧不再判死整条链路**：无法路由的消息此前抛 `PROTOCOL_VIOLATION`，被消息泵当成流读取失败，链路关闭、对外报 `LINK_CLOSED`，所有在途请求一起失败。现在只丢弃该帧并留痕，链路与在途请求不受影响。带 id 却缺 `result`/`error` 的畸形响应单独处理：命中在途请求时立即按 `AGY_PROTOCOL_VIOLATION` 拒绝它，而不是丢弃后让那个请求白等到超时。
- **中止错误码统一**：连接池的 `AGY_TURN_ABORTED` 改为与适配器、协议层一致的 `AGY_ABORTED`。两者同属 `AGY_` 前缀，原本就不会命中宿主的重试词表，此处只消除排障时的语义分叉。
- **zip 解压加压缩炸弹上限**：条目数、单条目与解压总量三道守卫，并在写盘前判定。中央目录谎报解压大小的包由 yauzl 的大小校验拦下（构造用例已覆盖）；另按实际流出字节数加了兜底，用于该校验被关闭或换实现时的纵深防御。官方包远低于上限。
- **细节修正**：OAuth client 元数据多份并存时按出现顺序配对（此前固定取第一个 secret，可能与所选 client id 不配套），同一 secret 重复出现时也不会配错；MCP 桥 Bearer 头改常数时间比较；`parseTokenState` 去掉重复查询；额度超时文案在不足 1 秒时报毫秒，不再显示「超过 0 秒」。
- **验证边界**：本地类型检查、38 个文件 / 658 项隔离测试与构建通过。真实 Desktop GUI、官方账号与非 Windows 实机未重新验收；未用真实官方 zip 或真实对端造过异常输入，畸形帧与解压上限均由构造用例覆盖。

## 0.1.30 · 2026-10-27

- **移除「默认模型」**：设置页不再维护一个「新对话优先使用」的模型 ID。DSH 自带模型选择器负责选模，插件侧再存一份只会与它冲突；`preferredModel` 字段及旧 `server-default` 映射一并删除。
- **模型列表设置**：设置页按模型逐项设置——是否出现在 DSH 模型选择器、默认思考档位（低 / 中 / 高 / 跟随官方）、显示名覆盖、映射到官方模型 ID。改动合并成一份 `modelOverrides` 保存，清空的项自动移除，不留空壳配置。
- **生效路径**：停用只影响选择器，不删除目录条目；映射目标原样写入 ACP 会话，优先于家族 + 档位路由；默认档位在未选择思考强度时生效，官方未声明该档位时退回官方默认。保存后立即通知宿主刷新目录。
- **验证边界**：本地类型检查、38 个文件 / 639 项隔离测试与构建通过；覆盖逐模型设置的草稿合并、只提交改动项、目录变化与只读状态，以及映射与档位路由。真实 Desktop GUI 与官方账号未重新验收。

## 0.1.29 · 2026-10-26

- **恢复设置编辑与保存**：将设置卡片的 10 个字段声明为宿主可编辑的即时配置，修复默认模型、代理、会话开关和计时字段被统一禁用的问题；配置文档缺失时显示原因和恢复提示，而非静默禁用。
- **配置实际生效**：默认模型更新通知宿主选择器；CLI 路径及插件请求代理随下一次操作读取，会话偏好在下一轮聊天、预热或目录发现时捕获，不替换正在输出或等待工具的回合配置。旧代理连接保留到卸载时统一清理，避免打断在途响应。
- **生效边界**：自动预热开关在下次启用插件时生效；已有 ACP 进程保留原启动环境，切换其代理仍需重新加载插件。普通启动与并发配置继续遵循宿主重载流程。
- **验证边界**：本地类型检查、37 个文件 / 625 项隔离测试与构建通过；覆盖真实 React renderer 的控件编辑、保存回读、只读和配置恢复，以及即时引用、偏好更新与代理生命周期。真实 Desktop GUI、官方账号及非 Windows 实机未重新验收；npm 发布不代表本机安装已更新。

## 0.1.28 · 2026-10-25

- **功能可靠性**：手动预热 / 目录刷新可从一次暂时回收故障中恢复，持续失败仍拒绝复用旧进程；后续会话省略模型配置时保留已知目录，worker 间模型名称、输入模态与实测上下文元数据一致，默认思考档位不指向不存在的选项。
- **额度读取**：校验 `/usage` 成功信封；统一双路缓存时间戳并修正强制刷新与部分刷新交错时的合并，避免多余 CLI 查询。客户端刷新失败保留成功快照并标缓存，Argon 无独立额度组时回落到 Gemini 共享组。
- **设置页体验**：连接、默认模型、常用偏好分区，高级选项与连接诊断按需展开；移除重复的额度 / Credits 模块及其设置页后台读取，保留药丸详情与全部配置能力、草稿冲突保护。
- **验证边界**：本地类型检查、36 个文件 / 617 项隔离测试与构建通过；源码构建不代表已发布或本机安装已更新，真实 Desktop GUI 与官方账号仍需单独验收。

## 0.1.27 · 2026-10-23

- **恢复模型选择**：`session/set_config_option` 成功后不再要求服务端回显 ID 与请求逐字一致；允许模型 ID 归一化，响应缺少模型配置时保留已知目录。RPC 本身失败仍正常报错。
- **模型拉取可用性**：手动拉取优先于后台目录通知，立即显示进度并保留失败原因；ACP 发现沿用排队、握手与会话请求各阶段超时，不再被客户端 60 秒或普通请求预算提前截断。
- **避免无谓冷启动**：预热、目录发现与能力准备复用已有空闲 worker；聊天会话粘性不再导致这些操作额外扩容。
- **权限提示与执行分离**：已识别私有桥请求不因展示分类、提示参数缺失或包装差异被额外拒绝；实际调用仍通过 MCP 桥交给 DSH 校验、审批和执行。原生能力请求仍逐次拒绝并记录，但不因累计次数终止整轮对话。
- **余额解析**：保留成功状态、命令和有效金额校验，移除无关的 `num_turns=0` 要求。
- **验证边界**：本地类型检查、36 个文件 / 603 项隔离测试与构建通过；发布不代表本机已升级，真实官方服务与 Desktop GUI 仍需单独验收。

## 0.1.26 · 2026-10-23

- **消息一致性**：同一 DSH 对话可增量复用 ACP 会话；在交付 `finish` 前提交输入与输出指纹，调用方立即结束读取也不会重发旧问题。编辑回答、外部模型输出或历史/路由变化时完整重建；去重后没有可发送增量也回退完整重建，不发空 prompt。
- **上下文去重**：仅省略已见且未变化的上下文，不再按 form 整类丢弃；新规则、变化快照、目录更新与状态回滚继续发送。
- **取消排空**：可选保留进程，但必须先取得正常停止应答；新轮不能撤销宽限。本地超时/运输错误仍回收。`cancelGraceMs=0` 的语义调整为不等待、立即回收，而非保留未确认连接。
- **统一空闲回收**：聊天、预热和目录发现均纳入计时；活动请求、工具 park 与取消排空不算空闲。一次性标题/压缩/发现会话结束后关闭；内存复用记录最多 64 条。
- **恢复映射 v2**：共享存储管理 worker 所有权与串行写入，只落盘 ID、计数和指纹；旧格式安全失效。正常空闲回收保留有效映射，恢复后校正并核对模型；选模响应不完整时安全失败但保留上一份有效目录。load 拒绝、超时或取消先清理旧连接，避免迟到回放混入新轮。
- **跨 Host 隔离**：恢复缓存使用排他租约，占用时仅降级磁盘恢复，不影响聊天。崩溃残留锁不自动抢占，确认相关 Host 退出后再处理。
- **设置与文档**：设置卡增加复用、恢复、取消保留与两个计时字段；数值校验和只提交修改项的行为一致。修正采样参数、token 轮换及缓存 TTL 的旧描述；5 分钟是插件资源策略，不是上游 TTL 保证。
- **验证边界**：补齐 finish 即 return、输出改写/外部模型、上下文变化、取消/空闲竞态、恢复失败/工具桥/选模、文件格式与共享所有权回归；本地 `npm run check` 通过（36 个文件 / 591 项）。发布不代表本机升级，真实上游与 Desktop GUI 仍需单独验收。

## 0.1.25 · 2026-10-22

- **修复登录 / 预热超时**：新增 `handshakeTimeoutMs`（默认 120 秒），取代写死的 15 秒握手上限。官方进程需解包 218MB 单文件并导入 Python 依赖，冷启动约 52 秒、热启动约 10 秒。
- **默认预热**：`autoWarmup` 默认改为 `true`，插件启用即后台启动并保留官方进程；关闭时改为预读官方 exe 以缓解冷启动。
- **启动进度提示**：连接中状态行显示阶段、已用时间，以及冷启动可能约需 1 分钟的提示。

## 0.1.24 · 2026-10-22

### 日常使用

- **有界并发池**：默认最多 2 个按需启动的独立 worker，可设 1–4；同会话工具结果回原 worker。等待队列最多 64 项，默认 120 秒，支持取消；主对话优先于排队中的后台标题。
- **先登录再取模型**：「连接 / 登录 ACP」建立不发送 prompt 的发现会话，验证连接并读取目录。无 CLI 时也可从已有 ACP 登录态刷新；目录、上下文容量与图片能力跨 worker 同步。
- **原生图片输入**：通过宿主附件服务发送当前 / 历史消息与工具结果中的图片，协商上游能力，校验引用、媒体类型与字节数。支持 PNG、JPEG、WebP、GIF；已卸载图片明确说明没有像素。
- **可观测连接**：区分预热、登录、建会话、生成、等待工具与停止；设置页显示队列与分阶段耗时，药丸可直接预热。
- **更可靠的设置草稿**：远端更新保留 dirty 字段，仅提交修改项，显示冲突，遵守只读状态并防重复保存。

### 工具与可靠性

- 续轮检查模型、思考强度、system、工具 schema、完整历史与上轮输出；不兼容时取消旧 prompt 并按新历史重建。
- MCP 参数按 schema 修正常见无歧义别名；缺必填字段返回 `AGY_BRIDGE_INVALID_ARGUMENTS` 与签名，不进入 DSH。类型与取值仍由 DSH 最终校验。
- stdin 写入与响应等待共享 deadline / abort；阻塞写入、缺管道、构造失败与握手失败进入统一回收路径。
- 验证 ACP v1 版本与所需 MCP / image 能力；未声明能力不当作支持。
- 取消与失败撤销桥授权；通过宿主受管进程终止并等待退出，不能确认退出时不允许新进程覆盖跟踪状态。

### 运行与网络加固

- 下载流写临时文件，限制来源与重定向，校验 ZIP 路径与布局；保留手动二进制优先级。
- 补齐 macOS / ARM64 / POSIX `.par` 与 Linux 参数的官方发行布局映射；默认 server 仍为 **1.4.0**，不自动追最新。
- onefile 运行代码迁至用户级独立 `runtime/instance-*`，记录所有权，只清理确认已退出的本插件目录；未知历史目录不按 mtime 删除。
- 直接声明 `undici` 依赖，统一下载、OAuth 与 HTTP 额度代理；显式代理失败不静默直连，关闭插件持有的连接池。
- 补齐结构化 token、无 scheme 代理材料和错误日志的脱敏；CLI 路径支持显式配置、PATH 与重新探测。

### 文档

- 主页采用快速开始、功能亮点、能力边界与验证矩阵分层，详细契约移至 `docs/`。
- 补齐完整配置、环境变量、安装 / 更新区别、登录材料读写范围、排障与维护发布流程。
- 明确 npm 发布不代表本机安装；不提供不存在的 GitHub Release 下载入口，不把示意或隔离测试当成真实 GUI 证据。

### 验证与剩余限制

本次本地 `npm run check` 通过：**33 个测试文件、515 项测试、TypeScript 类型检查与构建**。覆盖假 ACP / MCP、真实 React 18 renderer 交互、池与续轮、图片映射、阻塞写入、安全回收和本地 SOCKS 代理测试。React renderer 不是浏览器像素验收；假上游不证明真实 Google 服务兼容。

已知维护缺口（记录 0.1.25 当时的状态）：非法代理在插件装载期抛 `ProxyConfigError`，需要通过宿主通用配置面修复——**该条已在 0.1.31 解除**，现在装载期只告警；宿主崩溃、没有明确子进程退出记录的运行目录不会自动回收；已有解压目录损坏且缺少有效可执行文件时不保证自动自愈。其余限制见[排障](reference.md#排障)。

尚未完成 **0.1.24 安装后的 Desktop GUI、真实上游生成、真实图片识别、非 Windows 实机验证**。未在本次执行真实登录 / 额度 / Credits 调用，未将历史记录升级为当前版验收。生产依赖漏洞审计不由上述检查覆盖。

普通新用户回合仍创建 ACP session 并重放完整历史；不提供跨进程会话恢复，不承诺 API 式角色层级、采样控制或延迟。`maxTokens` 仍忽略，`temperature` / `stop` 仍拒绝。ACP 原生工具保护仍是协议与生命周期约束，**不是 OS 沙箱**。

### 升级注意

- 更新后按部署方式重载 Host 与 Client；Desktop 按目标版本要求退出 / 重开。只刷新页面不足以升级后台。
- 默认双 worker 比单进程可能占用更多内存；资源受限时设置 `maxConcurrentSessions: 1`。池容量不提升上游账号额度。
- 无目录时先连接 / 登录，不再依赖“首次对话登录”占位项；旧 `server-default` 路由保留兼容。
- CLI 额度与 ACP 连接认证分别检查；ACP 登录不替 CLI 登录。已有缓存不代表上游持续可用。
- 不为迁移批量删除旧 `_MEI*` 或修改 ACL；先确认所属进程已停，再人工处理未知历史目录。

## 0.1.23 · 2026-10-22

- 版本由 [`1d81265`](https://github.com/KouzakiUmi/dsh-antigravity-acp/commit/1d81265) 发布准备提交确定。
- 前置 [`d4c6e91`](https://github.com/KouzakiUmi/dsh-antigravity-acp/commit/d4c6e91) 补充 npm provenance 所需仓库声明，前置 [`8b81df5`](https://github.com/KouzakiUmi/dsh-antigravity-acp/commit/8b81df5) 修复跨平台发布 CI。
- 保留既有 GitHub Actions 手动发布到 npm 的流程；后续功能加固归入 0.1.24，不追溯写入旧 npm 版本。
