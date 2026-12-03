# Toonflow 阶段3公司电脑续作说明

本文用于在公司电脑继续阶段3开发与真实验收。公司电脑必须重新读取自己的项目、Docker、MCP、Provider、会员授权和H3配置；家庭电脑的项目、备份、测试素材、节点/资产标识及验收状态都不能当作公司电脑现状。

## 已同步代码基线

- 仓库：`ythaaaa/toonflow-custom`
- 开发分支：`codex/phase3-native-gpt-image`
- 阶段3实现检查点：`251dfba685d655383c7b97d58f0d1d4da02d299e`
- 该检查点的 `master` 基线：`21ffd8befda115bc12df63842a76782de8c32db9`
- 详细实现与家庭电脑未完成事项见 `TOONFLOW_AI_DIRECTOR_PHASE3_ACCEPTANCE.md`。其中的家庭电脑数据只作家庭电脑历史记录；公司电脑必须另行验收并单独记录。

## 1. 先确认公司电脑现状

在公司电脑打开当前 Toonflow 仓库，记录计算机名、Windows 用户名、仓库根目录、当前分支/提交、远程地址、未提交修改、Docker 容器/镜像/数据卷和 Codex 内置 MCP 工具表。检查过程中不要输出 Token、Cookie、API Key、完整设置文件或账号凭证。

确认当前机器确为公司电脑后再继续。检查并保留原仓库中的未提交修改；不要把家庭电脑的本地修改、备份、授权文件或素材复制过来。分别记录公司电脑原有项目、图片/视频、GPT会员授权状态、Provider、H3模型与工作流参数，后续只与公司电脑自己的升级前记录比较。

## 2. 安全获取阶段3分支

先确认本机仓库工作区状态与远程配置。找到指向 `https://github.com/ythaaaa/toonflow-custom.git` 的远程，并读取该远程的 `master` 与 `codex/phase3-native-gpt-image`：

```powershell
git status --short --branch
git remote -v
$phase3Remote = git remote | Where-Object { (git remote get-url $_) -eq "https://github.com/ythaaaa/toonflow-custom.git" } | Select-Object -First 1
if (-not $phase3Remote) { throw "没有找到目标GitHub远程；不要猜测远程名称" }
git fetch $phase3Remote
git rev-parse "$phase3Remote/master"
git rev-parse "$phase3Remote/codex/phase3-native-gpt-image"
git log --oneline --decorate "$phase3Remote/master..$phase3Remote/codex/phase3-native-gpt-image"
```

推送后，阶段3分支至少应包含上述实现检查点；若远程分支已有更新，先逐个审阅新增提交及文件清单。不要合并开发分支到 `master`，不要强制推送。

不要在有未提交修改的原仓库里切换分支或覆盖文件。优先选一个尚不存在的新目录，直接克隆同名阶段3分支作为并行工作区：

```powershell
$phase3Directory = Join-Path (Split-Path (git rev-parse --show-toplevel) -Parent) "toonflow-phase3-company"
if (Test-Path -LiteralPath $phase3Directory) { throw "续作目录已存在；请选一个新的空目录，不要覆盖现有文件" }
git clone --branch codex/phase3-native-gpt-image --single-branch https://github.com/ythaaaa/toonflow-custom.git $phase3Directory
git -C $phase3Directory status --short --branch
git -C $phase3Directory rev-parse HEAD
git -C $phase3Directory log --oneline --decorate -8
git -C $phase3Directory merge-base --is-ancestor 251dfba685d655383c7b97d58f0d1d4da02d299e HEAD
if ($LASTEXITCODE -ne 0) { throw "阶段3实现检查点不在当前分支历史中；停止部署并审阅来源" }
```

确认工作区干净、提交属于阶段3分支，并阅读 `docs/toonflowAiDirectorUpgrade.md`。若分支或基线与预期不符，先审阅差异，不要把 `master` 合并进来。

## 3. 保留公司电脑数据并部署

在公司电脑只读识别当前 Toonflow 容器、Compose 项目、镜像和 `/app/data` 实际挂载。升级前用公司电脑自己的受保护位置备份现有工作区、Drama项目、图片/视频、授权和设置，并抽样核对文件数量/哈希。不要把备份放进仓库、Git提交或共享给家庭电脑。

从新并行工作区按 `docs/toonflowAiDirectorUpgrade.md` 构建和部署。启动前确认 Compose 确实挂载公司电脑原有数据卷；若卷名不同，使用只保存在本机且不提交的 Compose override 显式指向该卷。不要运行 `down -v`、删除卷、全局 prune、重置设置或恢复家庭电脑的 `settings.json`。保留公司电脑原有GPT授权、Provider和H3配置；若发现变化，先记录并查明，不要静默覆盖。当前H3历史差异只适用于家庭电脑，不能当作公司电脑的检查结果；未来任何H3任务前仍须核对公司电脑实际工作流配置。

