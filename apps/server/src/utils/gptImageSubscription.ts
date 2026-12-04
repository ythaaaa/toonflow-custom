import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { mkdir, readFile, unlink, writeAtomic } from "@toonflow/file";
import conf from "@/utils/conf";

const callbackPort = Number(process.env.TOONFLOW_GPT_IMAGE_CALLBACK_PORT ?? 1455);
const redirectUri = `http://127.0.0.1:${callbackPort}/auth/callback`;
const dynamicClientId = "dynamic_agent_client";
const agentNameHint = "Toonflow";
const resource = "https://api.openai.com/v1";
const authScope = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const authUrl = "https://auth.openai.com/api/accounts/authorize";
const tokenUrl = "https://auth.openai.com/api/accounts/oauth/token";
const generationUrl = "https://chatgpt.com/backend-api/codex/images/generations";
const editsUrl = "https://chatgpt.com/backend-api/codex/images/edits";
const defaultModel = "gpt-image-2";
const imageQualities: Record<string, readonly string[]> = {
  "gpt-image-2": ["auto", "low", "medium", "high"],
  "gpt-image-2.5-flare": ["auto", "low", "medium", "high", "xhigh", "max"],
  "gpt-image-2.5-sunburst": ["auto", "low", "medium", "high", "xhigh", "max"],
};
const ratioSizes: Record<string, readonly string[]> = {
  auto: ["auto"],
  "1:1": ["1024x1024", "2048x2048"],
  "16:9": ["1536x864", "3072x1728"],
  "9:16": ["864x1536", "1728x3072"],
};
const directory = join(dirname(conf.path), "gptImageSubscription");
const authPath = join(directory, "auth.json");
const hostIdPath = join(directory, "hostId");
const registrationPath = join(directory, "registration.json");
type AuthRecord = { accessToken: string; refreshToken: string; expiresAt: number; authorizedAt?: number; accountId?: string; email: string; clientId?: string; idToken?: string; scopes?: string[]; subject?: string };
type LoginAttempt = { verifier: string; nonce: string; redirectUri: string; clientId: string; dynamicRegistration: boolean; expiresAt: number };
type Input = { model: string; prompt: string; ratio?: string; size?: string; quality?: string; images?: MediaInput[] };
const pending = new Map<string, LoginAttempt>();
let callbackServer: Server | undefined;
let refreshPromise: Promise<AuthRecord> | undefined;
let hostIdPromise: Promise<string> | undefined;
let jwksCache: { expiresAt: number; keys: Array<Record<string, unknown>> } | undefined;

