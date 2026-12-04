import { locale } from "@toonflow/i18n/vue";
import { h, onScopeDispose, shallowRef, watch, type WatchSource } from "vue";
import { useRouter } from "vue-router";
import axios from "axios";
import { ElMessageBox } from "element-plus";
import type { NodeToolInfo } from "@toonflow/tools-scaffold/runtime";
import { invalidateNodeModels } from "@toonflow/nodes-scaffold/nodeAi";
import { saveSettings, settings } from "@/stores/settings";
import { useWorkspaceStore } from "@/stores/workspace";
import { confirmPluginInstall } from "@/lib/pluginInstallConfirmation";

type ControlCall = { type: "call"; callId: string; name: string; args: Record<string, unknown>; directory?: string };
type WorkspaceControl = {
  getState(): { directory: string | null; canvasId: string | null; panel: string; tools: NodeToolInfo[]; document?: unknown };
  call(request: ControlCall, signal: AbortSignal): Promise<unknown>;
  flushSave(): Promise<void>;
};
const workspaceControl = shallowRef<WorkspaceControl>();

export function registerWorkspaceControl(control: WorkspaceControl) {
  workspaceControl.value = control;
  onScopeDispose(() => { if (workspaceControl.value === control) workspaceControl.value = undefined; });
}

export function waitForControlValue<T>(read: WatchSource<T | undefined>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let stop = () => {};
    const cancel = () => { stop(); reject(signal.reason); };
    signal.addEventListener("abort", cancel, { once: true });
    stop = watch(read, value => {
      if (value === undefined) return;
      stop();
      signal.removeEventListener("abort", cancel);
      resolve(value);
    }, { flush: "post" });
    const value = typeof read === "function" ? read() : read.value;
    if (value !== undefined) {
      stop();
      signal.removeEventListener("abort", cancel);
      resolve(value);
    }
  });
}

