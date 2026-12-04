# Toonflow 阶段 3.4：原生节点 MCP 端到端 Mock 验收

日期：2026-12-04（公司电脑）  
开发目录：`D:\codex\toonflow-phase3-company`  
分支：`codex/phase3-native-gpt-image`  
HEAD：`9f726a1ae76c43a1543cb809e77990dfc5355548`

## 验收结论

**整体状态：BLOCKED，未完成 MCP 端到端 Mock 生图闭环。** 测试 Compose 已从当前工作区源码构建并仅更新 `toonflow-phase3-test`。测试卷、网络及端口隔离正确，Web 首页返回 HTTP 200，SQLite `PRAGMA quick_check` 返回 `ok`。正式容器保持运行且未触碰。

当前有两个独立阻塞：

1. 更新测试容器后，Codex Desktop 中的 `mcp__toonflow_phase3_test` 工具连接返回 `Transport closed`。工具目录曾成功读取，但重连后无法继续执行工具。按 MCP 验收要求，没有改用后端 API 代替真实 MCP 调用。
2. 源码没有实现 Mock Provider 或合成 PNG 的执行适配器。Compose 中的 `TOONFLOW_NATIVE_GPT_IMAGE_MODE=test` 仅限制 nativeGptImage 项目注册与 Plan 等操作只能在 test 环境使用，不会模拟媒体 Provider。当前 GPT 会员 Provider 在网络请求前明确抛出 503，真实执行被安全禁用。

因此没有创建/修改画布节点，没有准备或批准 Plan，没有生成或保存图片，也没有修改 DramaAsset、DramaShot、VideoSegment、G2 审核或画布数据。本轮未提交真实 GPT 图片或 H3 视频任务，未消耗 GPT 额度。

## 1. 源码检查结果 — PASS（静态检查）

- 当前分支、HEAD 与工作区状态已记录。开始和结束检查均为 `codex/phase3-native-gpt-image` / `9f726a1ae76c43a1543cb809e77990dfc5355548`。
- 阶段 3.3 的 Drama `dramaNode` Plan 解析、节点状态、媒体任务调用及 Drama 图片结果关联代码存在。`nativeGptImage` MCP 分支实现 `prepare / execute / status`，执行链复用现有 `mediaTasks.start` 和 `gptImageSubscription`，回写使用现有 DramaWorkspace 方法；本阶段没有复制或新建生图 Provider。
- `apps/server/src/utils/gptImageSubscription.ts` 的 `assertSubscriptionImageExecutionSupported()` 无条件以 503 阻止会员图片执行；MCP `execute` 在进入提交分支前也调用相同门禁。由此确认当前源码不会向 GPT 图片接口提交请求。
- `apps/server/src/utils/nativeGptImage.ts` 的 test-mode 检查用于隔离 Plan 和测试项目操作；源码搜索未发现 Mock Provider、Mock PNG 响应或 Mock 媒体任务执行器。因此 `TOONFLOW_NATIVE_GPT_IMAGE_MODE=test` **不是 Mock 开关**。
- 工作区已有的所有未提交文件均保留，未 reset、clean、stash 或覆盖。Compose 文件原先已有未提交修改，本轮只读取并使用它进行测试服务构建，没有再编辑 Compose 或业务源码。

## 2. Docker 部署与隔离 — PASS

执行的更新命令仅针对测试服务：`docker compose -f composePhase3Test.yaml up -d --build --no-deps toonflowPhase3Test`。

| 检查项 | 实际结果 |
| --- | --- |
| Compose 项目 | `toonflow-phase3-test` |
| 测试容器 | `toonflow-phase3-test`，运行中 |
| 测试数据卷 | 唯一挂载 `toonflow_phase3_test_data` → `/app/data` |
| 测试网络 | `toonflow_phase3_test_network` |
| Web 端口 | `127.0.0.1:3001` → 容器 `3000` |
| OAuth 回调端口 | `127.0.0.1:1456` → 容器 `1456` |
| 首页 | `http://127.0.0.1:3001/` 返回 HTTP 200 |
| SQLite | 测试数据库只读检查 `PRAGMA quick_check` → `ok` |
| 正式容器 | `toonflow-toonflow-1` 仍运行，挂载 `toonflow_toonflowData`，端口 `127.0.0.1:3000`；本轮未更新或重启 |

