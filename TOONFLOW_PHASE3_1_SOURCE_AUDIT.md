# Toonflow 阶段 3.1 源码审计

审计日期：2026-12-04。范围：`D:\codex\toonflow-phase3-company`，分支 `codex/phase3-native-gpt-image`，HEAD `9f726a1ae76c43a1543cb809e77990dfc5355548`。审计为静态源码检查；没有调用生成接口、执行测试或改动业务代码。开始时工作区已有 `apps/server/src/utils/gptImageSubscription.ts`、`composePhase3Test.yaml` 的未提交修改和四份既有未跟踪报告，均予保留。本报告依据当前磁盘源码，包括上述未提交修改，不能当作 HEAD 原样内容。

## 1. 实际调用链

| 层 | 实现与现状 |
| --- | --- |
| 授权前端 | `apps/web/src/components/drama/gptImageGenerator.vue` 调用 `GET /api/gptImage/status`、`POST /api/gptImage/login`，弹出浏览器授权页，每 2 秒查询状态。`authenticated` 后启用生成按钮。 |
| OAuth 服务端 | `apps/server/src/utils/gptImageSubscription.ts` 生成 `state`、`nonce`、PKCE S256，调用 `auth.openai.com/api/accounts/authorize`；本机回调服务监听配置端口的 `0.0.0.0`，对外回调 URL 是 `127.0.0.1:<port>/auth/callback`；交换、验证 ID Token、保存和刷新 Token。`apps/server/src/routes/gptImage/{login,status,logout}.ts` 为入口。 |
| Token 存储 | 数据目录 `gptImageSubscription/auth.json`、`hostId`、`registration.json`，通过 `@toonflow/file` 原子写入，模式 `0600`。`pending` 授权尝试仅在进程内 Map 保存；重启后旧回调会失效，需重新发起授权。 |
| Provider | `packages/providers/src/media/gptImageSubscription.ts` 声明三个 GPT Image 型号和尺寸、质量选项，经 `apps/server/src/utils/media/provider.ts` 进入 `generateSubscriptionImage()`。这些列表是静态声明，不是当前 SIWC 账号可用性查询。 |
| 图片 HTTP | `generateSubscriptionImage()` 使用 `chatgpt.com/backend-api/codex/images/generations` 或 `/edits`，附加 `chatgpt-account-id` 与 `originator`，按 `data[0].b64_json` 解码。当前 SIWC Token 没有官方承诺的 `chatgpt_account_id`，本地缺少时会在网络前拒绝。官方 SIWC 文档明确要求公开 `/v1/responses`，不得使用 ChatGPT `backend-api`。 |
| 画布节点 | `packages/nodes/imageGenerationNode/src/index.vue` 为原生图片节点；通用媒体执行保存图片并返回节点输出。 |
| 安全 MCP | `apps/server/src/utils/mcp/tools.ts` 中 `nativeGptImage` 只有 `prepare / execute / status`。`apps/server/src/utils/nativeGptImage.ts` 管项目登记、Plan、审批预览、领取、状态和限额；SQLite/MySQL 实现在 `packages/multiTenant/db`。 |

## 2. OAuth 审计

现有授权流程使用动态客户端注册，回调后保存签发的 `oaiapp_...` Client ID；校验 ID Token 的签名、issuer、audience、subject、有效期和 nonce；检查 `chatgpt.tokens.use.direct` scope；以单飞 Promise 刷新过期访问 Token。测试环境此前完成真实登录并回读 `authenticated=true`，但本轮未读取 Token、未重新登录。`getSubscriptionStatus()` 当前仅判断本地认证记录可读，未主动刷新、未检查访问 Token 的 `aud` 和实际接口能力；因此名称和 UI 文案“生图授权已连接”会让用户误认为图片工具已获许可。刷新失败会在执行时暴露，状态读取仍可能先显示已认证。回调监听 `0.0.0.0` 需结合 Docker 的回环端口绑定维持隔离，不能仅凭回调 URL 为 127.0.0.1 推断网络隔离。

