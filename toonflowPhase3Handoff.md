# Toonflow AI Director 阶段3跨电脑续作说明

本文说明如何在另一台开发电脑继续阶段3安全验收。每台电脑都必须重新读取自己的 Git、项目、Docker、Provider、会员授权和 MCP 状态。不要把某台电脑的工作目录、测试项目、节点/资产 ID、运行配置、媒体或验收结果当作另一台电脑的现状。

## 阶段3安全加固基线

开发分支：`codex/phase3-native-gpt-image`
正式 master 基线：`21ffd8befda115bc12df63842a76782de8c32db9`
安全实现提交：`0a2f659ce711cfeb923b124f60dbff89abdceb13`

分支最新 HEAD 请在续作电脑执行 Git 检查后从 GitHub 读取，不要依赖文档中的旧 HEAD。

已实现的安全能力包括：

- 独立 `composePhase3Test.yaml`，使用测试专属 Compose 项目、容器、网络、命名卷和回环端口；测试服务的数据库和素材与任何既有 Toonflow 数据隔离。
- `nativeGptImage` 仅处理登记在测试环境的稳定 Project ID；检查环境、规范化工作区身份、Drama 项目、剧集、原生画布和节点关联。
- Plan 持久化完整提示词及参数摘要。创作者必须在 Toonflow 经认证界面查看计划并明确批准；服务端批准记录绑定计划和全部敏感参数，短时有效且只能消费一次。Codex 没有批准工具。
- 提示词、Provider、模型、数量、分辨率、画幅、Quality 或参考图片版本变化会使原批准失效。
- 持久化状态支持重启恢复。`UNKNOWN` 状态只能查询原节点任务及输出，不允许重新提交。
- 数据库事务、唯一约束及条件更新保护批准消费、执行 claim 和全局限额。隔离测试环境每次最多批准一张、最多一个进行中的任务、累计最多成功一次。
- 图片回写使用稳定版本 ID，DramaAsset 图片版本及 G2 待审核记录按稳定请求 ID 去重。
- 媒体生成白名单仅含受限的 `nativeGptImage`；没有通用节点函数、H3 视频生成、危险删除或 Codex 创作者审批权限。

历史验证结果：隔离镜像内 14 项自动化测试通过、0 项失败、58 个断言；SQLite 双连接并发 claim 测试通过；Docker 镜像构建成功。MySQL 事务实现尚未接入真实 MySQL 做并发集成验证。独立 `typecheck` 曾被缺失的本地 `.hutch` Electrobun 开发依赖阻断。以上均为阶段3开发克隆的历史结果，必须与续作电脑实际运行结果分开记录。

## 1. 检查续作电脑并安全获取代码

先记录当前计算机、用户名、仓库根目录、分支/HEAD、远程、未提交修改、Docker 容器/卷及 Codex 内置 MCP 工具数量。检查日志时不要输出 Token、Cookie、API Key、完整 settings 或会员授权内容。

在现有仓库中先运行：

```powershell
git status --short --branch
git rev-parse --show-toplevel
git rev-parse HEAD
git remote -v
```

保留原仓库的本地修改。识别 URL 为 `https://github.com/ythaaaa/toonflow-custom.git` 的实际 remote 名称后再 fetch：

```powershell
$phase3Remote = git remote | Where-Object { (git remote get-url $_) -eq "https://github.com/ythaaaa/toonflow-custom.git" } | Select-Object -First 1
if (-not $phase3Remote) { throw "找不到目标仓库 remote；停止，不猜测名称" }
git fetch $phase3Remote
git rev-parse "$phase3Remote/master"
git rev-parse "$phase3Remote/codex/phase3-native-gpt-image"
git log --oneline "$phase3Remote/master..$phase3Remote/codex/phase3-native-gpt-image"
```

若原仓库有任何未提交修改，不要在其中切换分支或覆盖文件；在旁边选一个尚不存在的目录克隆开发分支：

