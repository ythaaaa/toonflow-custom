# Toonflow 阶段 3.6 本地 Creator 身份与生图审批兼容报告

日期：2026-12-04
分支：`codex/phase3-native-gpt-image`
实现提交：`c551e4b1eb337a5a331692f220abd3ff05606d17`
本报告随独立文档提交同步；最新分支头 SHA 以最终远程核验结果为准。
结论：**部分完成 / 等待创作者人工初始化**。Docker 个人部署已有受限的本地所有者初始化入口；真实身份尚未由创作者建立，因此项目登记与 `nativeGptImage.prepare` 尚未执行。

## 身份方案

采用现有多租户认证包中的唯一管理员身份作为本地所有者身份，不新增第二套用户表、密码存储或会话系统。Docker/本机部署者运行 `apps/server` 的 `localOwnerSetup` 命令；该命令复用 `createMultiTenant(...).setup(...)`，使用现有 Argon2id 密码哈希、唯一管理员记录及数据库约束。随后创作者通过现有 `/api/multiTenant/login` 登录，服务端签发现有的管理员与 Creator 审批会话。

初始化命令要求交互式 TTY、输入明确确认短语、现场选择账号并两次输入不回显的密码。它只接受绝对 `TOONFLOW_DATA_DIR`，检查身份未初始化并在写入前再次检查；底层唯一管理员记录及 `control.setup` 拒绝重复创建。命令不打印或持久化初始化凭据，不改变 `settings.multiTenantEnabled`。本地个人部署可保持 `enabled=false`，不需要启用完整多租户服务。

## 选择理由与安全边界

现有 HTTP 首次设置接口要求服务端看到 loopback 请求。Docker 发布端口到容器后，浏览器请求在容器中不满足该条件，且独立 Server 没有桌面宿主的 `registerHostClient` 握手。放宽 localhost 判断或增加匿名 API 会形成身份接管路径，因此没有调整 `canSetup`、Origin/Host 验证或多租户中间件。

新的初始化入口仅是本机部署者可在容器终端运行的脚本，不是 HTTP 路由或 MCP 工具。Codex MCP 的工具数仍为 50，工具列表中没有身份初始化或直接审批动作；`nativeGptImage.execute` 仍需 Toonflow 页面中的创作者确认弹窗，审批接口仍调用服务端 `authorizeCreator` 并检查项目所有者。Plan 参数绑定、短时审批、一次性消费、并发和成功总量限制均未修改。

## 测试环境与实际证据

| 检查项 | 状态 | 证据 |
|---|---|---|
| 测试容器与数据卷 | PASS | `toonflow-phase3-test` 为 `running`，挂载仍为 `toonflow_phase3_test_data:/app/data`；仅重建测试镜像，未操作正式容器或正式数据卷 |
| 非交互初始化防护 | PASS | 在测试容器以非 TTY 执行 `bun run --cwd apps/server localOwnerSetup`，返回“本地所有者初始化必须由部署者在交互式终端中运行”，退出码 1；未初始化身份 |
| 身份状态 | BLOCKED | `GET /api/multiTenant/status` 为 200，返回 `configured=false / enabled=false / canSetup=false`；`GET /api/multiTenant/user/session` 返回 `user=null / host=false` |
| 未认证项目登记 | PASS | 对测试端口 3001 的登记 POST 返回 HTTP 401；认证失败早于登记存储 |
| 未认证审批 | PASS | 对测试端口 3001 的审批 POST 返回 HTTP 401；没有审批 Plan 或消费记录 |
| Codex MCP | BLOCKED | Schema 仍有 50 项工具且无本地初始化工具；容器重建后 `getAppState` 返回 `Transport closed`，需在 Codex Desktop 重新启用测试 MCP 才能继续 MCP 读写验收 |
| 测试项目登记 | BLOCKED | 未建立 Creator 会话；目标项目未登记到 nativeGptImage 隔离表 |
| `nativeGptImage.prepare` | BLOCKED | 未创建 Plan |

本轮没有初始化账号、创建 Plan、批准任务、提交 GPT 图片请求或提交 H3 视频任务。

## 审批机制和自动化验证

现有 `nativeGptImage` 审批代码没有修改。审批入口继续验证服务端会话、项目所有者、Plan 状态、到期时间及完整参数绑定；数据库事务负责批准去重、一次性消费和持久化限额。MCP 页面必须等待创作者在弹窗中确认后才会提交审批请求。

运行现有 `apps/server/src/utils/nativeGptImage.test.ts`：**18 项通过，0 项失败，76 个断言通过**。其中覆盖未批准执行、过期审批、参数变化、一次性消费、取消撤销、并发/配额上限、重启恢复、`UNKNOWN` 防重放及项目环境隔离等安全边界。未新增测试文件。

Server 构建通过；独立测试 Docker 镜像已成功构建并重建容器。`apps/server` TypeScript 检查仍因仓库缺失的 `.hutch/devkit/api/config/ElectrobunConfig` 类型文件而失败，诊断仅指向该缺失文件，未指向新增初始化命令。构建有既有大 chunk 提示。

实际的“已登录非所有者”审批拒绝场景尚未在本地个人模式下运行：测试身份库无普通用户可登录，且未为验证而开启多租户或伪造身份。源码路径仍要求已认证身份且项目所有者匹配；这一运行时场景列为后续验证项。

## Git 与未完成项

- 实现已在 `codex/phase3-native-gpt-image` 提交并普通推送，代码提交 SHA：`c551e4b1eb337a5a331692f220abd3ff05606d17`。
- GitHub 远程分支核验与该代码提交一致；本报告会作为后续文档提交单独同步，不改变实现代码。
- 先由创作者执行下方初始化和登录，然后恢复 Codex 测试 MCP 连接。随后才可通过 MCP 登记测试项目并调用 `nativeGptImage.prepare` 展示 Plan。
- 执行到待创作者批准关卡后停止；不批准、不执行真实 GPT 生图、不提交 H3 任务。

## 创作者需要进行的人工操作

在 Windows PowerShell 中运行：

```powershell
docker exec -it toonflow-phase3-test bun run --cwd apps/server localOwnerSetup
```

只在容器终端中输入确认短语并建立自己的账号和密码；密码输入不回显，也不要发到聊天中。完成后在新标签打开 `http://localhost:3001/#/multiTenant`，使用该账号登录。此操作只建立测试部署的本地所有者身份，多租户开关保持关闭。然后在 Codex Desktop 中重新启用 `toonflow_phase3_test` MCP，并回复“初始化和登录已完成，MCP 已恢复”；后续会从 MCP 项目登记与 Plan 准备继续，停在真实生图批准前。
