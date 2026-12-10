<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { api } from "../lib/api";
import { CHANGE_LABEL, whereOf } from "../lib/changes";
import { connectionId } from "../lib/connection";
import { reasonLabel } from "../lib/health";
import Icon from "./layout/Icon.vue";
import SlideOver from "./ui/SlideOver.vue";

const props = defineProps<{ incidentId: string | null }>();
const emit = defineEmits<{ close: [] }>();

const open = computed({
  get: () => Boolean(props.incidentId),
  set: (v: boolean) => {
    if (!v) emit("close");
  },
});

const q = useQuery({
  queryKey: computed(() => ["incident-report", connectionId.value, props.incidentId]),
  queryFn: () => api.incidentReport(connectionId.value, props.incidentId!),
  enabled: computed(() => Boolean(connectionId.value && props.incidentId)),
});

const copied = ref(false);
watch(() => props.incidentId, () => (copied.value = false));

async function copyMarkdown() {
  const md = q.data.value?.markdown;
  if (!md) return;
  await navigator.clipboard?.writeText(md);
  copied.value = true;
  setTimeout(() => (copied.value = false), 1800);
}

function downloadMd() {
  const r = q.data.value;
  if (!r) return;
  const blob = new Blob([r.markdown], { type: "text/markdown;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `postmortem-${r.incident.apiId}-${r.incident.startedAt.slice(0, 10)}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}
</script>

<template>
  <SlideOver
    v-model:open="open"
    :title="q.data.value ? `Post-Mortem · ${q.data.value.incident.apiId}` : 'Rapport d\'incident'"
    :subtitle="q.data.value ? `Durée ${q.data.value.durationMinutes} min · ${reasonLabel(q.data.value.incident.reason)}` : undefined"
  >
    <div v-if="q.isPending.value" class="space-y-3">
      <div class="h-20 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
      <div class="h-44 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" />
    </div>

    <div v-else-if="q.error.value" class="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
      Erreur : {{ q.error.value.message }}
    </div>

    <div v-else-if="q.data.value" class="space-y-5">
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          @click="copyMarkdown"
        >
          <Icon :name="copied ? 'check' : 'copy'" class="h-3.5 w-3.5" />
          {{ copied ? "Markdown copié" : "Copier Markdown" }}
        </button>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          @click="downloadMd"
        >
          <Icon name="download" class="h-3.5 w-3.5" />
          Télécharger .md
        </button>
      </div>

      <section v-if="q.data.value.correlatedChanges.length" class="space-y-1.5">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Changements corrélés (1 h avant)</h3>
        <ul class="space-y-1 text-xs">
          <li v-for="c in q.data.value.correlatedChanges" :key="c.id" class="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
            <strong>{{ CHANGE_LABEL[c.kind] }}</strong> · {{ whereOf(c) }} ({{ new Date(c.time).toLocaleTimeString("fr-FR") }})
          </li>
        </ul>
      </section>

      <section v-if="q.data.value.topExceptions.length" class="space-y-1.5">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Exceptions backend</h3>
        <ul class="space-y-1 text-xs">
          <li v-for="(e, i) in q.data.value.topExceptions" :key="i" class="flex justify-between rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
            <span class="font-mono">{{ e.type }}</span>
            <span class="font-semibold tabular-nums">{{ e.count }}×</span>
          </li>
        </ul>
      </section>

      <section v-if="q.data.value.sampleTraces.length" class="space-y-1.5">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Traces d'exemple</h3>
        <ul class="space-y-1 text-xs">
          <li v-for="t in q.data.value.sampleTraces" :key="t.correlationId" class="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
            <span class="truncate font-mono">{{ t.operation }} ({{ t.responseCode }})</span>
            <RouterLink
              :to="{ path: '/explorer', query: { trace: t.correlationId, status: 'all' } }"
              class="shrink-0 font-mono text-sky-700 underline dark:text-sky-400"
            >
              {{ t.correlationId.slice(0, 8) }}…
            </RouterLink>
          </li>
        </ul>
      </section>

      <details class="group rounded-xl border border-slate-200 dark:border-slate-800">
        <summary class="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <span class="inline-flex items-center gap-1.5">
            <Icon name="chevron" class="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
            Aperçu Markdown brut
          </span>
          <span class="font-normal normal-case tracking-normal text-slate-400 group-open:hidden">Afficher</span>
        </summary>
        <pre class="max-h-72 overflow-auto border-t border-slate-200 bg-slate-50 p-3.5 font-mono text-[11px] leading-relaxed text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">{{ q.data.value.markdown }}</pre>
      </details>
    </div>
  </SlideOver>
</template>