```powershell
$phase3Directory = Join-Path (Split-Path (git rev-parse --show-toplevel) -Parent) "toonflow-phase3-work"
if (Test-Path -LiteralPath $phase3Directory) { throw "目录已存在；请选新的空目录，不覆盖现有文件" }
git clone --branch codex/phase3-native-gpt-image --single-branch https://github.com/ythaaaa/toonflow-custom.git $phase3Directory
git -C $phase3Directory status --short --branch
git -C $phase3Directory rev-parse HEAD
git -C $phase3Directory merge-base --is-ancestor 0a2f659ce711cfeb923b124f60dbff89abdceb13 HEAD
if ($LASTEXITCODE -ne 0) { throw "安全加固提交不在分支历史中；停止部署" }
```

先阅读 `docs/toonflowAiDirectorUpgrade.md` 和本文；若远程有新提交，逐项审阅后再继续。不要合并 master 或强制推送。

## 2. 保护该电脑的项目与授权

只读检查续作电脑的正式 Toonflow 容器、Compose 项目、数据卷挂载、项目与素材、GPT 会员授权、Provider、H3 工作流和当前 Codex MCP 配置。部署前在该电脑自己的受保护位置备份其原有数据，并记录备份与恢复方式。不要把任何家庭电脑或其他机器的备份、settings、授权、Provider、H3 配置、Drama 项目或素材复制过来。

不要在正式项目中测试阶段3功能，不要清空卷，不要执行 `down -v`、Docker prune、删除或重建正式容器，不要提交 H3 任务。

## 3. 部署独立 Compose 测试服务

先展开配置并人工检查：

```powershell
Set-Location $phase3Directory
docker compose -f composePhase3Test.yaml config --format json
```

预期测试配置使用项目 `toonflow-phase3-test`、容器 `toonflow-phase3-test`、网络 `toonflow_phase3_test_network`、卷 `toonflow_phase3_test_data`，并将网页端口 3001 和 MCP 回调端口 1456 仅绑定 `127.0.0.1`。运行前确认端口可用、同名资源属于可复用的阶段3测试环境；配置的所有 volume source 必须是测试卷，不能出现正式卷名、宿主机项目目录或正式数据路径。不能证明隔离时停止，不启动 Compose。

此测试卷是新建的独立数据，不含原项目、settings、GPT 授权或 H3 配置。**不要从正式环境复制这些数据来“填充”测试卷。** 使用合成测试项目及本机生成的无私人信息测试图片。

确认隔离后仅使用测试 Compose：

```powershell
docker compose -f composePhase3Test.yaml build
docker compose -f composePhase3Test.yaml up -d
docker compose -f composePhase3Test.yaml ps
```

通过 `docker inspect` 复核测试容器的卷、网络及端口，并独立确认正式容器仍挂载它自己的原卷。不能用阶段3默认 `compose.yaml` 操作正式服务。不要删除测试卷；如同名测试资源已有数据，先检查归属，不能直接覆盖。

## 4. 配置并实际验收 Codex 内置 MCP

仓库清单 `codexBridge/toonflowMcpTools.json` 有 50 个明确工具。新增媒体工具只有 `nativeGptImage`，`creatorApproval` 为空。家庭/公司电脑必须分别检查本机实际设置和实际工具发现，不能复用其他电脑的 Codex command、args、runtime 路径、服务凭据或 Token。

先在**测试服务**的 Toonflow 设置中查看 MCP 状态并取得该实例自己的 stdio 配置。Codex 配置应使用独立的 `toonflowPhase3Test` 服务项，并连接到这个测试容器；不要把测试白名单附加到仍指向正式数据卷的服务项。当前 `scripts/updateToonflowCodexMcp.ps1` 只更新 `[mcp_servers.toonflow]` 的 `enabled_tools`，不会变更 command/args。若使用该脚本，先确认这一服务项已明确指向隔离测试容器，再运行：

```powershell
.\scripts\updateToonflowCodexMcp.ps1 -WhatIf
```

