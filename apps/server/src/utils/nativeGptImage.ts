import { createHash } from "node:crypto";
import { isAbsolute, normalize } from "node:path";
import type { Request } from "express";
import { realpath, stat } from "@toonflow/file";
import type { NativeGptImagePlanPayload, NativeGptImagePlanRecord } from "@toonflow/multi-tenant-auth";
import * as multiTenant from "@/utils/multiTenant";
import { isEnabled } from "@/utils/multiTenant/mode";
import { isLocalWorkspaceRequest } from "@/utils/workspace";

const planLifetime = 15 * 60 * 1000;
const approvalLifetime = 5 * 60 * 1000;
const localPersonalOwnerId = "local-personal";

function nativeGptImageSuccessfulLimit() {
  const defaultLimit = isNativeGptImagePersonalMode() ? "100" : "1";
  const limit = Number(process.env.TOONFLOW_NATIVE_GPT_IMAGE_MAX_SUCCESSFUL ?? defaultLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail("原生图片成功总量策略配置无效", 503);
  return limit;
}

function fail(message: string, status = 409): never {
  throw Object.assign(new Error(message), { status });
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function isNativeGptImageTestMode() {
  return process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE === "test";
}

export function isNativeGptImagePersonalMode() {
  return process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE === "personal" && !isEnabled();
}

export function isNativeGptImageProjectRegistered(project: { environmentId: string; directoryHash: string } | undefined, environmentId: string, directoryHash: string) {
  return !!project && project.environmentId === environmentId && project.directoryHash === directoryHash;
}

export function assertNativeGptImageEnabled() {
  if (!isNativeGptImageTestMode() && !isNativeGptImagePersonalMode()) fail("原生图片执行未在当前部署中启用", 403);
}

export function assertNativeGptImageTestMode() {
  if (!isNativeGptImageTestMode()) fail("受限原生图片执行仅在独立 test 环境启用", 403);
}

export function nativeGptImageBindingHash(value: Omit<NativeGptImagePlanPayload, "bindingHash">) {
  return hash(JSON.stringify({
    planId: value.planId,
    environmentId: value.environmentId,
    projectId: value.projectId,
    directoryHash: value.directoryHash,
    canvasId: value.canvasId,
    nodeId: value.nodeId,
    nodeKind: value.nodeKind,
    shotId: value.shotId,
    videoSegmentIds: value.videoSegmentIds,
    executionMode: value.executionMode,
    sourceProviderId: value.sourceProviderId,
    sourceModelId: value.sourceModelId,
    promptHash: value.promptHash,
    providerId: value.providerId,
    modelId: value.modelId,
    count: value.count,
    size: value.size,
    ratio: value.ratio,
    quality: value.quality,
    referenceVersions: value.referenceVersions,
    referenceInputs: value.referenceInputs,
    reviewRecordIds: value.reviewRecordIds,
    episodeId: value.episodeId,
    assetId: value.assetId,
    imageVersionId: value.imageVersionId,
    assetName: value.assetName,
    role: value.role,
  }));
}

async function directoryIdentity(directory: string) {
  if (!isAbsolute(directory)) fail("测试项目目录必须是绝对路径", 400);
  const canonical = await realpath(directory);
  if (!(await stat(canonical)).isDirectory()) fail("测试项目目录无效", 400);
  const identity = process.platform === "win32" ? normalize(canonical).toLocaleLowerCase("en-US") : normalize(canonical);
  return { canonical, directoryHash: hash(identity) };
}

export async function registerNativeGptImageProject(req: Request, projectId: string, directory: string) {
  assertNativeGptImageTestMode();
  const creator = await multiTenant.authorizeCreator(req);
  const { directoryHash } = await directoryIdentity(directory);
  const environmentId = await multiTenant.initializeNativeGptImage();
  const registered = await multiTenant.registerNativeGptImageProject({
    projectId, environmentId, directoryHash, ownerUserId: creator.id, createdAt: Date.now(),
  });
  if (!registered) fail("项目已登记到其他环境、目录或创作者，不能覆盖原登记", 409);
  return { projectId, environmentId, registered: true };
}

export async function registerNativeGptImageProjectLocally(projectId: string, directory: string) {
  if (!isNativeGptImagePersonalMode()) fail("本地个人项目登记未在当前部署中启用", 403);
  const { directoryHash } = await directoryIdentity(directory);
  const environmentId = await multiTenant.initializeNativeGptImage();
  if (!await multiTenant.registerNativeGptImageProject({
    projectId, environmentId, directoryHash, ownerUserId: localPersonalOwnerId, createdAt: Date.now(),
  })) fail("项目已经绑定到其他本地目录，未覆盖既有登记", 409);
  return { projectId, environmentId, registered: true };
}

export async function getNativeGptImageProjectRegistration(projectId: string, directory: string) {
  assertNativeGptImageEnabled();
  const { directoryHash } = await directoryIdentity(directory);
  const environmentId = await multiTenant.initializeNativeGptImage();
  const project = await multiTenant.getNativeGptImageProject(projectId);
  if (!project) return null;
  if (!isNativeGptImageProjectRegistered(project, environmentId, directoryHash)) fail("此短剧项目已登记到不同的隔离环境或工作区", 403);
  return project;
}

export async function assertNativeGptImageProject(projectId: string, directory: string) {
  assertNativeGptImageEnabled();
  const project = await getNativeGptImageProjectRegistration(projectId, directory);
  if (!project) fail("项目未登记在当前隔离测试环境", 403);
  if (isNativeGptImagePersonalMode() && project.ownerUserId !== localPersonalOwnerId) fail("项目不属于当前本地个人图片环境", 403);
  return { environmentId: project.environmentId, canonical: (await directoryIdentity(directory)).canonical, project };
}

function samePlanParameters(current: NativeGptImagePlanPayload, next: Omit<NativeGptImagePlanPayload, "environmentId" | "directoryHash" | "bindingHash" | "createdAt" | "expiresAt">) {
  return current.projectId === next.projectId && current.directory === next.directory && current.canvasId === next.canvasId && current.nodeId === next.nodeId
    && current.nodeKind === next.nodeKind && current.shotId === next.shotId
    && JSON.stringify(current.videoSegmentIds ?? []) === JSON.stringify(next.videoSegmentIds ?? [])
    && current.executionMode === next.executionMode && current.sourceProviderId === next.sourceProviderId && current.sourceModelId === next.sourceModelId
    && JSON.stringify(current.referenceInputs ?? []) === JSON.stringify(next.referenceInputs ?? [])
    && JSON.stringify(current.reviewRecordIds ?? []) === JSON.stringify(next.reviewRecordIds ?? [])
    && current.episodeId === next.episodeId && current.assetId === next.assetId && current.assetName === next.assetName
    && current.role === next.role && current.promptHash === next.promptHash && current.providerId === next.providerId
    && current.modelId === next.modelId && current.count === next.count && current.size === next.size && current.ratio === next.ratio
    && current.quality === next.quality && current.referenceVersions.length === next.referenceVersions.length
    && current.referenceVersions.every((value, index) => value === next.referenceVersions[index]);
}

export async function getNativeGptImagePlanForNode(projectId: string, nodeId: string, directory: string,
  parameters: Omit<NativeGptImagePlanPayload, "environmentId" | "directoryHash" | "bindingHash" | "createdAt" | "expiresAt">) {
  const identity = await assertNativeGptImageProject(projectId, directory);
  const record = await multiTenant.getNativeGptImagePlanForNode(projectId, nodeId);
  if (record && record.payload.environmentId !== identity.environmentId) fail("计划属于其他测试环境", 403);
  if (record && (record.payload.directoryHash !== identity.project.directoryHash || !samePlanParameters(record.payload, parameters))) {
    fail("此项目节点已有绑定旧参数的计划或任务，禁止新建或重放", 409);
  }
  return record;
}

export async function createNativeGptImagePlan(payload: Omit<NativeGptImagePlanPayload, "environmentId" | "directoryHash" | "bindingHash" | "createdAt" | "expiresAt">) {
  const identity = await assertNativeGptImageProject(payload.projectId, payload.directory);
  const existing = await multiTenant.getNativeGptImagePlanForNode(payload.projectId, payload.nodeId);
  if (existing) {
    if (existing.payload.directoryHash !== identity.project.directoryHash || !samePlanParameters(existing.payload, payload)) fail("此项目节点已有绑定旧参数的计划或任务，禁止新建或重放", 409);
    return { record: existing, deduplicated: true };
  }
  const now = Date.now();
  const plan: NativeGptImagePlanPayload = {
    ...payload,
    environmentId: identity.environmentId,
    directory: identity.canonical,
    directoryHash: identity.project.directoryHash,
    createdAt: now,
    expiresAt: isNativeGptImagePersonalMode() ? Number.MAX_SAFE_INTEGER : now + planLifetime,
    bindingHash: "",
  };
  plan.bindingHash = nativeGptImageBindingHash(plan);
  if (!await multiTenant.createNativeGptImagePlan(plan)) {
    const concurrent = await multiTenant.getNativeGptImagePlanForNode(plan.projectId, plan.nodeId);
    if (concurrent && concurrent.payload.directoryHash === identity.project.directoryHash && samePlanParameters(concurrent.payload, payload)) return { record: concurrent, deduplicated: true };
    fail("此项目节点已有计划或任务，禁止重复准备", 409);
  }
  return { record: { payload: plan, status: "PREPARED" as const, updatedAt: now }, deduplicated: false };
}

export async function getNativeGptImagePlan(planId: string) {
  assertNativeGptImageEnabled();
  const environmentId = await multiTenant.initializeNativeGptImage();
  const record = await multiTenant.getNativeGptImagePlan(planId);
  if (!record || record.payload.environmentId !== environmentId) fail("生图计划不存在于当前隔离测试环境", 404);
  return record;
}

export async function getNativeGptImageNodeStatus(req: Request, projectId: string, nodeId: string, directory: string) {
  assertNativeGptImageEnabled();
  const personalMode = isNativeGptImagePersonalMode();
  const creator = personalMode
    ? isLocalWorkspaceRequest(req) ? { id: localPersonalOwnerId, role: "admin" as const } : fail("本地个人图片状态仅允许 Toonflow 本机页面读取", 403)
    : await multiTenant.authorizeCreator(req);
  const registration = await getNativeGptImageProjectRegistration(projectId, directory);
  if (!registration) return { status: "UNREGISTERED", planId: null, approvalStatus: "未准备", personalMode };
  if (registration.ownerUserId !== creator.id && creator.role !== "admin") fail("当前创作者无权查看此隔离项目的计划", 403);
  const record = await multiTenant.getNativeGptImagePlanForNode(projectId, nodeId);
  if (!record) return { status: "NOT_PREPARED", planId: null, approvalStatus: "未准备" };
  if (record.payload.environmentId !== registration.environmentId || record.payload.directoryHash !== registration.directoryHash) {
    fail("计划属于其他测试环境或工作区", 403);
  }
  return { status: record.status, planId: record.payload.planId, personalMode,
    approvalStatus: record.status === "APPROVED" ? "已批准，待消费"
      : record.status === "PREPARED" ? personalMode ? "个人本地模式可直接执行" : "待创作者批准"
        : ["EXECUTING", "SUBMITTED", "SUCCEEDED", "FAILED", "UNKNOWN"].includes(record.status) ? "批准已消费" : "不可执行" };
}

export async function getNativeGptImageApprovalPreview(req: Request, planId: string) {
  const creator = await multiTenant.authorizeCreator(req);
  const record = await getNativeGptImagePlan(planId);
  const project = await multiTenant.getNativeGptImageProject(record.payload.projectId);
  if (!project || project.ownerUserId !== creator.id && creator.role !== "admin") fail("当前创作者无权审批此隔离项目的生图计划", 403);
  if (record.status !== "PREPARED") fail("计划已审批、过期或进入执行状态", 409);
  if (record.payload.expiresAt <= Date.now()) fail("生图计划已过期", 409);
  const { payload } = record;
  return {
    planId: payload.planId, environmentId: payload.environmentId, projectId: payload.projectId,
    canvasId: payload.canvasId, nodeId: payload.nodeId, episodeId: payload.episodeId,
    assetId: payload.assetId, assetName: payload.assetName, role: payload.role, prompt: payload.prompt,
    promptHash: payload.promptHash, providerId: payload.providerId, provider: payload.providerLabel,
    modelId: payload.modelId, model: payload.modelLabel, count: payload.count,
    size: payload.size, ratio: payload.ratio, quality: payload.quality,
    referenceVersions: payload.referenceVersions, expiresAt: payload.expiresAt,
    shotId: payload.shotId, videoSegmentIds: payload.videoSegmentIds ?? [], referenceInputs: payload.referenceInputs ?? [],
    reviewRecordIds: payload.reviewRecordIds ?? [],
  };
}

export async function approveNativeGptImagePlan(req: Request, planId: string) {
  assertNativeGptImageTestMode();
  const creator = await multiTenant.authorizeCreator(req);
  const record = await getNativeGptImagePlan(planId);
  const project = await multiTenant.getNativeGptImageProject(record.payload.projectId);
  if (!project || project.ownerUserId !== creator.id && creator.role !== "admin") fail("当前创作者无权批准此隔离项目的生图计划", 403);
  const now = Date.now();
  if (record.payload.expiresAt <= now || record.status !== "PREPARED") fail("计划已过期或已审批，拒绝重复审批");
  const expiresAt = Math.min(record.payload.expiresAt, now + approvalLifetime);
  if (!await multiTenant.approveNativeGptImagePlan(planId, record.payload.bindingHash, creator.id, now, expiresAt)) {
    fail("批准记录未能绑定当前计划参数，计划可能已变化或已被审批");
  }
  return { planId, status: "APPROVED", expiresAt };
}

export async function claimNativeGptImagePlan(planId: string) {
  const record = await getNativeGptImagePlan(planId);
  const automatic = isNativeGptImagePersonalMode();
  if ((!automatic && record.status !== "APPROVED")
    || (automatic && !["PREPARED", "APPROVED"].includes(record.status)) || record.payload.expiresAt <= Date.now()) {
    fail("计划未就绪、已过期或已被执行", 409);
  }
  if (!await multiTenant.claimNativeGptImagePlan(planId, record.payload.bindingHash, Date.now(), nativeGptImageSuccessfulLimit(), automatic)) {
    fail("计划已被其他执行消费，或本机原生图片执行槽仍在运行", 409);
  }
  return record;
}

export async function transitionNativeGptImagePlan(planId: string, status: NativeGptImagePlanRecord["status"], details?: { upstreamTaskId?: string; outputPath?: string }) {
  if (!await multiTenant.transitionNativeGptImagePlan(planId, status, Date.now(), details)) fail("计划状态转换冲突，请查询原任务状态", 409);
  return getNativeGptImagePlan(planId);
}

export async function retryFailedNativeGptImagePlan(planId: string, upstreamTaskId: string) {
  if (!isNativeGptImagePersonalMode()) fail("仅个人本地模式允许恢复未提交的图片任务", 403);
  const record = await getNativeGptImagePlan(planId);
  if (record.status !== "FAILED" || record.outputPath || record.upstreamTaskId !== upstreamTaskId) {
    fail("图片计划已变化或存在输出，不能安全恢复", 409);
  }
  if (!await multiTenant.retryFailedNativeGptImagePlan(planId, record.payload.bindingHash, upstreamTaskId, Date.now())) {
    fail("图片计划或全局执行槽已变化，不能安全恢复", 409);
  }
  return getNativeGptImagePlan(planId);
}

export async function getNativeGptImageQuota() {
  assertNativeGptImageEnabled();
  return multiTenant.getNativeGptImageQuota();
}
