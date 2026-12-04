<template>
  <section class="subscriptionAuth" :class="{ compact: props.compact }" aria-label="GPT 会员授权">
    <div class="authSummary">
      <div class="authHeading">
        <strong>ChatGPT 会员</strong>
        <el-tag size="small" :type="statusTagType" effect="plain">{{ statusLabel }}</el-tag>
      </div>
      <el-text v-if="statusState === 'ready' && status.authenticated && status.email" size="small" type="info">{{ status.email }}</el-text>
      <el-text v-if="statusState === 'ready' && status.authenticated && !status.accountIdAvailable" size="small" type="warning">授权记录缺少图片接口所需的账户信息，请重新授权并刷新状态。</el-text>
      <el-text v-if="statusState === 'ready' && status.accessTokenExpired" size="small" type="warning">访问令牌已过期，生图时会尝试自动刷新；刷新失败时请重新授权。</el-text>
      <el-text v-if="statusState === 'error'" size="small" type="danger">授权状态读取失败，可刷新状态或重新授权。</el-text>
    </div>
    <el-space wrap>
      <el-button size="small" :disabled="authBusy" @click="refreshStatus()">刷新状态</el-button>
      <el-button size="small" type="primary" :loading="authBusy" @click="authorize">{{ status.authenticated ? "重新授权" : "ChatGPT 会员授权" }}</el-button>
      <el-button v-if="status.authenticated" size="small" :disabled="authBusy" @click="logout">退出授权</el-button>
    </el-space>
  </section>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useGptImageSubscription } from "@/lib/gptImageSubscription";

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });
const { status, statusState, authBusy, refreshStatus, authorize, logout } = useGptImageSubscription();
const statusLabel = computed(() => statusState.value === "loading" ? "读取中" : statusState.value === "error" ? "状态不可用" :
  !status.value.authenticated ? "未授权" : !status.value.accountIdAvailable ? "授权不完整" : status.value.accessTokenExpired ? "访问令牌已过期" : "已授权");
const statusTagType = computed(() => statusState.value === "error" || status.value.accessTokenExpired || status.value.authenticated && !status.value.accountIdAvailable ? "warning" : status.value.authenticated ? "success" : "info");
</script>

<style lang="scss" scoped>
.subscriptionAuth {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  .authSummary { display: grid; gap: 4px; }
  .authHeading { display: flex; align-items: center; gap: 8px; }
  &.compact { padding: 0; border: 0; }
}
</style>
