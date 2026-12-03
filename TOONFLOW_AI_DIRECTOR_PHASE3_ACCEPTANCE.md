# Toonflow AI Director 阶段3验收报告

**验收结论：尚未通过最终验收。** 阶段3受限生图代码已构建并部署到家庭电脑，但本轮Codex MCP传输在Toonflow容器更新后关闭；Codex当前会话仍缓存49项工具，新增工具尚未在Codex内置MCP中实际发现。阶段2参考图片绑定也因浏览器本地文件上传权限未开启而未完成。没有提交GPT会员生图或H3视频任务，也没有修改正式短剧。

## 1. 执行环境与源码

| 项目 | 结果 |
|---|---|
| 计算机 | `DESKTOP-OJ6H638`（家庭电脑） |
| Windows用户 | `yth` |
| 预期源码目录 | `C:\Users\yth\Desktop\Toonflow`，分支 `master`，提交 `45d0b63d2974e2025d317fd7f8a623adcecca612`，有11项本地修改 |
| 本次安全检出 | `C:\Users\yth\Desktop\toonflowUpgrade`，分支 `codex/phase3-native-gpt-image` |
| 基础发布 | `21ffd8befda115bc12df63842a76782de8c32db9` |
| 远程发布 | 未推送 |

预期目录含创作者本地修改，因此源码和Docker构建在旁边的干净检出中进行；未改写预期目录。该检出以预期发布SHA为基线。最终本地检查点将只包含本报告、受限生图MCP实现、权限清单/迁移脚本和升级文档。

## 2. Docker与家庭数据

- Toonflow容器：`toonflow-toonflow-1`，当前镜像 `sha256:3df845ad9795ba3ac68558da31a7f25ef71aa4110669fe244345e69e4745f25f`。
- 网页 `http://localhost:3000/` 返回HTTP 200。
- 容器继续挂载原数据卷 `toonflow_toonflowData` 到 `/app/data`；未删除卷、未清空或初始化工作区。
- 当前工作区媒体清点为51张图片、7个视频，共58个媒体文件。家庭备份的升级前/升级后清单也记录51张图片、7个视频；此前逐文件哈希核对结果为58项全部匹配。本轮仅重建并重启Toonflow容器，复用同一卷。
- `settings.json` 在本轮容器重建前后均为10005字节。会员授权状态端点返回 `authenticated: true`，当前默认模型为 `gpt-image-2`；只读取状态，没有提交图片任务。
- 其他Docker容器与数据卷未操作。

## 3. settings历史比较与H3配置

备份位置：`C:\Users\yth\Desktop\ToonflowBackups\homeUpgrade-20261202-224345`。其中的 `dataInventoryBefore.json` 与 `dataInventoryAfter.json` 记录升级前后设置文件均为9419字节、10个顶层配置组，Provider/H3相关组名均为 `customProviders`、`mediaProviderConfigs`、`toonflowProvider`。清单还记录家庭媒体数量前后相同；清单本身不含这些配置组的实际字段值。

当前活动设置文件为10005字节，比历史摘要记载的9419字节多586字节。当前仍有10个设置组；`customProviders` 为空，`mediaProviderConfigs` 包含 `compshare` 与 `autodlComfyUi`，`toonflowProvider` 当前模型为 `deepseek-v4.1-flash`。凭证字段已在本次读取中屏蔽，未输出Token、Cookie、API Key、账号标识或密码。

备份中的48GB `docker_data.vhdx` 未能以只读方式挂载，旧容器rootfs归档也无法完整读取，因此无法结构化还原升级前的Provider值、AutoDL工作流ID/输入映射、H3模型、时长/画幅/分辨率参数或会员授权字段。无法把586字节差异可靠归因为默认字段、序列化格式或真实配置变化，也没有恢复旧settings。当前工作流配置未被本次源码改动直接编辑；其历史值仍须在未来H3生成前人工核查。

当前设置中没有可确认的工作流ID或输入映射字段。启动代码会清理旧名为 `tfrouter.ts` 的Provider适配文件；本次启动后该文件不存在，但备份摘要不含Provider文件级清单，无法确认其历史上是否存在。设置里的Provider键仍保留，GPT会员授权状态仍为已认证。

## 4. 阶段2参考图片与Drama审核

