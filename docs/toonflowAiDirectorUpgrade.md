# 家中旧版 Toonflow 安全升级方案

本方案用于将家中电脑的旧版 Toonflow 升级到创作者批准的 GitHub 检查点。本文只提供步骤；本次没有连接家中电脑，也没有执行升级。

## 升级保护目标

- 保留 `/app/data` 中的工作区、Drama 项目、原始图片/视频、账号授权、Provider 与 H3 工作流设置。
- 使用已确认的旧数据卷，不创建一个空卷后误以为项目丢失。
- 保留旧源码和镜像作为回退点；不运行 `docker compose down -v`、`docker volume rm`、`docker system prune` 或图片清理脚本。
- 不复制开发机的 `config.toml`、MCP runtime 文件、OAuth Token、Cookie 或其他凭证。
- 升级和验收期间不提交图片或视频生成任务。

当前仓库的 Dockerfile 将 `TOONFLOW_DATA_DIR` 设为 `/app/data`，Compose 将名为 `toonflow_toonflowData` 的卷挂载到该路径。家中旧版本可能使用其他 Compose 项目名或卷名，必须以家中实际 Docker 挂载为准。

## 1. 记录旧环境并确认数据卷

在家中 Toonflow 部署目录打开 PowerShell：

```powershell
git status --short --branch
git branch --show-current
git rev-parse HEAD
docker compose ps
$containerId = docker compose ps -q toonflow
if (-not $containerId) { throw "未找到 toonflow 容器；先确认 Compose 项目和服务名" }
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}type={{.Type}} name={{.Name}} source={{.Source}}{{end}}{{end}}' $containerId
docker inspect --format 'image={{.Config.Image}} imageId={{.Image}}' $containerId
```

将输出中的卷名、镜像 ID、Compose 文件位置、当前 Git commit 和 Toonflow 版本记到私人升级记录。不要使用会输出完整环境变量或设置内容的命令，也不要把记录提交到仓库。

在 Toonflow UI 中只读记录：项目/分集数量、已有图片节点或素材数量、账号授权状态、Provider 名称与模型、H3 工作流 ID 和参数。不要保存 Token、Cookie、工作流凭证或完整设置 JSON。

## 2. 停止写入并备份

确认没有人在编辑画布、没有媒体任务运行后，在家中部署目录执行：

```powershell
docker compose stop toonflow
```

将容器内整个 `/app/data` 复制到有访问控制的私人备份目录。下面示例只从容器读取数据；把目标目录替换成已确认的独立备份盘路径：

```powershell
$backupDirectory = 'E:\ToonflowBackups\before-upgrade-YYYYMMDD-HHMM'
New-Item -ItemType Directory -Path $backupDirectory
docker cp "${containerId}:/app/data" (Join-Path $backupDirectory 'data')
```

另行备份当前 Compose 文件、生产 override、`.env`（如存在）、旧源码 commit 和镜像 ID。备份目录可能包含账号凭证和私人创作，设置为仅当前用户可读，最好加密；不得放进 GitHub、共享盘或本仓库。

检查备份中包含 `settings.json`、工作区目录和已有项目素材，并对关键图片做哈希核对。保留旧 Docker 镜像与原卷，不要为了腾空间清理它们。只有确认备份可读、文件数量合理后才进入下一步。

## 3. 准备批准版本，不覆盖旧工作区

先在 GitHub 确认目标发布版本已到达 `master`。家中电脑保留原部署目录不动，在新的并行目录拉取最新 `master`；不要对原目录运行 `git reset --hard`、`git clean` 或直接覆盖本机 Compose/配置文件。

```powershell
git clone https://github.com/ythaaaa/toonflow-custom.git toonflow-upgrade
Set-Location toonflow-upgrade
git fetch origin master
git switch master
git pull --ff-only origin master
git status --short --branch
git rev-parse HEAD
```

核对 `git rev-parse HEAD` 与发布报告中的远程 `master` 检查点一致后再继续。若克隆后的工作区异常或实际提交不符，停止部署并保留原目录。

如果家中 Compose 项目已有不同名称或 `/app/data` 卷名，先依据第1步核对。当前仓库 Compose 固定使用 `toonflow_toonflowData`；同名时可直接复用。卷名不同时，在私人部署目录准备一个不提交 Git 的 `composeHome.yaml`，仅把 `toonflowData` 声明为指向旧卷的 external volume，例如：

```yaml
volumes:
  toonflowData:
    external: true
    name: <第1步查到的旧卷名>
```

合并后先检查 Compose 解析结果，确认 `toonflow:/app/data` 指向已经存在的旧卷。不要在卷名不明时启动新服务。

## 4. 使用旧卷启动新版本

使用新检出的源码和原有数据卷构建并启动。如果旧部署有私人 `compose.production.override.yaml` 或 `.env`，先备份并检查，再仅复制到这个新检出目录中供本机部署使用；不要提交这些本机文件。如果不存在生产 override，就只使用 `compose.yaml`。卷名不同时，先按上一步准备不入库的 `composeHome.yaml`。

```powershell
$composeFiles = @("-f", "compose.yaml")
foreach ($override in @("compose.production.override.yaml", "composeHome.yaml")) {
  if (Test-Path -LiteralPath $override -PathType Leaf) { $composeFiles += @("-f", $override) }
}
docker compose @composeFiles build toonflow
if ($LASTEXITCODE -ne 0) { throw "Toonflow 镜像构建失败；保留旧容器、旧镜像和数据卷" }
docker compose @composeFiles up -d toonflow
if ($LASTEXITCODE -ne 0) { throw "Toonflow 启动失败；保留数据卷和旧镜像并停止后续验收" }
```

