import { resolveRequestLocale, runWithLocale, t } from "@/lib/i18n";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { Request } from "express";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { realpath, stat, mkdir, readdir, readFile } from "@toonflow/file";
import { z } from "zod";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CanvasContext } from "@toonflow/tools-scaffold/runtime";
import { canvasOperations, canvasSchemas } from "@toonflow/tool-canvas/runtime";
import type { McpTool } from "@toonflow/mcp";
import { createAgentTools } from "@/agent/tools";
import { run as runAgent } from "@/agent";
import conf from "@/utils/conf";
import { callControl, getConnection, listConnections } from "@/utils/mcp/control";
import { assertSubscriptionImageExecutionSupported, getSubscriptionStatus } from "@/utils/gptImageSubscription";
import * as mediaGeneration from "@/utils/media/generation";
import * as mediaTasks from "@/utils/media/tasks";
import { detectMimeType } from "@/utils/media/priceReference";
import { linkDramaImageResult, readDramaImageShotReferences, readDramaImageTarget } from "@/utils/nativeGptImageDrama";
import { appOperations, runAppOperation, type InstallDetails } from "@/utils/mcp/operations";
import { listTools } from "@/utils/plugins/tools";
import { runPluginDevelopment } from "@/utils/plugins/development";
import { installMarketPlugin, installMarketPluginSchema, resolveMarketPlugin, searchPluginMarket, searchPluginMarketSchema } from "@/lib/pluginMarket";
import { isLocalHostRequest, isLocalWorkspaceRequest } from "@/utils/workspace";
import { isWithin, lockWorkspaceFiles, protectWorkspaceRoot, renameWorkspaceFile, removeWorkspaceFile, resolveWorkspacePath, writeWorkspaceFile } from "@/utils/workspace/files";
import { getRuntimePlatform } from "@/lib/platform";
import { thinkingLevels } from "@/lib/modelReasoning";
import type { NativeGptImagePlanPayload } from "@toonflow/multi-tenant-auth";
import * as nativeGptImage from "@/utils/nativeGptImage";
import {
  createCharacter as createDramaCharacter, createCharacterLook as createDramaCharacterLook,
  createDramaAsset, createDramaAssetImageVersion, createDramaProject, createEpisode as createDramaEpisode, createScene as createDramaScene,
  createSeason as createDramaSeason, createShot as createDramaShot, createVideoSegment as createDramaVideoSegment, listDramaProjects as listDramaProjectFiles,
  getDramaNextActions, getDramaReviewStatus, readEpisodeDraftSnapshot, saveDramaProject, saveEpisodeDraft, saveEpisodeScriptVersion,
  submitDramaReview, updateCharacter as updateDramaCharacter,
  updateCharacterLook as updateDramaCharacterLook, updateDramaProject, updateDramaAsset,
  updateEpisode as updateDramaEpisode, updateScene as updateDramaScene, updateShot as updateDramaShot, updateVideoSegment as updateDramaVideoSegment,
  type DramaAsset, type DramaEpisode, type DramaProject, type DramaReviewGate, type DramaReviewObjectType, type DramaWorkspaceFiles,
} from "@toonflow/drama-workspace";

const targetSchema = z.strictObject({ connectionId: z.uuid().optional(), directory: z.string().min(1).max(4096).optional(), canvasId: z.string().min(1).max(256).optional() });
const requestSchema = z.strictObject({ target: targetSchema.optional(), args: z.record(z.string(), z.unknown()) });
const localMcpRequest = new AsyncLocalStorage<boolean>();
const nativeGptImageRatioSizes: Record<string, readonly string[]> = {
  auto: ["auto"], "1:1": ["1024x1024", "2048x2048"],
  "16:9": ["1536x864", "3072x1728"], "9:16": ["864x1536", "1728x3072"],
};
const nativeGptImageMockProviderId = "toonflowPhase34Mock";
const nativeGptImageMockPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WH2u0wAAAAASUVORK5CYII=", "base64");

function recordValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function isNativeGptImageMock(plan: NativeGptImagePlanPayload) {
  return plan.executionMode === "mock" && plan.providerId === nativeGptImageMockProviderId && nativeGptImage.isNativeGptImageTestMode();
}

async function writeNativeGptImageMock(directory: string, projectId: string, planId: string) {
  const path = `.toonflow/drama/assets/${projectId}/generated/phase3Mock-${planId}.png`;
  await validateDramaReferencePath(directory, path);
  const target = await resolveWorkspacePath(directory, path);
  await mkdir(dirname(target.path), { recursive: true });
  try {
    await writeWorkspaceFile(target.path, nativeGptImageMockPng, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await readFile(target.path)).equals(nativeGptImageMockPng)) throw error;
  }
  return { path, sha256: createHash("sha256").update(nativeGptImageMockPng).digest("hex") };
}

async function assertNativeGptImageMockOutput(directory: string, outputPath: string) {
  await validateDramaReferencePath(directory, outputPath);
  const target = await resolveWorkspacePath(directory, outputPath);
  const bytes = await readFile(target.path);
  if (!bytes.equals(nativeGptImageMockPng)) throw new Error("隔离 Mock 输出与固定 PNG 不一致");
  return createHash("sha256").update(bytes).digest("hex");
}

function controlDetails(value: unknown) {
  const result = recordValue(value);
  return recordValue(result.details ?? value);
}

function canvasOperationArgs(name: string, args: Record<string, unknown>) {
  const operation = canvasOperations.find(item => item.name === name);
  if (!operation) throw new Error(`画布读取工具 ${name} 不可用`);
  return operation.parameters.parse(args);
}

function nativeGptImagePreview(plan: NativeGptImagePlanPayload, status: string, deduplicated?: boolean) {
  const mock = isNativeGptImageMock(plan);
  const personal = nativeGptImage.isNativeGptImagePersonalMode();
  return {
    planId: plan.planId, nodeId: plan.nodeId, projectId: plan.projectId, episodeId: plan.episodeId, assetId: plan.assetId,
    prompt: plan.prompt, providerId: plan.providerId, provider: plan.providerLabel, modelId: plan.modelId, model: plan.modelLabel,
    ratio: plan.ratio, size: plan.size, quality: plan.quality, count: plan.count, status, ...(deduplicated ? { deduplicated: true } : {}),
    shotId: plan.shotId, videoSegmentIds: plan.videoSegmentIds ?? [], referenceInputs: plan.referenceInputs ?? [],
    expiresAt: plan.expiresAt,
    executionAllowed: mock || personal,
    executionBlocker: mock ? "只写入固定本地 PNG Mock，不调用图片供应商。"
      : personal ? "使用当前 Toonflow 本地数据目录中的 GPT 会员 Provider 授权。" : "请在个人本地模式中运行原生图片生成。",
  };
}

export function runInMcpRequest<T>(request: Request, operation: () => T): T {
  // 逐次判定实际调用来源，不能沿用初始化 MCP 会话时的本机权限。
  const local = isLocalHostRequest(request) && !getRuntimePlatform().mobile
    && !Object.keys(request.headers).some(key => key === "forwarded" || key === "x-real-ip" || key.startsWith("x-forwarded-"));
  return localMcpRequest.run(local, () => runWithLocale(resolveRequestLocale(request.get("accept-language")), operation));
}

let authorizationController = new AbortController();
for (const key of ["settings.mcp.enabled", "settings.mcp.token"] as const) conf.onDidChange(key, () => {
  authorizationController.abort();
  authorizationController = new AbortController();
});

async function resolveDirectory(directory?: string) {
  if (!directory || !isAbsolute(directory)) throw new Error("请在 target.directory 指定绝对工作目录，或先打开项目");
  const path = await realpath(directory);
  if (!(await stat(path)).isDirectory()) throw new Error("工作目录不是文件夹");
  if (!getRuntimePlatform().local) {
    const root = await realpath(resolve(dirname(conf.path), "workspaces"));
    if (!isWithin(root, path)) throw new Error("服务器部署只能使用 data/workspaces 内的工作区");
  }
  return path;
}

async function resolveTarget(target: z.infer<typeof targetSchema> = {}, requireDirectory = true) {
  const requestedDirectory = target.directory ? await resolveDirectory(target.directory) : undefined;
  const connection = getConnection(target.connectionId, requestedDirectory);
  if (target.connectionId && requestedDirectory && connection?.state.directory !== requestedDirectory) throw new Error("目标页面的工作区已切换，请重新获取 getAppState");
  if (target.canvasId && connection?.state.canvasId !== target.canvasId) throw new Error("目标画布已切换，请重新获取 getAppState");
  const directory = requireDirectory ? requestedDirectory ?? await resolveDirectory(connection?.state.directory ?? undefined) : undefined;
  return { connection, directory };
}

async function getInstallTarget(target: z.infer<typeof targetSchema>, signal: AbortSignal) {
  const { connection } = await resolveTarget(target, false);
  if (!connection) throw new Error("请先打开 Toonflow 桌面或网页");
  if (!isLocalWorkspaceRequest(connection.response.req)) throw new Error(t`请在桌面端或服务器本机确认安装插件`);
  const directory = target.directory ? connection.state.directory ?? undefined : undefined;
  const installSignal = AbortSignal.any([signal, connection.signal]);
  installSignal.throwIfAborted();
  return {
    signal: installSignal,
    async confirm(details: InstallDetails) {
      const confirmed = await callControl(connection.id, "confirmPluginInstall", details, installSignal, directory);
      installSignal.throwIfAborted();
      if (confirmed !== true) throw new Error(`${t`安装插件`} · ${t`已取消`}`);
      return installSignal;
    },
  };
}

async function refreshResources(details: Record<string, unknown>, signal: AbortSignal) {
  const refreshErrors: string[] = [];
  for (const connection of listConnections()) {
    try { await callControl(connection.id, "refreshResources", details, signal); }
    catch (error) { refreshErrors.push(error instanceof Error ? error.message : String(error)); }
  }
  return refreshErrors.length ? { refreshErrors } : {};
}

function wrapTool(name: string, description: string, schema: object, execute: (args: Record<string, unknown>, target: z.infer<typeof targetSchema>, signal: AbortSignal) => Promise<unknown>): McpTool {
  // 插件 JSON Schema 的根引用在包裹后仍指向原来的参数对象。
  const argsSchema = JSON.parse(JSON.stringify(schema).replace(/"\$ref":"#(?=\/|")/g, '"$ref":"#/properties/args'));
  return {
    name, description,
    inputSchema: { type: "object", properties: { target: z.toJSONSchema(targetSchema), args: argsSchema }, required: ["args"], additionalProperties: false },
    async execute(input, signal) {
      const { args, target = {} } = requestSchema.parse(input);
      return execute(args, target, signal);
    },
  };
}

const uiSchemas = {
  openProject: z.strictObject({ directory: z.string().min(1).max(4096) }),
  openDramaCanvas: z.strictObject({ projectId: z.string().min(1).max(256), episodeId: z.string().min(1).max(256) }),
  switchPanel: z.strictObject({ panel: z.enum(["canvas", "document"]) }),
  getDocument: z.strictObject({}),
  openDocument: z.strictObject({ path: z.string().max(4096).optional(), canvasPath: z.string().max(4096).optional(), nodeId: z.string().max(256).optional(), handleId: z.string().max(256).optional() }),
  writeDocument: z.strictObject({ text: z.string().max(10_000_000), expectedText: z.string().max(10_000_000) }),
  getSettings: z.strictObject({}),
  updateSettings: z.strictObject({ patch: z.record(z.string(), z.json()).refine(patch => !["mcp", "stores"].some(key => Object.hasOwn(patch, key)), "不能通过 MCP 修改连接凭证或项目列表") }),
};
const uiDescriptions: Record<keyof typeof uiSchemas, string> = {
  openProject: "在目标 Toonflow 页面打开已有工作目录，并等待工作区就绪；操作前获取 getAppState 的 connectionId。",
  openDramaCanvas: "按项目 ID 与剧集 ID 创建或打开短剧原生画布，并从短剧项目数据同步业务节点及关系；目标必须属于当前工作区。",
  switchPanel: "切换工作区的 canvas 画布或 document 文档面板，先保存当前编辑。",
  getDocument: "读取当前文档内容和选择状态。writeDocument 必须携带本次读取的 text 作为 expectedText。",
  openDocument: "打开工作区中的文档文件(path)，或画布中的文本节点(canvasPath、nodeId，可选handleId)。",
  writeDocument: "通过文档编辑器保存当前文档；expectedText 必须匹配当前内容，防止覆盖用户新输入。",
  getSettings: "读取页面当前设置，访问凭证脱敏。",
  updateSettings: "合并保存指定顶层设置项，同时更新页面；不修改 mcp 凭证与 stores 项目列表，嵌套设置应先读取再合并。",
};

const dramaProjectSchema = z.strictObject({ projectId: z.string().min(1).max(256) });
const dramaEpisodeSchema = dramaProjectSchema.extend({ episodeId: z.string().min(1).max(256) });
const dramaManifestPath = (path: string) => path;

function dramaFiles(directory: string): DramaWorkspaceFiles {
  async function pathOf(path: string, allowMissingParents = false) {
    return (await resolveWorkspacePath(directory, path, allowMissingParents)).path;
  }
  return {
    async list(path = "") {
      const target = await pathOf(path);
      const entries = await readdir(target, { withFileTypes: true });
      return { entries: entries.filter(item => item.isFile() || item.isDirectory()).map(item => ({ name: item.name, path: path ? `${path}/${item.name}` : item.name, type: item.isDirectory() ? "directory" as const : "file" as const })) };
    },
    async readText(path) { return readFile(await pathOf(path), "utf8"); },
    async readTextSnapshot(path) {
      const bytes = await readFile(await pathOf(path));
      return { text: bytes.toString("utf8"), encoding: "utf-8" as const, revision: createHash("sha256").update(bytes).digest("hex") };
    },
    async readJson<T>(path: string) { return JSON.parse(await readFile(await pathOf(path), "utf8")) as T; },
    async write(path, content, exclusive = false) {
      const target = await pathOf(path, true);
      await mkdir(dirname(target), { recursive: true });
      await writeWorkspaceFile(target, typeof content === "string" ? content : content instanceof Blob ? Buffer.from(await content.arrayBuffer()) : content instanceof ArrayBuffer ? Buffer.from(content) : content, exclusive);
    },
    async writeJson(path, content, exclusive = false) { return this.write(path, `${JSON.stringify(content, null, 2)}\n`, exclusive); },
    async writeTextSnapshot(path, content, snapshot) {
      const target = await pathOf(path);
      const current = await readFile(target).catch(error => {
        if (error.code === "ENOENT") throw Object.assign(new Error("短剧项目已被删除或移动，当前编辑内容已保留"), { status: 409, code: "ESTALE" });
        throw error;
      });
      if (createHash("sha256").update(current).digest("hex") !== snapshot.revision) {
        throw Object.assign(new Error("短剧项目已被外部更新，当前编辑内容已保留；请重新加载项目后处理冲突"), { status: 409, code: "ESTALE" });
      }
      await writeWorkspaceFile(target, content);
      return createHash("sha256").update(content).digest("hex");
    },
    async mkdir(path) { await mkdir(await pathOf(path, true), { recursive: true }); },
    async remove(path, recursive = false) {
      const target = await pathOf(path);
      protectWorkspaceRoot(directory, target);
      await removeWorkspaceFile(directory, target, recursive);
    },
  };
}

async function resolveDramaWorkspace(target: z.infer<typeof targetSchema>) {
  if (!target.directory) throw new Error("短剧业务工具必须显式提供 target.directory，以隔离工作区数据");
  return resolveDirectory(target.directory);
}

