<template>
  <el-button v-if="state" class="reviewToggle" type="primary" @click="openPanel">
    G1–G4 审核
  </el-button>
  <el-drawer v-model="visible" title="短剧审核工作台" size="min(760px, 94vw)" appendToBody destroyOnClose>
    <template v-if="review && nextActions">
      <section class="reviewOverview" aria-label="审核阶段概览">
        <div class="overviewTitle">
          <div>
            <strong>{{ state.project.name }}</strong>
            <span>{{ currentEpisode?.title || `第 ${currentEpisode?.number ?? "?"} 集` }}</span>
          </div>
          <el-tag :type="nextActions.nextAllowedGate ? 'warning' : 'success'">
            {{ nextActions.nextAllowedGate ? `下一步：${nextActions.nextAllowedGate}` : "四关均已通过" }}
          </el-tag>
        </div>
        <div class="gateGrid">
          <button v-for="gate in review.gates" :key="gate.gate" class="gateCard" :class="{ gateSelected: selectedGate === gate.gate }" type="button" @click="selectedGate = gate.gate">
            <strong>{{ gate.gate }}</strong>
            <span>{{ gateLabel[gate.gate] }}</span>
            <el-tag size="small" :type="statusType(gate.status)">{{ gate.status }}</el-tag>
            <small>待审 {{ gate.pendingCount }} · 通过 {{ gate.approvedCount }}<template v-if="gate.returnedCount"> · 退回 {{ gate.returnedCount }}</template></small>
          </button>
        </div>
        <p v-if="selectedGateBlocker" class="blocker" role="status">{{ selectedGateBlocker }}</p>
        <p v-if="selectedGate === 'G4'" class="configNote">生成参数预检：当前片段已检查时长、画幅、镜头与参考图顺序；实际 Provider、模型及工作流仍需在 Toonflow 设置中核实。审核通过不会授权收费生成。</p>
      </section>
      <section class="reviewList" :aria-label="`${selectedGate} 审核对象`">
        <header class="listHeader">
          <div><h3>{{ selectedGate }} · {{ gateLabel[selectedGate] }}</h3><span>{{ selectedItems.length }} 个对象</span></div>
          <el-button v-if="(selectedGate === 'G2' || selectedGate === 'G3') && pendingItems.length > 1" size="small" :loading="busy" @click="approveAllPendingReviewItems">通过全部待审 {{ selectedGate }} 对象</el-button>
        </header>
        <el-empty v-if="!selectedItems.length" description="当前关卡暂无对象" />
        <article v-for="item in selectedItems" :key="`${item.objectType}:${item.objectId}`" class="reviewItem">
          <div class="itemHeader">
            <strong>{{ item.label }}</strong>
            <el-tag size="small" :type="statusType(item.status)">{{ item.status }}</el-tag>
          </div>
          <template v-if="selectedGate === 'G1'">
            <div class="versionLine">候选剧本版本：{{ item.objectId }}</div>
            <el-input :modelValue="scriptPreview" type="textarea" :rows="12" readonly aria-label="候选剧本全文" />
          </template>
          <template v-else-if="selectedGate === 'G2'">
            <template v-if="item.objectType === 'asset' && assetFor(item.objectId)">
              <div class="assetPreview">
                <mentionThumbnail v-if="assetFor(item.objectId)?.referencePath" :thumbnail="{ url: assetFor(item.objectId)!.referencePath, mimeType: imageMimeType(assetFor(item.objectId)!.referencePath) }" :directory="state.directory"><icon-photo :size="24" aria-hidden="true" /></mentionThumbnail>
                <div><strong>{{ assetFor(item.objectId)?.role || assetFor(item.objectId)?.kind }}</strong><span>{{ assetFor(item.objectId)?.referencePath || "未关联图片路径" }}</span><small>图片版本：{{ assetFor(item.objectId)?.imageVersions?.length ?? 0 }}</small></div>
              </div>
              <p>{{ assetFor(item.objectId)?.description || "暂无资产说明" }}</p>
            </template>
            <template v-else-if="item.objectType === 'character' && characterFor(item.objectId)">
              <p>{{ characterFor(item.objectId)?.identity || characterFor(item.objectId)?.description }}</p>
              <p>{{ characterFor(item.objectId)?.appearance }}</p>
              <p>造型：{{ characterFor(item.objectId)?.outfit || "未设置" }}</p>
            </template>
            <template v-else-if="item.objectType === 'scene' && sceneFor(item.objectId)">
              <p>{{ sceneFor(item.objectId)?.heading }} · {{ sceneFor(item.objectId)?.location }} · {{ sceneFor(item.objectId)?.time }}</p>
              <p>{{ sceneFor(item.objectId)?.description || sceneFor(item.objectId)?.environment }}</p>
            </template>
          </template>
          <template v-else-if="selectedGate === 'G3' && shotFor(item.objectId)">
            <div class="detailGrid">
              <span>景别：{{ shotFor(item.objectId)?.size || "未设" }}</span><span>机位：{{ shotFor(item.objectId)?.angle || "未设" }}</span>
              <span>运镜：{{ shotFor(item.objectId)?.movement || "固定" }}</span><span>时长：{{ shotFor(item.objectId)?.duration }} 秒</span>
              <span>人物：{{ shotCharacterNames(item.objectId) || "未指定" }}</span>
              <span>场景：{{ sceneFor(shotFor(item.objectId)!.sceneId)?.heading || "未指定" }}</span>
            </div>
            <p>{{ shotFor(item.objectId)?.description }}</p>
            <p>动作与表情：{{ shotFor(item.objectId)?.action }}；{{ shotFor(item.objectId)?.expression }}</p>
            <p>对白：{{ shotFor(item.objectId)?.dialogue || "无" }}</p>
            <p>参考资产：{{ (shotFor(item.objectId)?.shotReferences ?? []).map(reference => `${reference.order}. ${assetName(reference.assetId)}（${reference.role}）`).join("；") || (shotFor(item.objectId)?.referenceAssetIds ?? []).map(assetName).join("、") || "无" }}</p>
          </template>
          <template v-else-if="selectedGate === 'G4' && segmentFor(item.objectId)">
            <div class="detailGrid"><span>导演镜头：{{ segmentFor(item.objectId)?.shotIds.map(shotNumber).join("、") || "未关联" }}</span><span>片段时长：{{ segmentFor(item.objectId)?.duration ?? "未设置" }} 秒</span><span>画幅：{{ segmentFor(item.objectId)?.aspectRatio || "未设置" }}</span></div>
            <el-input :modelValue="segmentFor(item.objectId)?.videoPrompt" type="textarea" :rows="5" readonly aria-label="视频提示词" />
            <p>提示词版本：{{ segmentFor(item.objectId)?.videoPromptVersions?.length ?? 0 }}</p>
            <p>参考输入：{{ segmentFor(item.objectId)?.referenceInputs?.map(reference => `${reference.order}. ${assetName(reference.assetId)}（${reference.role}）`).join("；") || "未设置用途与顺序" }}</p>
          </template>
          <div v-if="latestRecord(item)?.opinion" class="opinion"><strong>审核意见</strong><p>{{ latestRecord(item)?.opinion }}</p></div>
          <div v-if="item.status === '待审核'" class="decisionArea">
            <el-input v-model="opinionByObject[item.objectId]" type="textarea" :rows="2" placeholder="审核意见；退回时必填" :aria-label="`${item.label} 审核意见`" />
            <div><el-button :disabled="busy" @click="decide(item, '退回')">退回修改</el-button><el-button type="primary" :loading="busy" @click="decide(item, '通过')">审核通过</el-button></div>
          </div>
        </article>
      </section>
      <section class="generationNote">
        <strong>媒体生成权限</strong>
        <span>G4 通过后仍需创作者单独确认具体生成批次。当前工作台不会提交生图或视频任务。</span>
      </section>
    </template>
    <el-skeleton v-else-if="loading" :rows="7" animated />
    <el-alert v-else-if="loadError" type="error" :closable="false" :title="loadError" />
  </el-drawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconPhoto } from "@tabler/icons-vue";
