# Toonflow 阶段 3.4 MCP 页面连接排查与验收记录

记录日期：2026-12-04（Asia/Shanghai）

## 结论

- Codex Desktop 到测试 MCP 的传输正常；本轮检查到 50 项 Toonflow 测试 MCP 工具。没有出现 Transport closed。
- 页面注册机制已从源码确认，且至少有一次注册成功：getAppState 曾返回测试页面连接，getCanvas、findCanvasNodes 和 getCanvasEdges 经 Codex 内置测试 MCP 实际读取成功。
- 后续再次尝试刷新 Chrome 页面时，浏览器控制 API 在 Emulation.setFocusEmulationEnabled 超时；之后 getAppState 返回空 connections，getCanvas 再次提示页面未连接。因此“刷新后能稳定重连”未通过，不能宣告阶段 3.4 页面连接验收通过。
- 初始故障有明确证据属于 A：浏览器载入过期前端 chunk，该 chunk 预加载的旧 CSS 返回 404，前端未完成挂载，App.vue 中的 useMcpControl 没有启动。刷新后曾恢复一次连接。最近一次连接丢失的具体触发点无法从现有日志判定；不将 CDP 超时直接认定为 MCP 连接故障原因。
- 没有调用任何画布写入、原生图片 prepare/execute、创作者审批、真实 GPT 生图或 H3 视频生成。测试数据库和数据卷未写入。隔离 Mock 代码已经改动并构建成新镜像，但新镜像没有部署到运行中的容器；Mock 端到端验收尚未执行。

## 环境与隔离证据

- 项目目录：D:\codex\toonflow-phase3-company
- 分支：codex/phase3-native-gpt-image；HEAD：9f726a1ae76c43a1543cb809e77990dfc5355548。
- 浏览器页面：Chrome 中打开的 http://localhost:3001/#/workspace，标题 Toonflow。
- 测试容器：toonflow-phase3-test，运行中；容器 ID 前缀 7232fdcbf475；启动时间 2026-12-04T05:01:04Z。
- 测试卷：toonflow_phase3_test_data 挂载到 /app/data。compose 将 127.0.0.1:3001 映射到容器端口 3000。
- Codex 的测试 MCP 进程参数指向容器内 /app/build/mcp/stdio.js --runtime /app/data/mcpRuntime10588.json。该 runtime JSON 的 MCP endpoint 是 http://127.0.0.1:10588/mcp；token 长度为 64，未读取或记录 token 内容。
- apps/server/src/index.ts 用容器内实际服务端口 3000 初始化 appOrigin；Docker 把容器端口 3000 映射到宿主机 3001。页面注册使用相对 URL /api/mcp/control/events，浏览器 Origin 与 Host 都是 localhost:3001。页面注册不使用 MCP runtime endpoint，也不依赖 runtime/session ID；当前配置没有页面注册地址错配证据。
- Compose 环境设置 TOONFLOW_NATIVE_GPT_IMAGE_MODE=test、TOONFLOW_NATIVE_GPT_IMAGE_MAX_SUCCESSFUL=1。正式容器和正式数据卷没有被访问或修改。
- Codex Desktop 测试 MCP 工具数：检查前和检查后均为 50。没有改工具数量、工具权限或审批工具暴露范围。

## 页面连接机制与源码追踪

1. apps/web/src/App.vue 第 65、71 行导入并调用 useMcpControl；仅当当前用户 role 不是 user 时调用。
2. apps/web/src/lib/mcpControl.ts 第 46 行起实现桥接。页面生成随机 connectionId，使用当前页面同源地址 GET /api/mcp/control/events?connectionId=...，携带 Bearer token 和 x-toonflow-workspace: 1。该请求建立 HTTP SSE 长连接；不是 WebSocket、BroadcastChannel 或 postMessage。页面状态随后通过 POST /api/mcp/control/state 上报，命令结果通过 POST /api/mcp/control/result 回传。
3. apps/server/src/routes/mcp/control/events.ts 第 6–9 行校验 query 中的 connectionId、页面来源和 MCP 凭证，然后调用 connectControl。
4. apps/server/src/utils/mcp/control.ts 第 42–67 行验证 Origin/Referer 与 Host 相同、localhost 访问限制、Bearer token 和 x-toonflow-workspace。第 69–71 行的 listConnections 直接读取进程内 Map。第 84–103 行在 SSE 连接建立时写入 Map；response/socket close 时删除连接。
5. apps/server/src/utils/mcp/tools.ts 第 660 行附近的 getAppState 直接返回 listConnections()。因此 connections 是实时内存连接表，不来自持久化数据库；getCanvas 需要可用页面连接。
6. apps/server/src/utils/mcp/runtime.ts 第 34–35 行将初始化时传入的服务 URL 转为 appOrigin。runtime JSON 保存 MCP endpoint 和 token；页面注册自身走相对同源地址，端口 3001 到容器端口 3000 的映射与此设计一致。