检查 WhatIf 范围和当前命令/参数后，才可运行实际迁移：

```powershell
.\scripts\updateToonflowCodexMcp.ps1
```

若采用单独的 `toonflowPhase3Test` 项，将 `codexBridge/toonflowMcpTools.json` 的 50 项显式工具写入该项，并保留其他服务及本机传输参数；不得猜测或复制别台电脑的配置。任何修改前备份 Codex 配置。迁移后由创作者正常完全退出并重启 Codex Desktop，本任务不得强行终止它。

新会话必须通过 Codex **内置 MCP** 逐项核对 50 项实际工具，确认 Drama 工具可发现，`nativeGptImage` 是唯一媒体生成工具，并确认没有 H3、危险删除或创作者审批工具。外部 MCP 客户端结果不能代替此验收。若工具数量或权限不符，停止写入和生成，查明实际服务配置来源。

## 5. 隔离测试项目、Drama 绑定与 G1–G4

使用该电脑自己的测试卷和测试项目；不要复制任何其他电脑的项目、节点 ID、资产 ID或素材。由创作者在测试环境使用产品支持的 GPT 会员认证流程登录；不得复制或手工迁移 OAuth Token。没有测试环境会员认证时，只能做不需要 Provider 授权的只读/配置检查，不能把认证失败当作工具验收通过。

在测试项目中创建独立画布、节点和合成参考 PNG，按 Toonflow 现有业务接口完成 DramaAsset 及图片版本、道具关联、分镜参考图、VideoSegment 参考图和画布同步。核对节点端口、连线及参考图顺序；刷新后重新读取；以稳定 ID 重放，确认关系不会重复创建。提交返修 G2 至待审核后，由创作者通过真实审核入口决定通过或退回。确认 G2 依赖变化正确解除 G3/G4 阻塞；若上游版本改变，使下游版本失效时必须保持待返修/失效，不能自动标成通过。

以上参考图绑定与 G1–G4 桌面端真实验收仍待续作电脑完成，不可引用其他电脑的结果。

## 6. nativeGptImage 计划、批准及真实任务边界

在隔离测试服务中，通过 Codex 内置 MCP 检查 `nativeGptImage` schema 和当前模型目录。只在已登记的合成测试项目中创建原生图片节点，然后执行 `prepare`。检查计划的完整提示词、Provider、实时模型、数量、分辨率、画幅、Quality、参考图片版本、Plan/Node/Project 绑定和额度提示；验证稳定参数重放去重、关键参数变化使批准失效、未批准/过期/重复消费拒绝、持久化恢复及 UNKNOWN 状态不重试。

`prepare` 可登记测试 DramaAsset 草稿，但不会提交图片任务。执行真实图片任务前，Toonflow 页面必须向创作者展示该计划的完整参数及额度影响；只有创作者对该单次计划明确批准后，才允许一次 `execute`。Codex 不得替创作者批准。失败或网络异常时先查原任务和输出，状态 UNKNOWN 时禁止重试。测试环境成功总量上限为 1，不得自行重置或扩大。任何 H3 视频任务都不在本阶段执行。

## 7. 报告与 Git 保护

将续作电脑的实际检查与结果写入该电脑自己的报告，区分历史自动化测试结果和本机真实验收。至少记录：50 项内置工具发现、Compose 隔离与 Docker 构建、公司/续作电脑项目与素材完整性、Drama 参考图业务关联、G1–G4、`nativeGptImage.prepare` 权限与重放、会员授权和 Provider 保留、H3 配置未变、MySQL 并发状态、Git 分支和 SHA、尚未完成事项。

提交前审阅每个改动文件和完整提交历史；不得提交私人图片、视频、剧本、验收截图、授权、Token、Cookie、API Key、settings、Docker 数据、本机 MCP 配置、U17 工作流 JSON或其他电脑的本地改动。提交只进入 `codex/phase3-native-gpt-image`；不合并 master、不强制推送。真实图片任务的批准和结果应由创作者单独确认。
