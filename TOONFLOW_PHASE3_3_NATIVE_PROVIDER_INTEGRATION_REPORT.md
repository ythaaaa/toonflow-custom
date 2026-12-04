# Toonflow 阶段 3.3：原有 GPT 会员 Provider 接入报告

日期：2026-12-04（公司电脑）。开发目录：`D:\codex\toonflow-phase3-company`。分支：`codex/phase3-native-gpt-image`。开始和结束核对的 HEAD：`9f726a1ae76c43a1543cb809e77990dfc5355548`。未切换分支，未提交或推送。

## 结论

`nativeGptImage` 继续承担计划、创作者审批、一次性消费、全局限额和状态恢复；它没有新增图片模型执行引擎。Drama `gptImage` 节点已接入其 `prepare / execute / status` 分支。执行分支复用现有 `mediaTasks.start → generateMedia → gptImageSubscription` 调用链和媒体保存器；结果回写复用 DramaWorkspace 的资产、图片版本、镜头及视频片段更新函数。

**真实 GPT 会员生图保持禁用。** 测试环境的 `authenticated=true` 表示本地存在授权记录，并不等于当前令牌已刷新或具备图片生成权限。官方 SIWC 预览限制明确列出不支持 image generation。当前 Provider 的 `chatgpt.com/backend-api/codex/images/generations` 和 `/edits` 是原项目中的旧地址，不属于已核实的 SIWC 官方图片执行路径。该执行路径又要求 `chatgpt-account-id`，而 SIWC 公开 access-token 字段没有可合法映射为该值的 `chatgpt_account_id`。因此服务端在批准提示出现前拦截 `execute`，Provider 在网络请求前再次拦截。未伪造 `accountId`，未使用 API Key 付费路径，也未提交任何真实生成任务。

依据：[OpenAI SIWC 预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)、[SIWC Token 字段说明](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)、[SIWC 模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)。

## 修改文件与作用

| 文件 | 本轮内容 |
| --- | --- |
| `apps/server/src/utils/nativeGptImageDrama.ts` | 新增 Drama 镜头目标解析与图片结果关联。核验稳定节点 ID、镜头提示词、人物/场景/道具图片资产当前版本和视频片段；使用现有 DramaWorkspace 写入方法幂等登记版本、镜头首/尾帧和视频片段引用。 |
| `apps/server/src/utils/mcp/tools.ts` | 扩展原 `nativeGptImage` 工具的 Drama 分支；冻结参考文件 SHA-256，核验 G1–G4 审核记录、模型能力、资产草稿和参数；接入原媒体任务管理器与结果回写；对未知提交状态禁止重新提交。 |
| `packages/multiTenant/db/schema.ts` | 在既有 Plan JSON 类型中加入节点类型、镜头、视频片段、参考图版本/路径/摘要及审核记录 ID；未变更数据库表结构。 |
| `apps/server/src/utils/nativeGptImage.ts` | 把 Drama 字段纳入 Plan 参数绑定摘要；加入仅限创作者读取的节点计划状态。 |
| `apps/server/src/routes/nativeGptImage/nodeStatus.ts`、`apps/server/src/router.ts` | 新增只读计划状态路由并按仓库规则重新生成路由表。 |
| `apps/server/src/utils/gptImageSubscription.ts` | 增加 Provider 出网前能力门禁与状态说明；刷新授权时不沿用旧令牌的 `accountId`。此文件在本轮开始前已有未提交的 OAuth 修改，均予保留。 |
| `apps/web/src/components/drama/gptImageGenerator.vue`、`apps/web/src/pages/workspace/panels/canvas/components/dramaCanvasShotPanel.vue` | 在既有镜头面板显示镜头、Provider/模型、参考图、Plan、审批和执行许可；提供计划状态刷新；镜头直接生成按钮不会绕开 MCP 审批链；MCP 产物可在历史结果中显示。 |
| `apps/server/src/utils/nativeGptImage.test.ts` | 在已有测试文件中增加隔离 Mock 测试；没有创建新的测试模块或发起网络生图。 |

`composePhase3Test.yaml` 与其他此前未提交的报告保留原状；本轮没有修改 Docker 配置或部署容器。

## Drama 节点接入细节

