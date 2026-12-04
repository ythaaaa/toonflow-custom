# Toonflow 阶段 3.1 OAuth 与图片 API 兼容性

核实日期：2026-12-04。结论：**当前 ChatGPT 会员 SIWC OAuth 凭证不支持通过官方 Responses `image_generation` 工具生成图片。** 授权成功只证明获得该预览流程的凭证，不构成图片工具授权。本阶段没有提交任何真实图片请求。

## 官方依据与边界

| 问题 | 官方文档结论 | 对 Toonflow 的影响 |
| --- | --- | --- |
| OAuth 凭证的用途 | [SIWC 登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) 使用授权码、动态 Client ID、PKCE、loopback 回调和 `resource=https://api.openai.com/v1`。[Token 参考](https://developers.openai.com/siwc/token-sharing-open-source/token-reference) 标明 access token 的 `aud` 为公开 API，含授权 scope，认证元数据为不透明字段。 | 当前授权链路总体与 SIWC 形态相符；不能从 `aud` 推导所有 API/工具都可用，也不能将不透明字段解释为旧后端的 `chatgpt-account-id`。 |
| SIWC 可调用什么 | [模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) 指定 `POST https://api.openai.com/v1/responses`、所选账号可用模型、`store:false`、`stream:true`；明确不要指向 ChatGPT `backend-api`。 | 当前 `chatgpt.com/backend-api/codex/images/...` 路径不在受支持流程中。不能凭 `authenticated=true` 继续使用。 |
| 图片工具在 SIWC 中 | [SIWC 预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) 的 Unsupported tools 明确列出 **Image generation**。同页还限制 `background`、`previous_response_id`、`safety_identifier` 等字段。 | 不能把通用 Responses 图片示例直接套用会员 OAuth；即使同为 `/v1/responses`，也会违反当前 SIWC 能力边界。无需通过真实扣费请求“试错”。 |
| 图片工具的普通 API 能力 | [Responses 图片生成指南](https://developers.openai.com/api/docs/guides/tools-image-generation) 描述 `tools:[{type:"image_generation",model:...}]`，可输入图像，返回 `image_generation_call.result` Base64；可选 `tool_choice`、尺寸、画质、格式、压缩、背景、`action`。 | 这是普通 OpenAI API 路径的技术设计依据，**不表示会员计划 Token 能使用该工具**。普通 API Key 的账务和资格需单独配置与展示。 |

## 参数和结果映射审计

现有 Provider 直接把 `gpt-image-2` / `gpt-image-2.5-*` 当请求的 `model` 传给旧图片 URL，并从 `data[0].b64_json` 取结果。若未来采用获准的普通 Responses API，需要顶层**可用主模型**，图片模型放在工具 `model`；输入参考图按公开支持的图像输入方式传递；从流的 `response.completed.output` 读取 `image_generation_call.result`，处理 `response.failed`、流中断、超时与不确定结果。`revised_prompt` 可记录为结果元数据，不得悄悄覆盖创作者批准的原始提示词。当前 `size` 和 `quality` 白名单需与实际模型文档及账户能力核对；`2.5` 的 `xhigh/max` 不能应用到 `gpt-image-2`。画幅应映射到该模型实际允许的尺寸，不能承诺任意比例。参考图“最多 5 张、每张 12 MB”是当前 Toonflow 本地限制，不是官方 SIWC 会员支持结论。多图/多版本生成数量须按执行通道定义独立计划和额度，不能把一次工具调用结果数量猜为固定值。

## 可行方案与决策门槛

1. **会员 OAuth 路线：暂停图片执行。** 保留当前测试授权用于受支持的 SIWC 文本推理；图片 Provider 对该凭证关闭执行入口，明确显示“当前官方会员授权不支持图片工具”。只有官方文档更新并明确放开该能力，才重新评估。
2. **普通 OpenAI API 路线：可设计，需创作者另行批准。** 使用创作者提供的**独立 API Key/项目与账务**，按普通 Responses 图片工具文档实现图片生成/编辑。不能把 ChatGPT 会员计划额度、价格或账号授权复用为 API 计费承诺。先通过 Mock 验证协议，最终一张真实图须单独审批。是否以普通 API 替代“会员生图”产品目标由创作者决定。
3. **其他官方获许可图片路径：待官方明确授权。** 不研究或绕过私有 `backend-api`，不抓取浏览器内部请求当作接口合同。

## 用户界面必须准确表达

授权状态至少区分 `authenticated`（SIWC 身份）、`imageCapability`（明确支持/不支持/未知）、`generationProvider`（会员或普通 API）、`billingSource`。当前会员路径应为“不支持”，生成操作禁用。没有官方可读取的剩余额度接口时显示“不可获取”，不得展示推测额度或把本地全局成功上限当作会员余额。
