<script setup lang="ts">
import { keepPreviousData, useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { admin } from "../lib/api";
import type { FreshservicePreviewInput, FsPreviewSample } from "../types";

// Aperçu fidèle : le ticket (ou le JSON Webhook) est construit par l'API avec le même code que l'envoi réel.
const props = defineProps<{ config: FreshservicePreviewInput }>();

const SAMPLES: { id: FsPreviewSample; label: string }[] = [
  { id: "down", label: "Panne" },
  { id: "degraded", label: "Dégradation" },
  { id: "rule", label: "Règle" },
  { id: "test", label: "Test" },
];
const sample = ref<FsPreviewSample>("down");

const snapshot = (v: FreshservicePreviewInput): FreshservicePreviewInput => JSON.parse(JSON.stringify(v));
const debounced = ref(snapshot(props.config));
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.config,
  (v) => {
    clearTimeout(timer);
    timer = setTimeout(() => (debounced.value = snapshot(v)), 350);
  },
  { deep: true },
);
onBeforeUnmount(() => clearTimeout(timer));

const q = useQuery({
  queryKey: ["freshservice-preview", sample, debounced],
  queryFn: () => admin.freshservicePreview(sample.value, debounced.value),
  placeholderData: keepPreviousData,
  retry: false,
});

const payload = computed(() => q.data.value?.payload);
const isWebhook = computed(() => q.data.value?.mode === "webhook");

const PRIORITY = ["", "Basse", "Moyenne", "Haute", "Urgente"];
const SCALE = ["", "Basse", "Moyenne", "Haute"];
const PRIORITY_CLS = [
  "",
  "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  "bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300",
  "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300",
  "bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300",
];

const num = (k: string) => {
  const v = payload.value?.[k];
  return typeof v === "number" ? v : 0;
};
const priority = computed(() => num(isWebhook.value ? "priority_num" : "priority"));
const urgency = computed(() => num(isWebhook.value ? "urgency_num" : "urgency"));
const impact = computed(() => num(isWebhook.value ? "impact_num" : "impact"));

const classification = computed(() => {
  const p: Record<string, unknown> = payload.value ?? {};
  const rows: [string, unknown][] = [
    ["Type", p.type ?? p.ticket_type],
    ["Catégorie", [p.category, p.sub_category, p.item_category].filter(Boolean).join(" › ")],
    ["Département", p.department_id],
    ["Espace de travail", p.workspace_id],
    ["Agent", p.responder_id],
    ["Groupe", p.group_id],
  ];
  return rows.filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => ({ k, v: String(v) }));
});

const customFields = computed(() => Object.entries((payload.value?.custom_fields as Record<string, unknown> | undefined) ?? {}));
const tags = computed(() => (Array.isArray(payload.value?.tags) ? (payload.value.tags as string[]) : []));

// La description HTML est affichée dans une iframe sandboxée (aucun script, origine isolée).
const descriptionDoc = computed(() => {
  const html = typeof payload.value?.description === "string" ? payload.value.description : "";
  return `<!doctype html><meta charset="utf-8"><style>body{font:13px/1.5 system-ui,sans-serif;color:#1e293b;margin:12px}ul{padding-left:18px;margin:6px 0}a{color:#0369a1}pre{white-space:pre-wrap}</style>${html}`;
});

const json = computed(() => JSON.stringify(payload.value ?? {}, null, 2));
</script>

<template>
  <div>
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Aperçu</span>
      <div class="inline-flex overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700" role="group" aria-label="Exemple d'événement">
        <button
          v-for="s in SAMPLES"
          :key="s.id"
          type="button"
          class="px-2 py-1 text-[11px] font-medium"
          :class="sample === s.id ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'"
          :aria-pressed="sample === s.id"
          @click="sample = s.id"
        >
          {{ s.label }}
        </button>
      </div>
    </div>

    <div v-if="q.error.value" class="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
      {{ q.error.value.message }}
    </div>

    <div v-else-if="payload" class="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900" :class="q.isFetching.value ? 'opacity-70' : ''">
      <div class="font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ q.data.value?.target }}</div>
      <div class="text-sm font-semibold text-slate-900 dark:text-white">{{ payload.subject }}</div>

      <div class="flex flex-wrap gap-1.5 text-[11px]">
        <span class="rounded px-1.5 py-0.5 font-medium" :class="PRIORITY_CLS[priority]">Priorité {{ PRIORITY[priority] }}</span>
        <span class="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-300">Urgence {{ SCALE[urgency] }}</span>
        <span class="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-300">Impact {{ SCALE[impact] }}</span>
        <span v-for="t in tags" :key="t" class="rounded bg-teal-50 px-1.5 py-0.5 font-mono text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">{{ t }}</span>
      </div>

      <dl v-if="classification.length || customFields.length" class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs">
        <template v-for="r in classification" :key="r.k">
          <dt class="text-slate-500 dark:text-slate-400">{{ r.k }}</dt>
          <dd class="text-slate-800 dark:text-slate-200">{{ r.v }}</dd>
        </template>
        <template v-for="[k, v] in customFields" :key="k">
          <dt class="font-mono text-slate-500 dark:text-slate-400">{{ k }}</dt>
          <dd class="font-mono text-slate-800 dark:text-slate-200">{{ JSON.stringify(v) }}</dd>
        </template>
      </dl>

      <iframe
        v-if="!isWebhook"
        :srcdoc="descriptionDoc"
        sandbox=""
        title="Description du ticket"
        class="h-56 w-full rounded-md border border-slate-200 bg-white dark:border-slate-700"
      />

      <details :open="isWebhook">
        <summary class="cursor-pointer text-[11px] font-medium text-slate-600 dark:text-slate-400">JSON envoyé</summary>
        <pre class="mt-1 max-h-64 overflow-auto rounded-md bg-slate-950 p-2.5 text-[11px] leading-relaxed text-slate-200">{{ json }}</pre>
      </details>
    </div>
    <p class="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">Données d'exemple. Le bouton « Envoyer un test » crée un vrai ticket (priorité basse).</p>
  </div>
</template>