async function validateDramaReferencePath(directory: string, path?: string) {
  if (path) await resolveWorkspacePath(directory, path, true);
}

export async function loadDramaProject(directory: string, projectId: string) {
  const files = dramaFiles(directory);
  const entry = (await listDramaProjectFiles(files)).find(item => item.project.id === projectId);
  if (!entry) throw new Error(`当前工作区不存在项目 ${projectId}`);
  if (entry.path !== ".toonflow/drama/project.json" && entry.path !== `.toonflow/drama/projects/${entry.project.id}/project.json`) throw new Error("短剧项目索引 ID 与其工作区目录不匹配");
  const projectRoot = entry.path.replace(/\/project\.json$/, "");
  const scriptRoot = `${projectRoot}/scripts/`;
  const scriptPaths = [
    ...entry.project.episodes.flatMap(episode => [episode.draftPath, episode.scriptPath]),
    ...Object.values(entry.project.scriptVersions).flatMap(versions => versions.map(version => version.path)),
  ].filter((path): path is string => Boolean(path));
  if (scriptPaths.some(path => !path.startsWith(scriptRoot) || path.split("/").some(part => part === ".."))) throw new Error("短剧项目包含指向项目目录之外的剧本路径，已拒绝访问");
  return { files, project: entry.project, manifestPath: dramaManifestPath(entry.path) };
}

async function withDramaWriteLock<T>(directory: string, operation: () => Promise<T>) {
  const dramaPath = (await resolveWorkspacePath(directory, ".toonflow/drama", true)).path;
  const release = lockWorkspaceFiles([dramaPath]);
  try { return await operation(); }
  finally { release(); }
}

function requireEpisode(project: DramaProject, episodeId: string): DramaEpisode {
  const episode = project.episodes.find(item => item.id === episodeId);
  if (!episode) throw new Error(`当前项目不存在剧集 ${episodeId}`);
  return episode;
}

const dramaSceneFields = {
  heading: z.string().max(1000).optional(), time: z.string().max(100).optional(), location: z.string().max(1000).optional(),
  interiorExterior: z.enum(["内景", "外景"]).optional(), dayPart: z.enum(["白天", "夜晚", "黄昏", "清晨"]).optional(),
  characters: z.array(z.string().max(200)).max(100).optional(), charactersText: z.string().max(4000).optional(), description: z.string().max(20000).optional(),
  environment: z.string().max(20000).optional(), color: z.string().max(4000).optional(), layout: z.string().max(8000).optional(),
  prompt: z.string().max(20000).optional(), referenceAssetId: z.string().max(256).optional(),
  sourceScriptVersionId: z.string().max(256).optional(), archived: z.boolean().optional(), order: z.number().int().positive().optional(),
};
const dramaSceneCreateFields = { ...dramaSceneFields };
delete (dramaSceneCreateFields as Partial<typeof dramaSceneFields>).archived;
delete (dramaSceneCreateFields as Partial<typeof dramaSceneFields>).order;
const dramaCharacterFields = {
  name: z.string().trim().min(1).max(500).optional(), description: z.string().max(20000).optional(), appearance: z.string().max(20000).optional(),
  age: z.string().max(100).optional(), identity: z.string().max(4000).optional(), hairstyle: z.string().max(4000).optional(), outfit: z.string().max(8000).optional(),
  visualFeatures: z.array(z.string().max(1000)).max(100).optional(), prompt: z.string().max(20000).optional(), referencePath: z.string().max(4096).optional(),
};
const dramaCharacterLookFields = {
  name: z.string().trim().min(1).max(500).optional(), age: z.string().max(100).optional(), appearance: z.string().max(20000).optional(),
  hairstyle: z.string().max(4000).optional(), outfit: z.string().max(8000).optional(), visualFeatures: z.array(z.string().max(1000)).max(100).optional(),
  prompt: z.string().max(20000).optional(), referencePath: z.string().max(4096).optional(), referenceAssetIds: z.array(z.string().max(256)).max(100).optional(),
};
const dramaAssetFields = {
  name: z.string().trim().min(1).max(500).optional(), description: z.string().max(20000).optional(), referencePath: z.string().max(4096).optional(),
  role: z.string().trim().min(1).max(200).optional(), reviewStatus: z.enum(["草稿", "待审核", "已归档"]).optional(),
  sourceNodeId: z.string().min(1).max(256).optional(),
  imageVersions: z.array(z.strictObject({ id: z.uuid(), filePath: z.string().min(1).max(4096), sourceNodeId: z.string().min(1).max(256), role: z.string().trim().min(1).max(200), reviewStatus: z.enum(["草稿", "待审核", "已归档"]) })).min(1).max(100).optional(),
  referenceAssetIds: z.array(z.string().max(256)).max(100).optional(), episodeId: z.string().max(256).optional(), sceneId: z.string().max(256).optional(),
  shotId: z.string().max(256).optional(), characterId: z.string().max(256).optional(),
};
const dramaShotFields = {
  sceneId: z.string().min(1).max(256).optional(), characterIds: z.array(z.string().max(256)).max(100).optional(),
  sourceScriptVersionId: z.string().max(256).optional(), sourceScriptRef: z.string().max(10000).optional(),
  number: z.string().regex(/^SH\d{3,}$/i).max(32).optional(),
  startTime: z.string().max(100).optional(), endTime: z.string().max(100).optional(),
  description: z.string().max(20000).optional(), action: z.string().max(10000).optional(), expression: z.string().max(4000).optional(),
  size: z.string().max(200).optional(), angle: z.string().max(200).optional(), composition: z.string().max(4000).optional(), movement: z.string().max(4000).optional(),
  dialogue: z.string().max(10000).optional(), sound: z.string().max(4000).optional(), duration: z.number().positive().max(3600).optional(),
  imagePrompt: z.string().max(20000).optional(), videoPrompt: z.string().max(20000).optional(), referencePath: z.string().max(4096).optional(),
  firstFrameAssetId: z.string().max(256).optional(), lastFrameAssetId: z.string().max(256).optional(), referenceAssetIds: z.array(z.string().max(256)).max(100).optional(), aspectRatio: z.string().regex(/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/).max(32).optional(),
  shotReferences: z.array(z.strictObject({ assetId: z.string().min(1).max(256), role: z.string().trim().min(1).max(200), order: z.number().int().positive() })).max(100).optional(),
  productionStatus: z.enum(["待制作", "制作中", "已完成"]).optional(), reviewStatus: z.enum(["草稿", "待审核"]).optional(), status: z.enum(["草稿", "待审核"]).optional(), order: z.number().int().positive().optional(),
};
const dramaShotCreateFields = dramaShotFields;

