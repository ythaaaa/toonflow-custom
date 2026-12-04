# Toonflow 阶段 3.1 实施计划

状态：供创作者审核，**本轮不实施**。最高优先级决策：官方 [SIWC 预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) 明确不支持 `image_generation`。在该限制未变化时，不能交付“以 ChatGPT 会员计划生成图片”。不得将普通 API Key 生图改称会员生图。实施前需创作者确认是否采用独立计费的普通 OpenAI API 路线；若坚持会员额度，本计划停在能力门禁和资产/界面准备阶段。

## 1. 建议四个开发阶段

| 阶段 | 目标与验收门槛 | 预计源码范围 |
| --- | --- | --- |
| P0 官方能力与执行门禁 | 服务端把 SIWC 图像能力标记为不支持；关闭旧 `backend-api` 生图入口，保留 OAuth 状态；UI 区分“已登录”和“可生图”。不调用上游图片接口。 | `apps/server/src/utils/gptImageSubscription.ts`、`apps/server/src/routes/gptImage/status.ts`、`packages/providers/src/media/gptImageSubscription.ts`、`apps/web/src/components/drama/gptImageGenerator.vue`、媒体 Provider 装配。 |
| P1 受支持图片 Provider 方案 | 创作者若选择普通 API：独立凭证/账务、能力清单、官方 Responses 图片工具适配；按文档处理顶层主模型、图片模型、参考图、流事件、失败/超时。Mock 通过后再单独审批一张真实图片验收。若无此决策，不启动 P1 执行部分。 | 图片 Provider、`apps/server/src/utils/media/provider.ts`、专属图片传输适配、相关设置/状态接口；仅在授权范围内改动。 |
| P2 安全任务与资产闭环 | 统一镜头面板和 MCP 到同一个服务端 `prepare → 创作者审批 → execute → status`；冻结参考版本与输出数量；保存原图、稳定图片版本，绑定人物/场景、DramaShot、VideoSegment 和节点，刷新后回读。迁移兼容既有资产记录，不覆盖旧文件。 | `apps/server/src/utils/nativeGptImage.ts`、`apps/server/src/utils/mcp/tools.ts`、`packages/multiTenant/db` 的现有任务模型、`@toonflow/drama-workspace`、画布/节点调用边界。确需 DB 结构变化时另行评审和显式迁移。 |
| P3 工作台与验收 | 按 UI 设计改造镜头面板，完整预览/审批/状态/结果采用；软件测试人员按下述矩阵验收 SQLite、模拟 Provider、刷新回读，MySQL 单独兼容验收；创作者批准后才进行真实单图验收。 | `apps/web/src/components/drama/gptImageGenerator.vue`、`dramaCanvasShotPanel.vue`、必要的共用能力视图与任务状态入口。 |

## 2. 目标数据流与接口语义

1. Codex 通过现有 MCP 读取剧本/项目，建立人物、场景、道具、镜头与视频片段草稿；创作者分别批准 G1 剧本、G2 资产、G3 分镜、G4 视频提示词。Codex 可以自动创建图片节点、整理提示词、选择有版本的参考图，但不得批准 G1–G4 或生图任务。
2. `prepare` 由服务端从实时节点和 Drama 记录读取最终参数与参考版本，产生稳定 `planId`、绑定摘要、预期 `assetId/imageVersionId`、目标 `shotId`、可选 `videoSegmentId`，创建草稿并持久化。若 Provider 未提供明确图片能力，直接拒绝。`GET /api/nativeGptImage/plan?planId=...` 返回创作者预览 DTO，不返回 Token。
3. 创作者在 Toonflow 页面经现有 `POST /api/nativeGptImage/approval` 批准冻结摘要；服务端记录审批者、过期时间。`execute` 条件领取一次性批准及全局槽位，再调用获准 Provider。Plan 状态由数据库原子转换；网络不确定时为 `UNKNOWN`，只能按原任务查询，不自动重发。建议把上游请求标识/响应标识持久化并与 `planId` 对齐；是否支持真正上游幂等键以官方 Provider 能力为准。
4. `status` 按原任务查询；完成后验证图片格式/大小/路径，原图以不覆盖方式保存，创建或复用相同稳定版本 ID，回读 DramaAsset、镜头首帧/尾帧/参考图、VideoSegment 参考用途/顺序及画布节点输出。文件与 SQL/Drama 清单不能假设单一原子事务；失败保留原图与 Plan，转待修复状态，不能再次生成。通过 G2 图片验收后，才允许进入 H3 视频计划；H3 提交仍需其自身审批。

