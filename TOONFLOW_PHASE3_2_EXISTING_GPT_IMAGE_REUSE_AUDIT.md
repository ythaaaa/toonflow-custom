# 阶段 3.2：Toonflow 现有 GPT 会员生图复用审计

审计日期：2026-12-04。工作区 `D:\codex\toonflow-phase3-company`；当前分支 `codex/phase3-native-gpt-image`；HEAD `9f726a1ae76c43a1543cb809e77990dfc5355548`。本轮只读源码、Git 历史、既有报告和测试容器中授权记录的**布尔字段存在性**；没有读取或输出 Token 值，没有提交生成任务，没有修改源码、容器、正式环境或已有资产。开始时已有两处未提交修改和八份未跟踪报告，均保留。以下“当前源码”包含工作区未提交的 OAuth 修改，须与 HEAD 历史版本区分。

## 核心判断

用户所指出的原有生图功能确实存在：提交 `565bd1f` 引入 GPT 会员 Provider、OAuth、服务端图片请求与 PoC；`271a492` 增加复用的 Drama 生图组件；`45bc8e2` 完善画布资产流程。阶段 3 的 `251dfba` 才新增 `nativeGptImage` MCP 工具。**两者共用同一个 `gptImageSubscription` Provider 和图片执行函数；阶段 3 没有另造一个上游生图引擎，而是在原生图片节点外加计划、审批、限额和状态回写。**上一阶段把它们表述成两个独立引擎不准确。

但“原有源码具备调用链”与“当前隔离测试环境已能真实返回图片”不能划等号。当前测试卷的 OAuth 记录仅检查字段是否存在：`hasAccessToken=true`、`hasClientId=true`、`hasAccountId=false`。当前 `generateSubscriptionImage()` 在发送图片请求前明确要求 `accountId`，缺失即抛错。因此**当前测试授权通过，但按当前代码不能提交图片请求**。本轮没有真实发图；正式环境 Token/卷未读取，无法判断正式环境是否曾成功生成。历史 PoC README 自述参考了 `dsh-image-gen`、固定 `gpt-image-2.6-flare`，并明确说响应不回显模型身份；仓库内未找到本次可核验的真实图片产出记录。不能将 PoC 源码或 UI 按钮当作成功验收记录。

## 1. 原有业务调用链

### UI 入口

1. `apps/web/src/components/drama/dramaTimeline.vue` 在无镜头图片时提供“GPT 会员生图”入口。`apps/web/src/pages/workspace/panels/canvas/components/dramaCanvasShotPanel.vue`、`dramaCanvasEntityPanel.vue` 分别给镜头、人物、场景提供生图组件 `gptImageGenerator.vue`。Drama 画布的“GPT 会员生图”节点由 `apps/web/src/pages/workspace/panels/canvas/index.vue` 的 `dramaNodeSpec("gptImage", ...)` 创建，**实际节点类型是 `dramaNode`**，打开的是业务面板，不是原生图片生成插件节点。
2. `gptImageGenerator.vue` 读取 `/api/gptImage/status`，登录按钮调用 `/api/gptImage/login`；用户选择提示词、比例和最多五张当前工作区参考图。生成按钮直调 `POST /api/ai/media/generate`，固定 `providerId=gptImageSubscription`、`modelId=status.model`，传 `images:[{path,mimeType}]` 与项目内 `outputDirectory`。该按钮没有调用 `nativeGptImage.prepare` 或创作者审批接口。
3. 原生 `packages/nodes/imageGenerationNode/src/index.vue` 是另一种入口：用户选媒体模型、填提示词/尺寸/比例/质量，从输入连线组装参考图，`startGeneration()` 调用共享节点生成状态模块。它可以选中同一个 GPT 会员 Provider。节点工具 `node:generateImage` 启动后台任务，`node:getGenerationStatus` 读取结果。该节点与 Drama 的 `gptImage` 业务节点在类型和状态结构上不同。

### Provider、请求与回图