function getDramaTools(): McpTool[] {
  const tools: McpTool[] = [];
  const add = (name: string, description: string, schema: z.ZodType, execute: (args: any, directory: string, signal: AbortSignal) => Promise<unknown>) => {
    tools.push(wrapTool(name, description, z.toJSONSchema(schema), async (args, target, signal) => execute(schema.parse(args), await resolveDramaWorkspace(target), signal)));
  };
  add("listDramaProjects", "列出 target.directory 工作区中的短剧项目摘要。必须明确指定工作区。", z.strictObject({}), async (_args, directory) => (await listDramaProjectFiles(dramaFiles(directory))).map(({ project }) => ({ id: project.id, name: project.name, genre: project.genre, style: project.style, seasons: project.seasons.length, episodes: project.episodes.length, updatedAt: project.updatedAt })));
  add("getDramaProject", "读取指定工作区内 projectId 对应的短剧项目结构。", dramaProjectSchema, async ({ projectId }, directory) => (await loadDramaProject(directory, projectId)).project);
  add("createDramaProject", "在当前工作区创建短剧项目；同名且字段相同的重复请求返回原项目，字段不同则拒绝覆盖。", z.strictObject({
    projectId: z.uuid().optional(), name: z.string().trim().min(1).max(120), genre: z.string().max(200).default(""), style: z.string().max(2000).default(""),
    storyOutline: z.string().max(200000).default(""), targetEpisodes: z.number().int().positive().max(500).default(12), targetDuration: z.number().int().positive().max(7200).default(180),
  }), async ({ projectId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    const files = dramaFiles(directory);
    const existing = (await listDramaProjectFiles(files)).find(item => item.project.name.trim().toLocaleLowerCase() === input.name.toLocaleLowerCase());
    if (existing) {
      const project = existing.project;
      const matches = (!projectId || project.id === projectId) && ["genre", "style", "storyOutline", "targetEpisodes", "targetDuration"]
        .every(key => project[key as keyof DramaProject] === input[key as keyof typeof input]);
      if (!matches) throw new Error(`当前工作区已有同名项目“${input.name}”，内容不同；请使用 updateDramaProject 修改`);
      return { project, deduplicated: true, verified: true };
    }
    const project = await createDramaProject(files, { ...input, ...(projectId ? { id: projectId } : {}) });
    const saved = (await loadDramaProject(directory, project.id)).project;
    if (JSON.stringify(saved) !== JSON.stringify(project)) throw new Error("项目创建后回读校验失败");
    return { project: saved, deduplicated: false, verified: true };
  }));
  add("updateDramaProject", "更新项目基础信息；至少提供一个可更新字段。同名冲突会拒绝写入，完整快照使用修订号保护。", dramaProjectSchema.extend({
    name: z.string().trim().min(1).max(120).optional(), genre: z.string().max(200).optional(), style: z.string().max(2000).optional(),
    storyOutline: z.string().max(200000).optional(), targetEpisodes: z.number().int().positive().max(500).optional(), targetDuration: z.number().int().positive().max(7200).optional(),
  }), async ({ projectId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    if (!Object.keys(patch).length) throw new Error("至少提供一个项目字段");
    const data = await loadDramaProject(directory, projectId);
    if (Object.entries(patch).every(([key, value]) => data.project[key as keyof DramaProject] === value)) return { project: data.project, deduplicated: true, verified: true };
    const project = await updateDramaProject(data.files, data.project, patch, data.manifestPath);
    return { project: (await loadDramaProject(directory, projectId)).project, deduplicated: false, verified: true };
  }));
  add("createSeason", "在项目中创建季度；同名、相同预建集数的重复请求返回原季度，不创建重复分集。", dramaProjectSchema.extend({
    seasonId: z.uuid().optional(), name: z.string().trim().min(1).max(120), episodeCount: z.number().int().min(0).max(500).default(0),
  }), async ({ projectId, seasonId, name, episodeCount }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const previous = data.project.seasons.find(item => item.id === seasonId || item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
    const season = createDramaSeason(data.project, name, episodeCount, seasonId);
    if (!previous) await saveDramaProject(data.files, data.project, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.seasons.find(item => item.id === season.id);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(season)) throw new Error("季度写入后回读校验失败");
    return { season: saved, deduplicated: !!previous, verified: true };
  }));
  add("listEpisodes", "列出指定项目的剧集，可按 seasonId 筛选。", dramaProjectSchema.extend({ seasonId: z.string().max(256).optional() }), async ({ projectId, seasonId }, directory) => {
    const { project } = await loadDramaProject(directory, projectId);
    return project.episodes.filter(item => !seasonId || item.seasonId === seasonId).map(({ id, seasonId: sid, number, title, outline, scriptVersion, formalVersionId, status }) => ({ id, seasonId: sid, number, title, outline, scriptVersion, formalVersionId, status }));
  });
  add("getEpisode", "读取指定项目中的单集结构及稳定的场景、镜头 ID。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => { const { project } = await loadDramaProject(directory, projectId); return requireEpisode(project, episodeId); });
  add("getEpisodeScripts", "读取工作稿和全部历史正式/草稿版本内容；工作稿与正式版本分开返回。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => {
    const { files, project, manifestPath } = await loadDramaProject(directory, projectId);
    const episode = requireEpisode(project, episodeId);
    const draft = await readEpisodeDraftSnapshot(files, project, episodeId, manifestPath);
    const versions = await Promise.all((project.scriptVersions[episodeId] ?? []).map(async version => ({ ...version, formal: episode.formalVersionId === version.id, content: await files.readText(version.path) })));
    return { episodeId, formalVersionId: episode.formalVersionId ?? null, draftPath: draft.path, draft: draft.content, draftRevision: draft.revision, versions };
  });
  add("getEpisodeScenes", "读取指定剧集的场景列表。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).scenes);
  add("getEpisodeShots", "读取指定剧集的镜头列表，包含提示词、时长、画幅及素材关联字段。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).shots);
  add("getEpisodeVideoSegments", "读取指定剧集的视频生成片段及其导演镜头、参考图片关联。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).videoSegments ?? []);
  add("getDramaReviewStatus", "读取指定剧集的 G1–G4 审核状态、版本依赖和历史意见。此工具只读。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => {
    const { files, project } = await loadDramaProject(directory, projectId);
    return getDramaReviewStatus(files, project, episodeId);
  });
  add("getDramaNextActions", "读取指定剧集当前允许的创作关卡及阻塞原因；媒体生成授权始终单独确认。", dramaEpisodeSchema, async ({ projectId, episodeId }, directory) => {
    const { files, project } = await loadDramaProject(directory, projectId);
    return getDramaNextActions(files, project, episodeId);
  });
  add("submitDramaReview", "将当前 G1–G4 对象版本提交给创作者审核；仅能提交，不能通过或退回审核。使用稳定 UUID requestId 可安全重试。", dramaEpisodeSchema.extend({
    gate: z.enum(["G1", "G2", "G3", "G4"]), objectType: z.enum(["scriptVersion", "asset", "character", "scene", "shot", "videoSegment"]),
    objectId: z.string().min(1).max(256), requestId: z.uuid(),
  }), async ({ projectId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const result = await submitDramaReview(data.files, data.project, input as { episodeId: string; gate: DramaReviewGate; objectType: DramaReviewObjectType; objectId: string; requestId: string }, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.reviewRecords?.find(item => item.requestId === input.requestId);
    if (!saved) throw new Error("审核提交后回读失败");
    return { record: saved, deduplicated: result.deduplicated, verified: true };
  }));
  add("createVideoSegment", "创建与剧集绑定的视频生成片段；多个导演镜头可连接到同一片段，稳定 videoSegmentId 可安全重试。创建后用 openDramaCanvas 同步到原生视频生成节点。", dramaEpisodeSchema.extend({ videoSegmentId: z.uuid().optional(), name: z.string().trim().min(1).max(500) }), async ({ projectId, episodeId, videoSegmentId, name }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const before = requireEpisode(data.project, episodeId).videoSegments ?? [];
    const segment = await createDramaVideoSegment(data.files, data.project, episodeId, { id: videoSegmentId, name }, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).videoSegments?.find(item => item.id === segment.id);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(segment)) throw new Error("视频片段写入后回读校验失败");
    return { segment: saved, deduplicated: before.some(item => item.id === saved.id), verified: true };
  }));
  const videoReferenceSchema = z.strictObject({ assetId: z.string().min(1).max(256), role: z.string().trim().min(1).max(200), order: z.number().int().positive() });
  const updateVideoSegmentSchema = dramaEpisodeSchema.extend({
    videoSegmentId: z.string().min(1).max(256), name: z.string().trim().min(1).max(500).optional(),
    shotIds: z.array(z.string().min(1).max(256)).max(100).optional(), referenceAssetIds: z.array(z.string().min(1).max(256)).max(100).optional(),
    referenceInputs: z.array(videoReferenceSchema).max(100).optional(), videoPrompt: z.string().max(20000).optional(),
    duration: z.number().positive().max(3600).optional(), aspectRatio: z.string().regex(/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/).max(32).optional(),
  }).refine(input => ["name", "shotIds", "referenceAssetIds", "referenceInputs", "videoPrompt", "duration", "aspectRatio"].some(key => input[key as keyof typeof input] !== undefined), "至少提供一个视频片段字段");
  add("updateVideoSegment", "按稳定 videoSegmentId 更新片段提示词版本、导演镜头分组、参考图用途/顺序及时长画幅；不调用媒体生成。", updateVideoSegmentSchema, async ({ projectId, episodeId, videoSegmentId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const segment = await updateDramaVideoSegment(data.files, data.project, episodeId, videoSegmentId, patch, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).videoSegments?.find(item => item.id === videoSegmentId);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(segment)) throw new Error("视频片段更新后回读校验失败");
    return { segment: saved, verified: true };
  }));
  add("getDramaAssets", "读取当前项目的素材与人物；可按资产 ID、类型和归属过滤。", dramaProjectSchema.extend({
    assetId: z.string().max(256).optional(), kind: z.enum(["scene", "prop", "image"]).optional(), characterId: z.string().max(256).optional(),
    episodeId: z.string().max(256).optional(), sceneId: z.string().max(256).optional(), shotId: z.string().max(256).optional(),
  }), async ({ projectId, assetId, ...filter }, directory) => {
    const { project } = await loadDramaProject(directory, projectId);
    return {
      assets: project.assets.filter(item => (!assetId || item.id === assetId) && Object.entries(filter).every(([key, value]) => value === undefined || item[key as keyof DramaAsset] === value)),
      characters: filter.characterId ? project.characters.filter(item => item.id === filter.characterId) : project.characters,
    };
  });
  add("saveEpisodeDraft", "保存工作稿并执行文件与项目索引回读校验；已存在工作稿必须携带 getEpisodeScripts 返回的 draftRevision，重复提交相同正文会安全返回，不修改正式版本。", dramaEpisodeSchema.extend({ content: z.string().max(2_000_000), expectedRevision: z.string().regex(/^[a-f0-9]{64}$/i).optional() }), async ({ projectId, episodeId, content, expectedRevision }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const current = await readEpisodeDraftSnapshot(data.files, data.project, episodeId, data.manifestPath);
    if (current.content === content && current.revision) return { episodeId, draftPath: current.path, draftRevision: current.revision, deduplicated: true, verified: true, formalVersionId: data.project.episodes.find(item => item.id === episodeId)?.formalVersionId ?? null };
    if (current.revision && !expectedRevision) throw new Error(`工作稿已存在；请先调用 getEpisodeScripts 并携带 draftRevision ${current.revision}，避免覆盖用户修改`);
    if (current.revision && current.revision !== expectedRevision) throw new Error("工作稿已被修改；请重新调用 getEpisodeScripts 后再保存");
    if (!current.revision && expectedRevision) throw new Error("工作稿状态已变化；请重新调用 getEpisodeScripts 后再保存");
    const snapshot = current.revision ? { revision: expectedRevision!, encoding: "utf-8" as const } : null;
    await saveEpisodeDraft(data.files, data.project, episodeId, content, data.manifestPath, snapshot);
    const saved = await readEpisodeDraftSnapshot(data.files, data.project, episodeId, data.manifestPath);
    if (saved.content !== content) throw new Error("工作稿写入后回读校验失败");
    return { episodeId, draftPath: saved.path, draftRevision: saved.revision, deduplicated: false, verified: true, formalVersionId: data.project.episodes.find(item => item.id === episodeId)?.formalVersionId ?? null };
  }));
  add("createScriptVersion", "创建历史剧本版本，初始状态始终为草稿；同一剧集中重复提交相同正文返回既有版本，不改变正式版。", dramaEpisodeSchema.extend({ content: z.string().max(2_000_000) }), async ({ projectId, episodeId, content }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const versions = data.project.scriptVersions[episodeId] ?? [];
    for (const version of versions) if (await data.files.readText(version.path) === content) {
      return { episodeId, version, deduplicated: true, formalVersionId: data.project.episodes.find(item => item.id === episodeId)?.formalVersionId ?? null, verified: true };
    }
    const version = await saveEpisodeScriptVersion(data.files, data.project, episodeId, content, data.manifestPath);
    if (version.status !== "草稿") throw new Error("候选剧本版本未保持草稿状态");
    return { episodeId, version, deduplicated: false, formalVersionId: data.project.episodes.find(item => item.id === episodeId)?.formalVersionId ?? null, verified: (await data.files.readText(version.path)) === content };
  }));
  add("createEpisode", "在指定季度创建草稿分集；使用 episodeId 或显式标题作为稳定键，重复请求会返回原分集。", dramaProjectSchema.extend({ seasonId: z.string().min(1).max(256), episodeId: z.uuid().optional(), title: z.string().trim().min(1).max(500).optional(), outline: z.string().max(20000).optional() }), async ({ projectId, seasonId, episodeId, title, outline }, directory) => withDramaWriteLock(directory, async () => {
    if (!episodeId && !title) throw new Error("创建分集必须提供 episodeId 或明确标题，以便安全重试");
    const data = await loadDramaProject(directory, projectId);
    const before = data.project.episodes.map(item => item.id);
    const episode = await createDramaEpisode(data.files, data.project, seasonId, { id: episodeId, title, outline }, data.manifestPath);
    return { episode, deduplicated: before.includes(episode.id), verified: (await loadDramaProject(directory, projectId)).project.episodes.some(item => item.id === episode.id) };
  }));
  add("updateEpisode", "更新剧集标题、大纲、人物关联或非正式状态；不会将剧本版本设为正式版。", dramaEpisodeSchema.extend({ title: z.string().trim().min(1).max(500).optional(), outline: z.string().max(20000).optional(), characterIds: z.array(z.string().max(256)).max(100).optional(), status: z.enum(["草稿", "待审核", "已归档"]).optional() }), async ({ projectId, episodeId, title, outline, characterIds, status }, directory) => withDramaWriteLock(directory, async () => {
    const data = await loadDramaProject(directory, projectId);
    const episode = await updateDramaEpisode(data.files, data.project, episodeId, { title, outline, characterIds, status }, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId);
    if (JSON.stringify(saved) !== JSON.stringify(episode)) throw new Error("分集写入后回读校验失败");
    return { episode: saved, verified: true };
  }));
  add("createCharacter", "在项目中创建人物；按 characterId 或同名完全相同的设定幂等返回，冲突时不会覆盖已有角色。", dramaProjectSchema.extend({ characterId: z.uuid().optional(), ...dramaCharacterFields, name: z.string().trim().min(1).max(500) }), async ({ projectId, characterId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    await validateDramaReferencePath(directory, input.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const existingIds = new Set(data.project.characters.map(item => item.id));
    const character = await createDramaCharacter(data.files, data.project, { ...input, ...(characterId ? { id: characterId } : {}) }, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.characters.find(item => item.id === character.id);
    if (!saved) throw new Error("人物写入后回读校验失败");
    return { character: saved, deduplicated: existingIds.has(character.id), verified: true };
  }));
  add("getDramaCharacter", "按稳定 characterId 读取当前项目中的人物设定及服装造型。", dramaProjectSchema.extend({ characterId: z.string().min(1).max(256) }), async ({ projectId, characterId }, directory) => {
    const character = (await loadDramaProject(directory, projectId)).project.characters.find(item => item.id === characterId);
    if (!character) throw new Error("目标人物不存在或不属于指定项目");
    return character;
  });
  add("updateCharacter", "更新当前项目中的人物外观、年龄、身份、发型、服装和生图提示词；关联路径和参考素材必须属于当前工作区/项目。", dramaProjectSchema.extend({ characterId: z.string().min(1).max(256), ...dramaCharacterFields }), async ({ projectId, characterId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    if (!Object.keys(patch).length) throw new Error("至少提供一个人物字段");
    await validateDramaReferencePath(directory, patch.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const character = await updateDramaCharacter(data.files, data.project, characterId, patch, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.characters.find(item => item.id === characterId);
    if (!saved || saved.version !== character.version) throw new Error("人物写入后回读校验失败");
    return { character: saved, verified: true };
  }));
  add("createCharacterLook", "为人物创建服装/造型版本；lookId 可用于安全重试，名称在人物内唯一。", dramaProjectSchema.extend({
    characterId: z.string().min(1).max(256), lookId: z.uuid().optional(), ...dramaCharacterLookFields,
    name: z.string().trim().min(1).max(500), outfit: z.string().trim().min(1).max(8000),
  }), async ({ projectId, characterId, lookId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    await validateDramaReferencePath(directory, input.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const character = data.project.characters.find(item => item.id === characterId);
    const before = character?.looks?.map(item => item.id) ?? [];
    const look = await createDramaCharacterLook(data.files, data.project, characterId, { ...input, ...(lookId ? { id: lookId } : {}) }, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.characters.find(item => item.id === characterId)?.looks?.find(item => item.id === look.id);
    if (!saved) throw new Error("人物造型写入后回读校验失败");
    return { look: saved, deduplicated: before.includes(look.id), verified: true };
  }));
  add("updateCharacterLook", "更新指定人物的服装/造型版本，不允许跨人物修改。", dramaProjectSchema.extend({ characterId: z.string().min(1).max(256), lookId: z.string().min(1).max(256), ...dramaCharacterLookFields }), async ({ projectId, characterId, lookId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    if (!Object.keys(patch).length) throw new Error("至少提供一个造型字段");
    await validateDramaReferencePath(directory, patch.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const look = await updateDramaCharacterLook(data.files, data.project, characterId, lookId, patch, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.characters.find(item => item.id === characterId)?.looks?.find(item => item.id === lookId);
    if (!saved || saved.version !== look.version) throw new Error("人物造型写入后回读校验失败");
    return { look: saved, verified: true };
  }));
  add("createDramaAsset", "创建项目内的场景、道具或图片素材记录并校验全部归属关系；不会创建或生成媒体文件。", dramaProjectSchema.extend({
    assetId: z.uuid().optional(), kind: z.enum(["scene", "prop", "image"]), ...dramaAssetFields, name: z.string().trim().min(1).max(500),
  }), async ({ projectId, assetId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    await validateDramaReferencePath(directory, input.referencePath);
    for (const version of input.imageVersions ?? []) {
      await validateDramaReferencePath(directory, version.filePath);
      const { path } = await resolveWorkspacePath(directory, version.filePath);
      if (!(await stat(path)).isFile()) throw new Error(`图片版本文件不存在：${version.filePath}`);
    }
    const data = await loadDramaProject(directory, projectId);
    const before = new Set(data.project.assets.map(item => item.id));
    const asset = await createDramaAsset(data.files, data.project, { ...input, ...(assetId ? { id: assetId } : {}) }, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.assets.find(item => item.id === asset.id);
    if (!saved) throw new Error("资产写入后回读校验失败");
    return { asset: saved, deduplicated: before.has(asset.id), verified: true };
  }));
  add("createDramaAssetImageVersion", "为已有图片资产追加一个新版本；保留旧文件和版本，不覆盖或复制素材，新版本初始为草稿。", dramaProjectSchema.extend({
    assetId: z.string().min(1).max(256), imageVersionId: z.uuid().optional(), filePath: z.string().min(1).max(4096),
    sourceNodeId: z.string().min(1).max(256), role: z.string().trim().min(1).max(200),
  }), async ({ projectId, assetId, imageVersionId, filePath, sourceNodeId, role }, directory) => withDramaWriteLock(directory, async () => {
    await validateDramaReferencePath(directory, filePath);
    const { path } = await resolveWorkspacePath(directory, filePath);
    if (!(await stat(path)).isFile()) throw new Error(`图片版本文件不存在：${filePath}`);
    const data = await loadDramaProject(directory, projectId);
    const result = await createDramaAssetImageVersion(data.files, data.project, assetId, { id: imageVersionId, filePath, sourceNodeId, role }, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.assets.find(item => item.id === assetId);
    if (!saved?.imageVersions?.some(item => item.id === result.version.id)) throw new Error("图片版本追加后回读校验失败");
    return { asset: saved, version: result.version, deduplicated: result.deduplicated, verified: true };
  }));
  add("updateDramaAsset", "更新项目内资产说明、引用路径和人物/场景/镜头关系；不能替换已生成图片的文件路径。", dramaProjectSchema.extend({ assetId: z.string().min(1).max(256), ...dramaAssetFields, imageVersions: z.never().optional() }), async ({ projectId, assetId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    if (!Object.keys(patch).length) throw new Error("至少提供一个资产字段");
    await validateDramaReferencePath(directory, patch.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const asset = await updateDramaAsset(data.files, data.project, assetId, patch, data.manifestPath);
    const saved = (await loadDramaProject(directory, projectId)).project.assets.find(item => item.id === assetId);
    if (!saved || saved.version !== asset.version) throw new Error("资产写入后回读校验失败");
    return { asset: saved, verified: true };
  }));
  add("createScene", "在指定剧集创建场景；使用 sceneId 或场次标识（heading、location、time）作为稳定键，并校验人物、剧本版本及图片素材归属。", dramaEpisodeSchema.extend({ sceneId: z.uuid().optional(), ...dramaSceneCreateFields }), async ({ projectId, episodeId, sceneId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    if (!sceneId && !(input.heading?.trim() && input.location?.trim())) throw new Error("创建场景必须提供 sceneId，或同时提供 heading 和 location，以便安全重试");
    await validateDramaReferencePath(directory, input.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const before = new Set(requireEpisode(data.project, episodeId).scenes.map(item => item.id));
    const scene = await createDramaScene(data.files, data.project, episodeId, { ...input, ...(sceneId ? { id: sceneId } : {}) }, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).scenes.find(item => item.id === scene.id);
    if (!saved) throw new Error("场景写入后回读校验失败");
    return { scene: saved, deduplicated: before.has(scene.id), verified: true };
  }));
  add("updateScene", "按稳定 sceneId 更新指定剧集中的场景；完整开放环境、色彩、布局、生图提示词及素材关系，并校验归属。", dramaEpisodeSchema.extend({ sceneId: z.string().min(1).max(256), ...dramaSceneFields }), async ({ projectId, episodeId, sceneId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    await validateDramaReferencePath(directory, patch.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const scene = await updateDramaScene(data.files, data.project, episodeId, sceneId, patch, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).scenes.find(item => item.id === sceneId);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(scene)) throw new Error("场景写入后回读校验失败");
    return { scene: saved, verified: true };
  }));
  add("createShot", "在指定剧集和场景创建导演镜头；使用 shotId、镜号或完整时间码作为稳定键，开放人物 ID 与图片/视频提示词。", dramaEpisodeSchema.extend({ shotId: z.uuid().optional(), ...dramaShotCreateFields, sceneId: z.string().min(1).max(256) }), async ({ projectId, episodeId, shotId, ...input }, directory) => withDramaWriteLock(directory, async () => {
    if (!shotId && !input.number && !(input.startTime && input.endTime)) throw new Error("创建镜头必须提供 shotId、number 或完整开始和结束时间码，以便安全重试");
    await validateDramaReferencePath(directory, input.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const before = new Set(requireEpisode(data.project, episodeId).shots.map(item => item.id));
    const shot = await createDramaShot(data.files, data.project, episodeId, { ...input, ...(shotId ? { id: shotId } : {}) }, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).shots.find(item => item.id === shot.id);
    if (!saved) throw new Error("镜头写入后回读校验失败");
    return { shot: saved, deduplicated: before.has(shot.id), verified: true };
  }));
  add("updateShot", "按稳定 shotId 更新指定剧集中的镜头；开放人物 ID、时间码及图片/视频提示词，并校验归属。", dramaEpisodeSchema.extend({ shotId: z.string().min(1).max(256), ...dramaShotFields }), async ({ projectId, episodeId, shotId, ...patch }, directory) => withDramaWriteLock(directory, async () => {
    if (!Object.keys(patch).length) throw new Error("至少提供一个镜头字段");
    await validateDramaReferencePath(directory, patch.referencePath);
    const data = await loadDramaProject(directory, projectId);
    const shot = await updateDramaShot(data.files, data.project, episodeId, shotId, patch, data.manifestPath);
    const saved = requireEpisode((await loadDramaProject(directory, projectId)).project, episodeId).shots.find(item => item.id === shotId);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(shot)) throw new Error("镜头写入后回读校验失败");
    return { shot: saved, verified: true };
  }));
  const batchSchema = z.strictObject({ operations: z.array(z.strictObject({ tool: z.enum(["saveEpisodeDraft", "createScriptVersion", "createSeason", "createEpisode", "updateDramaProject", "updateEpisode", "createCharacter", "updateCharacter", "createCharacterLook", "updateCharacterLook", "createDramaAsset", "createDramaAssetImageVersion", "updateDramaAsset", "createScene", "updateScene", "createShot", "updateShot", "createVideoSegment", "updateVideoSegment", "submitDramaReview"]), args: z.record(z.string(), z.unknown()) })).min(1).max(25) });
  tools.push(wrapTool("applyDramaBatch", "在同一工作区、同一项目内顺序执行最多25项草稿写入或审核提交；创作者通过/退回和媒体生成不属于批处理。失败后返回已完成、失败、未执行项，不提供跨文件事务回滚。", z.toJSONSchema(batchSchema), async (raw, target, signal) => {
    const { operations } = batchSchema.parse(raw);
    const directory = await resolveDramaWorkspace(target);
    const projectIds = new Set(operations.map(item => item.args.projectId).filter((id): id is string => typeof id === "string"));
    if (projectIds.size !== 1 || operations.some(item => typeof item.args.projectId !== "string")) throw new Error("批量写入必须为每项提供同一个 projectId");
    const results: { index: number; tool: string; status: "verified" | "failed"; result?: unknown; error?: string }[] = [];
    for (const [index, operation] of operations.entries()) {
      signal.throwIfAborted();
      const tool = tools.find(item => item.name === operation.tool);
      try {
        if (!tool) throw new Error("短剧写工具不存在");
        const result = await tool.execute({ target: { directory }, args: operation.args }, signal);
        results.push({ index, tool: operation.tool, status: "verified", result });
      } catch (error) {
        results.push({ index, tool: operation.tool, status: "failed", error: error instanceof Error ? error.message : String(error) });
        break;
      }
    }
    const failed = results.find(item => item.status === "failed");
    return {
      results, completed: results.filter(item => item.status === "verified").length, failed: results.filter(item => item.status === "failed").length,
      notRun: operations.length - results.length, failedIndex: failed?.index ?? null, resumeIndex: failed?.index ?? operations.length,
      partialWritesPossible: !!failed, recoveryHint: failed ? "已完成项不会回滚；从 resumeIndex 对应操作恢复。重试创建操作时复用原稳定 ID，保存同一工作稿正文可安全去重；失败项若涉及文件写入，先查询项目状态再决定是否重试。" : "全部操作已逐项回读验证。",
    };
  }));
  return tools;
}

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    // 自定义鉴权头没有固定名称，保留头名并隐藏所有非空值。
    if (key === "headers" && item && typeof item === "object" && !Array.isArray(item)) {
      return [key, Object.fromEntries(Object.entries(item).map(([name, header]) => [name, header ? "[REDACTED]" : header]))];
    }
    return [key, /(?:api.?key|access.?token|refresh.?token|password|secret|authorization)$|^token$/i.test(key) ? (item ? "[REDACTED]" : "") : redactSecrets(item)];
  }));
}

async function assertFileNotOpen(directory: string, path: string) {
  const target = (await resolveWorkspacePath(directory, relative(directory, resolve(directory, path)), true)).path;
  for (const { state } of listConnections()) {
    if (state.directory !== directory) continue;
    const document = state.document as { selection?: { filePath?: string; canvasPath?: string } } | undefined;
    const openPaths = [state.canvasId, document?.selection?.filePath, document?.selection?.canvasPath];
    for (const file of openPaths) {
      if (!file) continue;
      const opened = (await resolveWorkspacePath(directory, relative(directory, resolve(directory, file)), true)).path;
      if (isWithin(target, opened)) throw new Error("文件正在 Toonflow 中打开，请使用画布或文档工具修改，关闭后再执行文件操作");
    }
  }
}

export async function getMcpTools(): Promise<McpTool[]> {
  const authorizationSignal = authorizationController.signal;
  let pluginError: string | undefined;
  const tools: McpTool[] = [{
    name: "getAppState", description: t`列出连接的 Toonflow 页面及其 connectionId、工作目录、画布、项目列表和节点能力。控制多个页面时用 target.connectionId 明确操作对象。市场搜索无需连接页面，服务端工作区工具可显式指定 target.directory。`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      const workspaceRoot = resolve(dirname(conf.path), "workspaces");
      await mkdir(workspaceRoot, { recursive: true });
      return { connections: listConnections(), workspaceRoot, ...(pluginError ? { pluginError } : {}) };
    },
  }];
  tools.push(wrapTool("searchPluginMarket", t`搜索 Toonflow 插件市场，返回可用于申请安装的插件 ID。`, z.toJSONSchema(searchPluginMarketSchema, { io: "input" }), async (args, _target, signal) =>
    searchPluginMarket(args, signal)));
  tools.push(wrapTool("installMarketPlugin", t`按市场插件 ID 向目标 Toonflow 页面请求安装，用户允许后下载并安装。`, z.toJSONSchema(installMarketPluginSchema), async (args, target, signal) => {
    const page = await getInstallTarget(target, signal);
    const plugin = resolveMarketPlugin(args, page.signal);
    const source = [t`插件市场`, plugin.supplier, plugin.fileName].filter(Boolean).join(" · ");
    await page.confirm({ name: `${plugin.name} (${plugin.identifier})`, type: plugin.type, version: plugin.version, source });
    const result = await installMarketPlugin(plugin, page.signal);
    return { ...result, ...await refreshResources(result, signal) };
  }));
  for (const [name, schema] of Object.entries(uiSchemas)) {
    tools.push(wrapTool(name, uiDescriptions[name as keyof typeof uiSchemas], z.toJSONSchema(schema), async (input, target, signal) => {
      const args = schema.parse(input);
      const { connection, directory } = await resolveTarget(target, !["openProject", "getSettings", "updateSettings"].includes(name));
      if (!connection) throw new Error("请先打开 Toonflow 桌面或网页");
      if (name === "openProject") await resolveDirectory((args as { directory: string }).directory);
      const result = await callControl(connection.id, name, args, signal, directory);
      return name === "getSettings" || name === "updateSettings" ? redactSecrets(result) : result;
    }));
  }
  const canvasStub: CanvasContext = { id: "mcp", tools: [], async call() { throw new Error("尚未绑定画布"); } };
  // ACT: 插件损坏时仍保留应用管理工具，允许读取错误并修复插件。
  const definitions = await createAgentTools(dirname(conf.path), canvasStub, undefined, false).catch(error => {
    pluginError = error instanceof Error ? error.message : String(error);
    return [];
  });
  for (const definition of definitions) {
    if (definition.name === "searchPluginMarket" || definition.name === "installMarketPlugin") continue;
    if (tools.some(tool => tool.name === definition.name)) throw new Error(t`MCP 工具名称重复：${definition.name}`);
    tools.push(wrapTool(definition.name, [definition.description, ...(definition.promptGuidelines ?? [])].join("\n"), definition.parameters, async (args, target, signal) => {
      if (definition.name === "developPlugin" && localMcpRequest.getStore() && !target.connectionId && !target.canvasId
        && (args.action === "guide" || (args.action === "build" && target.directory))) {
        const directory = target.directory ? await resolveDirectory(target.directory) : "";
        const details = await runPluginDevelopment(directory, args, signal);
        return { content: [{ type: "text", text: JSON.stringify(details ?? null) }], details };
      }
      const { connection, directory } = await resolveTarget(target);
      if (["write", "edit"].includes(definition.name) && typeof args.path === "string") await assertFileNotOpen(directory!, args.path);
      const canvas: CanvasContext | undefined = connection ? {
        id: connection.state.canvasId ?? "mcp", tools: connection.state.tools,
        call: (request, callSignal) => callControl(connection.id, request.name, request.args, callSignal ?? signal, directory),
      } : undefined;
      const current = (await createAgentTools(directory!, canvas, undefined, false)).find(tool => tool.name === definition.name);
      if (!current) throw new Error("工具已禁用，或所需 Toonflow 页面未连接，请重新读取工具列表");
      // ACT: 现有插件依赖 createTools 注入的宿主能力；MCP 没有 Pi 对话，访问会话能力时明确报错。
      const context = new Proxy({ cwd: directory, mode: "rpc", hasUI: false, model: undefined, signal }, {
        get(value, key) { if (Reflect.has(value, key)) return Reflect.get(value, key); throw new Error(t`MCP 不提供内置 Agent 会话能力：${String(key)}`); },
      }) as unknown as ExtensionContext;
      return current.execute(crypto.randomUUID(), args, signal, undefined, context);
    }));
  }
  for (const operation of canvasOperations) {
    if (tools.some(tool => tool.name === operation.name)) continue;
    tools.push(wrapTool(operation.name, operation.description, z.toJSONSchema(operation.parameters), async (input, target, signal) => {
      const args = operation.parameters.parse(input);
      if (operation.name === "nodeTools" && recordValue(args).name === "node:generateVideo" && nativeGptImage.isNativeGptImagePersonalMode()) {
        throw new Error("个人本地模式的视频任务必须通过 nativeH3Video 批次确认入口提交");
      }
      const { connection, directory } = await resolveTarget(target);
      if (!connection) throw new Error("请先打开 Toonflow 桌面或网页");
      return callControl(connection.id, operation.name, { ...args }, signal, directory);
    }));
  }
  const safeEditNodeNames = ["node:getConfig", "node:setConfig", "node:setImage", "node:setPrompt", "node:setText"] as const;
  const editNodeNames = [
    ...safeEditNodeNames,
    "node:readDocument", "node:editDocument", "node:getH3CameraPrompt", "node:exportImageReference",
  ] as const;
  const editNodeSchema = canvasSchemas.nodeTools.safeExtend({ name: z.enum(editNodeNames) });
  tools.push(wrapTool("editNode", "调用节点已注册的安全读取或编辑函数，包括3D导演台场景、镜头方案与摄影机提示词；此工具不提交AI媒体Provider任务。调用前用 getNodeTools 获取目标节点函数及参数 schema。", z.toJSONSchema(editNodeSchema), async (input, target, signal) => {
    const args = editNodeSchema.parse(input);
    const { connection, directory } = await resolveTarget(target);
    if (!connection) throw new Error("请先打开 Toonflow 桌面或网页");
    return callControl(connection.id, "nodeTools", args, signal, directory);
  }));
  const nativeGptImageSchema = z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("prepare"), nodeId: z.string().min(1).max(256), projectId: z.string().min(1).max(256),
      episodeId: z.string().min(1).max(256), assetId: z.uuid(), assetName: z.string().trim().min(1).max(500),
      role: z.string().trim().min(1).max(200), testShotId: z.uuid().optional(),
    }),
    z.strictObject({ action: z.literal("execute"), planId: z.uuid() }),
    z.strictObject({ action: z.literal("status"), planId: z.uuid() }),
  ]);
  const nativeGptImageDescription = "原生图片任务。个人本地模式下，prepare 绑定原生图片节点、DramaAsset 和参考版本，execute 通过已有 GPT 会员 Provider 自动提交；不需 Creator 账号或逐张审批。执行槽、计划状态、重复保护和未知任务恢复保留，status 幂等回写图片与资产版本。testShotId 仅在隔离 test 模式写入固定 PNG Mock。";
  tools.push(wrapTool("nativeGptImage", nativeGptImageDescription, z.toJSONSchema(nativeGptImageSchema), async (input, target, signal) => {
    const args = nativeGptImageSchema.parse(input);
    if (!target.connectionId || !target.directory || !target.canvasId) throw new Error("nativeGptImage 必须明确指定 connectionId、directory 与 canvasId");
    const { connection, directory } = await resolveTarget(target);
    if (!connection || !directory || connection.id !== target.connectionId || directory !== target.directory || connection.state.canvasId !== target.canvasId) {
      throw new Error("页面、工作区或画布已变化，请重新读取状态并准备任务");
    }
    const personalMode = nativeGptImage.isNativeGptImagePersonalMode();
    if (personalMode && localMcpRequest.getStore() !== true) throw new Error("个人模式原生图片执行仅允许本机 Codex MCP 调用");
    const callNodeTool = (nodeId: string, name: string) => callControl(connection.id, "nodeTools", { nodeId, name, args: {} }, signal, directory);
    const readNode = async (nodeId: string) => {
      const result = await callControl(connection.id, "getCanvasNodes", canvasOperationArgs("getCanvasNodes", {
        canvasId: target.canvasId, nodeIds: [nodeId], fields: ["label", "type", "data", "outputs"], dataKeys: ["prompt", "mediaTask", "dramaBinding"],
      }) as Record<string, unknown>, signal, directory);
      const details = controlDetails(result);
      const nodes = Array.isArray(details.nodes) ? details.nodes : [];
      return recordValue(nodes[0]);
    };
    const readStatus = async (nodeId: string) => recordValue(await callNodeTool(nodeId, "node:getGenerationStatus"));
    const readConfig = async (nodeId: string) => recordValue(await callNodeTool(nodeId, "node:getConfig"));
    const readIncomingEdges = async (nodeId: string) => {
      const result = await callControl(connection.id, "getCanvasEdges", canvasOperationArgs("getCanvasEdges", {
        canvasId: target.canvasId, nodeIds: [nodeId], direction: "incoming", limit: 100,
      }) as Record<string, unknown>, signal, directory);
      return controlDetails(result);
    };
    const freezeDramaReferences = async (references: ReturnType<typeof readDramaImageTarget>["references"]) => {
      const frozen = [];
      for (const reference of references) {
        await validateDramaReferencePath(directory, reference.filePath);
        const file = await resolveWorkspacePath(directory, reference.filePath);
        const info = await stat(file.path);
        if (!info.isFile() || !info.size || info.size > 12 * 1024 * 1024) throw new Error(`参考图片不存在或超过 12 MB：${reference.assetId}`);
        const bytes = await readFile(file.path);
        if (detectMimeType(bytes, "application/octet-stream") !== reference.mimeType) throw new Error(`参考图片格式与文件内容不一致：${reference.assetId}`);
        const fileHash = createHash("sha256").update(bytes).digest("hex");
        frozen.push({ ...reference, fileHash });
      }
      return frozen;
    };
    const readPlanTask = async (plan: NativeGptImagePlanPayload) => {
      if (directory !== plan.directory || target.canvasId !== plan.canvasId) {
        throw new Error("准备任务的页面、工作区或画布已变化");
      }
      const node = await readNode(plan.nodeId);
      const status = await readStatus(plan.nodeId);
      const configResult = await readConfig(plan.nodeId);
      const edges = await readIncomingEdges(plan.nodeId);
      return { node, status, configResult, edges };
    };
    const ensureProjectRegistration = async (projectId: string, projectName: string) => {
      if (await nativeGptImage.getNativeGptImageProjectRegistration(projectId, directory)) return;
      if (personalMode) {
        await nativeGptImage.registerNativeGptImageProjectLocally(projectId, directory);
        return;
      }
      await callControl(connection.id, "nativeGptImageRegisterProject", { projectId, projectName }, signal, directory);
    };
    const finishPlan = async (plan: NativeGptImagePlanPayload, outputPath: string) => withDramaWriteLock(plan.directory, async () => {
      if (!/\.(png|jpe?g|webp)$/i.test(outputPath) || isAbsolute(outputPath) || outputPath.split(/[\\/]/).some(part => part === "..")) {
        throw new Error("生成输出不是工作区内的图片路径，未登记 DramaAsset");
      }
      await validateDramaReferencePath(plan.directory, outputPath);
      const output = await resolveWorkspacePath(plan.directory, outputPath);
      if (!(await stat(output.path)).isFile()) throw new Error("图片输出文件尚未保存，未登记 DramaAsset");
      await nativeGptImage.assertNativeGptImageProject(plan.projectId, plan.directory);
      const data = await loadDramaProject(plan.directory, plan.projectId);
      if (!data.project.episodes.some(item => item.id === plan.episodeId)) throw new Error("隔离测试剧集已变化，未登记 DramaAsset");
      const asset = data.project.assets.find(item => item.id === plan.assetId && item.kind === "image");
      if (!asset || asset.sourceNodeId !== plan.nodeId || asset.episodeId !== plan.episodeId
        || (plan.shotId && asset.shotId !== plan.shotId)) throw new Error("隔离测试 DramaAsset 草稿与任务节点不匹配");
      const version = plan.shotId
        ? await linkDramaImageResult(data.files, data.project, data.manifestPath, {
          episodeId: plan.episodeId, shotId: plan.shotId, nodeId: plan.nodeId, assetId: plan.assetId,
          imageVersionId: plan.imageVersionId, role: plan.role, outputPath, videoSegmentIds: plan.videoSegmentIds ?? [],
        })
        : await createDramaAssetImageVersion(data.files, data.project, plan.assetId, {
          id: plan.imageVersionId, filePath: outputPath, sourceNodeId: plan.nodeId, role: plan.role,
        }, data.manifestPath);
      const savedProject = (await loadDramaProject(plan.directory, plan.projectId)).project;
      const savedAsset = savedProject.assets.find(item => item.id === plan.assetId);
      if (!savedAsset?.imageVersions?.some(item => item.id === plan.imageVersionId && item.filePath === outputPath)) {
        throw new Error("图片版本回读失败；生成任务已完成，禁止重新提交");
      }
      await submitDramaReview(data.files, savedProject, {
        episodeId: plan.episodeId, gate: "G2", objectType: "asset", objectId: plan.assetId, requestId: plan.planId,
      }, data.manifestPath);
      const verified = await loadDramaProject(plan.directory, plan.projectId);
      const review = verified.project.reviewRecords?.find(item => item.requestId === plan.planId);
      if (!review || review.status !== "待审核") throw new Error("图片已登记；G2 待审核记录回读未确认，禁止重新提交生图");
      return { asset: savedAsset, imageVersion: version.version, deduplicatedVersion: version.deduplicated, review };
    });

    if (args.action === "prepare") {
      nativeGptImage.assertNativeGptImageEnabled();
      if (args.testShotId && !nativeGptImage.isNativeGptImageTestMode()) throw new Error("testShotId 仅适用于隔离 test Mock");
      const node = await readNode(args.nodeId);
      if (node.type === "dramaNode") {
        if (args.testShotId) throw new Error("testShotId 仅适用于原生图片生成节点");
        const projectData = await loadDramaProject(directory, args.projectId);
        await ensureProjectRegistration(args.projectId, projectData.project.name);
        const targetShot = readDramaImageTarget(projectData.project, args.episodeId, args.nodeId, node);
        const review = await getDramaReviewStatus(projectData.files, projectData.project, args.episodeId);
        const requiredGates = personalMode ? review.gates.filter(item => item.gate === "G1") : review.gates;
        if (!requiredGates.length || requiredGates.some(item => item.status !== "已通过")) {
          throw new Error(personalMode ? "当前剧集 G1 剧本质量审核尚未通过，不能准备生图计划" : "当前剧集 G1–G4 尚未全部通过创作者审核，不能准备生图计划");
        }
        const expectedCanvasId = `dramaCanvas${args.projectId.replaceAll("-", "")}${args.episodeId.replaceAll("-", "")}.json`;
        if (target.canvasId !== expectedCanvasId) throw new Error("Drama 生图节点必须位于其所属项目和剧集画布");
        const auth = await getSubscriptionStatus();
        if (personalMode ? !auth.imageGenerationSupported : !auth.authenticated) {
          throw new Error(auth.imageGenerationBlocker || "请先完成独立 ChatGPT 授权");
        }
        const models = await mediaGeneration.listMediaModels();
        const model = models.find(item => item.providerId === "gptImageSubscription" && item.modelId === auth.model && item.type === "image");
        const ratio = targetShot.shot.aspectRatio || "16:9";
        const size = nativeGptImageRatioSizes[ratio]?.[0];
        if (!model || !size || !model.imageSizes?.includes(size)) throw new Error("当前 GPT 会员 Provider 不支持镜头所需模型、画幅或尺寸");
        const qualityRule = model.rules?.find(item => item.field === "quality");
        if (!qualityRule || !Array.isArray(qualityRule.options) || !qualityRule.options.some(item => item.value === "auto")) {
          throw new Error("当前 GPT 会员 Provider 不支持自动画质");
        }
        const references = await freezeDramaReferences(targetShot.references);
        const planInput = {
          planId: crypto.randomUUID(), environmentId: "", projectId: args.projectId, directory, directoryHash: "", canvasId: target.canvasId!,
          nodeId: args.nodeId, nodeKind: "dramaNode" as const, episodeId: args.episodeId, shotId: targetShot.shot.id,
          videoSegmentIds: targetShot.videoSegmentIds, assetId: args.assetId, imageVersionId: crypto.randomUUID(),
          assetName: args.assetName, role: args.role, prompt: targetShot.prompt,
          promptHash: createHash("sha256").update(targetShot.prompt).digest("hex"), providerId: "gptImageSubscription",
          providerLabel: model.providerLabel, modelId: model.modelId, modelLabel: model.label,
          count: 1 as const, size, ratio, quality: "auto", referenceVersions: references.map(item => item.versionId),
          referenceInputs: references, bindingHash: "", createdAt: 0, expiresAt: 0,
          reviewRecordIds: review.gates.flatMap(item => item.items
            .filter(target => target.objectId !== args.assetId && target.status === "已通过")
            .map(target => target.recordId).filter((id): id is string => !!id)),
        };
        const existing = await nativeGptImage.getNativeGptImagePlanForNode(args.projectId, args.nodeId, directory, planInput);
        if (existing) return nativeGptImagePreview(existing.payload, existing.status, true);
        await withDramaWriteLock(directory, async () => {
          const current = await loadDramaProject(directory, args.projectId);
          const asset = current.project.assets.find(item => item.id === args.assetId);
          if (asset && (asset.kind !== "image" || asset.name !== args.assetName || asset.description !== targetShot.prompt
            || asset.role !== args.role || asset.sourceNodeId !== args.nodeId || asset.episodeId !== args.episodeId
            || asset.shotId !== targetShot.shot.id || asset.referencePath || asset.imageVersions?.length)) {
            throw new Error("目标资产 ID 已占用，不能覆盖现有素材");
          }
          await createDramaAsset(current.files, current.project, {
            id: args.assetId, kind: "image", name: args.assetName, description: targetShot.prompt, role: args.role,
            reviewStatus: "草稿", sourceNodeId: args.nodeId, episodeId: args.episodeId,
            shotId: targetShot.shot.id,
          }, current.manifestPath);
        });
        const created = await nativeGptImage.createNativeGptImagePlan(planInput);
        return nativeGptImagePreview(created.record.payload, created.record.status, created.deduplicated);
      }
      if (node.type !== "remote-imageGenerationNode") throw new Error("仅允许原生图片生成节点");
      const nodeData = recordValue(node.data);
      const prompt = typeof nodeData.prompt === "string" ? nodeData.prompt.trim() : "";
      if (!prompt) throw new Error("图片节点没有可用的普通提示词");
      const configResult = await readConfig(args.nodeId);
      const config = recordValue(configResult.config);
      const providerId = typeof config.providerId === "string" ? config.providerId : "";
      const modelId = typeof config.modelId === "string" ? config.modelId : "";
      if (providerId !== "gptImageSubscription" || !modelId) throw new Error("节点必须已选择 GPT 会员生图 Provider 和模型");
      const models = Array.isArray(configResult.models) ? configResult.models.map(recordValue) : [];
      const model = models.find(item => item.providerId === providerId && item.modelId === modelId);
      if (!model) throw new Error("节点当前模型不在实时可用模型清单中");
      const size = typeof config.size === "string" ? config.size : "";
      const ratio = typeof config.ratio === "string" ? config.ratio : "";
      const sizes = Array.isArray(model.imageSizes) ? model.imageSizes : [];
      if (!sizes.includes(size) || !nativeGptImageRatioSizes[ratio]?.includes(size)) throw new Error("节点画幅或分辨率不符合实时模型能力");
      const qualityRule = (Array.isArray(model.rules) ? model.rules.map(recordValue) : []).find(item => item.field === "quality");
      const other = recordValue(config.other);
      if (Object.keys(other).some(key => key !== "quality")) throw new Error("GPT 会员 Provider 存在未授权的自定义参数");
      const quality = typeof other.quality === "string" ? other.quality : typeof qualityRule?.value === "string" ? qualityRule.value : "";
      const qualityOptions = Array.isArray(qualityRule?.options) ? qualityRule.options.map(recordValue).map(item => item.value) : [];
      if (!quality || !qualityOptions.includes(quality)) throw new Error("当前模型没有可验证的画质参数");
      const projectData = await loadDramaProject(directory, args.projectId);
      const project = projectData.project;
      if (!project.episodes.some(item => item.id === args.episodeId)) throw new Error("G2 目标剧集不属于此项目");
      await ensureProjectRegistration(args.projectId, project.name);
      const testShot = args.testShotId ? readDramaImageShotReferences(project, args.episodeId, args.testShotId) : undefined;
      const subscription = await getSubscriptionStatus();
      if (!testShot && (personalMode ? !subscription.imageGenerationSupported : !subscription.authenticated)) {
        throw new Error(subscription.imageGenerationBlocker || "GPT 会员生图授权当前不可用");
      }
      const status = await readStatus(args.nodeId);
      const task = recordValue(status.task);
      const outputs = recordValue(status.outputs);
      const expectedCanvasId = `dramaCanvas${args.projectId.replaceAll("-", "")}${args.episodeId.replaceAll("-", "")}.json`;
      if (target.canvasId !== expectedCanvasId) throw new Error("测试节点必须位于其所属项目和剧集的原生 Drama 画布");
      const promptHash = createHash("sha256").update(prompt).digest("hex");
      const references = testShot ? await freezeDramaReferences(testShot.references) : [];
      const planInput = {
        planId: crypto.randomUUID(), environmentId: "", projectId: args.projectId, directory, directoryHash: "", canvasId: target.canvasId!,
        nodeId: args.nodeId, ...(testShot ? { nodeKind: "imageNode" as const, shotId: testShot.shot.id, videoSegmentIds: testShot.videoSegmentIds,
          executionMode: "mock" as const, sourceProviderId: providerId, sourceModelId: modelId } : {}),
        episodeId: args.episodeId, assetId: args.assetId, imageVersionId: crypto.randomUUID(),
        assetName: args.assetName, role: args.role, prompt, promptHash,
        providerId: testShot ? nativeGptImageMockProviderId : providerId,
        providerLabel: testShot ? "Toonflow 阶段3.4 Mock" : String(model.providerLabel ?? providerId),
        modelId: testShot ? "phase3-fixed-png-v1" : modelId,
        modelLabel: testShot ? "本地固定 1×1 PNG" : String(model.label ?? modelId),
        count: 1 as const, size, ratio, quality, referenceVersions: references.map(item => item.versionId),
        ...(references.length ? { referenceInputs: references } : {}),
        bindingHash: "", createdAt: 0, expiresAt: 0,
      };
      const existing = await nativeGptImage.getNativeGptImagePlanForNode(args.projectId, args.nodeId, directory, planInput);
      if (existing) return nativeGptImagePreview(existing.payload, existing.status, true);
      if (status.status !== "idle" || task.taskId || Object.keys(outputs).length) throw new Error("节点已有生成任务或输出；不得重复提交");
      const edgeResult = await readIncomingEdges(args.nodeId);
      const edges = Array.isArray(edgeResult.edges) ? edgeResult.edges : [];
      if (edges.length || edgeResult.hasMore === true) throw new Error("隔离图片任务禁止连接参考媒体输入；请先移除输入连线并重新准备");
      const existingAsset = project.assets.find(item => item.id === args.assetId);
      if (existingAsset) {
        if (existingAsset.kind !== "image" || existingAsset.name !== args.assetName || existingAsset.description !== prompt
          || existingAsset.role !== args.role || existingAsset.sourceNodeId !== args.nodeId || existingAsset.episodeId !== args.episodeId
          || (testShot && (existingAsset.shotId !== testShot.shot.id || existingAsset.sceneId !== testShot.scene.id))
          || existingAsset.referencePath || existingAsset.imageVersions?.length) throw new Error("指定 DramaAsset ID 已存在且内容不匹配");
      } else {
        await createDramaAsset(projectData.files, project, {
          id: args.assetId, kind: "image", name: args.assetName, description: prompt, role: args.role,
          reviewStatus: "草稿", sourceNodeId: args.nodeId, episodeId: args.episodeId,
          ...(testShot ? { sceneId: testShot.scene.id, shotId: testShot.shot.id } : {}),
        }, projectData.manifestPath);
        const savedAsset = (await loadDramaProject(directory, args.projectId)).project.assets.find(item => item.id === args.assetId);
        if (!savedAsset || savedAsset.sourceNodeId !== args.nodeId || savedAsset.episodeId !== args.episodeId
          || (testShot && savedAsset.shotId !== testShot.shot.id)) throw new Error("隔离测试 DramaAsset 草稿登记回读失败");
      }
      const created = await nativeGptImage.createNativeGptImagePlan(planInput);
      if (created.deduplicated) return nativeGptImagePreview(created.record.payload, created.record.status, true);
      return nativeGptImagePreview(created.record.payload, created.record.status);
    }
    const planRecord = await nativeGptImage.getNativeGptImagePlan(args.planId);
    const plan = planRecord.payload;
    if (directory !== plan.directory || target.canvasId !== plan.canvasId) throw new Error("目标工作区或画布与持久化计划不匹配");
    if (plan.expiresAt <= Date.now() && ["PREPARED", "APPROVED"].includes(planRecord.status)) throw new Error("生图计划或批准已过期；不得重新准备或盲目执行");
    if (plan.executionMode === "mock" && !isNativeGptImageMock(plan)) throw new Error("隔离 Mock 计划只能在 test 环境执行");
    const mockPlan = isNativeGptImageMock(plan);
    if (args.action === "execute" && !mockPlan) assertSubscriptionImageExecutionSupported();
    if (mockPlan) {
      if (plan.nodeKind !== "imageNode" || !plan.shotId) throw new Error("隔离 Mock 计划缺少原生图片节点或 DramaShot 绑定");
      if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(planRecord.status)) {
        return { planId: plan.planId, status: planRecord.status, outputPath: planRecord.outputPath ?? null, retryAllowed: false, mock: true };
      }
      if (args.action === "status") {
        if (["PREPARED", "APPROVED"].includes(planRecord.status)) return { planId: plan.planId, status: planRecord.status, retryAllowed: false, mock: true };
        if (!planRecord.outputPath) {
          if (planRecord.status === "EXECUTING") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: `mock:${plan.planId}` });
          const latest = await nativeGptImage.getNativeGptImagePlan(plan.planId);
          return { planId: plan.planId, status: latest.status, outputPath: null, retryAllowed: false, mock: true };
        }
        const sha256 = await assertNativeGptImageMockOutput(directory, planRecord.outputPath);
        const completed = await finishPlan(plan, planRecord.outputPath);
        await callControl(connection.id, "openDramaCanvas", { projectId: plan.projectId, episodeId: plan.episodeId }, signal, directory);
        const succeeded = await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUCCEEDED", {
          upstreamTaskId: `mock:${plan.planId}`, outputPath: planRecord.outputPath,
        });
        return { planId: plan.planId, status: succeeded.status, mock: true, outputPath: planRecord.outputPath, sha256,
          assetId: completed.asset.id, imageVersionId: completed.imageVersion.id, g2ReviewId: completed.review.id,
          videoSegmentIds: plan.videoSegmentIds ?? [], retryAllowed: false };
      }
      if (args.action === "execute") {
        if (planRecord.status === "PREPARED") await callControl(connection.id, "nativeGptImageApproval", { planId: plan.planId }, signal, directory);
        const approved = await nativeGptImage.getNativeGptImagePlan(plan.planId);
        if (approved.status !== "APPROVED") throw new Error("Mock 计划未经创作者批准或已经消费");
        const current = await readPlanTask(plan);
        const projectData = await loadDramaProject(directory, plan.projectId);
        const registeredProject = await nativeGptImage.assertNativeGptImageProject(plan.projectId, directory);
        const asset = projectData.project.assets.find(item => item.id === plan.assetId && item.kind === "image");
        const shotTarget = readDramaImageShotReferences(projectData.project, plan.episodeId, plan.shotId);
        const references = await freezeDramaReferences(shotTarget.references);
        const nodeData = recordValue(current.node.data);
        const prompt = typeof nodeData.prompt === "string" ? nodeData.prompt.trim() : "";
        const config = recordValue(current.configResult.config);
        const configOther = recordValue(config.other);
        const models = Array.isArray(current.configResult.models) ? current.configResult.models.map(recordValue) : [];
        const model = models.find(item => item.providerId === plan.sourceProviderId && item.modelId === plan.sourceModelId);
        const modelSizes = Array.isArray(model?.imageSizes) ? model.imageSizes : [];
        const qualityRule = (Array.isArray(model?.rules) ? model.rules.map(recordValue) : []).find(item => item.field === "quality");
        const qualityOptions = Array.isArray(qualityRule?.options) ? qualityRule.options.map(recordValue).map(item => item.value) : [];
        const quality = typeof configOther.quality === "string" ? configOther.quality : typeof qualityRule?.value === "string" ? qualityRule.value : "";
        const status = recordValue(current.status);
        const task = recordValue(status.task);
        const outputs = recordValue(status.outputs);
        const incoming = Array.isArray(current.edges.edges) ? current.edges.edges : [];
        const bindingChanged = !asset || asset.name !== plan.assetName || asset.description !== plan.prompt || asset.role !== plan.role
          || asset.sourceNodeId !== plan.nodeId || asset.episodeId !== plan.episodeId || asset.shotId !== plan.shotId
          || asset.sceneId !== shotTarget.scene.id || asset.referencePath || asset.imageVersions?.length
          || registeredProject.project.projectId !== plan.projectId
          || current.node.type !== "remote-imageGenerationNode" || createHash("sha256").update(prompt).digest("hex") !== plan.promptHash
          || config.providerId !== plan.sourceProviderId || config.modelId !== plan.sourceModelId || config.size !== plan.size || config.ratio !== plan.ratio
          || Object.keys(configOther).some(key => key !== "quality") || quality !== plan.quality || !qualityOptions.includes(quality)
          || !modelSizes.includes(plan.size) || !nativeGptImageRatioSizes[plan.ratio]?.includes(plan.size)
          || JSON.stringify(references) !== JSON.stringify(plan.referenceInputs ?? [])
          || JSON.stringify(shotTarget.videoSegmentIds) !== JSON.stringify(plan.videoSegmentIds ?? [])
          || current.status.status !== "idle" || task.taskId || Object.keys(outputs).length || incoming.length || current.edges.hasMore === true;
        if (bindingChanged) {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
          throw new Error("Mock 计划绑定的节点、镜头、参考版本、片段或 Provider 参数已变化");
        }
        await nativeGptImage.claimNativeGptImagePlan(plan.planId);
        let output: Awaited<ReturnType<typeof writeNativeGptImageMock>>;
        try { output = await writeNativeGptImageMock(directory, plan.projectId, plan.planId); }
        catch {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: `mock:${plan.planId}` });
          throw new Error("Mock 输出状态未能确认；只允许查询此 Plan，禁止重复执行");
        }
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", {
          upstreamTaskId: `mock:${plan.planId}`, outputPath: output.path,
        });
        return { planId: plan.planId, status: "UNKNOWN", mock: true, outputPath: output.path, sha256: output.sha256,
          retryAllowed: false, nextAction: "status", message: "固定 PNG 已保存；模拟执行进程在 Drama 回写前中断，需查询原 Plan 恢复。" };
      }
    }
    if (plan.nodeKind === "dramaNode") {
      if (args.action === "status" && ["SUCCEEDED", "CANCELLED"].includes(planRecord.status)) {
        return { planId: plan.planId, status: planRecord.status, outputPath: planRecord.outputPath ?? null, retryAllowed: false };
      }
      if (args.action === "execute") {
        const auth = await getSubscriptionStatus();
        if (personalMode ? !auth.imageGenerationSupported : !auth.authenticated) {
          throw new Error(auth.imageGenerationBlocker || "GPT 会员生图授权当前不可用");
        }
        if (!personalMode) assertSubscriptionImageExecutionSupported();
        let retrying = false;
        if (["FAILED", "SUBMITTED", "UNKNOWN"].includes(planRecord.status)) {
          let previousTaskId = planRecord.upstreamTaskId;
          if (!personalMode || !previousTaskId || planRecord.outputPath) {
            if (planRecord.status === "FAILED") throw new Error("图片任务失败原因不允许自动重试");
          }
          if (!personalMode || !previousTaskId || planRecord.outputPath) previousTaskId = undefined;
          if (previousTaskId) {
            const previousTask = (await mediaTasks.status(directory, [previousTaskId], false))[0];
            const previousFailure = recordValue(recordValue(previousTask?.result).data);
            const notSubmitted = ["failed", "interrupted"].includes(previousTask?.state ?? "")
              && previousFailure.code === "GPT_IMAGE_ACCOUNT_ID_REQUIRED";
            if (notSubmitted) {
              if (planRecord.status !== "FAILED") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "FAILED", { upstreamTaskId: previousTaskId });
              await nativeGptImage.retryFailedNativeGptImagePlan(plan.planId, previousTaskId);
              retrying = true;
            } else if (planRecord.status === "FAILED") {
              throw new Error("原图片任务是否已提交无法确认，禁止重新生成");
            }
          } else if (planRecord.status === "FAILED") throw new Error("图片任务失败原因不允许自动重试");
        }
        if (planRecord.status === "PREPARED" && !personalMode) await callControl(connection.id, "nativeGptImageApproval", { planId: plan.planId }, signal, directory);
        const approved = await nativeGptImage.getNativeGptImagePlan(plan.planId);
        if (!(personalMode ? ["PREPARED", "APPROVED"].includes(approved.status) : approved.status === "APPROVED")) throw new Error("生图计划未就绪或已经消费");
        const currentNode = await readNode(plan.nodeId);
        const currentProject = await loadDramaProject(directory, plan.projectId);
        const registeredProject = await nativeGptImage.assertNativeGptImageProject(plan.projectId, directory);
        const draftAsset = currentProject.project.assets.find(item => item.id === plan.assetId && item.kind === "image");
        if (registeredProject.project.projectId !== plan.projectId || !draftAsset
          || draftAsset.name !== plan.assetName || draftAsset.description !== plan.prompt || draftAsset.role !== plan.role
          || draftAsset.sourceNodeId !== plan.nodeId || draftAsset.episodeId !== plan.episodeId || draftAsset.shotId !== plan.shotId
          || draftAsset.referencePath || draftAsset.imageVersions?.length) {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
          throw new Error("DramaAsset 草稿已变化，原批准失效");
        }
        const currentTarget = readDramaImageTarget(currentProject.project, plan.episodeId, plan.nodeId, currentNode);
        const currentReferences = await freezeDramaReferences(currentTarget.references);
        const models = await mediaGeneration.listMediaModels();
        const model = models.find(item => item.providerId === plan.providerId && item.modelId === plan.modelId && item.type === "image");
        const review = await getDramaReviewStatus(currentProject.files, currentProject.project, plan.episodeId);
        const currentReviewIds = review.gates.flatMap(gate => gate.items.filter(item => item.objectId !== plan.assetId)
          .map(item => item.status === "已通过" ? item.recordId : undefined).filter((id): id is string => !!id));
        if (currentTarget.shot.id !== plan.shotId || createHash("sha256").update(currentTarget.prompt).digest("hex") !== plan.promptHash
          || (currentTarget.shot.aspectRatio || "16:9") !== plan.ratio
          || !model?.imageSizes?.includes(plan.size)
          || JSON.stringify(currentReferences) !== JSON.stringify(plan.referenceInputs ?? [])
          || JSON.stringify(currentTarget.videoSegmentIds) !== JSON.stringify(plan.videoSegmentIds ?? [])
          || JSON.stringify(currentReviewIds) !== JSON.stringify(plan.reviewRecordIds ?? [])) {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
          throw new Error("镜头、提示词、参考图片版本或视频片段已变化，原批准失效");
        }
        await nativeGptImage.claimNativeGptImagePlan(plan.planId);
        const taskId = retrying ? crypto.randomUUID() : plan.planId;
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "EXECUTING", { upstreamTaskId: taskId });
        try {
          const task = await mediaTasks.start(directory, taskId, "image", {
            providerId: plan.providerId, modelId: plan.modelId, prompt: plan.prompt, ratio: plan.ratio, size: plan.size,
            other: { quality: plan.quality }, images: (plan.referenceInputs ?? []).map(item => ({ path: item.filePath, mimeType: item.mimeType })),
            outputDirectory: `.toonflow/drama/assets/${plan.projectId}/generated`,
          }, { nodeId: plan.nodeId, canvasPath: plan.canvasId });
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUBMITTED", { upstreamTaskId: taskId });
          return { planId: plan.planId, status: "SUBMITTED", taskId: task.taskId, retried: retrying, retryAllowed: false };
        } catch {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN");
          throw new Error("Drama 生图提交状态未能确认；仅可查询原任务，禁止重新提交");
        }
      }
      if (planRecord.status === "PREPARED" || planRecord.status === "APPROVED") {
        return { planId: plan.planId, status: planRecord.status, taskId: null, retryAllowed: false };
      }
      const taskId = planRecord.upstreamTaskId ?? plan.planId;
      const task = (await mediaTasks.status(directory, [taskId], false))[0];
      const taskState = task?.state ?? "interrupted";
      const files = recordValue(task?.result).data;
      const image = Array.isArray(files) ? recordValue(files[0]) : {};
      const outputPath = typeof image.path === "string" ? image.path : "";
      const failureData = recordValue(recordValue(task?.result).data);
      if (taskState === "succeeded" && outputPath) {
        try {
          const completed = await finishPlan(plan, outputPath);
          await callControl(connection.id, "openDramaCanvas", { projectId: plan.projectId, episodeId: plan.episodeId }, signal, directory);
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUCCEEDED", { upstreamTaskId: taskId, outputPath });
          return { planId: plan.planId, status: "SUCCEEDED", outputPath, assetId: completed.asset.id,
            imageVersionId: completed.imageVersion.id, g2ReviewId: completed.review.id, retryAllowed: false };
        } catch {
          await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: plan.planId, outputPath });
          throw new Error("图片已生成但 Drama 资产或画布回读未确认；仅可继续查询和补录原任务");
        }
      }
      if (taskState === "succeeded" && !outputPath) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: plan.planId });
        throw new Error("图片任务显示成功但没有可核验的输出路径；禁止重新提交");
      }
      if (taskState === "interrupted" && failureData.code === "GPT_IMAGE_ACCOUNT_ID_REQUIRED" && !outputPath) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "FAILED", { upstreamTaskId: taskId });
      }
      else if (taskState === "interrupted") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: taskId });
      else if (taskState === "running") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUBMITTED", { upstreamTaskId: taskId });
      else if (taskState === "failed" || taskState === "cancelled") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "FAILED", { upstreamTaskId: taskId });
      const latest = await nativeGptImage.getNativeGptImagePlan(plan.planId);
      return { planId: plan.planId, status: latest.status, taskState, taskId,
        retryAllowed: personalMode && ["failed", "interrupted"].includes(taskState)
          && failureData.code === "GPT_IMAGE_ACCOUNT_ID_REQUIRED" && !outputPath };
    }
    let current = await readPlanTask(plan);
    let task = recordValue(current.status.task);
    let outputs = recordValue(current.status.outputs);
    if (args.action === "execute") {
      if (planRecord.status === "PREPARED") {
        if (!personalMode) {
          await callControl(connection.id, "nativeGptImageApproval", { planId: plan.planId }, signal, directory);
          current = await readPlanTask(plan);
          task = recordValue(current.status.task);
          outputs = recordValue(current.status.outputs);
        }
      }
      const refreshed = await nativeGptImage.getNativeGptImagePlan(plan.planId);
      const ready = personalMode ? ["PREPARED", "APPROVED"].includes(refreshed.status) : refreshed.status === "APPROVED";
      if (!ready || current.status.status !== "idle" || task.taskId || Object.keys(outputs).length) {
        throw new Error("计划已执行、状态未知或节点已有任务/输出；只允许查询状态，不允许重试");
      }
      const registeredProject = await nativeGptImage.assertNativeGptImageProject(plan.projectId, directory);
      const projectData = await loadDramaProject(directory, plan.projectId);
      if (registeredProject.project.projectId !== plan.projectId || !projectData.project.episodes.some(item => item.id === plan.episodeId)) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
        throw new Error("隔离测试项目或剧集已变化，原计划不可执行");
      }
      const asset = projectData.project.assets.find(item => item.id === plan.assetId && item.kind === "image");
      if (!asset || asset.name !== plan.assetName || asset.description !== plan.prompt || asset.role !== plan.role
        || asset.sourceNodeId !== plan.nodeId || asset.episodeId !== plan.episodeId || asset.referencePath || asset.imageVersions?.length) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
        throw new Error("DramaAsset 草稿已变化或已关联其他生成结果，原批准失效");
      }
      const nodeData = recordValue(current.node.data);
      const prompt = typeof nodeData.prompt === "string" ? nodeData.prompt : "";
      if (current.node.type !== "remote-imageGenerationNode" || createHash("sha256").update(prompt.trim()).digest("hex") !== plan.promptHash) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
        throw new Error("图片节点类型或提示词已变化，计划失效；禁止按旧计划执行");
      }
      const configResult = current.configResult;
      const config = recordValue(configResult.config);
      const currentOther = recordValue(config.other);
      const currentModels = Array.isArray(configResult.models) ? configResult.models.map(recordValue) : [];
      const currentModel = currentModels.find(item => item.providerId === plan.providerId && item.modelId === plan.modelId);
      const qualityRule = (Array.isArray(currentModel?.rules) ? currentModel.rules.map(recordValue) : []).find(item => item.field === "quality");
      const qualityOptions = Array.isArray(qualityRule?.options) ? qualityRule.options.map(recordValue).map(item => item.value) : [];
      const currentQuality = typeof currentOther.quality === "string" ? currentOther.quality : typeof qualityRule?.value === "string" ? qualityRule.value : "";
      const currentSizes = Array.isArray(currentModel?.imageSizes) ? currentModel.imageSizes : [];
      if (Object.keys(currentOther).some(key => key !== "quality") || !currentModel || !qualityOptions.includes(currentQuality)
        || config.providerId !== plan.providerId || config.modelId !== plan.modelId || config.size !== plan.size
        || config.ratio !== plan.ratio || currentQuality !== plan.quality || !currentSizes.includes(plan.size)
        || !nativeGptImageRatioSizes[plan.ratio]?.includes(plan.size)) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
        throw new Error("Provider、模型或参数已变化，计划失效；禁止按旧计划执行");
      }
      const incomingEdges = Array.isArray(current.edges.edges) ? current.edges.edges : [];
      if (incomingEdges.length || current.edges.hasMore === true) {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "CANCELLED");
        throw new Error("检测到新输入连线，计划失效；禁止提交参考媒体");
      }
      const auth = await getSubscriptionStatus();
      if (personalMode ? !auth.imageGenerationSupported : !auth.authenticated) {
        throw new Error(auth.imageGenerationBlocker || "GPT 会员生图授权当前不可用，未提交任务");
      }
      await nativeGptImage.claimNativeGptImagePlan(plan.planId);
      try {
        await callNodeTool(plan.nodeId, "node:generateImage");
        const submitted = await readStatus(plan.nodeId);
        const submittedTask = recordValue(submitted.task);
        const taskId = typeof submittedTask.taskId === "string" ? submittedTask.taskId : undefined;
        const state = typeof submittedTask.state === "string" ? submittedTask.state : "unknown";
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, ["running", "queued", "submitting"].includes(state) ? "SUBMITTED" : "UNKNOWN", { ...(taskId ? { upstreamTaskId: taskId } : {}) });
        return { planId: plan.planId, nodeId: plan.nodeId, status: ["running", "queued", "submitting"].includes(state) ? "SUBMITTED" : "UNKNOWN", count: 1,
          taskId, retryAllowed: false, message: "仅可查询此原任务；在结果明确前禁止再次提交。" };
      } catch {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN");
        throw new Error("提交过程未能确认；使用 action=status 检查原节点任务与输出，禁止盲目重试。");
      }
    }
    const taskState = typeof task.state === "string" ? task.state : typeof current.status.status === "string" ? current.status.status : "unknown";
    const image = recordValue(recordValue(outputs.image).value);
    const outputPath = typeof image.url === "string" ? image.url : "";
    if (taskState === "succeeded" && outputPath) {
      try {
        const completed = await finishPlan(plan, outputPath);
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUCCEEDED", { upstreamTaskId: typeof task.taskId === "string" ? task.taskId : undefined, outputPath });
        return {
          planId: plan.planId, nodeId: plan.nodeId, status: "SUCCEEDED", outputPath,
          assetId: completed.asset.id, imageVersionId: completed.imageVersion.id,
          g2ReviewId: completed.review.id, g2Status: completed.review.status,
          deduplicatedVersion: completed.deduplicatedVersion,
        };
      } catch {
        await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: typeof task.taskId === "string" ? task.taskId : undefined, outputPath });
        throw new Error("图片任务已成功但资产或 G2 回读尚未确认；再次调用 action=status 可幂等补录，禁止重新提交生图。");
      }
    }
    if (taskState === "failed" || taskState === "cancelled") await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "FAILED", { upstreamTaskId: typeof task.taskId === "string" ? task.taskId : undefined });
    else if (["running", "queued", "submitting"].includes(taskState)) await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "SUBMITTED", { upstreamTaskId: typeof task.taskId === "string" ? task.taskId : undefined });
    else if (["EXECUTING", "SUBMITTED", "UNKNOWN"].includes(planRecord.status)) await nativeGptImage.transitionNativeGptImagePlan(plan.planId, "UNKNOWN", { upstreamTaskId: typeof task.taskId === "string" ? task.taskId : undefined });
    const latest = await nativeGptImage.getNativeGptImagePlan(plan.planId);
    return {
      planId: plan.planId, nodeId: plan.nodeId, status: latest.status, taskState,
      hasOutput: Object.keys(outputs).length > 0, taskId: typeof task.taskId === "string" ? task.taskId : undefined,
      retryAllowed: false,
    };
  }));
  const nativeH3VideoSchema = z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("prepare"), projectId: z.uuid(), episodeId: z.uuid(),
      items: z.array(z.strictObject({ nodeId: z.string().min(1).max(256), videoSegmentId: z.uuid() })).min(1).max(10),
    }),
    z.strictObject({
      action: z.literal("execute"), projectId: z.uuid(), episodeId: z.uuid(),
      items: z.array(z.strictObject({ nodeId: z.string().min(1).max(256), videoSegmentId: z.uuid() })).min(1).max(10),
    }),
    z.strictObject({
      action: z.literal("status"), projectId: z.uuid(), episodeId: z.uuid(),
      items: z.array(z.strictObject({ nodeId: z.string().min(1).max(256), videoSegmentId: z.uuid() })).min(1).max(10),
    }),
  ]);
  tools.push(wrapTool("nativeH3Video", "复用 AutoDL 原生 H3 视频节点。prepare 只预检 Drama 审核状态、片段绑定、工作流、提示词、参数与参考图顺序，不提交任务；execute 先展示整批参数并等待一次创作者确认，任务持久化后用 status 查询。个人本地模式会拦截通用 generateVideo 入口，不创建或修改 H3 工作流。", z.toJSONSchema(nativeH3VideoSchema), async (input, target, signal) => {
    const args = nativeH3VideoSchema.parse(input);
    if (!nativeGptImage.isNativeGptImagePersonalMode() || localMcpRequest.getStore() !== true) {
      throw new Error("H3 批量执行仅在受控的个人本地 MCP 模式中启用");
    }
    if (!target.connectionId || !target.directory || !target.canvasId) throw new Error("nativeH3Video 必须明确指定 connectionId、directory 与 canvasId");
    const { connection, directory } = await resolveTarget(target);
    if (!connection || !directory || connection.id !== target.connectionId || directory !== target.directory
      || connection.state.canvasId !== target.canvasId) throw new Error("页面、工作区或画布已变化，请重新读取状态");
    if (new Set(args.items.map(item => item.nodeId)).size !== args.items.length
      || new Set(args.items.map(item => item.videoSegmentId)).size !== args.items.length) throw new Error("视频批次包含重复的节点或片段");
    const callNodeTool = (nodeId: string, name: string) => callControl(connection.id, "nodeTools", { nodeId, name, args: {} }, signal, directory);
    const readNode = async (nodeId: string) => {
      const result = await callControl(connection.id, "getCanvasNodes", canvasOperationArgs("getCanvasNodes", {
        canvasId: target.canvasId, nodeIds: [nodeId], fields: ["label", "type", "data", "outputs"],
        dataKeys: ["prompt", "promptModel", "mediaTask", "dramaBinding"],
        textLimit: 4000,
      }) as Record<string, unknown>, signal, directory);
      const nodes = controlDetails(result).nodes;
      const node = Array.isArray(nodes) ? recordValue(nodes[0]) : {};
      const truncation = (Array.isArray(node.truncated) ? node.truncated : []).map(recordValue)
        .find(item => Array.isArray(item.path) && item.path.join(".") === "data.prompt");
      if (!truncation) return node;

      const total = Number(truncation.total);
      const data = recordValue(node.data);
      let prompt = typeof data.prompt === "string" ? data.prompt : "";
      let offset = Number(truncation.nextOffset);
      if (!Number.isSafeInteger(total) || total > 20000 || !Number.isSafeInteger(offset) || offset <= 0 || offset >= total) {
        throw new Error(`视频节点提示词分页信息无效：${nodeId}`);
      }
      while (offset < total) {
        const pageResult = await callControl(connection.id, "getCanvasNodes", canvasOperationArgs("getCanvasNodes", {
          canvasId: target.canvasId, nodeIds: [nodeId], fields: ["data"], path: ["data", "prompt"], textOffset: offset, textLimit: 4000,
        }) as Record<string, unknown>, signal, directory);
        const pageNodes = controlDetails(pageResult).nodes;
        const page = Array.isArray(pageNodes) ? recordValue(pageNodes[0]) : {};
        if (page.id !== nodeId || typeof page.value !== "string" || !page.value.length) {
          throw new Error(`视频节点提示词分页读取失败：${nodeId}`);
        }
        prompt += page.value;
        const nextPage = (Array.isArray(page.truncated) ? page.truncated : []).map(recordValue)
          .find(item => Array.isArray(item.path) && item.path.join(".") === "data.prompt");
        if (!nextPage?.nextOffset) break;
        const nextOffset = Number(nextPage.nextOffset);
        if (!Number.isSafeInteger(nextOffset) || nextOffset <= offset || nextOffset > total) {
          throw new Error(`视频节点提示词分页游标无效：${nodeId}`);
        }
        offset = nextOffset;
      }
      if (prompt.length !== total) throw new Error(`视频节点提示词分页内容不完整：${nodeId}`);
      return { ...node, data: { ...data, prompt } };
    };
    const readSnapshot = async (nodeId: string) => {
      const node = await readNode(nodeId);
      const configResult = await callNodeTool(nodeId, "node:getConfig");
      const status = recordValue(await callNodeTool(nodeId, "node:getGenerationStatus"));
      const edgeResult = await callControl(connection.id, "getCanvasEdges", canvasOperationArgs("getCanvasEdges", {
        canvasId: target.canvasId, nodeIds: [nodeId], direction: "incoming", limit: 100,
      }) as Record<string, unknown>, signal, directory);
      return { node, configResult, config: recordValue(controlDetails(configResult).config), status, edges: controlDetails(edgeResult) };
    };
    const inspectOne = async (requested: { nodeId: string; videoSegmentId: string }, projectData: Awaited<ReturnType<typeof loadDramaProject>>) => {
      const episode = requireEpisode(projectData.project, args.episodeId);
      const segment = episode.videoSegments?.find(item => item.id === requested.videoSegmentId);
      if (!segment || !segment.shotIds.length) throw new Error(`Drama 视频片段不存在或没有导演镜头：${requested.videoSegmentId}`);
      const snapshot = await readSnapshot(requested.nodeId);
      const nodeData = recordValue(snapshot.node.data);
      const binding = recordValue(nodeData.dramaBinding);
      if (snapshot.node.type !== "remote-videoGenerationNode" || binding.role !== "videoSegment"
        || binding.projectId !== args.projectId || binding.episodeId !== args.episodeId || binding.videoSegmentId !== segment.id) {
        throw new Error(`原生视频节点与 Drama 片段绑定不匹配：${requested.nodeId}`);
      }
      const prompt = segment.videoPrompt?.trim() || segment.videoPromptVersions?.at(-1)?.prompt.trim() || "";
      const nodePrompt = typeof nodeData.prompt === "string" ? nodeData.prompt.trim() : "";
      if (!prompt || nodePrompt !== prompt) throw new Error(`视频片段“${segment.name}”的 G4 提示词与原生节点不一致，请先同步提示词`);
      const modelDetails = controlDetails(snapshot.configResult);
      const models = Array.isArray(modelDetails.models) ? modelDetails.models.map(recordValue) : [];
      const model = models.find(item => item.providerId === snapshot.config.providerId && item.modelId === snapshot.config.modelId);
      if (snapshot.config.providerId !== "autodlComfyUi" || model?.type !== "video"
        || !/\bh3\b|MiniMax/i.test(`${snapshot.config.modelId ?? ""} ${model.label ?? ""}`)) {
        throw new Error(`原生视频节点必须选择实际 AutoDL H3 视频模型：${requested.nodeId}`);
      }
      const workflowId = typeof model.workflowId === "string" ? model.workflowId.trim() : "";
      if (!workflowId) throw new Error(`AutoDL H3 模型未暴露真实 workflowId：${requested.nodeId}`);
      const outputs = recordValue(snapshot.status.outputs);
      const task = recordValue(snapshot.status.task);
      if (snapshot.status.status !== "idle" || task.taskId || Object.keys(outputs).length) {
        throw new Error(`节点已有任务、未知状态或输出，拒绝重复提交：${requested.nodeId}`);
      }
      if (!model) throw new Error(`H3 视频模型不在节点当前能力列表中：${requested.nodeId}`);
      const matchingModes = Array.isArray(modelDetails.matchingModes) ? modelDetails.matchingModes : [];
      if (!matchingModes.some(mode => JSON.stringify(mode) === JSON.stringify(snapshot.config.mode))) {
        throw new Error(`AutoDL H3 当前引用类型或数量与节点模式不匹配：${requested.nodeId}`);
      }
      const edgeRecords = Array.isArray(snapshot.edges.edges) ? snapshot.edges.edges.map(recordValue) : [];
      const imageEdges = edgeRecords.filter(edge => edge.sourceHandle === "image" && edge.targetHandle === "in");
      const references = Array.isArray(segment.referenceInputs)
        ? segment.referenceInputs.map(recordValue).sort((left, right) => Number(left.order) - Number(right.order)) : [];
      const projectAssets = Array.isArray(projectData.project.assets) ? projectData.project.assets : [];
      const referenceBindings = references.map(input => {
        const asset = projectAssets.find(item => item.id === input.assetId);
        return { input, asset, sourceNodeId: typeof asset?.sourceNodeId === "string" ? asset.sourceNodeId : "" };
      });
      const sourceNodeIds = [...new Set(referenceBindings.map(item => item.sourceNodeId).filter(Boolean))];
      const sourceNodeResult = sourceNodeIds.length ? await callControl(connection.id, "getCanvasNodes", canvasOperationArgs("getCanvasNodes", {
        canvasId: target.canvasId, nodeIds: sourceNodeIds, fields: ["label", "type", "outputs"],
      }) as Record<string, unknown>, signal, directory) : null;
      const sourceNodeDetails = sourceNodeResult ? controlDetails(sourceNodeResult) : {};
      const sourceNodes = Array.isArray(sourceNodeDetails.nodes) ? sourceNodeDetails.nodes.map(recordValue) : [];
      const sourceNodesById = new Map(sourceNodes.map(node => [String(node.id ?? ""), node]));
      const blockers: string[] = [];
      const connectedNodeIds = imageEdges.map(edge => String(edge.source ?? ""));
      const expectedNodeIds = referenceBindings.map(item => item.sourceNodeId);
      if (!references.length) blockers.push("Drama 视频片段没有按顺序登记图片参考资产");
      if (connectedNodeIds.length !== references.length || expectedNodeIds.some((nodeId, index) => nodeId !== connectedNodeIds[index])) {
        blockers.push("H3 图片输入连线顺序与 Drama 参考资产顺序不一致");
      }
      const referenceOrder = referenceBindings.map(({ input, asset, sourceNodeId }, index) => {
        const sourceNode = sourceNodesById.get(sourceNodeId) ?? {};
        const imageOutput = recordValue(recordValue(sourceNode.outputs).image);
        const imageValue = recordValue(imageOutput.value);
        const outputPath = typeof imageValue.url === "string" ? imageValue.url : "";
        const edgeConnected = imageEdges.some(edge => edge.source === sourceNodeId);
        const assetPath = typeof asset?.referencePath === "string" ? asset.referencePath : "";
        const available = !!asset && edgeConnected && imageOutput.dataType === "IMAGE" && !!outputPath && (!assetPath || assetPath === outputPath);
        if (!asset) blockers.push(`Drama 参考资产不存在：${String(input.assetId ?? "")}`);
        else if (!edgeConnected) blockers.push(`图片资产未连接到 H3 节点：${asset.name}`);
        else if (!outputPath || imageOutput.dataType !== "IMAGE") blockers.push(`图片资产尚无有效图像输出：${asset.name}`);
        else if (assetPath && assetPath !== outputPath) blockers.push(`图片资产路径与节点输出不一致：${asset.name}`);
        return {
          order: Number(input.order) || index + 1, dataType: "IMAGE", label: String(asset?.name ?? input.role ?? "图片参考"),
          sourceNodeId, path: outputPath || null, available,
        };
      });
      const other = recordValue(snapshot.config.other);
      const modeEntries = Array.isArray(snapshot.config.mode) ? snapshot.config.mode : [snapshot.config.mode];
      const imageMode = modeEntries.find(value => typeof value === "string" && value.startsWith("imageReference:"));
      const allowedImageCount = typeof imageMode === "string" ? Number(imageMode.split(":")[1]) : 0;
      if (!imageMode || !Number.isSafeInteger(allowedImageCount) || references.length > allowedImageCount) {
        blockers.push("图片参考数量超出当前 H3 工作流模式允许范围");
      }
      const config = {
        providerId: snapshot.config.providerId, modelId: snapshot.config.modelId, duration: snapshot.config.duration,
        resolution: snapshot.config.resolution, ratio: snapshot.config.ratio, mode: snapshot.config.mode,
        generateAudio: snapshot.config.generateAudio, other: snapshot.config.other,
      };
      const preview = {
        nodeId: requested.nodeId, videoSegmentId: segment.id, name: segment.name, prompt,
        providerId: String(snapshot.config.providerId), provider: String(model.providerLabel ?? "AutoDL ComfyUI"),
        modelId: String(snapshot.config.modelId), model: String(model.label ?? snapshot.config.modelId), workflowId,
        duration: Number(snapshot.config.duration) || 5,
        resolution: snapshot.config.resolution ? String(snapshot.config.resolution)
          : typeof other.megapixels === "number" ? `${other.megapixels} MP` : "未配置",
        megapixels: typeof other.megapixels === "number" ? other.megapixels : null,
        upscale: typeof other.upscale === "number" ? other.upscale : null,
        ratio: String(other.aspectRatio ?? snapshot.config.ratio ?? "16:9"),
        referenceCount: referenceOrder.length,
        availableReferenceCount: referenceOrder.filter(item => item.available).length,
        referenceOrder, blockers,
      };
      const fingerprint = createHash("sha256").update(JSON.stringify({ preview, config, status: snapshot.status.status, task, outputs, edges: edgeRecords })).digest("hex");
      return { ...preview, fingerprint };
    };
    const loadReviewedProject = async () => {
      const projectData = await loadDramaProject(directory, args.projectId);
      const review = await getDramaReviewStatus(projectData.files, projectData.project, args.episodeId);
      if (review.gates.some(item => item.status !== "已通过")) throw new Error("当前剧集 G1–G4 尚未全部通过质量审核，不能提交 H3 视频");
      return projectData;
    };
    if (args.action === "status") {
      const projectData = await loadDramaProject(directory, args.projectId);
      const episode = requireEpisode(projectData.project, args.episodeId);
      const items = [];
      for (const requested of args.items) {
        const segment = episode.videoSegments?.find(item => item.id === requested.videoSegmentId);
        if (!segment) throw new Error(`Drama 视频片段不存在：${requested.videoSegmentId}`);
        const snapshot = await readSnapshot(requested.nodeId);
        const binding = recordValue(recordValue(snapshot.node.data).dramaBinding);
        if (binding.role !== "videoSegment" || binding.projectId !== args.projectId || binding.episodeId !== args.episodeId || binding.videoSegmentId !== segment.id) {
          throw new Error(`原生视频节点与 Drama 片段绑定不匹配：${requested.nodeId}`);
        }
        items.push({ nodeId: requested.nodeId, videoSegmentId: requested.videoSegmentId, status: snapshot.status.status,
          task: snapshot.status.task ?? null, outputs: snapshot.status.outputs ?? {} });
      }
      return { items, retryAllowed: false };
    }
    if (args.action === "prepare") {
      const projectData = await loadDramaProject(directory, args.projectId);
      const review = await getDramaReviewStatus(projectData.files, projectData.project, args.episodeId);
      const items = [];
      for (const requested of args.items) {
        const item = await inspectOne(requested, projectData);
        const { fingerprint: _fingerprint, ...preview } = item;
        items.push(preview);
      }
      const pendingGates = review.gates.filter(item => item.status !== "已通过").map(item => ({ gate: item.gate, status: item.status }));
      const blockers = items.flatMap(item => item.blockers.map(blocker => `${item.name}: ${blocker}`));
      return { items, pendingGates, blockers, readyForBatch: pendingGates.length === 0 && blockers.length === 0, submitsTask: false };
    }
    const collect = async () => {
      const projectData = await loadReviewedProject();
      const items = [];
      for (const requested of args.items) items.push(await inspectOne(requested, projectData));
      if (items.some(item => item.blockers.length)) throw new Error("H3 视频批次存在未就绪图片参考，请先完成图像回写与绑定");
      return items;
    };
    const prepared = await collect();
    const confirmation = recordValue(await callControl(connection.id, "nativeH3VideoBatchConfirmation", {
      projectId: args.projectId, episodeId: args.episodeId, canvasId: target.canvasId,
      items: prepared.map(({ fingerprint: _fingerprint, ...item }) => item),
    }, signal, directory));
    if (confirmation.confirmed !== true || confirmation.count !== prepared.length) throw new Error("H3 视频批次未获创作者确认");
    const refreshed = await collect();
    if (prepared.some((item, index) => item.fingerprint !== refreshed[index]?.fingerprint)) {
      throw new Error("H3 批次确认期间，G1–G4、提示词、节点配置或任务状态发生变化；未提交视频");
    }
    const started = [];
    for (const [index, item] of refreshed.entries()) {
      try {
        const projectData = await loadReviewedProject();
        const latest = await inspectOne(item, projectData);
        if (latest.fingerprint !== item.fingerprint) throw new Error("节点或审核状态已变化");
        const result = await callNodeTool(item.nodeId, "node:generateVideo");
        started.push({ nodeId: item.nodeId, videoSegmentId: item.videoSegmentId, result });
      } catch (error) {
        return { confirmedBatchSize: refreshed.length, started, failedNodeId: item.nodeId, notStarted: refreshed.slice(index + 1).map(next => next.nodeId),
          status: "PARTIAL_OR_UNKNOWN", retryAllowed: false, message: error instanceof Error ? error.message : String(error),
          recovery: "先对全部节点调用 action=status 并恢复原任务，不要重新提交已有任务。" };
      }
    }
    return { confirmedBatchSize: refreshed.length, started, retryAllowed: false,
      nextAction: "用 action=status 查询这些原生节点；各节点会持久化并恢复原任务。" };
  }));
  const canvasBatchSchema = z.strictObject({ operations: z.array(z.discriminatedUnion("tool", [
    z.strictObject({ tool: z.literal("addNode"), args: canvasSchemas.addNode.safeExtend({ nodeId: z.string().min(1).max(256) }) }),
    z.strictObject({ tool: z.literal("renameNodes"), args: canvasSchemas.renameNodes }),
    z.strictObject({ tool: z.literal("moveNodes"), args: canvasSchemas.moveNodes }),
    z.strictObject({ tool: z.literal("connectNodes"), args: canvasSchemas.connectNodes }),
    z.strictObject({ tool: z.literal("editNode"), args: canvasSchemas.nodeTools.safeExtend({ name: z.enum(safeEditNodeNames) }) }),
  ])).min(1).max(25) });
  tools.push(wrapTool("applyCanvasBatch", "在当前画布顺序执行最多25项节点创建、改名、移动、连线或安全节点编辑；创建必须传稳定 nodeId。失败立即停止，返回已完成项、失败项及未执行项；已完成项不回滚。", z.toJSONSchema(canvasBatchSchema), async (input, target, signal) => {
    const { operations } = canvasBatchSchema.parse(input);
    const completed: { index: number; tool: string; result: unknown }[] = [];
    for (const [index, operation] of operations.entries()) {
      signal.throwIfAborted();
      try {
        const { connection, directory } = await resolveTarget(target);
        if (!connection) throw new Error("请先打开 Toonflow 桌面或网页");
        const result = await callControl(connection.id, operation.tool === "editNode" ? "nodeTools" : operation.tool, operation.args, signal, directory);
        completed.push({ index, tool: operation.tool, result });
      } catch (cause) {
        if (signal.aborted) throw cause;
        return { completed, failed: { index, tool: operation.tool, message: cause instanceof Error ? cause.message : String(cause) }, notRun: operations.slice(index + 1).map((item, offset) => ({ index: index + offset + 1, tool: item.tool })) };
      }
    }
    return { completed, failed: null, notRun: [] };
  }));
  tools.push(...getDramaTools());
  const fileSchema = z.strictObject({
    action: z.enum(["list", "mkdir", "rename", "remove", "readBinary", "writeBinary"]), path: z.string().max(4096).default(""),
    target: z.string().max(4096).optional(), recursive: z.boolean().default(false),
    base64: z.string().max(28_000_000).base64().optional(), exclusive: z.boolean().default(true),
  });
  tools.push(wrapTool("workspaceFiles", "列出、创建目录、重命名或删除工作区文件；readBinary/writeBinary通过base64传输不超过20MB的媒体，写入默认不覆盖。文本读写复用已启用的文件工具；打开中的画布或文档必须通过专门工具修改。", z.toJSONSchema(fileSchema, { io: "input" }), async (input, target, signal) => {
    const args = fileSchema.parse(input);
    const workspaceTool = (await listTools()).find(tool => tool.name === "workspace");
    if (!workspaceTool?.enabled || workspaceTool.loadError) throw new Error("工作区文件工具未启用或加载失败");
    if (!["list", "readBinary"].includes(args.action) && "readOnly" in workspaceTool.config && workspaceTool.config.readOnly === true) throw new Error("当前工作区文件工具为只读模式");
    const { directory } = await resolveTarget(target);
    const source = await resolveWorkspacePath(directory!, args.path);
    signal.throwIfAborted();
    if (args.action === "list") return (await readdir(source.path, { withFileTypes: true })).filter(item => item.isFile() || item.isDirectory()).map(item => ({ name: item.name, type: item.isDirectory() ? "directory" : "file" }));
    if (args.action === "readBinary") {
      const info = await stat(source.path);
      if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new Error("文件必须是不超过20MB的普通文件");
      return { path: args.path, base64: (await readFile(source.path, { signal })).toString("base64") };
    }
    protectWorkspaceRoot(directory!, source.path);
    await assertFileNotOpen(directory!, args.path);
    const destination = args.action === "rename" && args.target ? await resolveWorkspacePath(directory!, args.target) : undefined;
    if (args.action === "rename" && !destination) throw new Error("重命名需要提供 args.target");
    if (destination) {
      protectWorkspaceRoot(directory!, destination.path);
      destination.path = resolve(dirname(destination.path), basename(resolve(directory!, args.target!)));
    }
    const release = lockWorkspaceFiles([source.path, ...(destination ? [destination.path] : [])]);
    try {
      if (args.action === "writeBinary") {
        if (args.base64 === undefined) throw new Error("写入二进制文件需要 base64");
        const bytes = Buffer.from(args.base64, "base64");
        if (bytes.length > 20 * 1024 * 1024) throw new Error("文件不能超过20MB");
        await writeWorkspaceFile(source.path, bytes, args.exclusive);
      } else if (args.action === "mkdir") await mkdir(source.path);
      else if (destination) await renameWorkspaceFile(source.path, destination.path);
      else await removeWorkspaceFile(directory!, source.path, args.recursive);
    } finally { release(); }
    return { success: true };
  }));
  tools.push(wrapTool("listAppOperations", "按需查询插件、媒体供应商、素材库和 Agent 历史管理操作及其参数。先查询 schema，再调用 appOperation。", z.toJSONSchema(z.strictObject({ name: z.string().optional() })), async args => {
    return appOperations.filter(item => !args.name || item.name === args.name).map(({ name, description, parameters, path }) => {
      const schema = z.toJSONSchema(parameters);
      if (path.startsWith("/api/agent/")) {
        delete schema.properties?.directory;
        schema.required = schema.required?.filter(key => key !== "directory");
      }
      return { name, description, parameters: schema };
    });
  }));
  tools.push(wrapTool("appOperation", "执行 listAppOperations 公布的应用管理操作，parameters 必须符合对应 schema。文件与节点操作使用专门工具；安装来源、覆盖和卸载须符合用户请求。", z.toJSONSchema(z.strictObject({ name: z.string(), parameters: z.record(z.string(), z.json()) })), async (args, target, signal) => {
    const operation = appOperations.find(item => item.name === args.name);
    if (!operation) throw new Error("应用操作不存在，请查询 listAppOperations");
    const parameters = { ...args.parameters as Record<string, unknown> };
    if (operation.path.startsWith("/api/agent/")) parameters.directory = (await resolveTarget(target)).directory;
    const result = await runAppOperation(operation.name, parameters, signal, async details => (await getInstallTarget(target, signal)).confirm(details));
    let refresh = {};
    if (operation.refresh) {
      const name = operation.refresh.nameField ? parameters[operation.refresh.nameField] : (result as { name?: string } | null)?.name;
      refresh = await refreshResources({ type: operation.refresh.type, name,
        ...(operation.name === "deleteMediaProvider" ? { removedProviderId: (parameters.fileName as string).slice(0, -3) } : {}),
      }, signal);
    }
    return { result: redactSecrets(result), ...refresh };
  }));
  const runAgentSchema = z.strictObject({
    prompt: z.string().trim().min(1), providerId: z.string().min(1), modelId: z.string().min(1),
    sessionFile: z.string().regex(/^[\w-]+\.jsonl$/).optional(), thinkingLevel: z.enum(thinkingLevels).optional(),
  });
  tools.push(wrapTool("runAgent", "按用户请求调用 Toonflow 内置 Agent，等待本轮完成并返回对话文件与回复；会使用配置的模型。外部 Agent 可直接操作其他工具，仅需要委托内置 Agent 时调用。支持 MCP 取消，历史保存到工作区。", z.toJSONSchema(runAgentSchema), async (input, target, signal) => {
    const args = runAgentSchema.parse(input);
    const { directory, connection } = await resolveTarget(target);
    const canvas: CanvasContext | undefined = connection ? {
      id: connection.state.canvasId ?? "mcp", tools: connection.state.tools,
      call: (request, callSignal) => callControl(connection.id, request.name, request.args, callSignal ?? signal, directory),
    } : undefined;
    const blocks = new Map<string, string>();
    let sessionFile = args.sessionFile;
    await runAgent({ ...args, cwd: directory!, canvas, signal }, event => {
      if (event.type === "session") sessionFile = event.file;
      if (event.type === "text") blocks.set(event.blockId, event.content ?? (blocks.get(event.blockId) ?? "") + (event.delta ?? ""));
    });
    return { sessionFile, text: [...blocks.values()].join("\n") };
  }));
  return tools.map(tool => ({
    ...tool,
    execute(input, signal) {
      const requestSignal = AbortSignal.any([signal, authorizationSignal]);
      requestSignal.throwIfAborted();
      return tool.execute(input, requestSignal);
    },
  }));
}