- 用本地Python标准库生成了一张独立合成PNG：`C:\Users\yth\AppData\Local\Temp\toonflowPhase3LanternReference-20261203.png`，3972字节，SHA-256 `0468e3bf5a46158a7d8ca7472f297205b13ba394efb52196d8dba3e3919173c1`。不含私人素材，也未消费会员额度。
- 使用Codex内置画布工具创建的参考图节点ID为 `d05224ad-161c-4ce8-b3ac-a150f3c60001`，但文件上传未完成，节点仍为空。当前浏览器环境阻止本地文件输入；Toonflow的现有 `importImage` 接口只接受安全校验后的公共远程URL，不能安全地用它绕过本地文件上传限制。
- 因图片未导入，阶段2道具DramaAsset、图片版本、分镜参考图、VideoSegment参考图及画布同步均未完成，不能提交返修G2。测试道具 `9fbfa102-a667-42d3-8e29-202612020008` 上次读取状态为“修改中”，意见要求绑定一张来源明确的测试参考图；没有代替创作者审批。
- 上次读取时G1已通过，人物/场景G2已通过，G3/G4依赖尚未解除。没有把下游内容自动标记通过。服务重建后Codex MCP传输关闭，因此这些Drama状态未能再次通过内置MCP刷新验证。
- 第二个隔离项目“完整门禁验收”在浏览器中只读打开，没有写入。正式项目及剧本未修改。

## 5. 阶段3原生图片节点准备

在隔离工作区 `toonflowAcceptance20261202` 的 `画布1.json` 创建原生 `remote-imageGenerationNode`：

- 节点ID：`e5b21769-1dda-4ae8-974a-3005d31c5904`
- DramaAsset草稿ID：`73b7a843-4f21-40d3-986d-00c29488cc91`，尚无图片路径和图片版本
- Provider：`gptImageSubscription`（界面标签“GPT会员生图”）
- 模型：`gpt-image-2`（实时目录显示“GPT Image 2”）
- 画幅：`1:1`
- 分辨率：`1024x1024`
- 质量：`medium`
- 数量：1张
- 参考输入：无；此次机器人测试节点不连接任何参考媒体

完整提示词：

> 原创卡通机器人角色设定图。纯白色无缝背景，单个角色，全身完整，从头顶到双脚全部清晰入画，正面自然站立，居中，四肢完整不裁切。造型简洁、圆润、友好：白色与浅蓝色面板，短小天线，深灰色关节，简单圆形发光眼睛和微笑嘴部。干净的二维卡通产品插画，轮廓清楚，均匀柔和光照，极少细节。不要文字、标志、水印、道具、额外角色、阴影遮挡或复杂背景。

原生节点输出链路已按源码核对：生成结果应写入节点输出 `outputs.image.value.url`，节点请求目录为 `assets/<nodeId>`；专用工具在确认节点文件存在后才创建Drama图片版本并提交G2待审核。文件实际落盘、版本登记和审核持久化仍需真实任务后验收。

会员授权端点当前显示已认证。提交1张图片可能占用GPT会员计划额度或受上游限额影响，无法预先保证剩余额度。**本次没有获得执行批准，也没有调用生成函数。**

## 6. MCP权限与实现

容器重建前，Codex内置MCP实际列出49项工具，清单如下：

```text
addCanvas, addNode, applyCanvasBatch, applyDramaBatch, connectNodes,
createCharacter, createCharacterLook, createDramaAsset, createDramaAssetImageVersion,
createDramaProject, createEpisode, createScene, createScriptVersion, createSeason,
createShot, createVideoSegment, editNode, findCanvasNodes, getAppState, getCanvas,
getCanvasEdges, getCanvasNodes, getDramaAssets, getDramaCharacter, getDramaNextActions,
getDramaProject, getDramaReviewStatus, getEpisode, getEpisodeScenes, getEpisodeScripts,
getEpisodeShots, getEpisodeVideoSegments, getNodeTools, listDramaProjects, listEpisodes,
moveNodes, openDramaCanvas, renameNodes, saveEpisodeDraft, submitDramaReview,
switchCanvas, updateCharacter, updateCharacterLook, updateDramaAsset,
updateDramaProject, updateEpisode, updateScene, updateShot, updateVideoSegment
```