`packages/providers/index.ts` 注册内置 `gptImageSubscription`；`apps/server/src/app.ts` 把它列入自动安装 Provider。`packages/providers/src/media/gptImageSubscription.ts` 的 `generateImage` 调宿主 `gptImageSubscription.generateImage`；`apps/server/src/utils/media/provider.ts` 将该调用映射到 `apps/server/src/utils/gptImageSubscription.ts` 的 `generateSubscriptionImage()`。通用 `apps/server/src/utils/media/generation.ts` 经 `prepareRequest/readReference` 从工作区相对路径读取参考图，校验媒体类型、转 Base64，再调用 Provider。

当前图片函数验证提示词、模型/质量/尺寸和最多五张 PNG/JPEG/WebP 参考图；无参考图调用 `https://chatgpt.com/backend-api/codex/images/generations`，有参考图调用同域 `/edits`，请求带 Bearer Token、`chatgpt-account-id`、`originator` 和 JSON `prompt/model/quality/size/images`。它预期响应 `data[0].b64_json`，解码并验真实图片格式、大小与比例，返回单张 Base64 `MediaAsset`。这条 HTTP 路径从原始提交起即已存在；阶段 3 没有替换它。其服务契约是未公开的 ChatGPT 后端路径，源码存在不能证明当前账号、模型或政策继续支持它。[OpenAI SIWC 模型与推理文档](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)明确要求 SIWC 走公开 `/v1/responses`，不要指向 ChatGPT `backend-api`；[SIWC 预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)同时明确不支持 Responses 图片工具。这两条官方限制不否定项目的历史实现，但阻止把当前 SIWC 授权直接认作该旧图片路径的已验证凭证。

### 授权与模型的历史变化

原始 `565bd1f` 的授权是固定 `app_EMoamEEZ73f0CkXaXp7hrann` Client ID、旧 `/oauth/authorize` 和 `/oauth/token`、`localhost:1455` 回调、PKCE，以及旧 scope。它要求从 Token 的认证字段取得 `chatgpt_account_id` 才保存授权，固定图片模型 `gpt-image-2.6-flare`，Provider 仅单一模型。原 PoC 位于该提交的 `tools/gptImagePoc`，现工作树中已无该目录；README 说明隔离本机运行，但没有提供可复核的实际生成结果或当前账号可用性证明。

当前工作区未提交 OAuth 修复改为 SIWC 动态 Client ID、`auth.openai.com/api/accounts/authorize`、`/api/accounts/oauth/token`、`resource=https://api.openai.com/v1`、`127.0.0.1` 回调及 ID Token 校验；测试环境已完成登录。当前 `getSubscriptionStatus()` 的 `authenticated` 只反映本地认证记录存在，不验证图片接口资格；刷新在执行时触发。当前 Provider 静态列出 `gpt-image-2`、`gpt-image-2.5-flare/sunburst`，服务端默认 `gpt-image-2`，并未按当前账号的图片能力动态选择。历史固定 `2.6-flare` 与当前三个型号之间没有可证实的等价映射；不得在失败后暗中替换模型。

### 任务、文件与画布

通用媒体路由 `apps/server/src/routes/ai/media/generate.ts`：传 `taskId` 时启动持久媒体任务；不传时，独立模式同步等待结果，多租户模式会生成任务 ID。原生图片节点通过 `packages/nodeShared/src/useNodeGeneration.ts` 先在画布保存 `mediaTask` 身份、状态，再提交/查询媒体任务。`apps/server/src/utils/media/tasks.ts` 的任务记录在数据目录 `mediaTasks/workspace<目录哈希>/task<UUID>.json`，可回读 `running/succeeded/failed/interrupted` 等；但 GPT 会员 Provider 只返回同步 Base64，没有上游任务 ID 或 `resumeTask`，**请求已发但结果未知时不能从上游查询原任务**。这与支持远端任务查询的 Provider 不同。阶段 3 的 `UNKNOWN` 可以阻止盲目重发，但不能凭空恢复已丢失的上游图片。

通用媒体保存器用工作区路径校验和独占写入，将结果存入请求的输出目录。镜头面板随后在 `dramaCanvasShotPanel.vue` 创建新的 `DramaAsset`，写 `generatedBy/modelId/shotId/referenceAssetIds/version`，回读项目清单；用户再将资产采用为首帧、尾帧或镜头参考图。人物/场景面板可创建带 `characterId` 或 `sceneId` 的资产。Drama 画布根据业务清单重建节点和连线。这里的“版本”主要是每次创建一个新资产并递增编号；阶段 3 则在固定资产下追加 `imageVersions`。两种资产表现需要统一读取和关联规则，不能假定完全相同。

