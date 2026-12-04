# Toonflow 画布身份只读核查

核查日期：2026-12-04  
工作区：/app/data/workspaces/myProject  
测试 MCP：toonflow_phase3_test

## 核查结论

1. 当前 Codex 内置测试 MCP 已连接浏览器页面。getAppState 返回连接 1f785c95-a6cb-4877-8eac-9bc26d018eeb，目录为 /app/data/workspaces/myProject，活动画布为 dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json。核查首尾两次 getAppState 均为该连接和画布。
2. myProject 下恰好有两张画布。画布1.json 是工作区普通空白画布，0 节点、0 连线；dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json 是阶段 3 测试 Drama 项目第 2 集的画布，9 节点、6 连线。
3. 先前报告中的 nodeCount=9、edgeCount=6 确切属于上述 dramaCanvas 画布，不属于画布1。先前阶段 3.4 的画布读取选中了正确的测试项目画布；这只证明画布身份与读取对象正确，不代表 Mock 端到端验收已完成。
4. 若“正式画布”指与 Drama 测试项目相对的工作区普通画布，它是画布1.json。但两份画布文件都没有“正式/生产”标志；画布1还是空白文件，不能据此证明它承载正式业务数据。测试画布的身份则由项目名称、剧集 ID、文件名和节点绑定共同确定。

## Codex 内置 MCP 实际调用

| 调用 | 实际返回 |
| --- | --- |
| getAppState | connections 为 1 条；connectionId=1f785c95-a6cb-4877-8eac-9bc26d018eeb；directory=/app/data/workspaces/myProject；canvasId=dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json；panel=canvas。 |
| getCanvas，include=canvases | canvasCount=2；当前画布 nodeCount=9、edgeCount=6、selectedCount=1；列表包含画布1.json 和完整 dramaCanvas ID，无下一页。 |
| findCanvasNodes | 在当前 dramaCanvas 返回全部 9 个节点，totalNodes=9、hasMore=false。 |
| getCanvasEdges | 在当前 dramaCanvas 返回全部 6 条连线，totalEdges=6、hasMore=false。 |
| listDramaProjects | 返回测试项目“阶段3参考图片绑定验收”，项目 ID 为 963548e0-1c3e-4b55-9b37-486d2d4bdf30，genre 为“测试”。 |
| getDramaProject | 该项目包含第 2 集“参考图绑定验收”，episodeId=69c84582-38b7-461e-8c28-a46985a0e8d1；其镜头 SH001、素材和 VideoSegment 与当前画布节点相符。 |
| getCanvasNodes | 实时读取剧本节点的 data.dramaBinding：role=script，projectId=963548e0-1c3e-4b55-9b37-486d2d4bdf30，episodeId=69c84582-38b7-461e-8c28-a46985a0e8d1。 |
| 末次 getCanvas | 仍返回同一活动 dramaCanvas，nodeCount=9、edgeCount=6。期间没有切换画布。 |

当前 MCP 页面状态只返回工作区、面板和 Canvas ID，不返回页面 URL。本次核查可直接确认 MCP 连接到 myProject 的上述活动画布；测试页面 URL 由既有浏览器记录和测试容器端口映射辅助确认。

## 两张画布的数据

为避免切换当前画布，画布1的持久化快照经测试容器只读读取。dramaCanvas 同时用实时 MCP 工具和同一测试容器的只读文件快照交叉核对。两份文件顶层字段都是 toonflowCanvas、nodes、edges、viewport，toonflowCanvas 均为 true；文件内部没有独立 canvasId 或 dramaProjectId 字段，因此完整 Canvas ID 以文件名和 MCP 列表为准。

| 名称 | 完整 Canvas ID / 文件名 | 节点 | 连线 | 身份证据 |
| --- | --- | ---: | ---: | --- |
| 画布1 | 画布1.json | 0 | 0 | 普通空白画布；没有节点，也没有 data.dramaBinding。文件大小 118 字节。 |
| Drama 测试画布 | dramaCanvas963548e01c3e4b559b37486d2d4bdf3069c8458238b7461e8c28a46985a0e8d1.json | 9 | 6 | 文件大小 20230 字节；6 个节点带同一测试项目与剧集的 data.dramaBinding；当前 MCP 实时读数也为 9/6。 |

dramaCanvas 的 9 个节点分别是：剧本、场景、SH001 镜头、SH001 GPT 会员生图业务节点、V001 VideoSegment、两张普通图片节点、DramaAsset 业务节点，以及原生图片生成节点 a0dbf7f9-866e-4c1d-926a-44a5adeafba4。6 条连线属于该画布的剧本、场景、镜头、素材与视频片段关系。

## DramaProject、Canvas ID 与 CanvasBinding

- DramaProject.id = 963548e0-1c3e-4b55-9b37-486d2d4bdf30；测试第 2 集 episodeId = 69c84582-38b7-461e-8c28-a46985a0e8d1。
- 项目 ID 去掉连字符得到 963548e01c3e4b559b37486d2d4bdf30；剧集 ID 去掉连字符得到 69c8458238b7461e8c28a46985a0e8d1。源码以 dramaCanvas + 这两段无连字符 ID + .json 计算预期画布名，结果与当前完整 Canvas ID 完全一致。对应校验见 apps/server/src/utils/mcp/tools.ts 第 833、907 行。
- DramaProject 项目对象没有单独的 canvasId 字段。画布业务关联保存在节点的 data.dramaBinding，类型是 DramaCanvasBinding，至少包含 role、projectId、episodeId；定义和读取逻辑见 apps/web/src/lib/dramaCanvas.ts 第 8、95 行。页面按绑定中的 projectId 加载项目并校验 episodeId，见 apps/web/src/pages/workspace/panels/canvas/index.vue 第 1275 行起。
- dramaCanvas 文件中的 6 个业务节点都指向上述同一个 projectId 和 episodeId，角色分别为 script、scene、shot、gptImage、videoSegment、imageAsset。画布1没有任何绑定节点。
- dramaCanvas 中另外 3 个节点（两张普通图片和原生图片生成节点）没有 data.dramaBinding。原生图片节点位于正确的测试画布，但“位于画布”本身不等于“已通过 CanvasBinding 绑定 DramaShot”。先前画布读取没有证明后续 Plan、素材登记或端到端联动完成。
- 剧本节点名称含“正式 V001”，这是项目中剧本版本的显示文字，不能当作生产环境或正式画布的身份标志。

## 操作边界

本轮只使用 getAppState、getCanvas、findCanvasNodes、getCanvasEdges、getCanvasNodes、listDramaProjects、getDramaProject 这些读取工具，以及对测试容器内两份画布文件的只读查看。没有创建或切换画布，没有修改节点、连线、数据库、MCP 配置或容器状态，也没有删除内容。阶段 3.4 开发保持暂停。
