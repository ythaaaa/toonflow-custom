# Toonflow AI Director 家用电脑续作说明

更新时间：2026-12-04
用途：从公司电脑切换到家庭电脑后，在同一开发分支继续阶段 3。

## 公司电脑当前项目状态

- 项目目录：D:\codex\toonflow-phase3-company
- 当前分支：codex/phase3-native-gpt-image
- 本交接生成时最新源码检查点 SHA：17bd4e6bd741dfee284a8febf906ad4abce1dd32
- 检查点提交：feat(native-image): checkpoint phase 3 company work
- GitHub：ythaaaa/toonflow-custom，分支 codex/phase3-native-gpt-image
- 推送前远程分支 SHA：9f726a1ae76c43a1543cb809e77990dfc5355548。源码检查点和本交接文件随后会普通推送到该分支。
- 本文件将作为源码检查点之后的交接提交。家庭电脑检出后运行 git rev-parse HEAD 可获得包含本文件的分支最新 SHA。
- 当前 MCP 工具清单为 50 项。最近一次只读 MCP 调用看到 1 条测试页面连接：connectionId 1f785c95-a6cb-4877-8eac-9bc26d018eeb，目录 /app/data/workspaces/myProject。
- 当前活动 Canvas ID：dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json。画布1.json 是空白画布，0 节点、0 连线；Drama 测试画布有 9 节点、6 连线。测试 DramaProject ID 是 963548e0-1c3e-4b55-9b37-486d2d4bdf30。
- 最近实际只读审计保存在 TOONFLOW_CANVAS_IDENTITY_AUDIT.md；刷新重连问题和前置条件见 TOONFLOW_PHASE3_4_MCP_PAGE_CONNECTION_REPORT.md。

## 本检查点保存的成果

修改的现有源码：

- apps/server/src/router.ts：注册原生生图相关路由。
- apps/server/src/utils/gptImageSubscription.ts：更新 ChatGPT OAuth 请求和 ID Token 校验；图片执行仍由能力门禁阻止。
- apps/server/src/utils/mcp/tools.ts：原生生图 Plan、Drama 关联及测试模式固定 PNG Mock 状态恢复逻辑。
- apps/server/src/utils/nativeGptImage.ts：扩展 Plan 绑定摘要、去重和状态字段。
- apps/web/src/components/drama/gptImageGenerator.vue：显示生图能力状态、MCP Plan 和审批信息。
- apps/web/src/lib/mcpControl.ts：为 Mock 审批显示明确的本地固定 PNG 提示，仍保留创作者确认。
- apps/web/src/pages/workspace/panels/canvas/components/dramaCanvasShotPanel.vue：连接镜头面板和稳定的 GPT 图片节点 ID。
- packages/multiTenant/db/schema.ts：扩展原生生图 Plan 的 Drama、参考版本和 Mock 字段。

新增源码：

- apps/server/src/routes/nativeGptImage/nodeStatus.ts：只读查询原生生图节点状态。
- apps/server/src/utils/nativeGptImageDrama.ts：读取 DramaShot 参考版本，并将结果关联到 DramaAsset、DramaShot 和 VideoSegment。

自动化测试：

- 修改现有 apps/server/src/utils/nativeGptImage.test.ts，覆盖 Plan 持久化、Drama 镜头/参考版本读取、Mock 图片回写去重和真实订阅图片能力门禁。测试代码已随检查点保存，本次跨电脑同步没有运行测试。
- 固定 1×1 PNG Mock 以字节常量存在源码和该测试中，没有单独的 PNG、图片、视频或截图文件。

测试环境配置：

- composePhase3Test.yaml 修正测试回调端口映射和环境变量。此配置只指向 toonflow-phase3-test，不包含正式服务地址或数据卷。

已保存的阶段报告与技术文档：

- TOONFLOW_CANVAS_IDENTITY_AUDIT.md
- TOONFLOW_PHASE3_1_API_COMPATIBILITY.md
- TOONFLOW_PHASE3_1_IMPLEMENTATION_PLAN.md
- TOONFLOW_PHASE3_1_SOURCE_AUDIT.md
- TOONFLOW_PHASE3_1_UI_DESIGN.md
- TOONFLOW_PHASE3_2_EXISTING_GPT_IMAGE_REUSE_AUDIT.md
- TOONFLOW_PHASE3_3_NATIVE_PROVIDER_INTEGRATION_REPORT.md
- TOONFLOW_PHASE3_4_MCP_PAGE_CONNECTION_REPORT.md
- TOONFLOW_PHASE3_4_NATIVE_NODE_E2E_ACCEPTANCE.md
- TOONFLOW_PHASE3_COMPANY_START_REPORT.md
- TOONFLOW_PHASE3_COMPANY_TEST_DEPLOYMENT_REPORT.md
- toonflowPhase3DockerDiagnosticReport.md
- toonflowPhase3OauthFixReport.md

报告中的 Docker 部署记录属于此前时间点；本次新构建的测试镜像没有部署到运行中的容器。后续状态以较新的 MCP 连接报告和本交接说明为准。