function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) return {};
  try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>; }
  catch { return {}; }
}
function accountId(token: string) {
  const auth = decodeJwtPayload(token)["https://api.openai.com/auth"];
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return "";
  const value = (auth as Record<string, unknown>).chatgpt_account_id;
  return typeof value === "string" && value.trim() === value ? value : "";
}
function email(token: string) {
  const value = decodeJwtPayload(token).email;
  return typeof value === "string" ? value : "";
}
function getHostId() {
  if (!hostIdPromise) {
    hostIdPromise = (async () => {
      try {
        const value = (await readFile(hostIdPath, "utf8")).trim();
        if (/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return value;
        throw new Error("GPT Image OAuth 主机标识格式无效");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const value = `urn:uuid:${randomUUID()}`;
      await writeAtomic(hostIdPath, `${value}\n`, { mode: 0o600 });
      return value;
    })().catch(error => {
      hostIdPromise = undefined;
      throw error;
    });
  }
  return hostIdPromise;
}
async function verifyIdToken(token: string, clientId: string, nonce?: string) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("OAuth 响应中的 ID Token 格式无效");
  const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as { alg?: unknown; kid?: unknown };
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("OAuth ID Token 签名算法无效");
  if (!jwksCache || jwksCache.expiresAt <= Date.now()) {
    const response = await fetch("https://auth.openai.com/.well-known/jwks.json", { signal: AbortSignal.timeout(10000) });
    const body = await response.json().catch(() => ({})) as { keys?: Array<Record<string, unknown>> };
    if (!response.ok || !Array.isArray(body.keys)) throw new Error("无法读取 ChatGPT OAuth 签名密钥");
    jwksCache = { expiresAt: Date.now() + 5 * 60 * 1000, keys: body.keys };
  }
  const jwk = jwksCache.keys.find(item => item.kid === header.kid && item.kty === "RSA" && item.use === "sig");
  if (!jwk || !verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk as never, format: "jwk" }), Buffer.from(parts[2]!, "base64url")))
    throw new Error("OAuth ID Token 签名无效");
  const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
  const audience = claims.aud;
  if (claims.iss !== "https://auth.openai.com" || !(audience === clientId || Array.isArray(audience) && audience.includes(clientId)) ||
      typeof claims.sub !== "string" || typeof claims.exp !== "number" || claims.exp <= Date.now() / 1000 ||
      typeof claims.nbf === "number" && claims.nbf > Date.now() / 1000 || nonce && claims.nonce !== nonce)
    throw new Error("OAuth ID Token 身份或有效期校验失败");
  return claims;
}
function safeMessage(value: unknown, auth?: AuthRecord) {
  let message = value instanceof Error ? value.message : String(value);
  for (const secret of [auth?.accessToken, auth?.refreshToken, auth?.accountId]) if (secret) message = message.replaceAll(secret, "[redacted]");
  return message.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted JWT]").replace(/Bearer\s+[^\s"']+/gi, "Bearer [redacted]").slice(0, 1600);
}
async function readAuth(): Promise<AuthRecord | undefined> {
  let content: string;
  try {
    content = await readFile(authPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const value = JSON.parse(content) as Partial<AuthRecord>;
  if (typeof value.accessToken !== "string" || typeof value.refreshToken !== "string" || typeof value.expiresAt !== "number" ||
      value.accountId !== undefined && typeof value.accountId !== "string")
    throw new Error("GPT Image 授权记录格式无效");
  return { accessToken: value.accessToken, refreshToken: value.refreshToken, expiresAt: value.expiresAt,
    authorizedAt: typeof value.authorizedAt === "number" ? value.authorizedAt : undefined,
    accountId: typeof value.accountId === "string" ? value.accountId : undefined, email: typeof value.email === "string" ? value.email : "",
    clientId: typeof value.clientId === "string" ? value.clientId : undefined,
    idToken: typeof value.idToken === "string" ? value.idToken : undefined,
    scopes: Array.isArray(value.scopes) && value.scopes.every(item => typeof item === "string") ? value.scopes : undefined,
    subject: typeof value.subject === "string" ? value.subject : undefined };
}
async function readRegisteredClientId() {
  let content: string;
  try { content = await readFile(registrationPath, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const value = JSON.parse(content) as { clientId?: unknown };
  return typeof value.clientId === "string" && /^oaiapp_[A-Za-z0-9]+$/.test(value.clientId) ? value.clientId : undefined;
}
async function writeRegisteredClientId(clientId: string) {
  if (!/^oaiapp_[A-Za-z0-9]+$/.test(clientId)) throw new Error("ChatGPT 动态注册返回的客户端 ID 无效");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeAtomic(registrationPath, `${JSON.stringify({ clientId })}\n`, { mode: 0o600 });
}
async function writeAuth(value: AuthRecord) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeAtomic(authPath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}
async function exchange(fields: Record<string, string>) {
  const response = await fetch(tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields), signal: AbortSignal.timeout(30000) });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || typeof body.access_token !== "string") throw new Error(`ChatGPT OAuth failed (HTTP ${response.status}): ${typeof body.error_description === "string" ? body.error_description : typeof body.error === "string" ? body.error : "invalid token response"}`);
  return body;
}
async function storeTokenResponse(body: Record<string, unknown>, clientId: string, nonce?: string, prior?: AuthRecord) {
  const accessToken = String(body.access_token ?? "");
  const refreshToken = typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : prior?.refreshToken ?? "";
  const idToken = typeof body.id_token === "string" ? body.id_token : prior?.idToken ?? "";
  if (!idToken) throw new Error("OAuth 响应缺少 ID Token");
  const claims = await verifyIdToken(idToken, clientId, nonce);
  const subject = typeof claims.sub === "string" ? claims.sub : "";
  const scopes = typeof body.scope === "string" ? body.scope.split(/\s+/).filter(Boolean) : prior?.scopes ?? [];
  if (!scopes.includes("chatgpt.tokens.use.direct")) throw new Error("ChatGPT 授权未包含计划图片服务所需权限");
  if (!subject || prior?.subject && prior.subject !== subject) throw new Error("重新授权返回了不同的 ChatGPT 账户");
  const value: AuthRecord = { accessToken, refreshToken, expiresAt: Date.now() + (Number(body.expires_in) || 3600) * 1000,
    authorizedAt: prior ? prior.authorizedAt : Date.now(),
    accountId: accountId(accessToken) || accountId(idToken), email: typeof claims.email === "string" ? claims.email : prior?.email ?? email(accessToken),
    clientId, idToken, scopes, subject };
  if (!value.accessToken || !value.refreshToken) throw new Error("OAuth 响应缺少 access_token 或 refresh_token");
  await writeAuth(value);
  return value;
}
async function freshAuth() {
  const auth = await readAuth();
  if (!auth) throw new Error("请先在 Toonflow 中完成独立 ChatGPT 授权");
  if (auth.expiresAt > Date.now() + 60000) return auth;
  if (!auth.clientId) throw new Error("授权记录缺少 OAuth 客户端 ID，请重新登录 ChatGPT");
  refreshPromise ??= exchange({ grant_type: "refresh_token", client_id: auth.clientId, refresh_token: auth.refreshToken, resource })
    .then(body => storeTokenResponse(body, auth.clientId!, undefined, auth)).finally(() => { refreshPromise = undefined; });
  return refreshPromise;
}
function imageInfo(bytes: Buffer) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return { mimeType: "image/png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      const marker = bytes[offset + 1]!;
      const length = bytes.readUInt16BE(offset + 2);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker))
        return { mimeType: "image/jpeg", width: bytes.readUInt16BE(offset + 7), height: bytes.readUInt16BE(offset + 5) };
      if (length < 2) break;
      offset += length + 2;
    }
  }
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const chunk = bytes.toString("ascii", 12, 16);
    if (chunk === "VP8X") return { mimeType: "image/webp", width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === "VP8L" && bytes[20] === 0x2f) return { mimeType: "image/webp", width: 1 + (((bytes[22]! & 0x3f) << 8) | bytes[21]!), height: 1 + (((bytes[24]! & 0x0f) << 10) | (bytes[23]! << 2) | ((bytes[22]! & 0xc0) >> 6)) };
  }
  throw new Error("上游响应不是可识别的 PNG、JPEG 或 WebP 图片");
}
function validateImageSize(size: string) {
  if (size === "auto") return;
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) throw new Error("画布尺寸须为 auto 或有效的宽x高分辨率");
  const width = Number(match[1]);
  const height = Number(match[2]);
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  const pixels = width * height;
  if (width % 16 !== 0 || height % 16 !== 0 || long > 3840 || long > short * 3 || pixels < 655360 || pixels > 8294400)
    throw new Error("画布尺寸超出 GPT Image 支持的范围");
}
function ratioForSize(size: string) {
  return Object.entries(ratioSizes).find(([ratio, sizes]) => ratio !== "auto" && sizes.includes(size))?.[0];
}
function promptWithRatio(prompt: string, ratio?: string) {
  if (!ratio) return prompt;
  const direction = ratio === "1:1" ? "方形" : ratio === "16:9" ? "横向宽屏" : "竖向";
  return `${prompt}\n\n请按 ${ratio} 宽高比构图，使用${direction}画幅。`;
}
function requestedAspectRatio(ratio: string | undefined, size: string) {
  if (ratio && ratio !== "auto") {
    const [width, height] = ratio.split(":").map(Number);
    return width && height ? width / height : undefined;
  }
  const match = /^(\d+)x(\d+)$/.exec(size);
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width && height ? width / height : undefined;
}
function validateReturnedAspectRatio(size: string, ratio: string | undefined, width: number, height: number) {
  const expected = requestedAspectRatio(ratio, size);
  if (!expected || !width || !height) return;
  const actual = width / height;
  // Allow small upstream dimension rounding while rejecting a clearly different canvas orientation.
  if (Math.abs(actual - expected) / expected <= 0.08) return;
  const requestedLabel = ratio && ratio !== "auto" ? `${ratio} / ${size}` : size;
  const orientation = actual > 1.08 ? "横向" : actual < 0.92 ? "竖向" : "方形";
  throw new Error(`上游返回图片实际尺寸 ${width}×${height}（${orientation}），与请求画幅 ${requestedLabel} 不符；该结果未标记为成功。`);
}
function inputImage(image: MediaInput) {
  let data: string;
  if (image.type === "base64") data = image.data;
  else if (image.type === "binary") data = Buffer.from(image.data).toString("base64");
  else throw new Error("GPT 会员生图参考图需要先导入当前 Toonflow 工作区");
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(data);
  const raw = match ? match[2]! : data;
  const mimeType = match?.[1] ?? image.mimeType;
  if (!/^image\/(?:png|jpeg|webp)$/.test(mimeType)) throw new Error("参考图仅支持 PNG、JPEG 或 WebP");
  const bytes = Buffer.from(raw, "base64");
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error("单张参考图需小于 12 MB");
  if (imageInfo(bytes).mimeType !== mimeType) throw new Error("参考图格式标记与文件内容不一致");
  return { image_url: `data:${mimeType};base64,${bytes.toString("base64")}` };
}
export async function generateSubscriptionImage(request: Input, signal?: AbortSignal): Promise<MediaAsset[]> {
  assertSubscriptionImageExecutionSupported();
  const qualities = imageQualities[request.model];
  if (!qualities) throw new Error(`GPT 会员生图不支持模型 ${request.model}`);
  const prompt = request.prompt.trim();
  if (!prompt || prompt.length > 10000) throw new Error("提示词须为 1 到 10000 个字符");
  const quality = request.quality ?? "auto";
  if (!qualities.includes(quality)) throw new Error(`模型 ${request.model} 不支持画质 ${quality}`);
  const ratio = request.ratio;
  if (ratio && ratio !== "auto" && !ratioSizes[ratio]) throw new Error("画幅比例仅支持 1:1、16:9、9:16 或 auto");
  const size = request.size ?? (ratio ? ratioSizes[ratio]?.[0] : "auto");
  if (!size) throw new Error("旧版画幅仅支持 1:1、16:9、9:16 或 auto；请使用宽x高分辨率");
  if (request.size && ratio && ratio !== "auto" && !ratioSizes[ratio]?.includes(request.size))
    throw new Error("所选画幅与分辨率不一致");
  validateImageSize(size);
  const outputRatio = ratio && ratio !== "auto" ? ratio : ratioForSize(size);
  const images = request.images ?? [];
  if (images.length > 5) throw new Error("最多选择 5 张参考图");
  const auth = await freshAuth();
  if (!auth.accountId) throw Object.assign(new Error("该 ChatGPT 授权不包含当前图片接口要求的账户信息，已阻止发送图片请求"),
    { code: "GPT_IMAGE_ACCOUNT_ID_REQUIRED", status: 503 });
  const controller = signal ? AbortSignal.any([signal, AbortSignal.timeout(180000)]) : AbortSignal.timeout(180000);
  try {
    const response = await fetch(images.length ? editsUrl : generationUrl, {
      method: "POST", redirect: "error", signal: controller,
      headers: { authorization: `Bearer ${auth.accessToken}`, "chatgpt-account-id": auth.accountId,
        originator: "codex_cli_rs", "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ prompt: promptWithRatio(prompt, outputRatio), background: "auto", model: request.model, quality, size, ...(images.length ? { images: images.map(inputImage) } : {}) }),
    });
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      const error = payload?.error;
      const message = typeof error === "string" ? error : error && typeof error === "object" && typeof (error as Record<string, unknown>).message === "string" ? String((error as Record<string, unknown>).message) : `HTTP ${response.status}`;
      throw new Error(`ChatGPT subscription image request failed: ${safeMessage(message, auth)}`);
    }
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    const encoded = (rows[0] as Record<string, unknown> | undefined)?.b64_json;
    if (typeof encoded !== "string" || !encoded) throw new Error("上游成功响应中没有图片文件");
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.length > 100 * 1024 * 1024) throw new Error("上游图片为空或超过 100 MB");
    const info = imageInfo(bytes);
    validateReturnedAspectRatio(size, ratio, info.width, info.height);
    return [{ type: "base64", data: bytes.toString("base64"), mimeType: info.mimeType, mediaType: "image" }];
  } catch (error) {
    throw new Error(safeMessage(error, auth));
  }
}
function isLocalPersonalImageMode() {
  return process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE === "personal" && conf.get("settings", {}).multiTenantEnabled !== true;
}

