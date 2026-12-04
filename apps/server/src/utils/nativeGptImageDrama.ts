import type { DramaProject, DramaWorkspaceFiles } from "@toonflow/drama-workspace";
import { createDramaAssetImageVersion, updateShot, updateVideoSegment } from "@toonflow/drama-workspace";

export type DramaImageReference = { assetId: string; versionId: string; filePath: string; mimeType: string; role: string };

function imageMimeType(path: string) {
  const extension = path.toLowerCase().split(".").at(-1);
  return extension === "png" ? "image/png" : extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension === "webp" ? "image/webp" : "";
}

export function readDramaImageTarget(project: DramaProject, episodeId: string, nodeId: string, node: { type?: unknown; data?: unknown }) {
  const binding = (node.data as { dramaBinding?: Record<string, unknown> } | undefined)?.dramaBinding;
  if (node.type !== "dramaNode" || binding?.role !== "gptImage" || binding.projectId !== project.id || binding.episodeId !== episodeId
    || typeof binding.shotId !== "string" || nodeId !== `dramaNode:${encodeURIComponent(`gptImage:${project.id}:${episodeId}:${binding.shotId}`)}`) {
    throw new Error("目标不是当前项目镜头的 Drama 生图节点");
  }
  const target = readDramaImageShotReferences(project, episodeId, binding.shotId);
  if (!target.shot.imagePrompt?.trim()) throw new Error("当前 DramaShot 不存在或尚未保存生图提示词");
  return { ...target, prompt: target.shot.imagePrompt.trim() };
}

export function readDramaImageShotReferences(project: DramaProject, episodeId: string, shotId: string) {
  const episode = project.episodes.find(item => item.id === episodeId);
  if (!episode) throw new Error("生图剧集不存在");
  const shot = episode.shots.find(item => item.id === shotId && !item.archived);
  if (!shot) throw new Error("当前 DramaShot 不存在");
  const scene = episode.scenes.find(item => item.id === shot.sceneId && !item.archived);
  if (!scene) throw new Error("镜头所属场景已不存在");
  const candidateIds = new Set<string>([
    ...(shot.shotReferences?.slice().sort((left, right) => left.order - right.order).map(item => item.assetId) ?? []),
    ...(shot.referenceAssetIds ?? []),
    ...(shot.firstFrameAssetId ? [shot.firstFrameAssetId] : []),
    ...(shot.lastFrameAssetId ? [shot.lastFrameAssetId] : []),
    ...(scene.referenceAssetId ? [scene.referenceAssetId] : []),
    ...project.assets.filter(item => item.kind === "image" && item.sceneId === scene.id && (!item.episodeId || item.episodeId === episodeId)).map(item => item.id),
  ]);
  for (const characterId of shot.characterIds ?? []) {
    const character = project.characters.find(item => item.id === characterId && !item.archived);
    if (!character) throw new Error("镜头人物已不存在");
    if (character.referencePath) {
      const asset = project.assets.find(item => item.kind === "image" && item.referencePath === character.referencePath && (!item.episodeId || item.episodeId === episodeId));
      if (!asset) throw new Error(`人物“${character.name}”的参考图尚未登记为图片资产及版本`);
      candidateIds.add(asset.id);
    }
    for (const asset of project.assets.filter(item => item.kind === "image" && item.characterId === characterId
      && (!item.episodeId || item.episodeId === episodeId))) candidateIds.add(asset.id);
  }
  const references: DramaImageReference[] = [];
  const seenAssets = new Set<string>();
  for (const assetId of candidateIds) {
    let canonicalId = assetId;
    if (assetId.startsWith("character:") || assetId.startsWith("look:")) {
      const [, characterId, lookId] = assetId.split(":");
      const character = project.characters.find(item => item.id === characterId && !item.archived);
      const path = lookId ? character?.looks?.find(item => item.id === lookId && !item.archived)?.referencePath : character?.referencePath;
      const registered = project.assets.find(item => item.kind === "image" && item.referencePath === path
        && (!item.projectId || item.projectId === project.id) && (!item.episodeId || item.episodeId === episodeId));
      if (!path || !registered) throw new Error(`人物参考图 ${assetId} 尚未登记为有版本的图片资产`);
      canonicalId = registered.id;
    }
    if (seenAssets.has(canonicalId)) continue;
    seenAssets.add(canonicalId);
    const asset = project.assets.find(item => item.id === canonicalId && item.kind === "image" && (!item.projectId || item.projectId === project.id)
      && (!item.episodeId || item.episodeId === episodeId));
    if (!asset?.referencePath) throw new Error(`镜头参考图 ${assetId} 不属于当前项目或没有图片文件`);
    const version = asset.imageVersions?.findLast(item => item.filePath === asset.referencePath);
    const mimeType = imageMimeType(asset.referencePath);
    if (!version || !mimeType) throw new Error(`镜头参考图 ${assetId} 缺少当前图片版本 ID 或格式不支持`);
    references.push({ assetId, versionId: version.id, filePath: version.filePath, mimeType, role: asset.role || "参考图" });
  }
  if (references.length > 5) throw new Error("GPT 会员 Provider 最多支持 5 张参考图，请先调整镜头参考资产");
  const videoSegmentIds = (episode.videoSegments ?? []).filter(item => item.shotIds.includes(shot.id)).map(item => item.id);
  return { shot, scene, references, videoSegmentIds };
}

export async function linkDramaImageResult(files: DramaWorkspaceFiles, project: DramaProject, manifestPath: string, input: {
  episodeId: string; shotId: string; nodeId: string; assetId: string; imageVersionId: string; role: string; outputPath: string; videoSegmentIds: string[];
}) {
  const episode = project.episodes.find(item => item.id === input.episodeId);
  const shot = episode?.shots.find(item => item.id === input.shotId && !item.archived);
  if (!shot || !project.assets.some(item => item.id === input.assetId && item.kind === "image" && item.shotId === shot.id)) {
    throw new Error("生图目标镜头或资产已变化");
  }
  const version = await createDramaAssetImageVersion(files, project, input.assetId, {
    id: input.imageVersionId, filePath: input.outputPath, sourceNodeId: input.nodeId, role: input.role,
  }, manifestPath);
  if (!shot.referenceAssetIds?.includes(input.assetId)
    || input.role === "首帧" && shot.firstFrameAssetId !== input.assetId
    || input.role === "尾帧" && shot.lastFrameAssetId !== input.assetId) {
    await updateShot(files, project, input.episodeId, shot.id, {
      referenceAssetIds: [...(shot.referenceAssetIds ?? []), input.assetId],
      ...(input.role === "首帧" ? { firstFrameAssetId: input.assetId } : {}),
      ...(input.role === "尾帧" ? { lastFrameAssetId: input.assetId } : {}),
    }, manifestPath);
  }
  for (const segmentId of input.videoSegmentIds) {
    const segment = project.episodes.find(item => item.id === input.episodeId)?.videoSegments?.find(item => item.id === segmentId && item.shotIds.includes(shot.id));
    if (!segment) throw new Error("关联的视频片段已变化");
    if (segment.referenceAssetIds.includes(input.assetId)) continue;
    await updateVideoSegment(files, project, input.episodeId, segmentId, {
      referenceInputs: [...(segment.referenceInputs ?? segment.referenceAssetIds.map((assetId, index) => ({ assetId, role: "参考图", order: index + 1 }))),
        { assetId: input.assetId, role: input.role, order: segment.referenceAssetIds.length + 1 }],
    }, manifestPath);
  }
  return version;
}