import mentionThumbnail from "@/components/agent/mentionThumbnail.vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { decideDramaReview, getDramaNextActions, getDramaReviewStatus, type DramaProject, type DramaReviewGate } from "@/lib/dramaWorkspace";
import type { DramaWorkspaceFiles } from "@toonflow/drama-workspace";
import type { DramaCanvasState } from "@/lib/dramaCanvas";

type ProjectMutation = (files: DramaWorkspaceFiles, project: DramaProject, manifestPath: string) => Promise<unknown>;
type DramaReviewItem = Awaited<ReturnType<typeof getDramaReviewStatus>>["gates"][number]["items"][number];
const props = defineProps<{ state: DramaCanvasState; mutateProject: (mutation: ProjectMutation) => Promise<unknown> }>();
const visible = ref(false);
const busy = ref(false);
const loading = ref(false);
const loadError = ref("");
const review = ref<Awaited<ReturnType<typeof getDramaReviewStatus>>>();
const nextActions = ref<Awaited<ReturnType<typeof getDramaNextActions>>>();
const selectedGate = ref<DramaReviewGate>("G1");
const scriptPreview = ref("");
const opinionByObject = reactive<Record<string, string>>({});
const files = useWorkspaceFiles(props.state.directory);
const currentEpisode = computed(() => props.state.project.episodes.find(item => item.id === props.state.episodeId));
const gateLabel: Record<DramaReviewGate, string> = { G1: "剧本审核", G2: "人物与场景资产", G3: "导演分镜", G4: "视频提示词" };
const selectedGateReview = computed(() => review.value?.gates.find(item => item.gate === selectedGate.value));
const selectedItems = computed(() => selectedGateReview.value?.items ?? []);
const pendingItems = computed(() => selectedItems.value.filter(item => item.status === "待审核"));
const selectedGateBlocker = computed(() => nextActions.value?.gates.find(item => item.gate === selectedGate.value)?.blocker);
const imageMimeType = (path: string) => /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg";
const statusType = (status: string) => status === "已通过" ? "success" : status === "待审核" ? "warning" : status === "已退回" || status === "已过期" ? "danger" : "info";
const assetFor = (id: string) => props.state.project.assets.find(item => item.id === id);
const characterFor = (id: string) => props.state.project.characters.find(item => item.id === id);
const sceneFor = (id: string) => currentEpisode.value?.scenes.find(item => item.id === id);
const shotFor = (id: string) => currentEpisode.value?.shots.find(item => item.id === id);
const segmentFor = (id: string) => currentEpisode.value?.videoSegments?.find(item => item.id === id);
const assetName = (id: string) => assetFor(id)?.name ?? characterFor(id)?.name ?? id;
const shotNumber = (id: string) => shotFor(id)?.number ?? id;
const shotCharacterNames = (id: string) => shotFor(id)?.characterIds?.map(characterId => characterFor(characterId)?.name ?? characterId).join("、") ?? "";
const latestRecord = (item: DramaReviewItem) => review.value?.records.findLast(record => record.gate === selectedGate.value && record.objectType === item.objectType && record.objectId === item.objectId);

