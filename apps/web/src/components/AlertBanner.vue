<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import { REASON_LABEL } from "../lib/health";
import { livePaused, pageTitle } from "../lib/shell";
import type { ApiSummary } from "../types";
import Icon from "./layout/Icon.vue";

const route = useRoute();
const isOverview = computed(() => route.name === "overview");

const { data } = useQuery({
  queryKey: ["overview", connectionId, "1h"],
  queryFn: () => api.overview(connectionId.value, "1h"),
  enabled: computed(() => Boolean(connectionId.value)),
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});

const currentApiId = computed(() => (route.name === "api" ? String(route.params.apiId ?? "") : ""));
const down = computed(() => (data.value ?? []).filter((a) => a.health === "down" && a.apiId !== currentApiId.value));
const degraded = computed(() => (data.value ?? []).filter((a) => a.health === "degraded" && a.apiId !== currentApiId.value));

const canNotify = ref(typeof Notification !== "undefined" ? Notification.permission : "denied");
async function enableNotifications() {
  canNotify.value = await Notification.requestPermission();
}

watch(
  [down, degraded, pageTitle],
  () => {
    const n = down.value.length + degraded.value.length;
    document.title = n ? `(${n}) ${down.value.length ? "[PANNE]" : "[DÉGRADÉE]"} ${pageTitle.value}` : pageTitle.value;
  },
  { immediate: true },
);
onBeforeUnmount(() => (document.title = pageTitle.value));

let previous = new Map<string, ApiSummary["health"]>();
watch(connectionId, () => (previous = new Map()));
watch(data, (list) => {
  if (!list) return;
  if (previous.size && canNotify.value === "granted") {
    for (const a of list) {
      if (a.health === "down" && previous.get(a.apiId) !== "down") {
        new Notification(`${a.apiId} en panne`, {
          body: a.healthReason ? REASON_LABEL[a.healthReason] : "Indisponible",
          tag: a.apiId,
        });
      }
    }
  }
  previous = new Map(list.map((a) => [a.apiId, a.health]));
});
</script>

<template>
  <div
    v-if="!isOverview && (down.length || degraded.length)"
    role="alert"
    class="border-b border-l-4"
    :class="
      down.length
        ? 'border-b-red-200 border-l-red-600 bg-red-50/95 dark:border-b-red-900/60 dark:bg-red-950/80'
        : 'border-b-amber-200 border-l-amber-500 bg-amber-50/95 dark:border-b-amber-900/60 dark:bg-amber-950/70'
    "
  >
    <div class="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-1.5 text-xs sm:px-6 lg:px-8">
      <Icon name="alert" class="h-4 w-4 shrink-0" :class="down.length ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'" />
      <template v-if="down.length">
        <strong class="text-red-800 dark:text-red-200">En panne :</strong>
        <RouterLink
          v-for="a in down"
          :key="a.apiId"
          :to="{ name: 'api', params: { apiId: a.apiId } }"
          class="font-medium text-red-800 underline decoration-red-400/70 underline-offset-2 hover:text-red-950 dark:text-red-200 dark:hover:text-white"
        >
          {{ a.apiId }}<span v-if="a.healthReason" class="font-normal opacity-90"> ({{ REASON_LABEL[a.healthReason] }})</span>
        </RouterLink>
      </template>
      <template v-if="degraded.length">
        <strong class="text-amber-800 dark:text-amber-200">Dégradée :</strong>
        <RouterLink
          v-for="a in degraded"
          :key="a.apiId"
          :to="{ name: 'api', params: { apiId: a.apiId } }"
          class="font-medium text-amber-800 underline decoration-amber-400/70 underline-offset-2 hover:text-amber-950 dark:text-amber-200 dark:hover:text-white"
        >
          {{ a.apiId }}<span v-if="a.healthReason" class="font-normal opacity-90"> ({{ REASON_LABEL[a.healthReason] }})</span>
        </RouterLink>
      </template>
      <div class="ml-auto flex items-center gap-3">
        <RouterLink
          :to="{ path: '/explorer', query: { status: 'errors' } }"
          class="font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
        >
          Voir les erreurs
        </RouterLink>
        <button
          v-if="canNotify === 'default'"
          type="button"
          class="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          @click="enableNotifications"
        >
          Activer les notifications
        </button>
      </div>
    </div>
  </div>
</template>