## 故障定位（A–F）

### 初始故障：A，前端没有发起有效注册

此前 Chrome 页面控制台记录到旧入口 index-CMUSRZEZ.js 预加载 workspace--nzT4FQS.css，但该旧 CSS 返回 404。前端入口初始化中止，所以没有运行 App.vue 的 useMcpControl，也就没有建立 SSE 注册请求。浏览器当时虽然显示 localhost:3001 页面，不能据此认为页面已注册。

刷新后曾通过 Codex 内置 MCP 观察到 connections 由空变为非空；这证明至少一次 GET 注册通过了服务端来源、凭证校验并进入 connectControl。当前测试服务直接 GET / 返回的入口为 /assets/index-DIr1aEDv.js，当前入口不再引用旧 CSS；旧 CSS URL 仍返回 404。浏览器控制台在最后一次刷新后不可读，因此无法确认该次 Chrome 页面实际加载了哪个入口资源。

### 最近一次刷新后的状态：未重连；A–D 中的具体触发点未能进一步区分

- getAppState 的 connections 再次为空；以测试工作目录调用 getCanvas，实际返回：“The tool is disabled, or the required Toonflow page is not connected, please re-read the tool list”。
- 连接管理器在 SSE close 时会删除 Map 项。空列表证明当前没有已注册连接，但单靠空列表无法证明浏览器是否完全没发请求、是否请求地址错误、是否因鉴权拒绝，或 SSE 是否建立后立即关闭。
- 最近 30 分钟的测试容器日志没有 MCP 注册路由、鉴权拒绝或连接错误记录；当前 events 路由没有逐请求日志，所以日志缺失不能证明请求未到达。
- Chrome 的 openTabs 和 URL/title 查询曾返回目标测试页；reload、AX/DOM 与截图调用则在 Emulation.setFocusEmulationEnabled 超时。该 CDP 超时限制了刷新后的页面和控制台检查；它本身不是 MCP Transport closed，也不能解释服务端 connections 为空。
- B：没有同源相对 URL 指向错误页面的证据。C：首次成功注册证明凭证与来源校验至少曾通过；最近一次拒绝没有服务端日志证据。D：SSE 曾建立，且源码确认连接断开会移除 Map 项；最近一次断开是否因重载仍无法从日志确定。E：源码确认 getAppState 与连接 Map 直接对应，不存在注册成功但另一个持久化连接表未更新的情况。F：最近一次刷新后的确切触发点仍待取得浏览器控制台/网络记录或服务端请求级日志。

## Codex 内置 MCP 实际调用证据

| 调用阶段 | 实际返回 |
| --- | --- |
| 初始检查 | getAppState 返回 connections: []，workspaceRoot 为 /app/data/workspaces。 |
| 页面首次恢复后 | getAppState 返回 1 条连接，connectionId 为 58d19157-daff-41e3-8bec-8bb260ac110e，directory 为 /app/data/workspaces/myProject，活动面板为 canvas。 |
| 画布读取 | getCanvas 首先读取画布1.json，nodeCount=0、edgeCount=0；随后通过 MCP 切换并读取 Drama 画布 dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json，nodeCount=9、edgeCount=6。 |
| 节点和连线读取 | findCanvasNodes 实际返回全部 9 个节点；getCanvasEdges 实际返回全部 6 条连线。节点包含 V001 剧本节点、场景节点、SH001 镜头节点、SH001 GPT 会员生图 Drama 节点、V001 VideoSegment 节点、两张 remote-image 节点、DramaAsset 节点，以及 ID 为 a0dbf7f9-866e-4c1d-926a-44a5adeafba4、标签为“阶段3原生会员生图计划（单张）”的原生图片节点。 |
| 连线读取 | 六条关系为：Scene→Shot、Script→Scene、Shot→GPT Drama 节点、参考 Asset→GPT Drama 节点、Shot→VideoSegment、Asset→VideoSegment。 |
| 再次刷新后 | getAppState 再次返回 connections: []；getCanvas 返回页面未连接提示。此状态为当前验收结论，刷新重连失败。 |