1. `prepare` 从当前画布读取 `dramaNode` 的 `dramaBinding`，要求其角色为 `gptImage`，且稳定节点 ID、项目、剧集和镜头完全相符。
2. 从当前 DramaShot 读取 `imagePrompt`、画幅与场景；从镜头引用、首尾帧、场景引用、场景图片资产及人物图片资产收集参考图。每张参考图必须对应已登记的当前图片版本 ID，且文件存在、格式标记与内容匹配、单张不超过 12 MB。参考文件内容摘要绑定到计划；最多 5 张。
3. 读取 `gptImageSubscription` 当前模型清单，限定现有 Provider 支持的模型、画幅、尺寸、`quality=auto` 和数量 1。G1–G4 必须均为当前“已通过”。
4. 使用现有隔离项目登记、SQLite Plan、创作者审批、单次消费、全局额度与并发锁。`assetId`、`imageVersionId`、`planId` 在持久化后固定；同一节点参数不变时复用原 Plan，变化时拒绝旧批准。
5. 真正执行前再次核验项目登记、资产草稿、镜头、提示词、参考图文件摘要、视频片段、模型参数和审核记录。媒体任务以 Plan ID 为任务 ID，避免重复提交。当前执行能力门禁阻断在审批和消费之前，因此这一步尚无真实提交记录。
6. 模拟成功回写路径：原媒体保存器给出工作区相对图片路径后，追加稳定图片版本，关联 DramaShot 与相应 VideoSegment，提交该图片资产的 G2 待审核记录，再重新读取项目并同步 Drama 画布。若资产或画布回读失败，计划转为 `UNKNOWN`，只允许查询和补录原任务。

## 授权字段专项结论

旧 Provider 从 access token 的 `https://api.openai.com/auth.chatgpt_account_id` 尝试获取 `accountId`，并将它放入旧图片请求的 `chatgpt-account-id` 头。官方 SIWC token 文档列出的身份字段包括 `sub`、`aud`、`client_id`、`scope` 及不透明的认证元数据；没有给出可用于该旧头的 `chatgpt_account_id`。`sub` 是不透明主体 ID，不能改名冒充 ChatGPT 账户 ID。刷新令牌时不再继承旧的 `accountId`，避免账户切换或旧字段残留。独立测试环境的 `authenticated=true` 只用于展示授权状态和允许准备计划，不能解除图片执行门禁。

## Mock 验证结果

- `bun test src/utils/nativeGptImage.test.ts`：**18 项通过，0 失败**。既有测试涵盖未批准、过期、一次性消费、全局限额、并发、持久化与 `UNKNOWN`；新增测试涵盖 Drama 节点与镜头提示词、参考版本、视频片段读取，Mock PNG 文件保存，稳定版本去重，镜头首帧/VideoSegment 关联及项目重新读取，Drama Plan 元数据重启回读，以及 Provider 出网前阻断。
- `bun run build`（`apps/server`）：通过。`bun run build`（`apps/web`）：通过。`git diff --check`：通过。
- `bun run typecheck`（`apps/server`）：仅剩仓库现有的 `../../electrobun.config.ts` 引用 `./.hutch/devkit/api/config/ElectrobunConfig` 缺失；本轮新增服务端源码没有其他类型错误。Web `vue-tsc` 仍报告已有的设置页与 Drama 画布类型错误；Web 构建通过。构建通过不等于浏览器或容器验收通过。
- Mock 验证使用本机临时工作区、SQLite 测试数据库和合成 PNG，没有使用真实会员额度。尚未完成独立测试容器中的 MCP 端到端 Mock Provider 派发，也未完成页面刷新后的浏览器实测；不能据此声称真实图片生成闭环通过。

## 待解决的阻塞与下一步验收

1. **上游能力阻塞**：需取得明确、可核验的官方会员图片生成执行授权及参数支持说明，或确认项目原 Provider 的合法可用执行接口；当前官方 SIWC 文档明确不支持图片生成。未解决前保持执行禁用，不用 `sub`、旧 Token 或未公开接口猜测 `accountId`。
2. **隔离容器验收**：本轮没有重建或部署 `toonflow-phase3-test`，所以 3001 页面的新状态显示、计划准备、审批入口和回写同步尚未在运行容器中验证。部署前仍须确认只挂载 `toonflow_phase3_test_data`；正式 3000 环境不能参与。
3. **回写后审核**：图片登记会使涉及参考资产的 G2/G3/G4 指纹发生变化。生成结果应由创作者完成 G2 图片资产验收，并重新确认受到影响的后续审核状态后才能进入 H3 阶段。未提交 H3 视频任务。
4. **测试覆盖范围**：Mock 文件和资产更新已通过，但媒体任务管理器到 Provider 的完整 Mock 派发、浏览器画布刷新回读、容器运行时恢复与 MySQL 兼容性尚待专项验收。

本轮按要求停止在源码接入与隔离 Mock 验证，不请求创作者批准真实生图。