测试容器没有挂载正式数据卷；正式容器没有挂载测试数据卷。未删除、清空或重建数据卷。

Compose 中的 1456 实际是 GPT OAuth 回调端口，不是 Codex MCP 的端口映射。容器 `/api/mcp/status` 返回 MCP 已启用、内部应用来源 `http://127.0.0.1:3000`、运行配置端点 `http://127.0.0.1:10588/mcp`，并且错误字段为空。1456 不应被误认为 MCP HTTP 端口，也没有为此改动端口配置。容器更新后 Codex Desktop 的工具传输层仍然报告已关闭，故当前不能据此认定 MCP 连接验收通过。

## 3. Codex MCP 工具目录 — PASS（已读取目录）

更新容器前，当前 Codex Desktop 会话通过测试 MCP 服务成功读取 50 项工具目录：

`addCanvas`、`addNode`、`applyCanvasBatch`、`applyDramaBatch`、`connectNodes`、`createCharacter`、`createCharacterLook`、`createDramaAsset`、`createDramaAssetImageVersion`、`createDramaProject`、`createEpisode`、`createScene`、`createScriptVersion`、`createSeason`、`createShot`、`createVideoSegment`、`editNode`、`findCanvasNodes`、`getAppState`、`getCanvas`、`getCanvasEdges`、`getCanvasNodes`、`getDramaAssets`、`getDramaCharacter`、`getDramaNextActions`、`getDramaProject`、`getDramaReviewStatus`、`getEpisode`、`getEpisodeScenes`、`getEpisodeScripts`、`getEpisodeShots`、`getEpisodeVideoSegments`、`getNodeTools`、`listDramaProjects`、`nativeGptImage`、`openDramaCanvas`、`renameNodes`、`saveEpisodeDraft`、`submitDramaReview`、`switchCanvas`、`updateCharacter`、`updateCharacterLook`、`updateDramaAsset`、`updateDramaProject`、`updateEpisode`、`updateScene`、`updateShot`、`updateVideoSegment`。

目录包含原生画布节点、Drama、资产/图片版本、VideoSegment 和 `nativeGptImage` 工具。`nativeGptImage` 参数目录支持 `prepare`、`execute` 和 `status`。工具目录读取证明工具已注册，不代表容器重建后的工具调用成功。

## 4. MCP 实际调用记录 — BLOCKED

- 容器更新前，`getAppState` 曾成功返回测试连接 ID `951b9a54-8c6c-42e2-9112-db901ddfb061`、工作目录 `/app/data/workspaces/myProject` 和当前画布文件名。
- 测试容器重建后，通过当前 Codex Desktop MCP 工具调用 `getAppState` 返回 `Transport closed`；重新加载测试网页后仍然如此。后续没有调用 `getCanvas`、`getCanvasNodes`、Drama 读取工具或任何写入工具。
- 因此，本阶段没有通过 MCP 实际读取 DramaShot、参考图版本、VideoSegment，也没有通过 MCP 创建节点、修改参数、连接节点或读取刷新后的节点。
- 没有用直接 HTTP API、数据库写入或浏览器操作替代 MCP 验收。

## 5. Mock Provider 调用次数 — NOT TESTED

Mock Provider 尚未实现，因此没有可被调用的 Mock 生图执行路径；Mock Provider 调用次数为 **未测试**。本轮 `nativeGptImage.execute` 调用次数为 0，真实 Provider 网络调用次数为 0，图片生成接口访问次数为 0，H3 任务提交次数为 0。GPT 会员额度消耗为 0。