## 2. 原有路径 A 与阶段 3 路径 B 对照

| 维度 | A：既有 UI / Provider | B：`nativeGptImage` MCP |
| --- | --- | --- |
| 授权来源 / Token | `gptImageSubscription` 本地独立 OAuth；旧提交固定客户端，当前测试为 SIWC 动态客户端。 | 调用同一 `getSubscriptionStatus()` 和同一 Provider；**没有第二份会员 Token**。 |
| 执行接口 | UI 直调 `/api/ai/media/generate`，或原生图片节点通过媒体任务；Provider 最终走旧 `/backend-api/codex/images/{generations,edits}`。 | `execute` 调现有原生图片节点 `node:generateImage`，最终仍进入同一个 Provider 和旧图片接口。 |
| 模型 / 参数 | 旧提交固定 `2.6-flare`；当前静态 `2` 与 `2.5` 三型号，传 `prompt/model/quality/size/images`。 | 从节点的实时模型配置冻结 `providerId/modelId/size/ratio/quality`；只允许单张，不提供新的模型映射。 |
| 参考图 | 镜头 UI 可传最多五个工作区图片；原生节点可从输入连线读取参考图。 | 当前 `prepare/execute` 明确禁止输入参考连线，`referenceVersions=[]`。 |
| 状态 | UI 同步等待；原生节点可持久化本地 `mediaTask`。旧上游调用没有可恢复的上游任务 ID。 | SQL Plan 为 PREPARED→APPROVED→EXECUTING→SUBMITTED/UNKNOWN/SUCCEEDED；查原生节点状态，不自动重发 UNKNOWN。 |
| 结果与保存 | Provider 返回 Base64；共享媒体保存器写工作区；镜头/人物/场景面板各自登记资产。 | 同样经节点/共享保存器写文件；`status` 追加固定资产的稳定 `imageVersionId`，提交 G2 待审核并回读。 |
| 额度 / 门禁 | 既有 UI 没有 `nativeGptImage` 的创作者批准或全局成功上限；实际会员额度不可读取。 | 测试模式、项目登记、一次性审批、全局成功上限默认 1、并发槽位；这是**本地安全限额**，不是会员余额。 |
| Drama / G1–G4 | 镜头面板可写 `shotId`，人物/场景可写相应关联；采用图片需另点；不要求 G1–G4 批准后才生图。 | 可建资产草稿和图片版本、提交 G2；不自动绑定具体 `shotId`/人物/场景/VideoSegment，也未在生成前逐项核验 G1/G3/G4。 |

## 3. 当前测试环境能否复用

**可复用的代码层：** Provider 适配、通用媒体文件读取与独占保存、原生图片节点任务状态、Drama 资产及画布同步逻辑都已存在；设计上无需另建图片传输与文件保存引擎。`nativeGptImage` 本来就在复用原生节点和 Provider。

**不能宣称已可执行的当前实例：** 测试容器 `toonflow-phase3-test` 运行中，测试卷的授权记录有访问 Token 和 Client ID，但没有旧图片接口所需 `accountId`。当前代码在 `fetch()` 前抛错；此判断不依赖真实图片请求。曾尝试只读 HTTP 状态接口，得到 403（请求缺少页面实际认证上下文），故没有将该探测作为 `authenticated` 结论；此前测试环境登录成功的证据来自既有 OAuth 修复报告和本轮布尔字段检查。正式环境是否成功过、是否有可用旧 Token、现有图片是否来自该 Provider，本轮均未读取正式数据，保持**未证实**。

**额外节点断点：** Drama 画布的 `gptImage` 节点是 `dramaNode`，`nativeGptImage.prepare` 只接收 `remote-imageGenerationNode`。所以 Codex 不能直接把 SH001 的 Drama 生图业务节点交给现有 MCP 三动作。必须明确选定受保护的业务入口，不能通过泛化 `node:generateImage` 绕开审批。

