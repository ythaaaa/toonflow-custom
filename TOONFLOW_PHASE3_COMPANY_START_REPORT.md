# Toonflow 阶段 3——公司电脑开发启动报告

检查日期：2026-12-04（Asia/Shanghai）

## 结论

- 已在独立目录 `D:\codex\toonflow-phase3-company` 克隆 `codex/phase3-native-gpt-image`，没有覆盖两个旧工作区。
- 本次检查时 GitHub 开发分支和新目录 HEAD 均为 `9f726a1ae76c43a1543cb809e77990dfc5355548`。阶段 3 安全加固提交 `0a2f659ce711cfeb923b124f60dbff89abdceb13` 位于当前分支历史中。`master` 仅读取远程 SHA `21ffd8befda115bc12df63842a76782de8c32db9`，没有切换或修改。
- 本机 Git、Bun、Node、Docker CLI 和 Codex CLI 可用；Docker Desktop Linux Engine 当前不可连接，因此正式容器、数据卷及其内的会员授权、Provider、AutoDL/H3 配置无法核实，也没有执行测试环境部署。
- 独立测试 Compose 可成功展开，数据只挂载到测试专属命名卷，网络独立，端口仅绑定回环地址。没有构建或启动容器。
- 源码清单有 50 个 Toonflow MCP 工具；本机 Toonflow MCP 配置当前指向正式容器 `toonflow-toonflow-1`。由于容器服务不可达，当前实际发现的工具数无法确认；本轮没有修改 Codex 配置。
- 没有提交 GPT 会员生图或 H3 视频任务，没有复制任何 settings、会员授权或凭证，没有操作或删除 Docker 数据卷。

## Git 与开发环境

| 项目 | 检查结果 |
| --- | --- |
| 新开发目录 | `D:\codex\toonflow-phase3-company`，原先不存在，已按指定分支克隆 |
| 当前分支 | `codex/phase3-native-gpt-image` |
| 当前 HEAD | `9f726a1ae76c43a1543cb809e77990dfc5355548` |
| GitHub 开发分支最新 SHA | `9f726a1ae76c43a1543cb809e77990dfc5355548`，复查时与 HEAD 一致 |
| GitHub master SHA | `21ffd8befda115bc12df63842a76782de8c32db9`，只读查询 |
| 阶段 3 安全提交 | `0a2f659ce711cfeb923b124f60dbff89abdceb13`，已确认是当前 HEAD 的祖先提交 |
| 克隆后工作区 | 干净；报告文件为本轮新增，未提交 |
| 本机工具 | Git 2.55.0、Bun 1.4.3、Node v24.18.0、Docker CLI 29.9.3、Codex CLI 0.149.1 |
| 依赖/构建 | 新目录尚未安装依赖；本轮未运行安装、类型检查、构建或自动化测试 |

旧工作区只做了 Git 状态只读计数，随后保持原样：

| 旧工作区 | 分支 | 未提交状态条目数 |
| --- | --- | ---: |
| `D:\codex\phase2-clean-release\toonflow-m4606` | `release/ai-director-phase2-clean` | 2 |
| `D:\360MoveData\Users\Administrator\Desktop\toonflow\toonflow-m4606` | `codex/phase2-g1-g4-review` | 11 |

本轮未清理、切换或覆盖旧工作区，也未执行 `reset`、`clean`、Docker prune 或卷删除。

## 阶段 3安全加固代码核对

用户指定的 `TOONFLOW_PHASE3_SECURITY_HARDENING_REPORT.md` 不在当前克隆、两个旧工作区根目录或当前分支跟踪文件中。以下结论依据实际源码、`toonflowPhase3Handoff.md`、`TOONFLOW_AI_DIRECTOR_PHASE3_ACCEPTANCE.md` 和 `composePhase3Test.yaml`；历史运行结论与公司电脑状态分开记录。