## 已完成的功能与边界

- 建立了测试环境的原生图片 Plan、项目隔离、一次性执行额度、创作者审批和 UNKNOWN 状态保护逻辑。
- 为阶段 3.4 Mock 路径加入固定 PNG 本地输出，以及同一 Plan 的结果恢复和幂等登记逻辑。
- 加入 DramaShot 提示词、图片参考版本、DramaAsset 版本、镜头参考图和 VideoSegment 关联逻辑。
- 加入节点 Plan/审批状态展示及 nodeStatus 只读接口。
- 修复了测试 Compose 的 GPT Image OAuth 回调端口配置。
- 50 项 MCP 工具清单保持不变；没有开放删除或创作者审批 MCP 工具。
- 真实订阅图片生成当前明确不受支持，源码会在发出图片请求前阻断；本检查点没有提交真实 GPT 生图或 H3 视频任务。

## 尚未完成

- 阶段 3.4 Mock 端到端验收未完成。Mock Plan、输出写盘、DramaAsset 版本登记、VideoSegment 关联、画布同步、刷新回读、稳定 ID 去重和 UNKNOWN 恢复均未作为完整 MCP 流程执行。
- 测试数据库此前只读检查结果为 adminConfigured=false、registeredNativeProjects=0。需测试创作者在测试环境完成身份初始化和既有审批，不能绕过门禁。
- 页面曾出现刷新后连接丢失。最近画布身份审计时页面连接已恢复，但刷新后的稳定重连尚未重新证明。历史 Chrome CDP Emulation.setFocusEmulationEnabled 超时不是已确认的 MCP 故障根因。
- 本地执行的 server/web typecheck 有失败：缺少生成文件 .hutch/devkit/api/config/ElectrobunConfig；web 还有既存的面板和 canvas 类型错误。之前的 Docker 构建通过不等于完成了阶段 3.4 功能验收。
- 测试镜像曾成功构建为 sha256:0203ef7a0e717cec38755433272bcedac37d4a886149441eb63af63e9c10c768；运行容器仍使用 sha256:f3b440bc8b01b7c11c5d6f7ca776ff4ba1ffe1549d3d0982ca2a0216626a7bc0。不要假定运行容器已经包含最新源码。

## 家庭电脑下一步任务

1. 拉取本分支并检查工作区与 HEAD，确认 SHA 和 GitHub 一致。
2. 重新检查只读 MCP getAppState、50 项工具清单、活动测试目录及 Canvas ID；不要切到画布1，也不要新建测试项目或画布。
3. 在测试页面验证刷新后连接能够恢复。若连接为空，沿同源 SSE 注册流程检查页面网络/控制台状态；不要把 CDP 超时直接认定为 MCP 故障。
4. 由测试创作者在测试环境完成管理员/项目注册及已有审批前置条件。身份凭证不要放入 Git 或交接文档。
5. 比较容器镜像 ID 后，仅在阶段 3.4 验收需要时更新 toonflow-phase3-test。不要操作正式容器或正式数据卷。
6. 使用 Codex 内置测试 MCP 执行固定 PNG Mock 流程，记录 Plan、UNKNOWN 恢复、DramaAsset 版本、DramaShot/VideoSegment 关联、画布同步和刷新后回读证据。
7. 只有用户另行授权后才进入真实图片或 H3 视频相关工作；当前阶段不调用真实 Provider。

## 家庭电脑项目目录与同步命令

建议的独立工作目录：

    D:\codex\toonflowPhase3Home

首次克隆：

    git clone --branch codex/phase3-native-gpt-image --single-branch https://github.com/ythaaaa/toonflow-custom.git D:\codex\toonflowPhase3Home
    Set-Location D:\codex\toonflowPhase3Home
    git rev-parse HEAD
    git status --short --branch

已有克隆且工作区干净时：

    Set-Location D:\codex\toonflowPhase3Home
    git status --short --branch
    git fetch origin codex/phase3-native-gpt-image
    git switch codex/phase3-native-gpt-image
    git pull --ff-only origin codex/phase3-native-gpt-image
    git rev-parse HEAD

如果家庭电脑工作区有未提交内容，先列出并保存自己的修改，再同步；不要用强制覆盖命令。同步目标始终是 codex/phase3-native-gpt-image，不切换到 master。

## 不要重复执行

- 不重复创建“阶段3参考图片绑定验收”项目、第二张 Drama 画布或同名素材；已完成只读身份核查。
- 不重复运行以前已完成的 OAuth 协议排查或在家庭电脑重新提交登录信息；交接文件不含 OAuth Token。
- 不重置、清理或覆盖现有测试数据库、workspace、settings.json 或项目文件。
- 不重复执行任何已经进入 UNKNOWN/执行中的 Plan；先读取原 Plan 状态，不得盲目重发。
- 不运行真实 GPT 生图或 H3 视频生成，不在本阶段连接正式 Docker 环境。
- 不执行 git reset、git clean、git stash、强制推送或 master 分支操作。