该清单不含删除节点/连线、创作者审核通过、H3生成或通用媒体生成工具。`editNode` 仅允许 `node:getConfig`、`node:setConfig`、`node:setImage`、`node:setPrompt`、`node:setText`；虽然原生图片节点自身注册了 `node:generateImage`，Codex不能通过通用 `editNode` 调用它。

新增专用MCP工具 `nativeGptImage`，只包含准备、单次执行和状态读取路径；限制在名称明确标记为测试的工作区/项目、原生图片生成节点、GPT会员Provider、实时可用模型、单张图片和无参考输入连线。未知状态不重试；节点会在调用Provider前持久化 `mediaTask`，阻止同节点重复提交。状态查询不依赖提交后授权或编辑参数；成功后仅创建图片版本并提交G2，不能批准审核。执行计划暂存在服务进程内；服务重启会失去计划ID，虽然节点持久任务仍阻止重复提交，但自动补录DramaAsset需要继续恢复验收。

白名单迁移脚本先做了 `-WhatIf`，预览为只更新 `[mcp_servers.toonflow]` 的 `enabled_tools` 至50项。实际迁移已完成，仅加 `nativeGptImage`；权限组为读18、写30、审核提交1、创作者审批0、媒体生成1（仅 `nativeGptImage`），不含删除权限。原Codex配置已自动备份至 `C:\Users\yth\.codex\config.toml.bak.20261203-065322161`。本机配置已是50项，但当前Codex会话仍缓存49项；容器更新后内置MCP返回 `Transport closed`。没有使用外部MCP客户端替代验收，也没有关闭或重启Codex。

## 7. 构建与自动检查

- `docker compose -p toonflow build --quiet toonflow`：通过，包含本次MCP实现。
- Compose仅重建 `toonflow` 服务容器并复用 `toonflow_toonflowData`；网页HTTP 200。
- `git diff --check`：通过。
- `apps/server` TypeScript检查：未通过，阻塞在仓库缺少 `./.hutch/devkit/api/config/ElectrobunConfig`。未改动该外部生成配置来掩盖错误。
- 仓库没有现有 `test` 或 `test:*` package脚本；未增加测试文件。
- 尚未通过Codex内置MCP复验新增工具发现、49项权限的重载后状态、参考图导入、画布刷新回读、Drama资产版本和G2结果。

## 8. Git状态与安全

本报告记录的阶段3检查点为 `codex/phase3-native-gpt-image` 上的 `251dfba685d655383c7b97d58f0d1d4da02d299e`，基于发布SHA `21ffd8befda115bc12df63842a76782de8c32db9`。本次跨电脑同步只推送该阶段3分支的源码和文档，不合并 `master`；家庭原始仓库中的11项本地修改未纳入该分支。本文所列机器、工作区和节点信息仅是家庭电脑历史验收记录，不能作为公司电脑现状或资源标识。

没有真实GPT生图、H3任务、正式项目改动、数据卷清空或用户素材覆盖。家庭电脑58个媒体文件与此前清点一致。

## 9. 未解决事项与继续条件

1. 本地合成PNG尚未从浏览器导入，阶段2参考图关系和返修G2未提交；需由创作者在Chrome扩展详情中启用“Allow access to file URLs”后继续上传测试PNG。
2. 需由创作者正常退出并重新启动Codex Desktop，以加载50项白名单并恢复MCP传输。任务未终止Codex。
3. 重启后先通过Codex内置MCP确认49项既有工具仍在、`nativeGptImage` 新工具已出现，且没有删除、创作者审批或H3生成工具；再恢复隔离项目和Drama状态回读。
4. 原settings历史字段仍无法确认；任何未来H3真实生成前必须重新核对AutoDL模型、工作流ID、输入映射、时长、画幅和分辨率。
5. 真实生图计划准备后，向创作者逐项展示节点、上述完整提示词、Provider/模型/参数、数量1及额度影响，等待明确批准；此报告不构成批准。

**是否达到下一阶段开发条件：否。** 需先完成MCP重启后验收、阶段2参考图与G2返修，再到真实GPT会员生图审批关卡。本报告当前状态为“准备已完成，真实生成未授权，自动回写和G2未验收”。