function openPanel() {
  visible.value = true;
  void refresh();
}

async function refresh() {
  loading.value = true;
  loadError.value = "";
  try {
    review.value = await getDramaReviewStatus(files, props.state.project, props.state.episodeId);
    nextActions.value = await getDramaNextActions(files, props.state.project, props.state.episodeId);
    const candidate = review.value.gates[0]?.items[0];
    const version = candidate && props.state.project.scriptVersions[props.state.episodeId]?.find(item => item.id === candidate.objectId);
    scriptPreview.value = version ? await files.readText(version.path) : "当前分集尚无剧本版本";
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : String(error);
  } finally {
    loading.value = false;
  }
}

async function decide(item: DramaReviewItem, decision: "通过" | "退回") {
  if (busy.value) return;
  const opinion = opinionByObject[item.objectId]?.trim() ?? "";
  if (decision === "退回" && !opinion) {
    ElMessage.warning("退回修改前请填写审核意见");
    return;
  }
  busy.value = true;
  try {
    await props.mutateProject((workspaceFiles, project, manifestPath) => decideDramaReview(workspaceFiles, project, {
      episodeId: props.state.episodeId, gate: selectedGate.value, objectType: item.objectType, objectId: item.objectId, decision, opinion,
    }, manifestPath));
    opinionByObject[item.objectId] = "";
    await refresh();
    ElMessage.success(decision === "通过" ? "审核已通过" : "已退回修改");
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "审核写入失败");
  } finally {
    busy.value = false;
  }
}