部署后只读确认网页、原有项目与素材可用，授权状态仍有效，Provider/H3配置与公司电脑升级前记录一致。不得提交GPT生图或H3任务作为部署探测。

## 4. 迁移并实测Codex内置MCP白名单

从阶段3并行工作区执行迁移脚本。先检查 WhatIf 输出仅修改 Toonflow 的 `enabled_tools`，并保留本机 command、参数、其他MCP服务及凭证；确认目标配置文件确为公司电脑当前Codex配置后再执行实际迁移：

```powershell
Set-Location $phase3Directory
.\scripts\updateToonflowCodexMcp.ps1 -WhatIf
.\scripts\updateToonflowCodexMcp.ps1
```

脚本会在配置变化时自动备份；不复制家庭电脑MCP配置。之后由创作者正常退出并重启Codex Desktop。本任务或脚本不得强行结束Codex进程。

重启后只通过Codex内置MCP读取实际工具目录，与 `codexBridge/toonflowMcpTools.json` 的显式清单逐项对照，确认50项均实际可用。确认 `nativeGptImage` 是唯一媒体生成工具，`creatorApproval` 为空，并且不存在删除、创作者审批通过或H3视频生成工具。核对Drama业务工具可发现。不能用外部MCP客户端的成功结果代替这项验收；目录、权限或传输不一致时停止后续写入并查明实际配置来源。

## 5. 用公司电脑独立完成阶段2参考图绑定

创建或复用公司电脑自己的隔离测试项目与画布，项目名和工作区目录名都明确标记为测试/验收/隔离。用Python标准库或其他本地程序生成一张新的合成PNG，不用私人素材，也不复制家庭电脑的测试图。

只通过Toonflow现有安全业务入口导入图片，登记测试DramaAsset和图片版本，关联测试道具、分镜和VideoSegment参考图，执行画布同步。逐项检查真实节点端口、连线、参考图顺序及业务关联；刷新页面后再读回。重复使用同一稳定ID时确认不会重复创建资产、节点、连线或关系。若当前界面无法导入本地合成图，先排查产品支持的上传权限/流程，不要绕过应用边界或通过外部MCP伪造验收。

把返修G2提交到待审核状态。由创作者从真实审核入口决定通过或退回；Codex不得批准。通过后重新读取G3/G4依赖，确认依赖解除，但上游版本变化导致过期的下游内容仍保持失效/待返修，不可自动标成通过。

## 6. 检查受限原生生图工具，不提交任务

通过Codex内置MCP先核对 `nativeGptImage` 的工具参数、授权边界和当前真实模型目录。建立一个新的隔离测试画布与单张原生图片生成节点，提示词使用无私人信息的原创卡通机器人、纯白背景、完整全身内容；设置当前会员Provider和实时可用模型、画幅、分辨率、质量。

先调用 `prepare`，检查并记录计划ID、节点、完整提示词、Provider、模型、画幅、分辨率、质量、数量1及潜在会员额度影响。检查它只登记测试DramaAsset草稿、不提交任务。用同一个准备请求检查计划去重；检查未知、过期、已执行或节点已有输出时会拒绝重复提交；检查它不能调用任意节点函数、H3生成、删除或创作者审批。状态未知时只能查询原任务与输出。

此阶段所有检查都不得调用有效计划的 `execute`。展示完整参数和额度影响后，必须暂停并等待创作者对该单次任务明确批准。沉默、此前的开发授权或“准备好”都不是执行批准。

## 7. 获批后的单次真实闭环与报告

只有创作者明确批准展示的这一张图片后，才允许通过Codex内置 `nativeGptImage` 对该计划执行一次。失败、网络中断或状态未知时先查询原任务与输出，禁止盲目重试。成功后验证图片文件、原生画布节点回写、DramaAsset和图片版本登记、G2待审核记录、刷新后持久化和稳定ID重放不重复生成。G2仍由创作者审核。

将公司电脑的结果单独写入公司电脑验收章节或独立报告，逐项区分：MCP白名单、画布、Drama绑定、G1–G4、原有项目/素材、GPT授权/Provider/H3保留、构建与实际手动验证、Git提交。家庭电脑报告中未完成的参考图验收、会员生图以及 `settings.json` 历史差异仍属于家庭电脑；不得用公司电脑的通过结果替代，也不要把公司电脑的本机素材/设置提交到Git。