| 检查项 | 实际实现核对 |
| --- | --- |
| 原生 GPT 会员生图工具 | `apps/server/src/utils/mcp/tools.ts` 注册单一 `nativeGptImage` 工具，只接受 `prepare`、`execute`、`status`。限制到已登记测试项目、项目所属 Drama 画布与剧集、`remote-imageGenerationNode`、`gptImageSubscription`、实时模型目录中的模型、单张图片、允许的画幅/尺寸/质量，且要求无输入参考连线。准备和执行前会核对会员授权状态；不会暴露通用节点生图函数。 |
| 创作者批准 | Toonflow 页面通过明确确认框展示服务端计划的完整提示词、项目/节点、Provider/模型、数量、画幅、分辨率、质量、参考版本和额度影响。服务端通过 `authorizeCreator` 校验登录身份，并校验项目所有者或管理员权限；仅 `PREPARED` 且未过期的计划可批准。计划有效期 15 分钟，批准有效期最多 5 分钟。MCP 清单的 `creatorApproval` 组为空。 |
| 批准一次性消费 | SQLite/MySQL 都在事务中把审批记录与当前 `bindingHash` 绑定，以唯一 `planId`、`consumedAt` 和计划状态条件更新保护消费。领取执行槽、消费批准、把计划改为 `EXECUTING` 在同一数据库事务内完成。 |
| 参数变更失效 | 绑定摘要覆盖提示词、项目/目录、节点、Provider、模型、数量、尺寸、画幅、质量、参考版本及 Drama 关联。执行时还会重新读取节点、配置、模型目录、连线和授权状态；变化后取消计划或拒绝执行。 |
| 全局额度 | Compose 设置 `TOONFLOW_NATIVE_GPT_IMAGE_MAX_SUCCESSFUL=1`。数据库维护单一 `successfulCount` 和 `activePlanId`，条件更新限制同时只有一个执行计划，成功后累计额度。源码允许环境变量配置 1–100；部署时必须保留测试 Compose 中的 `1`。 |
| 稳定 Project ID | 登记以 Drama 项目的稳定 `projectId` 为键，并绑定测试环境 ID、规范化真实目录的哈希及登记创作者。已有项目若环境、目录或所有者不同，不能覆盖登记。 |
| Plan 持久化 | SQLite/MySQL 均保存完整计划 payload（含提示词和参数）、状态、上游任务 ID、输出路径和更新时间，并对 `(projectId, nodeId)` 设置唯一约束。计划状态与环境身份可在服务重启后恢复。 |
| UNKNOWN 恢复 | `status` 读取既有节点任务与输出；`UNKNOWN` 不满足执行所需的 `APPROVED` 状态，不能再次 claim 或重提任务。已有图片结果可通过稳定资产/版本/审核请求 ID 幂等补录；失败或响应不确定时会提示只查询原任务。 |
| 并发保护 | SQLite 使用立即事务和条件更新；MySQL 使用 InnoDB 事务、行锁及额度条件更新。现有测试使用同一临时 SQLite 数据库的两个连接并发 claim，断言最多一个成功。MySQL 尚无真实数据库并发集成验证。 |

主要实现位置：`apps/server/src/utils/nativeGptImage.ts`、`apps/server/src/utils/mcp/tools.ts`、`apps/web/src/lib/mcpControl.ts`、`apps/server/src/routes/nativeGptImage/`、`packages/multiTenant/db/sqlite.ts`、`packages/multiTenant/db/mysql.ts`、`packages/multiTenant/db/schema.ts`。

## 独立 Compose 与自动化测试

`docker compose -f composePhase3Test.yaml config --format json` 已成功展开。展开结果确认：

- Compose 项目：`toonflow-phase3-test`。
- 容器：`toonflow-phase3-test`；镜像：`toonflow-phase3-test:phase3`。
- 唯一数据挂载：命名卷 `toonflow_phase3_test_data:/app/data`；无宿主机目录绑定，也未出现正式卷 `toonflow_toonflowData`。
- 独立网络：`toonflow_phase3_test_network`。
- 端口仅绑定 `127.0.0.1:3001->3000` 和 `127.0.0.1:1456->1455`。
- 测试模式已启用，成功生图上限为 1。

本轮没有运行 `build` 或 `up`。Docker CLI 连接 `desktop-linux` 时无法访问 `dockerDesktopLinuxEngine` named pipe；因此不能据此确认主机上是否已有同名测试资源，也不能读取正式容器或卷。Docker 相关进程未运行，3000、3001、1455、1456 端口当前未见监听。

当前 `apps/server/src/utils/nativeGptImage.test.ts` 静态包含 14 个 `test()` 用例、48 处 `expect()` 调用点，覆盖未批准/过期批准、参数绑定、单次消费、取消、全局限额、双连接竞争、重启恢复、UNKNOWN 拒绝重试、项目登记边界、Compose 隔离和稳定图片版本去重。本机没有运行这些测试。交接文档记录的“14 项通过、58 个断言”和 SQLite 并发通过属于历史开发环境结果，与本机实测无关；其 58 与当前源码的 48 处调用点不一致，本轮未尝试解释或重现该差异。

## 公司电脑 Docker、授权、Provider 与 H3 状态

- Docker CLI 已安装，但 Docker Desktop Linux Engine 不可连接，`docker ps`、Compose 项目和卷列表均无法读取。不能判断正式 Toonflow 容器是否仍在运行，也不能确认原有卷清单或挂载内容。
- Codex MCP 配置里 Toonflow stdio 项指向 `docker exec ... toonflow-toonflow-1 ...`，这只能确认配置目标名称，不能代替 Docker 容器状态检查。
- 正式卷中的 GPT 会员授权状态、Provider 配置及 AutoDL/H3 工作流当前无法只读核验。未读取、复制或改写任何 settings、Token、Cookie、API Key 或会员授权信息；也未读取旧工作区的 `data` 内容来冒充正式容器状态。
- 没有发现本机 Toonflow 相关进程，相关端口未监听；由于 Docker Engine 不可用，这不能证明正式卷或容器不存在。