export function getSubscriptionStatus() {
  return readAuth().then(auth => {
    const personalMode = isLocalPersonalImageMode();
    const authenticated = Boolean(auth);
    const enabled = personalMode && authenticated;
    const accountIdAvailable = Boolean(auth?.accountId);
    const imageGenerationSupported = enabled && accountIdAvailable;
    const imageGenerationBlocker = !personalMode ? "GPT 会员图片执行仅在明确开启的个人本地模式中可用" :
      !authenticated ? "请在当前本机完成独立 ChatGPT 会员授权" :
      !accountIdAvailable ? "授权已连接，但缺少图片接口所需的账户信息；请重新授权并刷新状态" : "";
    return { authenticated: Boolean(auth), accountIdAvailable, email: auth?.email ?? "", expiresAt: auth?.expiresAt ?? null,
      accessTokenExpired: Boolean(auth && auth.expiresAt <= Date.now()), authorizedAt: auth?.authorizedAt ?? null, model: defaultModel,
      aspectRatios: ["1:1", "16:9", "9:16"], quality: "auto" as const,
      imageGenerationSupported, imageGenerationBlocker };
  });
}

export function assertSubscriptionImageExecutionSupported(): void {
  if (!isLocalPersonalImageMode()) {
    throw Object.assign(new Error("当前 SIWC 会员授权未获官方图片生成接口支持，已禁止提交图片请求"), { status: 503 });
  }
}
export async function startSubscriptionLogin() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const prior = await readAuth();
  const hostId = await getHostId();
  const clientId = prior?.clientId || await readRegisteredClientId() || dynamicClientId;
  const dynamicRegistration = clientId === dynamicClientId;
  pending.set(state, { verifier, nonce, redirectUri, clientId, dynamicRegistration, expiresAt: Date.now() + 10 * 60 * 1000 });
  for (const [key, value] of pending) if (value.expiresAt < Date.now()) pending.delete(key);
  const url = new URL(authUrl);
  const fields: Record<string, string> = { client_id: clientId, response_type: "code", redirect_uri: redirectUri, scope: authScope,
    resource, state, nonce, code_challenge: challenge, code_challenge_method: "S256", ext_agent_host_id: hostId,
    id_token_add_organizations: "true" };
  if (dynamicRegistration) fields.agent_name_hint = agentNameHint;
  else {
    if (prior?.idToken) fields.id_token_hint = prior.idToken;
    if (prior?.email) fields.login_hint = prior.email;
  }
  for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, value);
  return { url: url.toString() };
}
export async function logoutSubscription() {
  try { await unlink(authPath); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return { ok: true };
}
function callbackHtml(message: string) {
  return `<!doctype html><meta charset="utf-8"><title>Toonflow GPT Image 授权</title><main style="font:16px system-ui;max-width:40rem;margin:4rem auto"><h1>Toonflow GPT Image</h1><p>${message}</p><p>请返回 Toonflow 页面查看授权状态。</p></main>`;
}
export async function startSubscriptionCallbackServer() {
  if (callbackServer?.listening) return;
  callbackServer = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", redirectUri);
    if (req.method !== "GET" || url.pathname !== "/auth/callback") { res.writeHead(404).end("Not found"); return; }
    const state = url.searchParams.get("state") ?? "";
    const attempt = pending.get(state);
    pending.delete(state);
    const code = url.searchParams.get("code") ?? "";
    if (!attempt || attempt.expiresAt < Date.now()) { res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(callbackHtml("登录状态无效或已过期，请返回 Toonflow 重新发起授权。")); return; }
    if (url.searchParams.has("error")) { res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(callbackHtml("ChatGPT 授权未完成，请返回 Toonflow 重新发起授权。")); return; }
    const returnedClientId = url.searchParams.get("client_id") ?? "";
    const clientId = attempt.dynamicRegistration ? returnedClientId : returnedClientId || attempt.clientId;
    if (!code || !clientId || !attempt.dynamicRegistration && returnedClientId && returnedClientId !== attempt.clientId) {
      res.writeHead(400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(callbackHtml("ChatGPT 授权响应缺少有效的客户端信息，请返回 Toonflow 重新发起授权。"));
      return;
    }
    try {
      if (attempt.dynamicRegistration) await writeRegisteredClientId(clientId);
      const token = await exchange({ grant_type: "authorization_code", client_id: clientId, code, redirect_uri: attempt.redirectUri, code_verifier: attempt.verifier, resource });
      await storeTokenResponse(token, clientId, attempt.nonce);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(callbackHtml("授权已完成。"));
    } catch (error) {
      res.writeHead(502, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(callbackHtml(`授权未完成：${safeMessage(error)}`));
    }
  });
  await new Promise<void>((resolve, reject) => {
    callbackServer!.once("error", reject);
    callbackServer!.listen(callbackPort, "0.0.0.0", () => { callbackServer!.off("error", reject); resolve(); });
  });
}
