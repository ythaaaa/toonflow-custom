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

先在 GitHub 确认本地检查点已由创作者审阅并发布。家中电脑保留原部署目录不动，在新的并行目录检出已批准 commit；不要对原目录运行 `git reset --hard`、`git clean` 或直接覆盖本机 Compose/配置文件。

```powershell
git clone https://github.com/ythaaaa/toonflow-custom.git toonflow-upgrade
Set-Location toonflow-upgrade
git checkout <创作者批准的 commit>
```

如果家中 Compose 项目已有不同名称或 `/app/data` 卷名，先依据第1步核对。当前仓库 Compose 固定使用 `toonflow_toonflowData`；同名时可直接复用。卷名不同时，在私人部署目录准备一个不提交 Git 的 `composeHome.yaml`，仅把 `toonflowData` 声明为指向旧卷的 external volume，例如：

```yaml
volumes:
  toonflowData:
    external: true
    name: <第1步查到的旧卷名>
```

合并后先检查 Compose 解析结果，确认 `toonflow:/app/data` 指向已经存在的旧卷。不要在卷名不明时启动新服务。

## 4. 使用旧卷启动新版本

使用新检出的源码和原有数据卷构建并启动。实际命令要带上家中原有的生产 override；卷名不同时再加 `composeHome.yaml`：

```powershell
docker compose -f compose.yaml -f compose.production.override.yaml build toonflow
docker compose -f compose.yaml -f compose.production.override.yaml up -d toonflow
```

若使用私人卷映射文件：

```powershell
docker compose -f compose.yaml -f compose.production.override.yaml -f composeHome.yaml build toonflow
docker compose -f compose.yaml -f compose.production.override.yaml -f composeHome.yaml up -d toonflow
```

升级过程中不要运行 `down -v`。现有 `scripts/deployProduction.ps1` 会删除旧 Toonflow 镜像并运行全局 dangling image prune，不适合作为保留回退点的首轮升级入口；使用上面的显式构建与启动命令。

## 5. 只读验收与 MCP 更新

确认容器健康后先只读检查：

1. 原有项目、分集、Drama 记录和画布可见。
2. 原图/视频文件数量、路径及抽样哈希与备份一致。
3. 账号授权仍有效；只确认授权状态，不查看或导出凭证。
4. Provider、模型、H3 工作流 ID、参数映射与升级前记录一致。
5. 日志没有迁移错误、找不到文件或新建空工作区迹象。

Toonflow MCP runtime 地址可能随容器重启改变。启动后在 Toonflow 设置界面查看当前 MCP stdio 配置，再用设置界面的复制/写入能力更新家中 Codex 的本机服务项。接着从仓库运行白名单脚本：

```powershell
Set-Location toonflow-upgrade
.\scripts\updateToonflowCodexMcp.ps1 -WhatIf
.\scripts\updateToonflowCodexMcp.ps1
codex mcp get toonflow
```

脚本只更新当前用户 `config.toml` 里的 `enabled_tools`，保留本机 `command`、`args` 和其他服务配置，并在实际变化时创建备份。Codex 工具重新发现仍需创作者方便时手动重启 Codex Desktop；不要通过强制结束宿主进程实现。

## 6. 回退

若新版本启动异常，先停止新容器，保留新旧日志、当前卷和备份供排查；用旧源码/旧镜像重新启动并挂载同一个已确认的数据卷。若新版本已对数据格式做了写入，旧版本能否安全读取必须先判断。不要把旧备份直接覆盖回活动数据卷；需要恢复时先确认恢复目标、数据范围和影响，并将当前状态另存一份。

只有当旧版本与当前数据均已验证、备份可用且项目/素材/授权/工作流检查通过后，才结束升级观察期并由创作者决定何时清理历史镜像或备份。
