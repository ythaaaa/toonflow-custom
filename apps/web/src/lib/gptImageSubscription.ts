import { onMounted, onScopeDispose, ref } from "vue";
import { ElMessage } from "element-plus";
import http from "@/lib/http";

export type GptImageSubscriptionStatus = {
  authenticated: boolean;
  accountIdAvailable: boolean;
  email: string;
  expiresAt: number | null;
  accessTokenExpired: boolean;
  authorizedAt: number | null;
  model: string;
  aspectRatios: string[];
  quality: string;
  imageGenerationSupported: boolean;
  imageGenerationBlocker: string;
};

const emptyStatus: GptImageSubscriptionStatus = {
  authenticated: false,
  accountIdAvailable: false,
  email: "",
  expiresAt: null,
  accessTokenExpired: false,
  authorizedAt: null,
  model: "gpt-image-2",
  aspectRatios: ["1:1", "16:9", "9:16"],
  quality: "auto",
  imageGenerationSupported: false,
  imageGenerationBlocker: "图片生成能力尚未确认",
};

const status = ref<GptImageSubscriptionStatus>({ ...emptyStatus });
const statusState = ref<"loading" | "ready" | "error">("loading");
const authBusy = ref(false);
let authOperation = 0;

export function useGptImageSubscription() {
  onMounted(() => { void refreshStatus(); });
  onScopeDispose(() => { authOperation++; });

  async function refreshStatus(silent = false) {
    if (!silent || statusState.value === "loading") statusState.value = "loading";
    try {
      status.value = await http<GptImageSubscriptionStatus>({ method: "GET", url: "/api/gptImage/status", timeout: 10000 });
      statusState.value = "ready";
      return status.value;
    } catch {
      statusState.value = "error";
      return undefined;
    }
  }

  async function authorize() {
    const popup = window.open("about:blank", "toonflow_gpt_image_auth");
    if (!popup) { ElMessage.error("浏览器阻止了授权窗口，请允许弹出窗口后重试"); return; }
    const operation = ++authOperation;
    const startedAt = Date.now();
    const previousAuthorization = status.value.authorizedAt;
    authBusy.value = true;
    try {
      const { url } = await http<{ url: string }>({ method: "POST", url: "/api/gptImage/login", timeout: 10000 });
      popup.location.href = url;
      for (let attempt = 0; attempt < 300; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        if (operation !== authOperation) return;
        if (popup.closed) break;
        const next = await refreshStatus(true);
        const newlyAuthorized = next?.authenticated && (previousAuthorization === null
          ? next.authorizedAt !== null && next.authorizedAt >= startedAt
          : next.authorizedAt !== null && next.authorizedAt > previousAuthorization && next.authorizedAt >= startedAt);
        if (newlyAuthorized) {
          popup.close();
          ElMessage.success("GPT 会员生图授权已连接");
          return;
        }
      }
      const latest = await refreshStatus(true);
      if (latest?.authenticated && latest.authorizedAt !== previousAuthorization) ElMessage.success("GPT 会员生图授权已连接");
      else ElMessage.warning("尚未检测到新的授权，请完成登录后刷新状态");
    } catch (error) {
      popup.close();
      ElMessage.error(error instanceof Error ? error.message : "启动 ChatGPT 授权失败");
    } finally {
      if (operation === authOperation) authBusy.value = false;
    }
  }

  async function logout() {
    try {
      await http({ method: "POST", url: "/api/gptImage/logout", timeout: 10000 });
      await refreshStatus(true);
      ElMessage.success("已退出 GPT 会员生图授权");
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : "退出授权失败");
    }
  }

  return { status, statusState, authBusy, refreshStatus, authorize, logout };
}
