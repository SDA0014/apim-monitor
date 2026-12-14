<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, ref, useTemplateRef, watch } from "vue";
import { useRouter } from "vue-router";
import { api } from "../../lib/api";
import { connectionId } from "../../lib/connection";
import { paletteOpen } from "../../lib/shell";
import type { Health } from "../../types";
import Icon from "./Icon.vue";

type Item = { id: string; label: string; hint: string; group: "APIs" | "Pages" | "Action"; to: string; health?: Health };

const router = useRouter();
const input = useTemplateRef<HTMLInputElement>("input");
const query = ref("");
const active = ref(0);
let opener: HTMLElement | null = null;

const overview = useQuery({
  queryKey: ["overview", connectionId, "1h"],
  queryFn: () => api.overview(connectionId.value, "1h"),
  enabled: computed(() => Boolean(connectionId.value)),
});

const PAGES: Item[] = [
  { id: "p-overview", label: "Vue d'ensemble", hint: "Page", group: "Pages", to: "/" },
  { id: "p-status", label: "Statut Métier / Mode TV", hint: "Météo 7 jours", group: "Pages", to: "/status" },
  { id: "p-topology", label: "Topologie", hint: "Carte des dépendances", group: "Pages", to: "/topology" },
  { id: "p-explorer", label: "Explorateur de requêtes", hint: "Logs & traces", group: "Pages", to: "/explorer" },
  { id: "p-incidents", label: "Incidents", hint: "Page", group: "Pages", to: "/incidents" },
  { id: "p-changes", label: "Changements", hint: "Journal Azure", group: "Pages", to: "/changes" },
  { id: "p-admin", label: "Administration", hint: "Connexions & seuils", group: "Pages", to: "/admin" },
  { id: "p-help", label: "Aide", hint: "Documentation", group: "Pages", to: "/aide" },
];
const SEVERITY: Record<Health, number> = { down: 0, degraded: 1, unknown: 2, ok: 3 };

const apis = computed<Item[]>(() =>
  [...(overview.data.value ?? [])]
    .sort((a, b) => SEVERITY[a.health] - SEVERITY[b.health] || a.apiId.localeCompare(b.apiId))
    .map((a) => ({ id: `a-${a.apiId}`, label: a.apiId, hint: "API", group: "APIs" as const, to: `/apis/${encodeURIComponent(a.apiId)}`, health: a.health })),
);

const CORR_RE = /^[\w.\-]{8,128}$/;
const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const results = computed(() => {
  const raw = query.value.trim();
  const q = norm(raw);
  const all = [...apis.value, ...PAGES];
  const filtered = q ? all.filter((i) => norm(`${i.label} ${i.hint}`).includes(q)) : all;
  if (raw && CORR_RE.test(raw) && !filtered.some((i) => i.label === raw)) {
    filtered.unshift({
      id: "trace-direct",
      label: `Inspecter la trace ${raw}`,
      hint: "Ouvrir dans l'Explorateur",
      group: "Action",
      to: `/explorer?trace=${encodeURIComponent(raw)}&status=all&q=${encodeURIComponent(raw)}`,
    });
  }
  return filtered;
});

const DOT: Record<Health, string> = { ok: "bg-emerald-500", degraded: "bg-amber-500", down: "bg-red-500", unknown: "bg-slate-400" };
const HEALTH_LABEL: Record<Health, string> = { ok: "OK", degraded: "Dégradée", down: "En panne", unknown: "Sans trafic" };
const optionId = (i: number) => `palette-opt-${i}`;

watch(query, () => (active.value = 0));
watch(active, (i) => nextTick(() => document.getElementById(optionId(i))?.scrollIntoView({ block: "nearest" })));

watch(paletteOpen, async (open) => {
  if (open) {
    opener = document.activeElement as HTMLElement | null;
    query.value = "";
    active.value = 0;
    await nextTick();
    input.value?.focus();
  } else {
    await nextTick();
    opener?.focus?.();
    opener = null;
  }
});

function close() {
  paletteOpen.value = false;
}
function go(item: Item | undefined) {
  if (!item) return;
  close();
  router.push(item.to);
}
function onKey(e: KeyboardEvent) {
  const n = results.value.length;
  if (e.key === "Escape") return void (e.preventDefault(), close());
  if (e.key === "Tab") return e.preventDefault();
  if (e.key === "ArrowDown") return void (e.preventDefault(), (active.value = n ? (active.value + 1) % n : 0));
  if (e.key === "ArrowUp") return void (e.preventDefault(), (active.value = n ? (active.value - 1 + n) % n : 0));
  if (e.key === "Home") return void (e.preventDefault(), (active.value = 0));
  if (e.key === "End") return void (e.preventDefault(), (active.value = Math.max(0, n - 1)));
  if (e.key === "Enter") return void (e.preventDefault(), go(results.value[active.value]));
}
</script>

<template>
  <Teleport to="body">
    <div v-if="paletteOpen" class="fixed inset-0 z-50 flex items-start justify-center bg-slate-950/60 p-4 pt-[12vh] backdrop-blur-[2px]" @mousedown.self="close">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Recherche rapide"
        class="w-full max-w-xl overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        @keydown="onKey"
      >
        <div class="flex items-center gap-3 border-b border-slate-200 px-4 dark:border-slate-800">
          <span class="text-slate-400"><Icon name="search" /></span>
          <input
            ref="input"
            v-model="query"
            type="text"
            role="combobox"
            aria-label="Rechercher une API, une page ou un CorrelationId"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="palette-list"
            :aria-activedescendant="results.length ? optionId(active) : undefined"
            placeholder="Rechercher une API, une page ou coller un CorrelationId…"
            autocomplete="off"
            spellcheck="false"
            class="h-12 flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-white dark:placeholder:text-slate-500"
          />
          <kbd class="rounded border border-slate-200 px-1.5 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">Échap</kbd>
        </div>

        <ul id="palette-list" role="listbox" aria-label="Résultats" class="max-h-80 overflow-y-auto p-2">
          <template v-for="(r, i) in results" :key="r.id">
            <li
              v-if="i === 0 || results[i - 1]!.group !== r.group"
              role="presentation"
              aria-hidden="true"
              class="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500"
            >
              {{ r.group }}
            </li>
            <li
              :id="optionId(i)"
              role="option"
              :aria-selected="i === active"
              class="flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm"
              :class="i === active ? 'bg-sky-50 text-sky-900 dark:bg-sky-950/70 dark:text-sky-200' : 'text-slate-700 dark:text-slate-300'"
              @mousemove="active = i"
              @click="go(r)"
            >
              <span v-if="r.health" class="h-2 w-2 shrink-0 rounded-full" :class="DOT[r.health]" aria-hidden="true" />
              <Icon v-else :name="r.group === 'Action' ? 'terminal' : 'chevron'" class="h-3.5 w-3.5 opacity-70" />
              <span class="flex-1 truncate font-medium">{{ r.label }}</span>
              <span v-if="r.health && r.health !== 'ok'" class="text-xs text-slate-500 dark:text-slate-400">{{ HEALTH_LABEL[r.health] }}</span>
              <span v-else class="text-xs text-slate-400 dark:text-slate-500">{{ r.hint }}</span>
            </li>
          </template>
        </ul>

        <p v-if="!results.length" class="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400" role="status">
          Aucun résultat pour « {{ query }} »
        </p>

        <footer class="flex gap-4 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400" aria-hidden="true">
          <span><kbd class="font-sans">↑↓</kbd> naviguer</span>
          <span><kbd class="font-sans">↵</kbd> ouvrir</span>
          <span><kbd class="font-sans">Échap</kbd> fermer</span>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