升级过程中不要运行 `down -v`。现有 `scripts/deployProduction.ps1` 会删除旧 Toonflow 镜像并运行全局 dangling image prune，不适合作为保留回退点的首轮升级入口；使用上面的显式构建与启动命令。启动前再次确认 Compose 使用的 `/app/data` 挂载仍指向第1步确认的旧数据卷。

## 5. 只读验收与 MCP 更新

确认容器健康后先只读检查：

1. 原有项目、分集、Drama 记录和画布可见。
2. 原图/视频文件数量、路径及抽样哈希与备份一致。
3. 账号授权仍有效；只确认授权状态，不查看或导出凭证。
4. Provider、模型、H3 工作流 ID、参数映射与升级前记录一致；除非授权状态本身无效，不要重新登录或覆盖现有授权。
5. 日志没有迁移错误、找不到文件或新建空工作区迹象。

Toonflow MCP runtime 地址可能随容器重启改变。启动后在 Toonflow 设置界面查看当前 MCP stdio 配置，再用设置界面的复制/写入能力更新家中 Codex 的本机服务项。接着从仓库运行白名单脚本：

```powershell
Set-Location toonflow-upgrade
.\scripts\updateToonflowCodexMcp.ps1 -WhatIf
.\scripts\updateToonflowCodexMcp.ps1
codex mcp get toonflow
```

脚本只更新当前用户 `config.toml` 里的 `enabled_tools`，保留本机 `command`、`args` 和其他服务配置，并在实际变化时创建备份。正常退出并重新启动 Codex Desktop，确认 Toonflow MCP 工具重新发现。新会话先调用 `getAppState`，并核对画布读写工具、Drama 项目/资产/分镜工具以及 `getDramaReviewStatus`、`getDramaNextActions`、`submitDramaReview`。工具发现失败时停止，不用正式项目做替代测试，也不要扩大白名单到全部服务端工具。

在独立测试项目和测试画布中验证：稳定 ID 新建与重复调用去重、提示词/位置修改、合法连线读取、DramaAsset/DramaShot/VideoSegment 写入回读、G1–G4 审核入口及刷新后状态保持。只用合成测试内容；确需测试图片关联时仅使用明确可用于测试的素材，不复制、改写或生成正式素材。不得提交 GPT 生图或 H3 视频任务。确认测试项目与正式项目分离后再做任何写入。

## 6. 阶段3受限原生会员生图

阶段2 MCP 白名单不包含媒体生成是预期的安全边界。阶段3仅增加显式工具 `nativeGptImage`，不要开放通用 `editNode` 的 `node:generateImage` 函数调用。

- `prepare` 只接受当前激活画布上的 `remote-imageGenerationNode`，从节点实时配置读取已登录的 `gptImageSubscription` Provider、可用模型、画幅、分辨率和画质；项目名与工作区目录名都须明确标记为测试/验收/隔离，不读取剧情正文判断测试属性；会登记图片资产草稿，不提交媒体任务。
- 计划只允许一张图片、一个 Provider、一个模型和一个无参考输入连线的测试节点。工具返回完整提示词、节点 ID 与配置，助手必须先向创作者展示并等待对该计划的明确批准。
- `execute` 只接受尚未执行且未过期的计划 ID，调用原生 `node:generateImage` 一次。成功、失败或状态未知后都不能再次执行该计划；网络异常后用 `status` 查询节点保存的任务与输出，未知状态禁止盲目重试。
- `status` 不依赖提交后的授权状态或当前编辑参数；它先读原节点任务与输出，在确认成功、文件已落盘且目标仍是隔离测试项目后，幂等创建图片版本并提交 G2 待审核。工具没有 H3、删除或创作者审批/通过能力；Codex 只能提交审核，创作者仍须从正式审核入口处理。
- 计划在服务进程内保留 15 分钟，服务重启会使未执行计划失效。原生节点会先将任务 ID 与 `submitting` 状态保存到画布；即使计划丢失，节点仍会拒绝重复提交。迁移脚本只允许 `mediaGeneration = ["nativeGptImage"]`，`creatorApproval` 必须为空；先 `-WhatIf` 检查，再更新本机白名单。需要重启 Codex 才能发现新工具时，保存续作说明，由创作者正常退出并重启，不得由任务强行终止进程。

真实会员生图必须以当前节点的实际模型目录和授权状态为准。每次只准备一个计划；执行前说明可能占用的会员额度，不能保证账号配额或上游服务一定可用。失败时先检查原任务状态与文件，不自动重提。

## 7. 回退

若新版本启动异常，先停止新容器，保留新旧日志、当前卷和备份供排查；用旧源码/旧镜像重新启动并挂载同一个已确认的数据卷。若新版本已对数据格式做了写入，旧版本能否安全读取必须先判断。不要把旧备份直接覆盖回活动数据卷；需要恢复时先确认恢复目标、数据范围和影响，并将当前状态另存一份。

只有当旧版本与当前数据均已验证、备份可用且项目/素材/授权/工作流检查通过后，才结束升级观察期并由创作者决定何时清理历史镜像或备份。