async function approveAllPendingReviewItems() {
  const gate = selectedGate.value;
  if (busy.value || (gate !== "G2" && gate !== "G3")) return;
  const targets = pendingItems.value.slice();
  if (targets.length < 2) return;
  try {
    await ElMessageBox.confirm(`将按顺序通过当前 ${targets.length} 个待审 ${gate} 对象，是否继续？`, "批量审核", { type: "warning", confirmButtonText: "全部通过", cancelButtonText: "取消" });
  } catch { return; }
  busy.value = true;
  try {
    for (const item of targets) {
      await props.mutateProject((workspaceFiles, project, manifestPath) => decideDramaReview(workspaceFiles, project, {
        episodeId: props.state.episodeId, gate, objectType: item.objectType, objectId: item.objectId, decision: "通过", opinion: opinionByObject[item.objectId]?.trim() ?? "",
      }, manifestPath));
    }
    await refresh();
    ElMessage.success(`已按顺序处理 ${targets.length} 个 ${gate} 对象`);
  } catch (error) {
    await refresh();
    ElMessage.error(error instanceof Error ? error.message : "批量审核中断；已完成项已保存，请回读后继续");
  } finally {
    busy.value = false;
  }
}

watch(() => props.state.project.updatedAt, () => { if (visible.value) void refresh(); });
</script>

<style lang="scss" scoped>
.reviewToggle { position: fixed; z-index: 80; top: 72px; right: 24px; box-shadow: var(--el-box-shadow-light); }
.reviewOverview { display: grid; gap: 16px; }
.overviewTitle, .listHeader, .itemHeader { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.overviewTitle > div, .assetPreview > div { display: grid; gap: 4px; }
.overviewTitle > div > span, .assetPreview span, .assetPreview small, .gateCard small, .listHeader > div > span { color: var(--el-text-color-secondary); font-size: 12px; }
.gateGrid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.gateCard { display: grid; justify-items: start; gap: 6px; min-width: 0; padding: 12px; border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color); color: var(--el-text-color-primary); text-align: left; cursor: pointer; }
.gateCard.gateSelected { border-color: var(--el-color-primary); box-shadow: 0 0 0 1px var(--el-color-primary-light-7); }
.blocker, .configNote { margin: 0; padding: 10px 12px; border-radius: 6px; background: var(--el-color-warning-light-9); color: var(--el-text-color-regular); font-size: 13px; line-height: 1.6; }
.configNote { background: var(--el-fill-color-light); }
.reviewList { display: grid; gap: 12px; margin-top: 24px; }
.listHeader h3 { margin: 0 0 4px; font-size: 16px; }
.reviewItem { display: grid; gap: 10px; padding: 14px; border: 1px solid var(--el-border-color-lighter); border-radius: 8px; }
.reviewItem p { margin: 0; color: var(--el-text-color-regular); font-size: 13px; line-height: 1.6; white-space: pre-wrap; }
.versionLine { color: var(--el-text-color-secondary); font-size: 12px; }
.assetPreview { display: flex; align-items: center; gap: 12px; min-width: 0; }
.assetPreview :deep(.mentionThumbnail) { width: 72px; height: 72px; flex: 0 0 72px; }
.assetPreview span { overflow-wrap: anywhere; }
.detailGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; color: var(--el-text-color-regular); font-size: 12px; }
.opinion { padding: 10px; border-radius: 6px; background: var(--el-fill-color-light); }
.opinion p { margin-top: 4px; }
.decisionArea { display: grid; gap: 8px; }
.decisionArea > div { display: flex; justify-content: flex-end; gap: 8px; }
.generationNote { display: grid; gap: 4px; margin-top: 18px; padding: 12px; border-left: 3px solid var(--el-color-primary); background: var(--el-fill-color-light); font-size: 13px; line-height: 1.6; }
@media (max-width: 720px) { .gateGrid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .reviewToggle { top: 58px; right: 12px; } }
</style>