## 3. 原生任务门禁与完成范围

`prepare` 只接受已登记测试项目、目标 Drama 画布中的 `remote-imageGenerationNode`、`gptImageSubscription`、实时模型清单、非空提示词、单图、无输入参考连线；创建图片 `DramaAsset` 草稿及 15 分钟 Plan。Plan 固定环境、项目目录哈希、画布、节点、提示词哈希、Provider/模型、尺寸、质量、参考版本、资产及图片版本 ID。相同节点参数可去重；不同参数被拒绝。

审批通过 `GET /api/nativeGptImage/plan` 显示完整快照，`POST /api/nativeGptImage/approval` 由 `authorizeCreator(req)` 校验项目所有者或管理员，在 SQL 事务内绑定摘要并写入最多 5 分钟审批。`execute` 再读节点与资产状态，校验参数未变，原子消费一次性批准并占用全局槽位；默认全局成功上限 1。SQLite 用 `immediate()` 事务与条件更新；MySQL 用事务及行锁。提交不确定进入 `UNKNOWN`，禁止再次执行，只允许 `status` 追查原任务。上述是**代码实现**；本轮未跑并发实测。

现有 `nativeGptImage.test.ts` 静态可见 14 项测试，覆盖未批准/过期、参数绑定、一次性消费、取消、全局限额、并发、重启、UNKNOWN、环境隔离、Compose 和版本去重。它们未证明真实会员图片接口可用，也未覆盖完整镜头、VideoSegment 和画布刷新闭环。本轮按仓库要求没有新增或运行测试模块。

## 4. 图片资产回写的两条链路

| 链路 | 已实现 | 缺口 |
| --- | --- | --- |
| MCP `nativeGptImage` | `status` 确认节点输出为工作区内图片且文件存在；按稳定 `imageVersionId` 追加版本，回读；提交 G2 资产待审核，回读；成功后记 `SUCCEEDED`。节点输出由原生节点保存。 | `prepare` 明确禁止参考图输入；仅登记 `episodeId`，没有将新版本自动关联具体 `DramaShot`、人物/场景资产或 `VideoSegment`，也没有验证画布刷新后的这些绑定。 |
| 镜头面板 `gptImageGenerator` | 通过通用 `/api/ai/media/generate` 接收图片，再由 `dramaCanvasShotPanel.vue` 保存一个新的 `DramaAsset`、版本编号及 `shotId`，可手动采用为首帧、尾帧或参考图，保存后回读。 | 该通用按钮未走 `nativeGptImage` Plan/创作者审批/一次性消费；版本表示为多个资产的递增 `version`，与 MCP 链路的单资产 `imageVersions` 不统一；`VideoSegment` 关联仍需独立步骤。 |

`apps/server/src/utils/mcp/tools.ts` 已有 `createDramaAssetImageVersion`、`updateShot`、`updateVideoSegment` 等业务入口，`updateVideoSegment` 支持 `referenceAssetIds`、`referenceInputs`、`shotIds`。后续应复用这些语义和稳定 ID，不另造平行画布 JSON 写入。图片节点的图像输出不自动代表 Drama/H3 可用的首帧或参考图已绑定。

## 5. 根因与结论

当前无法完成“原生 GPT **会员**生图”的主因是执行通道：OAuth 登录成功但旧 Provider 依赖未公开 `backend-api` 与非 SIWC 保证的账户字段；官方 SIWC 预览明文禁止 `image_generation` 工具。另一个独立问题是 UI 通用生成路径绕过 `nativeGptImage` 审批门禁；即使换成合法图片 Provider，也须先统一安全编排。参考图和多图能力、完整资产/镜头/片段绑定、端到端回读仍待设计与验证。不得将已认证、静态模型选项或 14 项既有测试写成真实会员图片生成通过。
