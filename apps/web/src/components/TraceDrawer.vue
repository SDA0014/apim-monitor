<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import Icon from "./layout/Icon.vue";
import SlideOver from "./ui/SlideOver.vue";

const props = defineProps<{ correlationId: string | null }>();
const emit = defineEmits<{ close: [] }>();

const open = computed({
  get: () => Boolean(props.correlationId),
  set: (v: boolean) => {
    if (!v) emit("close");
  },
});

const q = useQuery({
  queryKey: computed(() => ["trace", connectionId.value, props.correlationId]),
  queryFn: () => api.trace(connectionId.value, props.correlationId!),
  enabled: computed(() => Boolean(connectionId.value && props.correlationId)),
  retry: false,
});

const copied = ref<"id" | "md" | "kql" | null>(null);
watch(() => props.correlationId, () => (copied.value = null));

async function copyText(kind: "id" | "md" | "kql", text: string) {
  await navigator.clipboard?.writeText(text);
  copied.value = kind;
  setTimeout(() => {
    if (copied.value === kind) copied.value = null;
  }, 1800);
}

async function copyId() {
  if (!props.correlationId) return;
  await copyText("id", props.correlationId);
}

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

async function copyMarkdown() {
  const req = q.data.value?.request;
  if (!req) return;
  const excs = q.data.value?.exceptions ?? [];
  const lines = [
    `### Trace APIM \`${req.correlationId}\``,
    `- **Date** : ${fmtTime(req.time)}`,
    `- **API / Opération** : \`${req.apiId}\` · \`${req.operation}\``,
    `- **Code APIM / Backend** : HTTP ${req.responseCode}${req.backendResponseCode !== null ? ` → ${req.backendResponseCode}` : ""}`,
    `- **Latence** : ${req.totalTimeMs} ms (Gateway ${req.gatewayTimeMs} ms · Backend ${req.backendTimeMs} ms)`,
    ...(req.subscription ? [`- **Consommateur APIM** : ${req.subscription}${req.product ? ` (${req.product})` : ""}`] : []),
    ...(req.callerIp ? [`- **IP appelant** : \`${req.callerIp}\``] : []),
    ...(req.errorReason || req.errorMessage ? [`- **Erreur (${req.errorSource ?? "Passerelle"})** : ${req.errorReason ?? ""} ${req.errorMessage ?? ""}`.trim()] : []),
    ...(excs.length ? ["", "**Exceptions backend** :", ...excs.map((e) => `- \`${e.type}\` (${e.app}${e.where ? ` · ${e.where}` : ""})`)] : []),
  ];
  await copyText("md", lines.join("\n"));
}

async function copyKql() {
  const corr = q.data.value?.request?.correlationId ?? props.correlationId;
  if (!corr) return;
  const kql = [
    "ApiManagementGatewayLogs",
    `| where CorrelationId == "${corr}"`,
    "| project TimeGenerated, ApiId, OperationId, Method, ResponseCode, BackendResponseCode, TotalTime, BackendTime, CallerIpAddress, ApimSubscriptionId, ProductId, LastErrorSource, LastErrorReason, LastErrorMessage",
    "| order by TimeGenerated desc",
  ].join("\n");
  await copyText("kql", kql);
}

const spanColor = (source: "apim" | "function_app" | "dependency", ok: boolean) => {
  if (!ok) return "bg-red-500";
  if (source === "apim") return "bg-indigo-500";
  if (source === "function_app") return "bg-sky-500";
  return "bg-teal-500";
};

const totalSpanMs = computed(() => Math.max(1, q.data.value?.request?.totalTimeMs ?? 1));
const fmtTime = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "medium" });
const codeBadge = (code: number) =>
  code >= 500
    ? "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300"
    : code >= 400
      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300"
      : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300";
</script>