开始 Mock 任务前还需在测试环境提供受限的合成响应路径，并让它经过现有 Plan 审批、一次性消费、额度、幂等/并发及 UNKNOWN 状态门禁。不能把现有 test-mode 环境标志视为已存在的 Provider Mock。

## 6. 图片保存结果 — NOT TESTED

没有 Mock PNG 响应，也没有启动媒体任务，因此没有保存图片文件、记录路径或 SHA-256。

## 7. DramaAsset 与图片版本关联 — NOT TESTED

阶段 3.3 源码中存在通过 DramaWorkspace 登记图片版本并更新当前版本的回写方法，但本轮没有运行它。没有新建 DramaAsset 或图片版本；没有重复版本去重结果可报告。

## 8. DramaShot、VideoSegment 与画布关联 — NOT TESTED

本轮没有修改 DramaShot 首帧/图片引用、VideoSegment 图片引用或无限画布节点，也没有读取和对比关联 ID。

## 9. 页面刷新及持久化回读 — BLOCKED（MCP 回读未完成）

浏览器已打开并刷新 `http://localhost:3001/#/workspace`，测试页面能够显示隔离的合成参考图验收项目。该视觉检查不能证明图片生成后的数据库关联和画布数据已持久化；本轮没有生成结果，因此没有项目 ID、画布/节点 ID、DramaAsset ID、imageVersionId、VideoSegment ID、Plan ID、图片路径/SHA-256 或 G2 状态的本轮回读结果。容器重建后的 Codex MCP 刷新回读因传输关闭而受阻。

## 10. 重复提交与恢复 — NOT TESTED

本轮没有创建 Plan 或任务，没有重放稳定 ID，没有登记版本或同步画布，所以无法验证重复 Plan、重复版本、重复任务、重复扣额或未知状态恢复。阶段 3.3 单元 Mock 测试结果不等同于本阶段要求的隔离容器内 MCP 端到端测试。

## 11. 审核状态 — PASS（未绕过门禁）

没有创建或批准 Plan，没有伪造创作者审批，也没有自动通过 G1–G4 或图片生成后的 G2 审核。只读检查发现测试库的 nativeGptImage Plan 和项目登记记录数均为 0；因此没有可报告的本轮 Plan 审批状态。之后若 Mock 路径需要创作者确认，将在审批界面停下并等待创作者手动操作。

## 12. 未解决问题 — BLOCKED

1. **恢复 MCP 传输**：容器更新后 Codex Desktop 测试 MCP 工具为 `Transport closed`。需要创作者手动重启 Codex Desktop，再重新读取当前测试 MCP 工具目录和连接状态。重启后仍失败时再诊断连接配置；不要改用 1456 OAuth 回调作为 MCP 端口。
2. **缺少隔离 Mock 执行器**：`test` 模式没有合成 Provider。需要在原有媒体任务调用链里提供仅测试环境可用的 Mock 结果，并确认生产配置不能启用或访问该 Mock。不得创建第二套生图引擎，也不能因此解开当前真实会员 API 的执行禁用。
3. **创作者审批尚未进行**：Mock Plan 生成后如进入人工审批节点，必须暂停等待创作者批准，不得自动批准。
4. **端到端资产验收未运行**：在上述问题解除后，才可通过 Codex MCP 完成 DramaShot/参考图片读取、Mock 执行、DramaAsset 图片版本与 VideoSegment 关联、画布同步及刷新回读。

## 后续续作入口

创作者重启 Codex Desktop 后，在本测试项目会话继续。第一步重新调用 `getAppState` 并读取最新工具目录；连接恢复后，继续前应先实现并核对测试专用 Mock Provider，再通过 MCP 逐步执行验收。人工审批前停下等待创作者。正式容器、正式数据卷及正式授权均不参与。

本阶段未修改正式环境、MCP 配置、H3 工作流或正式授权；未提交 Git、未推送 GitHub。除本报告外，所有既有未提交修改保持原状。
