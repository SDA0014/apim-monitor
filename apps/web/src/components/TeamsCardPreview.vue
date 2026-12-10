<script setup lang="ts">
import { keepPreviousData, useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { admin } from "../lib/api";
import type { TeamsCardElement, TeamsChannelConfig, TeamsPreviewSample } from "../types";

// Aperçu fidèle : la carte est construite par l'API avec le même code que l'envoi réel.
const props = defineProps<{ config: TeamsChannelConfig }>();

const SAMPLES: { id: TeamsPreviewSample; label: string }[] = [
  { id: "down", label: "Panne" },
  { id: "degraded", label: "Dégradation" },
  { id: "resolved", label: "Rétablissement" },
  { id: "rule", label: "Règle" },
  { id: "change", label: "Changement" },
  { id: "test", label: "Test" },
];
const sample = ref<TeamsPreviewSample>("down");

// Anti-rebond : on ne redemande l'aperçu qu'après une courte pause de frappe.
const debounced = ref<TeamsChannelConfig>({ ...props.config, mentions: [...props.config.mentions] });
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => props.config,
  (v) => {
    clearTimeout(timer);
    timer = setTimeout(() => (debounced.value = { ...v, mentions: [...v.mentions] }), 350);
  },
  { deep: true },
);
onBeforeUnmount(() => clearTimeout(timer));

const q = useQuery({
  queryKey: ["teams-preview", sample, debounced],
  queryFn: () => admin.teamsPreview(sample.value, debounced.value),
  placeholderData: keepPreviousData,
  retry: false,
});

const card = computed(() => q.data.value?.attachments[0]?.content);

const COLOR: Record<string, string> = {
  Attention: "text-red-600 dark:text-red-400",
  Warning: "text-amber-600 dark:text-amber-400",
  Good: "text-emerald-600 dark:text-emerald-400",
  Accent: "text-indigo-600 dark:text-indigo-300",
};

function blockClass(el: TeamsCardElement) {
  return [
    el.weight === "Bolder" ? "font-semibold" : "",
    el.size === "Medium" ? "text-base" : el.size === "Small" ? "text-xs" : "text-sm",
    el.color ? (COLOR[el.color] ?? "") : el.isSubtle ? "text-slate-500 dark:text-slate-400" : "text-slate-800 dark:text-slate-200",
    el.separator ? "mt-1 border-t border-slate-200 pt-2 dark:border-slate-700" : "",
  ];
}

// Découpe le texte en segments pour afficher les <at>mentions</at> sans v-html.
function segments(text: string) {
  return text.split(/(<at>.*?<\/at>)/g).filter(Boolean).map((part) => {
    const m = /^<at>(.*)<\/at>$/.exec(part);
    return m ? { mention: true, text: `@${m[1]}` } : { mention: false, text: part };
  });
}
</script>

<template>
  <div>
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Aperçu</span>
      <div class="inline-flex flex-wrap overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700" role="group" aria-label="Exemple d'événement">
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

    <div class="rounded-xl bg-slate-100 p-3 dark:bg-slate-950/60" :class="q.isFetching.value ? 'opacity-70' : ''">
      <div class="mb-1.5 text-xs text-slate-500 dark:text-slate-400"><strong class="text-slate-700 dark:text-slate-300">Flux de travail</strong> · maintenant</div>
      <div v-if="q.error.value" class="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
        {{ q.error.value.message }}
      </div>
      <div v-else-if="card" class="space-y-2 rounded-lg border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <template v-for="(el, i) in card.body" :key="i">
          <p v-if="el.type === 'TextBlock'" class="whitespace-pre-line break-words" :class="blockClass(el)">
            <template v-for="(seg, j) in segments(el.text ?? '')" :key="j">
              <span v-if="seg.mention" class="font-semibold text-indigo-600 dark:text-indigo-300">{{ seg.text }}</span>
              <template v-else>{{ seg.text }}</template>
            </template>
          </p>
          <dl v-else-if="el.type === 'FactSet'" class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
            <template v-for="f in el.facts" :key="f.title">
              <dt class="font-semibold text-slate-800 dark:text-slate-200">{{ f.title }}</dt>
              <dd class="whitespace-pre-line text-slate-700 dark:text-slate-300">{{ f.value }}</dd>
            </template>
          </dl>
        </template>
        <div v-if="card.actions?.length" class="flex flex-wrap gap-2 pt-1">
          <span
            v-for="a in card.actions"
            :key="a.title"
            class="rounded-md border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 dark:border-slate-600 dark:text-slate-200"
            :title="a.url"
          >
            {{ a.title }}
          </span>
        </div>
      </div>
    </div>
    <p class="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
      Données d'exemple. Teams ajoute en plus sa propre mention « … used a Workflow template ».
    </p>
  </div>
</template>