export function useMcpControl() {
  const router = useRouter();
  const workspaceStore = useWorkspaceStore();
  const calls = new Map<string, AbortController>();
  const readSettings = () => JSON.parse(JSON.stringify(settings.value, (key, value) => {
    // 自定义鉴权头没有固定名称，保留头名并隐藏所有非空值。
    if (key === "headers" && value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([name, header]) => [name, header ? "[REDACTED]" : header]));
    }
    return /(?:api.?key|token|password|secret)$/i.test(key) && value ? "[REDACTED]" : value;
  }));
  const getState = () => ({
    directory: null, canvasId: null, panel: router.currentRoute.value.path.slice(1), tools: [] as NodeToolInfo[],
    ...workspaceControl.value?.getState(),
    projectList: workspaceStore.projectList,
  });
  watch(() => workspaceStore.project?.directory, () => {
    for (const controller of calls.values()) controller.abort(new Error("工作区已切换，本次调用已停止"));
  }, { flush: "sync" });

  watch(() => {
    const config = settings.value.mcp as { enabled?: boolean; token?: string } | undefined;
    return config?.enabled === true && config.token ? config.token : "";
  }, (token, _previous, onCleanup) => {
    if (!token) return;
    const lifetime = new AbortController();
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => {
      lifetime.abort();
      clearTimeout(reconnect);
      for (const controller of calls.values()) controller.abort(new Error("MCP 连接已关闭"));
    });

    async function connect() {
      const connectionId = crypto.randomUUID();
      const connection = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, connection.signal]);
      const headers = { Authorization: `Bearer ${token}`, "x-toonflow-workspace": "1" };
      let revision = 0;
      async function post(path: "state" | "result", body: object, callSignal?: AbortSignal) {
        const response = await fetch(`/api/mcp/control/${path}`, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json", "Accept-Language": locale.value },
          body: JSON.stringify({ connectionId, ...(path === "state" ? { revision: ++revision } : {}), ...body }), signal,
        });
        if (path === "result" && response.status === 404 && callSignal?.aborted) return;
        if (!response.ok) throw new Error(`MCP ${path} 请求失败（${response.status}）`);
      }
      let stopState = () => {};
      const connectionCalls = new Map<string, AbortController>();
      async function execute(request: ControlCall) {
        const controller = new AbortController();
        calls.set(request.callId, controller);
        connectionCalls.set(request.callId, controller);
        // ACT: 长音频转写由 ASR 检测停滞与收尾超时，连接关闭和主动取消仍立即中止。
        const callSignal = AbortSignal.any([signal, controller.signal, ...(request.name === "transcribeAudio" ? [] : [AbortSignal.timeout(request.name === "developPlugin" ? 360000 : 120000)])]);
        let result: unknown;
        let error: string | undefined;
        try {
          callSignal.throwIfAborted();
          if (request.name === "getAppState") result = getState();
          else if (request.name === "getSettings") result = readSettings();
          else if (request.name === "nativeGptImageRegisterProject") {
            const { projectId, projectName } = request.args;
            if (typeof projectId !== "string" || typeof projectName !== "string" || request.directory !== workspaceStore.project?.directory) {
              throw new Error("测试项目身份或当前工作区已变化");
            }
            const detail = h("div", [
              h("p", `项目：${projectName}`),
              h("p", `稳定项目 ID：${projectId}`),
              h("p", "将把此项目登记到当前隔离测试环境，并绑定当前工作区。此操作不提交生图任务。"),
            ]);
            await ElMessageBox.confirm(detail, "登记隔离测试项目", {
              type: "warning", confirmButtonText: "登记此测试项目", cancelButtonText: "取消",
              closeOnClickModal: false, distinguishCancelAndClose: true,
            });
            callSignal.throwIfAborted();
            const { data: registrationResponse } = await axios.post("/api/nativeGptImage/project/register",
              { projectId, directory: workspaceStore.project?.directory },
              { headers: { "x-toonflow-workspace": "1" }, signal: callSignal });
            result = registrationResponse.data;
          }
          else if (request.name === "nativeGptImageApproval") {
            const planId = request.args.planId;
            if (typeof planId !== "string" || request.directory !== workspaceStore.project?.directory) throw new Error("生图计划或当前工作区已变化");
            const headers = { "x-toonflow-workspace": "1" };
            const { data: previewResponse } = await axios.get<{ data: {
              planId: string; environmentId: string; projectId: string; canvasId: string; nodeId: string; episodeId: string;
              assetId: string; assetName: string; role: string;
              prompt: string; providerId: string; provider: string; modelId: string; model: string;
              count: number; size: string; ratio: string; quality: string;
              referenceVersions: string[]; expiresAt: number;
            } }>(`/api/nativeGptImage/plan?planId=${encodeURIComponent(planId)}`, { headers, signal: callSignal });
            const preview = previewResponse.data;
            if (!preview || preview.planId !== planId || preview.count !== 1) throw new Error("服务端返回的批准预览与计划不匹配");
            const isMock = preview.providerId === "toonflowPhase34Mock";
            const detail = h("div", { class: "nativeGptImageApproval" }, [
              h("p", `计划 ID：${preview.planId}`),
              h("p", `测试环境：${preview.environmentId}`),
              h("p", `项目 / 剧集：${preview.projectId} / ${preview.episodeId}`),
              h("p", `画布 / 节点：${preview.canvasId} / ${preview.nodeId}`),
              h("p", `资产：${preview.assetName}（${preview.assetId}）；用途：${preview.role}`),
              h("p", `Provider / 模型：${preview.provider}（${preview.providerId}） / ${preview.model}（${preview.modelId}）`),
              h("p", `数量：${preview.count} 张；画幅：${preview.ratio}；分辨率：${preview.size}；质量：${preview.quality}`),
              h("p", `参考图片版本：${preview.referenceVersions.length ? preview.referenceVersions.join("、") : "无"}`),
              h("p", { class: "approvalPromptLabel" }, "完整提示词："),
              h("pre", { class: "approvalPrompt", style: { maxHeight: "35vh", overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, preview.prompt),
              h("p", "批准后将占用隔离测试环境唯一一次生成额度。"),
              ...(isMock ? [h("p", "该计划只写入隔离工作区的固定 PNG，不调用图片供应商。")] : []),
            ]);
            await ElMessageBox.confirm(detail, isMock ? "批准单次隔离 Mock 图片任务" : "批准单次原生 GPT 会员生图", {
              type: "warning", confirmButtonText: isMock ? "批准并执行 Mock" : "批准并提交 1 张", cancelButtonText: "拒绝",
              closeOnClickModal: false, closeOnPressEscape: true, distinguishCancelAndClose: true,
            });
            callSignal.throwIfAborted();
            const { data: approvalResponse } = await axios.post("/api/nativeGptImage/approval", { planId }, { headers, signal: callSignal });
            result = approvalResponse.data;
          }
          else if (request.name === "nativeH3VideoBatchConfirmation") {
            const { projectId, episodeId, canvasId, items } = request.args;
            const currentCanvasId = workspaceControl.value?.getState().canvasId;
            if (typeof projectId !== "string" || typeof episodeId !== "string" || typeof canvasId !== "string"
              || canvasId !== currentCanvasId || request.directory !== workspaceStore.project?.directory
              || !Array.isArray(items) || !items.length || items.length > 10) throw new Error("H3 批次或当前工作区、画布已变化");
            const details = items.map(value => {
              if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("H3 批次预览格式无效");
              const item = value as Record<string, unknown>;
              if (!["nodeId", "videoSegmentId", "name", "provider", "providerId", "model", "modelId", "workflowId", "prompt", "resolution", "ratio"].every(key => typeof item[key] === "string")
                || typeof item.duration !== "number" || !Number.isFinite(item.duration)
                || typeof item.referenceCount !== "number" || !Number.isInteger(item.referenceCount) || item.referenceCount < 0) {
                throw new Error("H3 批次预览字段无效");
              }
              if (!Array.isArray(item.referenceOrder) || item.referenceOrder.some(reference => !reference || typeof reference !== "object"
                || typeof (reference as Record<string, unknown>).order !== "number"
                || typeof (reference as Record<string, unknown>).dataType !== "string"
                || typeof (reference as Record<string, unknown>).label !== "string")) throw new Error("H3 参考素材顺序无效");
              return item;
            });
            const detail = h("div", { class: "nativeH3VideoConfirmation" }, [
              h("p", `项目 / 剧集：${projectId} / ${episodeId}`),
              h("p", `本批次包含 ${details.length} 个视频任务。继续后会调用已配置的 AutoDL MiniMax H3 Provider；各任务可能产生费用或消耗额度，具体按供应商计价。`),
              ...details.flatMap((item, index) => [
                h("hr", { key: `separator-${index}` }),
                h("p", `片段 ${index + 1}：${item.name}（${item.videoSegmentId}）`),
                h("p", `节点：${item.nodeId}`),
                h("p", `Provider / 模型：${item.provider}（${item.providerId}） / ${item.model}（${item.modelId}）`),
                h("p", `工作流：${item.workflowId}`),
                h("p", `时长：${item.duration} 秒；分辨率 / 像素量：${item.resolution}${typeof item.megapixels === "number" ? ` (${item.megapixels} MP)` : ""}；画幅：${item.ratio}；放大：${typeof item.upscale === "number" ? `${item.upscale}×` : "未配置"}；参考素材：${item.referenceCount} 项`),
                ...(item.referenceOrder as { order: number; dataType: string; label: string }[]).map(reference =>
                  h("p", `参考 ${reference.order}：${reference.dataType} · ${reference.label}`)),
                h("pre", { style: { maxHeight: "25vh", overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }, item.prompt as string),
              ]),
            ]);
            await ElMessageBox.confirm(detail, "确认提交 AutoDL MiniMax H3 视频批次", {
              type: "warning", confirmButtonText: `确认提交 ${details.length} 个视频任务`, cancelButtonText: "拒绝提交",
              closeOnClickModal: false, closeOnPressEscape: true, distinguishCancelAndClose: true,
            });
            callSignal.throwIfAborted();
            result = { confirmed: true, count: details.length };
          }
          else if (request.name === "confirmPluginInstall") {
            const { name, type, version, source, overwrite } = request.args;
            if (typeof name !== "string" || !name.trim() || typeof type !== "string" || typeof source !== "string"
              || (version !== undefined && typeof version !== "string") || (overwrite !== undefined && typeof overwrite !== "boolean")) throw new Error("安装插件失败");
            if (request.directory && request.directory !== workspaceControl.value?.getState().directory) throw new Error("工作区已切换，请重新读取应用状态");
            result = await confirmPluginInstall({ name, type, version, source, overwrite }, callSignal);
            callSignal.throwIfAborted();
          }
          else if (request.name === "updateSettings") {
            const patch = request.args.patch;
            if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("设置 patch 必须是对象");
            if (Object.hasOwn(patch, "mcp") || Object.hasOwn(patch, "stores")) throw new Error("MCP 不允许修改连接配置或持久化 Store");
            JSON.stringify(patch, (_key, value) => {
              if (value === "[REDACTED]") throw new Error("不能将脱敏占位符保存为设置，请填写实际值");
              return value;
            });
            await saveSettings(() => { callSignal.throwIfAborted(); return patch as Record<string, unknown>; });
            result = readSettings();
          } else if (request.name === "refreshResources") {
            const { type, name, removedProviderId } = request.args;
            if (type !== "node" && type !== "tool" && type !== "skill" && type !== "provider" && type !== "ext" && type !== "agent") throw new Error("未知资源类型");
            if (type === "provider") {
              if (typeof removedProviderId === "string" && removedProviderId) await saveSettings(current => {
                callSignal.throwIfAborted();
                const configs = current.mediaProviderConfigs;
                if (!configs || typeof configs !== "object" || Array.isArray(configs) || !Object.hasOwn(configs, removedProviderId)) return;
                const next = { ...configs } as Record<string, unknown>;
                delete next[removedProviderId];
                return { mediaProviderConfigs: next };
              });
              invalidateNodeModels("media");
            }
            window.dispatchEvent(new CustomEvent("toonflow:plugin-installed", { detail: { type, name: typeof name === "string" ? name : "" } }));
            if (type === "ext" && typeof name === "string") window.dispatchEvent(new CustomEvent("toonflow:ext-updated", { detail: { name } }));
            result = { refreshed: true };
          } else if (request.name === "openProject") {
            const directory = request.args.directory;
            if (typeof directory !== "string" || !directory.trim()) throw new Error("缺少工作目录");
            await workspaceControl.value?.flushSave();
            callSignal.throwIfAborted();
            // ACT: 切换项目会取消旧画布调用；当前打开项目命令属于应用层。
            calls.delete(request.callId);
            await workspaceStore.openProject(directory, directory, callSignal);
            const openedDirectory = workspaceStore.project?.directory;
            calls.set(request.callId, controller);
            callSignal.throwIfAborted();
            await router.push("/workspace");
            await waitForControlValue(() => workspaceControl.value, callSignal);
            callSignal.throwIfAborted();
            if (router.currentRoute.value.path !== "/workspace" || workspaceStore.project?.directory !== openedDirectory) throw new Error("工作区打开已取消");
            result = getState();
          } else {
            const control = workspaceControl.value;
            if (!control) throw new Error("请先打开工作区");
            if (request.directory && request.directory !== control.getState().directory) throw new Error("工作区已切换，请重新读取应用状态");
            result = await control.call(request, callSignal);
          }
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
        }
        try {
          if (!signal.aborted) {
            await post("state", { state: getState() });
            await post("result", { callId: request.callId, ...(error ? { error } : { result: result ?? null }) }, callSignal);
          }
        } finally {
          calls.delete(request.callId);
          connectionCalls.delete(request.callId);
        }
      }
      try {
        const response = await fetch(`/api/mcp/control/events?connectionId=${encodeURIComponent(connectionId)}`, { headers: { ...headers, "Accept-Language": locale.value }, signal });
        if (!response.ok || !response.body) throw new Error(`MCP 连接失败（${response.status}）`);
        stopState = watch(() => JSON.stringify(getState()), state => {
          void post("state", { state: JSON.parse(state) }).catch(error => { if (!signal.aborted) connection.abort(error); });
        }, { immediate: true, flush: "post" });
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let pending = "";
        let data: string[] = [];
        try {
          while (true) {
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            pending += value;
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const rawLine of lines) {
              const line = rawLine.replace(/\r$/, "");
              if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
              if (line || !data.length) continue;
              const event = JSON.parse(data.join("\n")) as ControlCall | { type: "cancel"; callId: string };
              data = [];
              if (event.type === "cancel") connectionCalls.get(event.callId)?.abort(new Error("MCP 调用已取消"));
              else if (event.type === "call") void execute(event).catch(error => { if (!signal.aborted) connection.abort(error); });
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      } catch (error) {
        if (!signal.aborted) console.warn("MCP 控制连接已中断", error);
      } finally {
        stopState();
        connection.abort();
        if (!lifetime.signal.aborted) reconnect = setTimeout(() => void connect(), 3000);
      }
    }
    void connect();
  }, { immediate: true });
}