现有接口 `GET /api/gptImage/status` 应扩展为身份与图片能力分离的只读状态；`POST /api/gptImage/login` 继续只负责 OAuth。现有 `nativeGptImage` MCP 三动作和审批接口可作为外形，不能让通用 `/api/ai/media/generate` 成为未审批旁路。`updateShot`、`updateVideoSegment`、`createDramaAssetImageVersion` 等现有能力优先复用。多租户默认 SQLite、MySQL 8.0 支持、ORM 与归属边界按 `.agent/multiTenantContext.md` 和 `.agent/multiTenant.md` 保持；当前测试库不为设计试验擅自切换 MySQL。

## 3. 软件测试方案（交由软测执行，项目不新增测试模块）

| 类别 | 用 Mock/隔离测试环境验证 |
| --- | --- |
| OAuth | 状态读取不泄漏秘密；有效/过期/撤销 Token；刷新轮换与并发单飞；Client ID 与用户 `sub` 匹配；失败时能力关闭。 |
| 兼容性 | SIWC 图片工具明确拒绝且无外发请求；普通 API 模拟 `image_generation_call`、`response.failed`、流中断和超时；认证、模型与账户能力按真实文档分离。 |
| 参数与参考 | 模型/尺寸/画质映射；不支持参数不显示/不提交；多张参考图保序、版本冻结、MIME/大小和工作区路径校验；数量等于批准数量。 |
| Plan/审批 | 创建、相同参数去重、变更失效、创作者身份与归属、批准摘要、一次性消费、重复提交拒绝、全局成功上限与并发槽位。 |
| 恢复 | SQLite 实际并发竞争；进程中断后 `EXECUTING/SUBMITTED/UNKNOWN` 恢复；UNKNOWN 只查原任务；MySQL 事务兼容单独验收。 |
| 回写 | 原始文件不覆盖；DramaAsset、稳定图片版本、人物/场景、DramaShot、VideoSegment、画布节点关联逐项回读；刷新/重启后保持；部分失败仅幂等补录，不重发上游。 |

仓库已有 14 项 `nativeGptImage.test.ts` 测试，主要覆盖任务安全与版本去重；需由软测评估并执行剩余验证。遵守仓库 `AGENTS.md`，开发本轮不新增测试模块、测试依赖或 CI 入口。不得以编译通过代替功能验收；未经创作者单独批准不发真实图片请求。

## 4. 风险与回退

- **政策阻断**：SIWC 会员图片生成在当前官方预览中不支持。回退为禁用会员执行按钮并明确提示；不得退回旧私有 URL。
- **计费误解**：普通 API 与 ChatGPT 会员计划不同。Provider、账务来源和预计消费在审批前分开显示；不可知额度明确写“不可获取”。
- **重复消费**：请求超时/进程崩溃保持 UNKNOWN 和槽位，按原任务核对；没有可信上游幂等保证时不自动重新提交。
- **部分回写**：生成成功后文件、SQL、Drama 清单和画布可能出现部分成功。保留原始文件及 Plan，使用稳定版本 ID 继续补录与回读；不删除任何旧资产或数据库记录。
- **隔离与迁移**：先在独立 3001/测试卷演进，保持 3000 和正式数据卷不变。任何 DB 迁移先备份、审查、在隔离库演练，失败保留现场；绝不通过删除重建恢复。

## 5. 推荐顺序与 H3 前置条件

先批准产品路线（会员能力等待官方开放，或独立 API 计费）→ P0 门禁 → P1 官方 Provider/Mock → P2 安全任务与资产闭环 → P3 工作台与软测 → 创作者另批真实单图验收。H3 自动化的直接阻碍是没有可执行的官方会员图片 Provider、参考图无法进入受限 Plan、生成图片尚未自动绑定镜头与 VideoSegment、刷新回读未验收。只有首帧/参考图版本稳定且审核通过，视频阶段才能可靠复用素材；本计划不修改 H3 Provider 或提交视频。
