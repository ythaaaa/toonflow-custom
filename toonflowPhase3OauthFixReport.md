# Toonflow 阶段3测试环境 OAuth 授权诊断与修复报告

日期：2026-12-04  
范围：仅阶段3测试环境 `toonflow-phase3-test` 与开发分支源码；未修改正式服务、正式数据卷或正式授权。

## 结果

旧请求曾被 `auth.openai.com` 明确拒绝，返回 `invalid_authorize_request`。更新授权协议参数并仅重建测试服务后，测试服务生成的授权请求已进入 OpenAI 登录页。浏览器当前停在登录页，尚未提交账号信息或完成回调；会员状态仍为未认证。

没有提交 GPT 图片任务或 H3 视频任务。

## 实际实现链路

1. 前端 `gptImageGenerator.vue` 的“独立 ChatGPT 授权”调用 `POST /api/gptImage/login`，收到 `{ url }` 后将新窗口导航到该 URL。
2. 服务端 `routes/gptImage/login.ts` 校验请求来源与 Host 一致，再调用 `startSubscriptionLogin()`。
3. 测试页 `http://localhost:3001` 发起 API 请求时，Host 和 Origin 均为测试端口 3001；请求成功。授权 URL 不使用 MCP 的 `appOrigin`。

## 原请求与根因

从原测试服务生成的 URL 读取到的参数如下。随机值已脱敏：

| 参数 | 原值 |
|---|---|
| 授权端点 | `https://auth.openai.com/oauth/authorize` |
| `client_id` | `app_EMoamEEZ73f0CkXaXp7hrann` |
| `redirect_uri` | `http://localhost:1456/auth/callback` |
| `scope` | `openid profile email offline_access api.connectors.read api.connectors.invoke` |
| `state` | 已生成，43 字符 |
| PKCE | `code_challenge` 已生成，43 字符；方法为 `S256` |
| 额外参数 | `id_token_add_organizations`、`codex_cli_simplified_flow`、`originator` |

前端正确调用了测试服务。直接失败点在上游 OAuth 校验：服务端请求使用了旧 authorize 路径、旧客户端参数集和不符合当前 ChatGPT 计划授权流程的 `localhost` 回调。旧请求未提交正式端口 3000，也未使用正式会员授权。

原实现把 `state` 与 `code_verifier` 放进服务进程内的 `pending` Map，再返回授权 URL；二者在当前进程内可供回调校验，但没有落盘，服务重启后需要重新发起授权。原请求没有 `nonce`。

OpenAI 当前公开的 ChatGPT 计划使用流程要求首次注册使用 `dynamic_agent_client`，授权端点为 `/api/accounts/authorize`，回调使用 `127.0.0.1` loopback 主机，并带有 `resource`、`nonce`、`ext_agent_host_id`、PKCE 和对应权限范围。官方说明明确要求不要将 `127.0.0.1` 替换为 `localhost`。[OpenAI：Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)

因此，测试页面仍使用 `http://localhost:3001`，而 OAuth 回调使用 `http://127.0.0.1:1456/auth/callback`。这两个主机名不能按最初设想统一；上游协议对回调主机有明确要求。回调端口 1456 仍指向测试容器，且仅绑定到本机 loopback。

`appOrigin=http://127.0.0.1:3000` 是容器内 MCP runtime 访问同一容器 HTTP 服务的地址。测试 Compose 将容器端口 3000 映射到宿主机 3001；`appOrigin` 不会进入 OAuth URL，也不代表正式服务。

## 修复内容

仅修改了 [gptImageSubscription.ts](/D:/codex/toonflow-phase3-company/apps/server/src/utils/gptImageSubscription.ts)：

- 将 authorize 和 token endpoint 更新为当前公开流程路径。
- 使用 `dynamic_agent_client` 首次注册，并带上稳定的 `agent_name_hint` 和 `ext_agent_host_id`。
- 回调改为 `http://127.0.0.1:1456/auth/callback`；授权与 code exchange 复用同一 URI。
- 增加 `resource`、`nonce` 及 `resource.invoke chatgpt.tokens.use.direct` scope。
- 在返回 URL 前先保存 state、verifier、nonce、redirect URI、client ID 和有效期到进程内 pending 上下文；主机 ID 保存在测试数据卷的 `gptImageSubscription/hostId`，权限为 `0600`。
- 回调校验 state、一次性消费上下文、处理拒绝响应和动态注册返回的 client ID；兑换 code 时发送相同 redirect URI、PKCE verifier 与 resource。
- 保存并校验 ID Token 的签名、issuer、audience、有效期和 nonce；刷新时使用本次授权返回的 client ID。

此修复没有读取或复制正式 `settings.json`、正式会员 Token 或正式 Provider 配置。

## 回归结果

- `docker compose ... build toonflowPhase3Test` 成功；只重建了阶段3测试镜像。
- 只重建/启动 `toonflow-phase3-test`，其仍挂载 `toonflow_phase3_test_data:/app/data`；正式容器 `toonflow-toonflow-1` 仍运行并使用 `toonflow_toonflowData:/app/data`。
- 对测试服务执行与前端按钮相同的 `POST /api/gptImage/login`，返回请求字段符合修复后的流程：
  - endpoint：`https://auth.openai.com/api/accounts/authorize`
  - `client_id=dynamic_agent_client`
  - `redirect_uri=http://127.0.0.1:1456/auth/callback`
  - `scope=openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`
  - `resource=https://api.openai.com/v1`
  - `state`、`nonce`、`code_challenge` 均存在，长度各 43；`code_challenge_method=S256`
  - `ext_agent_host_id` 与 `agent_name_hint=Toonflow` 均存在
