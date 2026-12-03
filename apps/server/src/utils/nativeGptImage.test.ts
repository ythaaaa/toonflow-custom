import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdtemp, mkdir, readFile, readdir, rm, writeAtomic } from "@toonflow/file";
import { createDramaAsset, createDramaAssetImageVersion, createDramaProject, type DramaWorkspaceFiles } from "@toonflow/drama-workspace";
import { openDatabase } from "@toonflow/multi-tenant-db";
import type { AdminDatabase, NativeGptImagePlanPayload } from "@toonflow/multi-tenant-db";
import { isNativeGptImageProjectRegistered, nativeGptImageBindingHash } from "@/utils/nativeGptImage";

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
  if (dataDirectory) await rm(dataDirectory, { recursive: true, force: true });
});

describe("原生会员生图计划安全边界", () => {
  test("未批准的计划不能执行", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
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

  test("UNKNOWN 计划不能再次执行", async () => {
    const value = createPlan();
    await savePlan(value);
    expect(await approvePlan(value)).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(true);
    expect(await database.transitionNativeGptImagePlan(value.planId, "UNKNOWN", Date.now())).toBe(true);
    expect(await database.claimNativeGptImagePlan(value.planId, value.bindingHash, Date.now(), 1)).toBe(false);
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
    expect(compose).toContain("127.0.0.1:1456:1455");
    expect(compose).not.toContain("toonflow_toonflowData");
  });

  test("稳定图片版本 ID 重放不会重复创建版本", async () => {
    const workspace = join(dataDirectory, "syntheticWorkspace");
    await mkdir(join(workspace, ".toonflow", "drama"), { recursive: true });
    await mkdir(join(workspace, ".toonflow", "drama", "projects"), { recursive: true });
    const files: DramaWorkspaceFiles = {
      async list(path = "") {
        const target = resolve(workspace, path);
        const entries = await readdir(target, { withFileTypes: true });
        return { entries: entries.filter(item => item.isFile() || item.isDirectory()).map(item => ({
          name: item.name, path: path ? `${path}/${item.name}` : item.name, type: item.isDirectory() ? "directory" as const : "file" as const,
        })) };
      },
      async readText(path) { return readFile(resolve(workspace, path), "utf8"); },
      async readTextSnapshot(path) {
        const text = await readFile(resolve(workspace, path), "utf8");
        return { text, encoding: "utf-8" as const, revision: createHash("sha256").update(text).digest("hex") };
      },
      async readJson<T>(path: string) { return JSON.parse(await readFile(resolve(workspace, path), "utf8")) as T; },
      async write(path, content, exclusive = false) {
        const target = resolve(workspace, path);
        await mkdir(dirname(target), { recursive: true });
        await writeAtomic(target, typeof content === "string" ? content : content instanceof Blob ? Buffer.from(await content.arrayBuffer()) : Buffer.from(content), { exclusive });
      },
      async writeTextSnapshot(path, content, snapshot) {
        const current = await readFile(resolve(workspace, path), "utf8");
        if (createHash("sha256").update(current).digest("hex") !== snapshot.revision) throw new Error("synthetic workspace revision changed");
        await this.write(path, content);
        return createHash("sha256").update(content).digest("hex");
      },
      async writeJson(path, content, exclusive = false) { await this.write(path, `${JSON.stringify(content, null, 2)}\n`, exclusive); },
      async mkdir(path) { await mkdir(resolve(workspace, path), { recursive: true }); },
      async remove(path, recursive = false) { await rm(resolve(workspace, path), { recursive, force: false }); },
    };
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
});