## Codex MCP 状态与 50 项迁移方案

`codex mcp list` 显示本机 Toonflow MCP 配置项处于 enabled，stdio 命令连接现有正式容器 `toonflow-toonflow-1`。实际工具发现依赖该容器，本轮未能连接验证当前可用工具数量。

仓库清单 `codexBridge/toonflowMcpTools.json` 明确包含 50 项：18 项只读、30 项写入、1 项审核提交、0 项创作者审批、1 项媒体生成（仅 `nativeGptImage`）。这是代码清单计数，不是本机在线发现计数。

当前不应对现有 `toonflow` 项执行 `scripts/updateToonflowCodexMcp.ps1`：该脚本只改其 `enabled_tools`，不会改 command/args；而本机现有 command 指向正式容器。部署并核对隔离服务后，迁移步骤应为：

1. 从测试服务自己的 Toonflow 设置取得 stdio 配置，不猜测 runtime 路径或复用其他电脑参数。
2. 备份本机 Codex 配置，新增独立的 `toonflowPhase3Test` 项并指向测试容器，保留现有正式 `toonflow` 项。
3. 仅向测试项配置清单中的 50 个明确工具，确认无删除、H3、通用媒体生成或创作者审批工具。
4. 由创作者正常重启 Codex Desktop，在内置 MCP 中核实完整 50 项和权限边界；不要以外部 MCP 客户端结果替代。

本轮没有修改 Codex MCP 配置，也没有强行重启 Codex。

## 数据库并发测试方案

现有 SQLite 双连接竞争测试已覆盖同一计划同时 claim 时只能有一个请求成功。后续 MySQL 验收应使用独立临时 MySQL 8 数据库和专属测试卷，不连接正式数据库：

1. 由两条独立数据库连接同时 claim 同一已批准计划，确认只返回一个成功结果，且批准只消费一次。
2. 对两个不同计划并发 claim，确认全局 `activePlanId` 只容纳一个计划；成功后达到配置上限时，另一计划仍无法 claim。
3. 覆盖明确失败后的槽位释放、成功计数、服务重启后计划恢复，以及 UNKNOWN 状态只能查询不能重提。
4. 读取数据库结果核对审批消费时间、计划状态和额度记录；清理只针对本次临时数据库，且须先确认数据归属。

当前源码没有 MySQL 并发集成测试，本轮未创建测试代码、未启动数据库、未写入或删除数据库记录。

## 原生 GPT 会员生图验收准备与未完成项

代码路径已准备好在隔离服务中执行 `prepare`、创作者单次批准、`execute` 和 `status`；但公司电脑当前会员授权、Provider 模型和 AutoDL/H3 配置无法核实，Docker 服务也未启动。因此本轮没有真实图片任务、H3 视频任务，也没有本机 UI 或 G1–G4 业务结果。

后续验收应在测试服务与测试卷启动并复核挂载后，由创作者使用该电脑自己的正常认证，在合成测试项目/画布中核对完整计划；如另行决定执行真实会员图片任务，必须由创作者在 Toonflow 明确批准单次计划，并保持测试环境累计成功上限为 1。结果只通过 `status` 查询原任务并核对图片版本和 G2 待审核记录，不能因状态未知重提。H3 本阶段不提交。

仍未完成：正式 Docker 容器及原有卷清点；公司电脑会员授权、Provider、AutoDL/H3 状态核验；测试 Compose 实际构建与启动；测试 MCP 内置工具发现；MySQL 真实并发集成；隔离项目、Drama 关系、G1–G4 及原生生图/版本回写验收；本机 typecheck/build。

## 下一步部署顺序

1. Docker Desktop Engine 可用后，先只读确认正式容器和卷挂载；确认测试端口空闲，并检查 `toonflow_phase3_test_data` 若已存在时的归属，不删除或覆盖未知卷。
2. 再次展开并审阅 `composePhase3Test.yaml`，确认只使用该测试卷、测试网络及回环端口；随后仅使用该文件执行测试镜像 build/up，并通过 `docker inspect` 复核测试资源与正式资源相互隔离。
3. 在独立临时 MySQL 8 数据源上安排并发验收，不连接正式库、不增加真实业务数据。
4. 按上文添加独立 `toonflowPhase3Test` MCP 项并验证 50 项工具发现，避免更改现有正式 `toonflow` 项。
5. 完成会员授权与 Provider 的状态核对后，再准备合成测试计划；本轮不提交 GPT 生图或 H3 任务。