## 4. 合并与自动化接入建议（仅设计）

1. **先核实可用性，保留原 Provider。** 在不读取正式凭证、不提交真实图的前提下，取得可审计的历史成功证据（例如创作者提供的脱敏任务结果及工作区图片关联），并核对其客户端、授权类型、模型、请求地址与当前测试版是否一致。当前测试授权与旧图片接口不匹配，不能通过伪造 `accountId`、复制正式 Token 或猜接口参数解决。若没有受支持且可用的会员执行能力，维持禁发状态；不得引入 API Key 付费路径冒称会员功能。
2. **共享现有执行层。** 若原有会员 Provider 在目标环境确实可用，MCP 只负责任务编排：从 Drama `shotId` 和参考资产版本冻结提示词/模型/尺寸/参考顺序，`prepare` 建 Plan；创作者在 Toonflow 审批；`execute` 原子消费批准并调用同一个 `gptImageSubscription` 适配器/现有媒体保存器；`status` 查原任务和本地文件。可通过受控业务服务调用或明确绑定的真实图片节点接入，避免将 `dramaNode` 冒充原生图片节点。现有 UI 直达生成路由也须收束到同一受保护流程，避免旁路。
3. **补齐资产闭环。** 生成成功后按稳定 `planId/assetId/imageVersionId` 保留原始文件，幂等追加 `DramaAsset.imageVersions`，设置来源/人物或场景/镜头 ID；按创作者采用决定更新 `DramaShot.firstFrameAssetId/lastFrameAssetId/referenceAssetIds`，再用现有 `updateVideoSegment` 语义写 `shotIds/referenceAssetIds/referenceInputs`，记录用途与顺序。逐项回读项目清单，刷新画布验证图片节点、参考图节点和视频片段连线；失败只补录，不重发图。G1–G4 审核状态及图片 G2 待审应在计划/执行/采用关卡明确检查，不能让 Codex 自批。
4. **UI 收敛。** 保留既有 `gptImageGenerator` 的授权、提示词、参考图上传和预览能力，改为镜头信息、提示词、参考图、真实模型参数、授权状态、计划确认、结果七区。生成确认应显示冻结后的全部输入和本地额度上限；若当前授权无法执行旧 Provider，明确显示失败原因并禁用提交，而不是仅凭 `authenticated=true` 开放按钮。

## 5. 对六个交付问题的直接回答

1. **原有功能如何工作？** UI/原生图片节点选 `gptImageSubscription` → 服务端共享媒体层读工作区参考图 → `generateSubscriptionImage()` 用独立 OAuth 凭证向旧 ChatGPT 图片路径发同步请求 → 解 Base64 → 工作区保存 → Drama 面板登记资产、画布由项目清单同步。
2. **现在能否正常生成？** 当前**隔离测试实例不能**：已登录的 SIWC 记录缺旧接口要求的 `accountId`，代码在网络前拒绝。历史/正式实例是否曾成功，本轮缺可核验产出与正式环境只读许可范围内的证据，不能确认。
3. **为何阶段 3 又开发 `nativeGptImage`？** 为 MCP 增加创作者审批、一次性消费、Plan 持久化、并发/限额和 UNKNOWN 安全恢复；它没有另建上游引擎，仍调用旧 Provider。
4. **能否合并？** 编排层、媒体保存和 Drama 回写可整合为一条受保护链路；当前 Drama 业务节点类型、参考图禁令、两种资产版本表示和授权/接口不匹配必须先解决。合并代码不等于让旧接口自动可用。
5. **Codex 如何直接调用？** 仅开放 `nativeGptImage` 之类受限 MCP 三动作，绑定稳定 Drama 镜头/真实图片节点与冻结参数，经 Toonflow 创作者审批后调用同一既有 Provider；不开放通用媒体生成或任意节点执行给 Codex。
6. **如何自动回写？** 复用共享文件保存器与现有 DramaAsset/图片版本、`updateShot`、`updateVideoSegment`、画布同步能力，按稳定 ID 幂等补录，刷新回读后才标记闭环完成。

本报告只审计和提出集成方向。没有真实生图、H3 提交、正式授权读取或环境修改；下一步由创作者审核可用性证据与接入路径。
