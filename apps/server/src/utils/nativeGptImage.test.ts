import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rm, writeAtomic } from "@toonflow/file";
import { createDramaAsset, createDramaAssetImageVersion, createDramaProject, createEpisode, createScene, createSeason, createShot, createVideoSegment, updateVideoSegment, type DramaWorkspaceFiles } from "@toonflow/drama-workspace";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase, NativeGptImagePlanPayload } from "@toonflow/multi-tenant-db";
import conf from "@/utils/conf";
import { isNativeGptImagePersonalMode, isNativeGptImageProjectRegistered, nativeGptImageBindingHash } from "@/utils/nativeGptImage";
import { linkDramaImageResult, readDramaImageTarget } from "@/utils/nativeGptImageDrama";
import { assertSubscriptionImageExecutionSupported } from "@/utils/gptImageSubscription";

let dataDirectory = "";
let database: AdminDatabase;
let environmentId = "";

function createPlan(overrides: Partial<NativeGptImagePlanPayload> = {}): NativeGptImagePlanPayload {
  const value: NativeGptImagePlanPayload = {
    planId: randomUUID(), environmentId, projectId: "c8842e89-f5af-4e20-a2d8-dbf3436027a4", directory: "C:/synthetic/phase3Test",
    directoryHash: "a".repeat(64), canvasId: "dramaCanvasc8842e89f5af4e20a2d8dbf3436027a4d4c2cc2741234.json",
    nodeId: "syntheticImageNode", episodeId: "d4c2cc27-4123-4422-8222-3f8ad2e8f200", assetId: randomUUID(), imageVersionId: randomUUID(),
    assetName: "Synthetic Robot", role: "测试图片", prompt: "A small cartoon robot on a white background.",
    promptHash: "b".repeat(64), providerId: "gptImageSubscription", providerLabel: "GPT Subscription",
    modelId: "test-model", modelLabel: "Synthetic model", count: 1, size: "1024x1024", ratio: "1:1", quality: "standard",
    referenceVersions: [], bindingHash: "c".repeat(64), createdAt: Date.now(), expiresAt: Date.now() + 60_000,
  };
  return { ...value, ...overrides };
}

async function savePlan(value: NativeGptImagePlanPayload) {
  expect(await database.createNativeGptImagePlan(value)).toBe(true);
}

async function approvePlan(value: NativeGptImagePlanPayload, now = Date.now(), expiresAt = now + 10_000) {
  return database.approveNativeGptImagePlan(value.planId, value.bindingHash, "creator-test", now, expiresAt);
}

async function syntheticWorkspaceFiles(workspace: string): Promise<DramaWorkspaceFiles> {
  await mkdir(join(workspace, ".toonflow", "drama", "projects"), { recursive: true });
  const write: DramaWorkspaceFiles["write"] = async (path, content, exclusive = false) => {
    const target = resolve(workspace, path);
    await mkdir(dirname(target), { recursive: true });
    await writeAtomic(target, typeof content === "string" ? content : content instanceof Blob ? Buffer.from(await content.arrayBuffer()) : Buffer.from(content), { exclusive });
  };
  return {
    async list(path = "") {
      const entries = await readdir(resolve(workspace, path), { withFileTypes: true });
      return { entries: entries.map(item => ({ name: item.name, path: path ? `${path}/${item.name}` : item.name,
        type: item.isDirectory() ? "directory" as const : "file" as const })) };
    },
    async readText(path) { return readFile(resolve(workspace, path), "utf8"); },
    async readTextSnapshot(path) {
      const content = await readFile(resolve(workspace, path), "utf8");
      return { text: content, encoding: "utf-8" as const, revision: createHash("sha256").update(content).digest("hex") };
    },
    async readJson<T>(path: string) { return JSON.parse(await readFile(resolve(workspace, path), "utf8")) as T; },
    write,
    async writeTextSnapshot(path, content, snapshot) {
      const current = await readFile(resolve(workspace, path), "utf8");
      if (createHash("sha256").update(current).digest("hex") !== snapshot.revision) throw new Error("synthetic workspace revision changed");
      await write(path, content);
      return createHash("sha256").update(content).digest("hex");
    },
    async writeJson(path, content, exclusive = false) { await write(path, `${JSON.stringify(content, null, 2)}\n`, exclusive); },
    async mkdir(path) { await mkdir(resolve(workspace, path), { recursive: true }); },
    async remove(path, recursive = false) { await rm(resolve(workspace, path), { recursive, force: false }); },
  };
}

