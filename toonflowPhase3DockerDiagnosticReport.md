# Toonflow 阶段 3 Docker 连接诊断报告

检查时间：2026-12-04 09:17（Asia/Shanghai）

## 当前结论

Docker Desktop 已安装且当前正在运行，Docker Engine 现已恢复连接。当前 `docker version`、`docker info` 和正式 Toonflow 容器查询均成功。本次没有执行任何修复、容器操作或配置修改。

上一轮记录的连接错误指向 `desktop-linux` Context 的 named pipe `//./pipe/dockerDesktopLinuxEngine` 当时不存在或尚未就绪。当前连接成功，因而旧错误无法复现。错误表现为管道不存在，不是权限拒绝；现有证据更符合 Docker Desktop/Linux Engine 当时未启动完成或尚未就绪。无法从本次只读信息确定它何时、由谁启动。

## 检查结果

| 项目 | 结果 |
| --- | --- |
| Docker Desktop 安装 | 已安装，版本 `4.99.0`，位于当前用户目录 `C:\Users\Administrator\AppData\Local\Programs\DockerDesktop` |
| Docker Desktop 运行状态 | 正在运行；进程包括 `Docker Desktop.exe` 与 `com.docker.backend.exe` |
| Windows 服务 `com.docker.service` | 未注册。Docker Desktop 是用户目录安装；此服务缺失没有阻止当前 Engine 连接，不需要手动启动或安装服务 |
| Docker Context | 当前为 `desktop-linux`，Endpoint 为 `npipe:////./pipe/dockerDesktopLinuxEngine`；`default` Context 指向另一条 `docker_engine` 管道，未切换 Context |
| `docker version` | 成功。Client/Server 均为 `29.9.3`，Server 类型为 Linux |
| `docker info` | 成功。Docker Desktop Engine 正常响应；容器总数 1、运行中 1，镜像数 8；Kernel 为 WSL2 |
| WSL | `docker-desktop` 发行版状态为 Running，版本 2 |
| Engine 连接失败原因 | 上一轮连接 `dockerDesktopLinuxEngine` named pipe 时系统返回“找不到指定的文件”。当前同一 Context 可正常查询，故当前无连接故障 |
| 正式 Toonflow 容器 | `toonflow-toonflow-1` 正在运行，状态 `Up`；Compose project/service 均为 `toonflow` |

正式容器详情只读核对：

- 启动时间：`2026-12-04T01:14:18Z`（`09:14:18` Asia/Shanghai）。
- 正式数据卷 `toonflow_toonflowData` 仍挂载到 `/app/data`，读写挂载保持原样。
- Web 与 MCP 端口仍仅绑定回环地址：`127.0.0.1:3000`、`127.0.0.1:1455`。
- Docker 当前仅有这 1 个容器；本次没有创建阶段 3 测试容器。

## 最小修复方案

当前无需修复，Engine 已正常工作，正式 Toonflow 也在运行。

若之后再次遇到同类错误且 Docker Desktop 未运行：从 Windows「开始」菜单正常打开 **Docker Desktop**，等待界面显示 Engine 已运行，再执行 `docker info` 确认 Server 信息可读取。当前 `com.docker.service` 未注册，但 Engine 现已通过用户目录安装正常运行，因此不要尝试手动启动或安装该服务。

若 Docker Desktop 界面已打开、`docker-desktop` 也显示运行，而 `docker info` 仍无法连接，先保留现场并报告 Docker Desktop 诊断信息；不要切换 Context、重置 Docker、停止正式 Toonflow、重建容器或操作数据卷。

## 本次操作边界

本次只读取 Docker、Windows 服务、进程、WSL、Context 和正式容器状态。没有执行 `compose down`，没有删除或重建容器，没有切换正式数据卷，没有修改 MCP 配置，也没有部署阶段 3 测试容器。

