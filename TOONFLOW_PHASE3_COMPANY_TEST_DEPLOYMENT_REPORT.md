# Toonflow 阶段3公司电脑独立测试环境部署报告

- 日期：2026-12-04
- 开发目录：D:\codex\toonflow-phase3-company
- 分支：codex/phase3-native-gpt-image
- HEAD：9f726a1ae76c43a1543cb809e77990dfc5355548
- Compose 文件：composePhase3Test.yaml

## 结论

阶段3独立测试容器已构建并启动。部署前展开配置与部署后 Docker 实际状态均确认测试环境独立；测试容器只挂载新建的 `toonflow_phase3_test_data`，未引用正式卷。正式 Toonflow 容器持续运行，仍挂载 `toonflow_toonflowData`。

Web 页面、MCP 状态接口、1456 回调监听和测试 SQLite 数据库已完成实际检查。Docker 未配置容器级 HEALTHCHECK，因此容器显示 `running`、健康字段为 `no-healthcheck`；本报告记录了手动健康探测结果。

## 部署前检查

已执行：

```powershell
docker compose -f composePhase3Test.yaml -p toonflow-phase3-test config --format json
```

最终展开配置确认：

- Compose 项目：`toonflow-phase3-test`
- 唯一服务：`toonflowPhase3Test`
- 容器：`toonflow-phase3-test`
- 镜像：`toonflow-phase3-test:phase3`
- 网络：`toonflow_phase3_test_network`
- 唯一数据卷：`toonflow_phase3_test_data`，挂载至容器 `/app/data`
- 端口仅绑定回环地址：`127.0.0.1:3001 -> 3000/tcp`、`127.0.0.1:1456 -> 1455/tcp`
- 3001、1456 在部署前均无占用；正式服务继续使用 3000、1455。
- 配置没有引用 `toonflow_toonflowData`，没有额外挂载正式存储。
- 配置只设置 `TOONFLOW_NATIVE_GPT_IMAGE_MODE=test` 和 `TOONFLOW_NATIVE_GPT_IMAGE_MAX_SUCCESSFUL=1`。
- .dockerignore 排除 `data`、`.env` 和 `.env.*`。

部署前测试卷不存在，所以没有遗留卷内容需要检查或清理。容器启动后测试卷中出现的 `settings.json` 是测试应用在新卷中生成的文件，不是从正式环境复制的文件。测试卷中未发现 `gptImageSubscription/auth.json`。

## 部署操作

镜像构建成功，随后只启动独立 Compose 服务：

```powershell
docker compose -f composePhase3Test.yaml -p toonflow-phase3-test build toonflowPhase3Test
docker compose -f composePhase3Test.yaml -p toonflow-phase3-test up -d --no-build --no-deps toonflowPhase3Test
```

本轮没有对正式项目执行 Compose 操作，没有执行 `down`、`volume rm` 或 `prune`。

## 部署后 Docker 实际状态

| 项目 | 实际结果 |
|---|---|
| 测试容器 | `toonflow-phase3-test`，状态 `running` |
| Compose 标签 | project=`toonflow-phase3-test`；service=`toonflowPhase3Test` |
| 实际挂载 | 仅 `toonflow_phase3_test_data -> /app/data` |
| 实际网络 | `toonflow_phase3_test_network`，Compose project 标签为 `toonflow-phase3-test` |
| 实际端口 | `127.0.0.1:3001 -> 3000/tcp`；`127.0.0.1:1456 -> 1455/tcp` |
| Docker 健康字段 | 未配置 HEALTHCHECK，显示 `no-healthcheck` |

正式环境复核：

| 项目 | 实际结果 |
|---|---|
| 容器 | `toonflow-toonflow-1`，状态 `running` |
| 数据卷 | `toonflow_toonflowData -> /app/data` |
| 端口 | `127.0.0.1:3000 -> 3000/tcp`；`127.0.0.1:1455 -> 1455/tcp` |

检查时 Docker 容器列表只有上述正式容器和阶段3测试容器，两者分别挂载各自数据卷、使用各自端口。

## 服务与数据库验收

| 检查项 | 实际结果 |
|---|---|
| `http://localhost:3001/` | HTTP 200，返回 2244 字节 HTML |
| `http://localhost:3001/api/mcp/status` | HTTP 200；`enabled=false`、0 个连接、`error=null` |
| `127.0.0.1:1456` TCP | 连接成功 |
| `http://127.0.0.1:1456/` | HTTP 404；回调服务根路径没有处理器，源码只接受 `GET /auth/callback`。本轮没有调用 OAuth 回调路径。 |
| 测试数据源 | `provider=sqlite`，文件为 `/app/data/multiTenant/multiTenant.sqlite` |
| SQLite 只读连接检查 | `SELECT 1` 返回 1；`PRAGMA quick_check` 返回 `ok` |
| 阶段3数据库表 | 已初始化环境、项目、Plan、批准和全局配额表 |
| 原生生图配额 | `successfulCount=0`、`activePlanId=null`；未创建或提交生图任务 |

MCP 状态接口返回的默认 `appOrigin` 是 `http://127.0.0.1:3000`，与测试 Web 端口 3001 不同。当前测试 MCP 关闭且没有连接；本轮没有修改 Codex MCP 配置。后续进行 MCP 迁移前需单独核对该值与连接目标。

## 本轮未进行的操作

- 没有提交 GPT 会员生图或 H3 视频任务。
- 没有复制正式会员授权或 Token。
- 没有修改正式 Provider、正式 H3 工作流或正式素材。
- 没有切换正式项目的数据卷。
- 没有修改 Codex MCP 配置。
- 没有删除或清空 Docker 数据卷，也没有重启正式容器。

## 后续

独立测试容器已满足本轮部署与手动验收条件。保留当前测试容器和测试卷，等待创作者单独下达 MCP 配置迁移指令。迁移前应先处理并复核测试 MCP 的 `appOrigin` 与 3001 端口对应关系。