beforeEach(async () => {
  dataDirectory = await mkdtemp(join(tmpdir(), "toonflow-native-gpt-image-"));
  database = (await openDatabase(dataDirectory, true))!;
  environmentId = await database.initializeNativeGptImage(randomUUID());
  await database.registerNativeGptImageProject({
    projectId: "c8842e89-f5af-4e20-a2d8-dbf3436027a4", environmentId,
    directoryHash: "a".repeat(64), ownerUserId: "creator-test", createdAt: Date.now(),
  });
});

afterEach(async () => {
  await database?.close();
  if (dataDirectory) {
    for (let attempt = 0; attempt < 12; attempt++) {
      try { await rm(dataDirectory, { recursive: true, force: true }); break; }
      catch (error) {
        if ((error as { code?: string }).code !== "EBUSY" || attempt === 11) throw error;
        await Bun.sleep(100 * (attempt + 1));
      }
    }
  }
});

describe("GPT会员生图：个人本地模式与多租户安全边界", () => {
  test("多租户模式下未批准的计划不能执行", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
  });

  test("个人本地模式可免审批连续生成，同时保留单任务执行槽", async () => {
    const first = createPlan();
    const second = createPlan({ nodeId: "anotherSyntheticImageNode", assetId: randomUUID(), imageVersionId: randomUUID() });
    await savePlan(first);
    await savePlan(second);
    expect(await database.claimNativeGptImagePlan(first.planId, first.bindingHash, Date.now(), 100, true)).toBe(true);
    expect(await database.claimNativeGptImagePlan(second.planId, second.bindingHash, Date.now(), 100, true)).toBe(false);
    expect(await database.transitionNativeGptImagePlan(first.planId, "SUCCEEDED", Date.now())).toBe(true);
    expect(await database.claimNativeGptImagePlan(second.planId, second.bindingHash, Date.now(), 100, true)).toBe(true);
    expect(await database.transitionNativeGptImagePlan(second.planId, "SUCCEEDED", Date.now())).toBe(true);
    expect((await database.getNativeGptImageQuota()).successfulCount).toBe(2);
  });

  test("过期批准不能执行", async () => {
    const now = Date.now();
    const value = createPlan({ createdAt: now, expiresAt: now + 60_000 });
    await savePlan(value);
    expect(await approvePlan(value, now, now + 10)).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, now + 11, 1)).toBe(false);
  });

  test("提示词变化会改变绑定摘要并使旧批准失效", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    const changedHash = nativeGptImageBindingHash({ ...value, promptHash: "d".repeat(64) });
    expect(changedHash).not.toBe(value.bindingHash);
    expect(await database.claimNativeGptImagePlan(value.planId, changedHash, Date.now(), 1)).toBe(false);
  });

  test("模型变化会改变绑定摘要并使旧批准失效", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    const changedHash = nativeGptImageBindingHash({ ...value, modelId: "different-model" });
    expect(changedHash).not.toBe(value.bindingHash);
    expect(await database.claimNativeGptImagePlan(value.planId, changedHash, Date.now(), 1)).toBe(false);
  });

  test("参考图片版本变化会改变绑定摘要", () => {
    const value = createPlan();
    const changedHash = nativeGptImageBindingHash({ ...value, referenceVersions: ["reference-image-version"] });
    expect(changedHash).not.toBe(value.bindingHash);
  });

  test("同一批准只能消费一次", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
  });

  test("计划取消后会撤销尚未消费的批准", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    expect(await database.transitionNativeGptImagePlan(value.planId, "CANCELLED", Date.now())).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
  });

  test("新建多个计划不能绕过测试环境总量和并发上限", async () => {
    const first = createPlan();
    const second = createPlan({ nodeId: "anotherSyntheticImageNode", assetId: randomUUID(), imageVersionId: randomUUID() });
    await savePlan(first);
    await savePlan(second);
    expect(await approvePlan(first)).toBe(true);
    expect(await approvePlan(second)).toBe(true);
    expect(await database.claimNativeGptImagePlan(first.planId, first.bindingHash, Date.now(), 1)).toBe(true);
    expect(await database.claimNativeGptImagePlan(second.planId, second.bindingHash, Date.now(), 1)).toBe(false);
    expect(await database.transitionNativeGptImagePlan(first.planId, "SUCCEEDED", Date.now())).toBe(true);
    expect((await database.getNativeGptImageQuota()).successfulCount).toBe(1);
    expect(await database.claimNativeGptImagePlan(second.planId, second.bindingHash, Date.now(), 1)).toBe(false);
  });

  test("并发执行最多有一个请求消费批准和全局槽位", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    const secondDatabase = (await openDatabase(dataDirectory))!;
    await secondDatabase.initializeNativeGptImage(randomUUID());
    try {
      const results = await Promise.allSettled([
        database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1),
        secondDatabase.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1),
      ]);
      const consumed = results.filter(result => result.status === "fulfilled" && result.value).length;
      expect(consumed).toBe(1);
      expect((await database.getNativeGptImageQuota()).activePlanId).toBe(value.planId);
    } finally {
      await secondDatabase.close();
    }
  });

  test("服务重启后可以恢复同一计划和环境 ID", async () => {
    const value = createPlan();
    await savePlan(value);
    await database.close();
    database = (await openDatabase(dataDirectory))!;
    expect(await database.initializeNativeGptImage(randomUUID())).toBe(environmentId);
    expect((await database.getNativeGptImagePlan(value.planId))?.payload.planId).toBe(value.planId);
  });

  test("个人模式下 UNKNOWN 计划也不能再次执行", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 100, true)).toBe(true);
    expect(await database.transitionNativeGptImagePlan(value.planId, "UNKNOWN", Date.now())).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 100, true)).toBe(false);
  });

  test("只允许按原失败任务 ID 恢复未产生输出的失败计划，且不会绕过多租户审批", async () => {
    const value = createPlan({ nodeKind: "dramaNode" });
    await savePlan(value);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 100, true)).toBe(true);
    expect(await database.transitionNativeGptImagePlan(value.planId, "FAILED", Date.now(), { upstreamTaskId: "prior-task" })).toBe(true);
    expect(await database.retryFailedNativeGptImagePlan(value.planId, value.bindingHash, "different-task", Date.now())).toBe(false);
    expect(await database.retryFailedNativeGptImagePlan(value.planId, value.bindingHash, "prior-task", Date.now())).toBe(true);
    expect((await database.getNativeGptImagePlan(value.planId))?.status).toBe("PREPARED");
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 100, true)).toBe(true);
  });

  test("其他环境或目录中的项目不满足测试项目登记", () => {
    const registration = { environmentId, directoryHash: "a".repeat(64) };
    expect(isNativeGptImageProjectRegistered(registration, environmentId, "a".repeat(64))).toBe(true);
    expect(isNativeGptImageProjectRegistered(registration, "other-environment", "a".repeat(64))).toBe(false);
    expect(isNativeGptImageProjectRegistered(registration, environmentId, "b".repeat(64))).toBe(false);
    expect(isNativeGptImageProjectRegistered(undefined, environmentId, "a".repeat(64))).toBe(false);
  });

  test("测试 Compose 明确使用独立项目、卷、容器和回环端口", async () => {
    const composePath = resolve(import.meta.dir, "../../../../composePhase3Test.yaml");
    const compose = await readFile(composePath, "utf8");
    expect(compose).toContain("name: toonflow-phase3-test");
    expect(compose).toContain("container_name: toonflow-phase3-test");
    expect(compose).toContain("name: toonflow_phase3_test_data");
    expect(compose).toContain("name: toonflow_phase3_test_network");
    expect(compose).toContain("127.0.0.1:3001:3000");
    expect(compose).toContain("127.0.0.1:1456:1456");
    expect(compose).not.toContain("toonflow_toonflowData");
  });

  test("稳定图片版本 ID 重放不会重复创建版本", async () => {
    const workspace = join(dataDirectory, "syntheticWorkspace");
    const files = await syntheticWorkspaceFiles(workspace);
    const project = await createDramaProject(files, {
      id: "c8842e89-f5af-4e20-a2d8-dbf3436027a4", name: "Synthetic phase3 test", genre: "test", style: "cartoon", targetEpisodes: 1, targetDuration: 30,
    });
    const projectPath = `.toonflow/drama/projects/${project.id}/project.json`;
    const asset = await createDramaAsset(files, project, {
      id: "d4c2cc27-4123-4422-8222-3f8ad2e8f200", kind: "image", name: "Synthetic Robot",
      description: "Synthetic test asset", role: "test", sourceNodeId: "syntheticImageNode",
    }, projectPath);
    const input = { id: "0a79b6a4-2337-497f-979c-34429fd3f409", filePath: "assets/syntheticRobot.png", sourceNodeId: "syntheticImageNode", role: "test" };
    expect((await createDramaAssetImageVersion(files, project, asset.id, input, projectPath)).deduplicated).toBe(false);
    expect((await createDramaAssetImageVersion(files, project, asset.id, input, projectPath)).deduplicated).toBe(true);
    expect(project.assets.find(item => item.id === asset.id)?.imageVersions).toHaveLength(1);
    expect(project.assets.filter(item => item.id === asset.id)).toHaveLength(1);
  });

  test("Drama 生图节点读取镜头提示词、当前参考图版本和视频片段，并拒绝错误绑定", async () => {
    const files = await syntheticWorkspaceFiles(join(dataDirectory, "dramaTarget"));
    const project = await createDramaProject(files, { id: randomUUID(), name: "Mock Drama", genre: "test", style: "cartoon", targetEpisodes: 1, targetDuration: 30 });
    const manifestPath = `.toonflow/drama/projects/${project.id}/project.json`;
    const season = createSeason(project, "第一季");
    const episode = await createEpisode(files, project, season.id, { title: "第一集" }, manifestPath);
    const scene = await createScene(files, project, episode.id, { heading: "室内", location: "客厅" }, manifestPath);
    const reference = await createDramaAsset(files, project, { id: randomUUID(), kind: "image", name: "角色参考", sourceNodeId: "mockReference" }, manifestPath);
    const referenceVersionId = randomUUID();
    await createDramaAssetImageVersion(files, project, reference.id, { id: referenceVersionId, filePath: "assets/reference.png", sourceNodeId: "mockReference", role: "人物参考" }, manifestPath);
    const shot = await createShot(files, project, episode.id, { sceneId: scene.id, imagePrompt: "暖色调人物近景", referenceAssetIds: [reference.id] }, manifestPath);
    const segment = await createVideoSegment(files, project, episode.id, { name: "片段一" }, manifestPath);
    await updateVideoSegment(files, project, episode.id, segment.id, { shotIds: [shot.id] }, manifestPath);
    const nodeId = `dramaNode:${encodeURIComponent(`gptImage:${project.id}:${episode.id}:${shot.id}`)}`;
    const node = { type: "dramaNode", data: { dramaBinding: { role: "gptImage", projectId: project.id, episodeId: episode.id, shotId: shot.id } } };
    const target = readDramaImageTarget(project, episode.id, nodeId, node);
    expect(target.prompt).toBe("暖色调人物近景");
    expect(target.references).toEqual([{ assetId: reference.id, versionId: referenceVersionId, filePath: "assets/reference.png", mimeType: "image/png", role: "人物参考" }]);
    expect(target.videoSegmentIds).toEqual([segment.id]);
    expect(() => readDramaImageTarget(project, episode.id, "wrong-node", node)).toThrow();
  });

  test("Mock 图片回写复用稳定版本 ID，刷新回读镜头和 VideoSegment 关联", async () => {
    const workspace = join(dataDirectory, "dramaWriteback");
    const files = await syntheticWorkspaceFiles(workspace);
    const project = await createDramaProject(files, { id: randomUUID(), name: "Mock Writeback", genre: "test", style: "cartoon", targetEpisodes: 1, targetDuration: 30 });
    const manifestPath = `.toonflow/drama/projects/${project.id}/project.json`;
    const season = createSeason(project, "第一季");
    const episode = await createEpisode(files, project, season.id, { title: "第一集" }, manifestPath);
    const scene = await createScene(files, project, episode.id, { heading: "室内", location: "客厅" }, manifestPath);
    const shot = await createShot(files, project, episode.id, { sceneId: scene.id, imagePrompt: "暖色调人物近景" }, manifestPath);
    const segment = await createVideoSegment(files, project, episode.id, { name: "片段一" }, manifestPath);
    await updateVideoSegment(files, project, episode.id, segment.id, { shotIds: [shot.id] }, manifestPath);
    const assetId = randomUUID();
    const versionId = randomUUID();
    const nodeId = `dramaNode:${encodeURIComponent(`gptImage:${project.id}:${episode.id}:${shot.id}`)}`;
    await createDramaAsset(files, project, { id: assetId, kind: "image", name: "Mock 生成图", shotId: shot.id, episodeId: episode.id, sourceNodeId: nodeId }, manifestPath);
    const mockPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WH2u0wAAAAASUVORK5CYII=", "base64");
    await files.write("assets/mockGenerated.png", Uint8Array.from(mockPng).buffer, true);
    const input = { episodeId: episode.id, shotId: shot.id, nodeId, assetId, imageVersionId: versionId,
      role: "首帧", outputPath: "assets/mockGenerated.png", videoSegmentIds: [segment.id] };
    expect((await linkDramaImageResult(files, project, manifestPath, input)).deduplicated).toBe(false);
    expect((await linkDramaImageResult(files, project, manifestPath, input)).deduplicated).toBe(true);
    const saved = await files.readJson<typeof project>(manifestPath);
    const savedShot = saved.episodes.find(item => item.id === episode.id)?.shots.find(item => item.id === shot.id);
    const savedSegment = saved.episodes.find(item => item.id === episode.id)?.videoSegments?.find(item => item.id === segment.id);
    const savedAsset = saved.assets.find(item => item.id === assetId);
    expect(savedShot?.referenceAssetIds).toEqual([assetId]);
    expect(savedShot?.firstFrameAssetId).toBe(assetId);
    expect(savedSegment?.referenceInputs).toEqual([{ assetId, role: "首帧", order: 1 }]);
    expect(savedAsset?.imageVersions).toHaveLength(1);
    expect(savedAsset?.imageVersions?.[0]?.id).toBe(versionId);
    expect(await readFile(resolve(workspace, input.outputPath))).toEqual(mockPng);
  });

  test("Drama 计划持久化镜头、参考版本和审核记录，重启后仍为原 Plan ID", async () => {
    const value = createPlan({ nodeKind: "dramaNode", shotId: randomUUID(), videoSegmentIds: [randomUUID()],
      referenceVersions: [randomUUID()], referenceInputs: [{ assetId: randomUUID(), versionId: randomUUID(),
        filePath: "assets/reference.png", mimeType: "image/png", role: "人物参考", fileHash: "a".repeat(64) }], reviewRecordIds: [randomUUID()] });
    value.referenceInputs![0]!.versionId = value.referenceVersions[0]!;
    value.bindingHash = nativeGptImageBindingHash(value);
    await savePlan(value);
    await database.close();
    database = (await openDatabase(dataDirectory))!;
    const persisted = await database.getNativeGptImagePlan(value.planId);
    expect(persisted?.payload.planId).toBe(value.planId);
    expect(persisted?.payload.shotId).toBe(value.shotId);
    expect(persisted?.payload.referenceInputs).toEqual(value.referenceInputs);
    expect(persisted?.payload.reviewRecordIds).toEqual(value.reviewRecordIds);
  });

  test("个人本地模式允许通过既有 GPT 会员 Provider 执行图片生成", () => {
    const settings = conf.get("settings", {});
    const imageMode = process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE;
    conf.set("settings", { ...settings, multiTenantEnabled: false });
    process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE = "personal";
    try {
      expect(isNativeGptImagePersonalMode()).toBe(true);
      expect(() => assertSubscriptionImageExecutionSupported()).not.toThrow();
    } finally {
      conf.set("settings", settings);
      if (imageMode === undefined) delete process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE;
      else process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE = imageMode;
    }
  });

  test("个人图片模式不会绕过多租户模式的会员图片安全限制", () => {
    const settings = conf.get("settings", {});
    const imageMode = process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE;
    conf.set("settings", { ...settings, multiTenantEnabled: true });
    process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE = "personal";
    try {
      expect(isNativeGptImagePersonalMode()).toBe(false);
      expect(() => assertSubscriptionImageExecutionSupported()).toThrow("未获官方图片生成接口支持");
    } finally {
      conf.set("settings", settings);
      if (imageMode === undefined) delete process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE;
      else process.env.TOONFLOW_NATIVE_GPT_IMAGE_MODE = imageMode;
    }
  });
});