- 将服务实际返回的 URL 打开后，浏览器落到 `https://auth.openai.com/log-in` 的“欢迎回来”登录页，没有再出现 JSON 错误。
- `127.0.0.1:1456/auth/callback` 在测试容器上有响应；不带 OAuth state 的探测返回预期的 400 无效状态页。
- 测试会员状态仍为 `authenticated=false`、无邮箱；尚未写入测试会员授权凭证。

回归时实际 G1 仍是待创作者审核状态，短剧镜头面板因此没有显示生图组件。没有替创作者通过 G1；为验证授权服务和上游跳转，直接调用了该按钮所使用的同一个测试 API。浏览器按钮本身的点击链路仍需在创作者通过 G1 后从界面复点确认。

类型检查已运行，但仓库缺少生成文件 `.hutch/devkit/api/config/ElectrobunConfig`，所以 `apps/server` 的整体 `typecheck` 退出失败；输出未再报告本次 OAuth 文件的 TypeScript 错误。Docker 构建和实际授权跳转均成功。

## 创作者下一步

OpenAI 登录页已在浏览器中打开。请在该页自行输入邮箱，或选择 Google、Apple、Microsoft、手机号登录并完成 OpenAI 提示的授权步骤。回调将回到 `http://127.0.0.1:1456/auth/callback`，由测试容器处理。登录完成只会写入测试数据卷中的授权记录，不会自动提交生图。

如果容器在登录完成前重启，pending state 会失效；重新在测试环境发起授权即可。若之后需要在 Toonflow 镜头面板中看到授权按钮，还需先由创作者在测试工作台通过当前待审的 G1。

## 2026-12-04 专项复测补充

### 本轮实际请求与失败点

重新从测试服务生成授权请求后，浏览器进入了 OpenAI 的 ChatGPT 登录/授权流程，没有复现 `invalid_authorize_request`。请求使用 `/api/accounts/authorize`、`dynamic_agent_client` 首次注册流程、`http://127.0.0.1:1456/auth/callback`、`response_type=code`、官方权限范围、`resource=https://api.openai.com/v1`、随机 `state` / `nonce` 和 PKCE S256；所有随机值均未写入报告。

授权页批准后，浏览器确实回到了 `http://127.0.0.1:1456/auth/callback`。本地回调已完成 code 交换、ID Token 校验及 `chatgpt.tokens.use.direct` 权限检查；旧实现随后因要求 `chatgpt_account_id` 而拒绝保存凭证。官方 SIWC 文档规定以已验证的 ID Token `sub` 作为账户身份，并将 `https://api.openai.com/auth` 下的认证元数据视为不透明值，没有承诺提供旧 ChatGPT 图片后台需要的 `chatgpt_account_id`。[Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) [Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference)

### 修复与验收

- [gptImageSubscription.ts](/D:/codex/toonflow-phase3-company/apps/server/src/utils/gptImageSubscription.ts) 现在只要求已验证的 access token、refresh token、ID Token 和所需 scope 即可持久化授权记录；不会用 `sub` 冒充 ChatGPT 内部账户 ID。
- 新注册返回的 issued client ID 会先写入测试数据目录的 `gptImageSubscription/registration.json`，避免 code 交换或凭证写入失败后再次走 `dynamic_agent_client`。
- 现有图片执行端在缺少其所需的内部账户 ID 时会在本地拒绝请求，不访问图片生成上游。
- 修复后重新走完授权流程，状态接口返回 HTTP 200 且 `authenticated=true`；`gptImageSubscription/auth.json` 与 `registration.json` 均存在于 `toonflow_phase3_test_data:/app/data`，权限均为 `0600`。没有读取或输出记录内容。
- 测试容器 `toonflow-phase3-test` 运行正常，只挂载阶段3测试卷并绑定宿主机 loopback 的 3001、1456 端口。正式容器 `toonflow-toonflow-1` 仍运行并使用 `toonflow_toonflowData`。
- 未提交 GPT 生图或 H3 任务，也未更改审核门禁。

### 尚未完成的图片执行验收

OAuth 已认证，但当前图片执行源码使用 `chatgpt.com/backend-api/codex/images/generations`，而官方 SIWC 计划授权示例要求使用 `https://api.openai.com/v1/responses`；官方图片生成工具通过 Responses API 的 `image_generation` tool 执行。[OpenAI image generation](https://developers.openai.com/api/docs/guides/tools-image-generation) 因此当前实现已阻止在缺少内部账户 ID 时发出图片请求。后续需单独迁移并验收官方 Responses API 图片路径；本轮没有提交图片任务。

`apps/server` 的 `bun run build` 通过。`bun run typecheck` 仍被仓库缺少 `.hutch/devkit/api/config/ElectrobunConfig` 阻断，未报告本次文件错误。