MCP 实际读取的项目为“阶段3参考图片绑定验收”，projectId 963548e0-1c3e-4b55-9b37-486d2d4bdf30；episodeId 69c84582-38b7-461e-8c28-a46985a0e8d1；sceneId 3a27c76c-6815-4057-aad8-2fd0dcb9fa76；shotId b322e5e1-c41a-407c-83e2-ea9c8b4a4237；VideoSegment ID f7d31706-a61d-4ee8-a7ba-f5615166a82d；DramaAsset ID 4bca4570-41a0-46c2-a503-4998f08bc4c3。该 Asset 的两个现有图片版本为 bc11986f-0eed-4b9f-a5fa-8840923e3e63 和 20d5d690-008c-4167-a144-b8cb582debef。读取仅通过 MCP 实时画布工具完成，没有直接读写画布 JSON。

## 阶段 3.4 Mock 端到端状态

- 测试 SQLite 的只读检查结果为 adminConfigured=false、registeredNativeProjects=0。现有 prepare/execute 流程仍要求测试环境创作者身份和既有审批；本轮没有创建管理员、注册项目、调用审批或绕过批准门禁。
- 隔离 Mock 源码改动位于 apps/server/src/utils/mcp/tools.ts、apps/server/src/utils/nativeGptImage.ts、apps/server/src/utils/nativeGptImageDrama.ts、packages/multiTenant/db/schema.ts 和 apps/web/src/lib/mcpControl.ts。它为测试模式准备固定本地 PNG，保留已有 Plan、一次性额度、创作者批准、UNKNOWN 状态恢复、DramaAsset 版本登记和 DramaShot/VideoSegment 关联逻辑；没有增加 MCP 工具。
- Docker 构建成功，生成镜像 ID sha256:0203ef7a0e717cec38755433272bcedac37d4a886149441eb63af63e9c10c768。运行中的测试容器仍使用旧镜像 sha256:f3b440bc8b01b7c11c5d6f7ca776ff4ba1ffe1549d3d0982ca2a0216626a7bc0；没有 compose up、重启容器或迁移数据。
- 原生图片 Plan、Mock 图片写盘、DramaAsset 版本登记、VideoSegment 更新、画布同步、刷新回读、稳定 ID 去重和 UNKNOWN 恢复均未执行，不能报告通过。
- 未调用真实 GPT 图片生成或 H3 视频生成。没有画布写操作、数据库业务写入或正式数据修改。

## 文件、工作区与检查

- 开始时用户已有的 9 个修改文件和 13 个未跟踪文件均保留；没有执行 git clean、reset 或 stash。期间新增的代码差异使修改文件数为 10；本报告创建后未跟踪文件数为 14。
- git diff --check 通过，仅有 apps/server/src/router.ts 的 CRLF 提示。
- Docker build 的 Vite/应用构建步骤通过。server/web typecheck 未通过：server 报缺少生成文件 .hutch/devkit/api/config/ElectrobunConfig；web 另有现存的设置面板、Drama 画布组件、canvas/index.ts 类型错误及相同生成文件缺失。没有把类型检查结果当作功能验收。
- 没有运行或新增测试文件。没有修改生产容器、生产数据卷、MCP 配置、工具权限或 50 项工具清单。

## 尚未解决与后续门槛

1. 需恢复 Chrome 页面刷新后的可观察性，并确认测试页面的 SSE 注册请求和控制台状态；随后重新用 Codex 内置 MCP 验证 connections 非空、getCanvas、全量节点/连线及再次刷新后的回读。
2. 测试数据库需要由用户通过既有流程初始化或登录测试创作者身份并满足项目登记/审批前置条件。身份凭证不应写入本报告或聊天。
3. 上述两项通过后，才能在运行中的 toonflow-phase3-test 上继续执行隔离 Mock 端到端验收。当前新构建镜像未部署，不能把源码构建成功视为容器运行版本已更新。

本报告的当前验收结论：页面连接曾经恢复并通过 Codex 内置 MCP 读到真实画布；最近一次刷新后连接未恢复，阶段 3.4 Mock 端到端验收未通过，等待创作者完成测试环境准备与验收。