<template>
  <SlideOver
    v-model:open="open"
    :title="q.data.value?.request ? q.data.value.request.operation : 'Trace bout-en-bout'"
    :subtitle="correlationId ?? undefined"
  >
    <div v-if="q.isPending.value" class="space-y-3">
      <div class="h-16 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
      <div class="h-44 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
    </div>

    <div v-else-if="q.error.value" class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
      Impossible de charger la trace : {{ q.error.value.message }}
    </div>

    <div v-else-if="q.data.value && !q.data.value.found" class="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
      Aucune requête trouvée avec le CorrelationId <code class="font-mono text-xs">{{ correlationId }}</code> sur les 7 derniers jours.
    </div>

    <div v-else-if="q.data.value?.request" class="space-y-5">
      <div class="flex flex-wrap items-center gap-2">
        <span class="rounded-md px-2 py-0.5 font-mono text-xs font-semibold" :class="codeBadge(q.data.value.request.responseCode)">
          APIM {{ q.data.value.request.responseCode }}
        </span>
        <span
          v-if="q.data.value.request.backendResponseCode !== null"
          class="rounded-md px-2 py-0.5 font-mono text-xs font-medium"
          :class="codeBadge(q.data.value.request.backendResponseCode)"
        >
          Backend {{ q.data.value.request.backendResponseCode }}
        </span>
        <span class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700 dark:bg-slate-800 dark:text-slate-300">
          {{ q.data.value.request.apiId }}
        </span>
        <span
          v-if="q.data.value.request.callerIp"
          class="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"
        >
          IP {{ q.data.value.request.callerIp }}
        </span>
        <span
          v-if="q.data.value.request.subscription"
          class="rounded-md bg-indigo-50 px-2 py-0.5 font-mono text-xs text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
        >
          {{ q.data.value.request.subscription }}<template v-if="q.data.value.request.product"> · {{ q.data.value.request.product }}</template>
        </span>
        <div class="ml-auto flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            @click="copyId"
          >
            <Icon :name="copied === 'id' ? 'check' : 'copy'" class="h-3 w-3" />
            {{ copied === "id" ? "Copié" : "ID" }}
          </button>
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            @click="copyMarkdown"
          >
            <Icon :name="copied === 'md' ? 'check' : 'copy'" class="h-3 w-3" />
            {{ copied === "md" ? "Markdown copié" : "Copier Markdown" }}
          </button>
          <button
            type="button"
            class="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            @click="copyKql"
          >
            <Icon :name="copied === 'kql' ? 'check' : 'terminal'" class="h-3 w-3" />
            {{ copied === "kql" ? "KQL copié" : "Copier KQL" }}
          </button>
          <span class="text-xs tabular-nums text-slate-500 dark:text-slate-400">
            {{ fmtTime(q.data.value.request.time) }}
          </span>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xs text-slate-500 dark:text-slate-400">Durée totale</div>
          <div class="mt-0.5 text-lg font-semibold tabular-nums">{{ q.data.value.request.totalTimeMs }} ms</div>
        </div>
        <div class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xs text-slate-500 dark:text-slate-400">Passerelle APIM</div>
          <div class="mt-0.5 text-lg font-semibold tabular-nums text-indigo-600 dark:text-indigo-400">{{ q.data.value.request.gatewayTimeMs }} ms</div>
        </div>
        <div class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xs text-slate-500 dark:text-slate-400">Backend</div>
          <div class="mt-0.5 text-lg font-semibold tabular-nums text-sky-600 dark:text-sky-400">{{ q.data.value.request.backendTimeMs }} ms</div>
        </div>
        <div class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
          <div class="text-xs text-slate-500 dark:text-slate-400">Payloads req / rép</div>
          <div class="mt-1 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-200">
            {{ fmtBytes(q.data.value.request.requestSize) }} / {{ fmtBytes(q.data.value.request.responseSize) }}
          </div>
        </div>
      </div>

      <div
        v-if="q.data.value.request.errorReason || q.data.value.request.errorMessage"
        class="rounded-lg border border-red-200 bg-red-50/70 p-3.5 text-xs dark:border-red-900/80 dark:bg-red-950/50"
      >
        <div class="font-semibold text-red-800 dark:text-red-300">
          Erreur détectée · {{ q.data.value.request.errorSource ?? "Passerelle" }}
          <span v-if="q.data.value.request.errorReason">({{ q.data.value.request.errorReason }})</span>
        </div>
        <p v-if="q.data.value.request.errorMessage" class="mt-1 font-mono text-[11px] leading-relaxed text-red-700 dark:text-red-200">
          {{ q.data.value.request.errorMessage }}
        </p>
      </div>

      <!-- Waterfall temporel -->
      <section aria-label="Chronologie d'exécution">
        <div class="mb-2 flex items-center justify-between">
          <h3 class="text-sm font-semibold text-slate-900 dark:text-white">Waterfall bout-en-bout</h3>
          <div class="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
            <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-indigo-500" />APIM</span>
            <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-sky-500" />Function App</span>
            <span class="flex items-center gap-1"><span class="h-2 w-2 rounded-xs bg-teal-500" />Dépendance</span>
          </div>
        </div>

        <ul class="space-y-2.5">
          <li v-for="s in q.data.value.spans" :key="s.id" class="rounded-lg border border-slate-200/80 p-2.5 dark:border-slate-800">
            <div class="flex items-center justify-between gap-2 text-xs">
              <div class="min-w-0">
                <span class="font-medium text-slate-900 dark:text-slate-100">{{ s.name }}</span>
                <span v-if="s.type" class="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                  {{ s.type }}
                </span>
                <span v-if="s.target" class="block truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ s.target }}</span>
              </div>
              <span class="shrink-0 font-mono text-xs font-medium tabular-nums" :class="s.ok ? 'text-slate-700 dark:text-slate-200' : 'text-red-600 dark:text-red-400'">
                {{ s.durationMs }} ms
              </span>
            </div>

            <div class="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                class="absolute top-0 h-full rounded-full"
                :class="spanColor(s.source, s.ok)"
                :style="{
                  left: `${Math.min(95, (s.offsetMs / totalSpanMs) * 100)}%`,
                  width: `${Math.max(2, Math.min(100 - (s.offsetMs / totalSpanMs) * 100, (s.durationMs / totalSpanMs) * 100))}%`,
                }"
              />
            </div>

            <p v-if="s.detail" class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{{ s.detail }}</p>
          </li>
        </ul>
      </section>

      <section v-if="q.data.value.exceptions.length" aria-label="Exceptions Application Insights">
        <h3 class="mb-2 text-sm font-semibold text-slate-900 dark:text-white">Exceptions backend corrélées</h3>
        <ul class="space-y-2">
          <li
            v-for="(ex, idx) in q.data.value.exceptions"
            :key="idx"
            class="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs dark:border-amber-900/70 dark:bg-amber-950/40"
          >
            <div class="font-mono font-semibold text-amber-900 dark:text-amber-200">{{ ex.type }}</div>
            <div class="mt-0.5 text-slate-600 dark:text-slate-400">
              {{ ex.app }}<template v-if="ex.where"> · méthode <code class="font-mono">{{ ex.where }}</code></template>
            </div>
          </li>
        </ul>
      </section>
    </div>
  </SlideOver>
</template>
