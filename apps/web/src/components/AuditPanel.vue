<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";
import { admin } from "../lib/api";
import type { AuditCategory, AuditStatus } from "../types";
import Icon from "./layout/Icon.vue";
import SearchBox from "./table/SearchBox.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import { useViewMode } from "../composables/useViewMode";

const category = ref<AuditCategory | "all">("all");
const status = ref<AuditStatus | "all">("all");
const q = ref("");
const page = ref(0);
const view = useViewMode("audit");
const pageSize = 50;
const expandedId = ref<string | null>(null);
const exportErr = ref("");
const exporting = ref(false);

watch([category, status, q], () => {
  page.value = 0;
});

const auditQ = useQuery({
  queryKey: ["admin-audit", category, status, q, page],
  queryFn: () =>
    admin.audit({
      category: category.value,
      status: status.value,
      q: q.value,
      limit: pageSize,
      offset: page.value * pageSize,
    }),
  refetchInterval: 30_000,
});

const CATEGORIES: { id: AuditCategory | "all"; label: string }[] = [
  { id: "all", label: "Toutes" },
  { id: "auth", label: "Connexions" },
  { id: "user", label: "Utilisateurs" },
  { id: "sso", label: "SSO" },
  { id: "threshold", label: "Seuils & Codes" },
  { id: "rule", label: "Règles" },
  { id: "maintenance", label: "Maintenances" },
  { id: "connection", label: "Sources Azure" },
  { id: "function_app", label: "Function Apps" },
  { id: "channel", label: "Canaux" },
  { id: "incident", label: "Incidents" },
  { id: "probe", label: "Sondes" },
  { id: "status_share", label: "Pages de statut" },
  { id: "config", label: "Export / import" },
];

const CAT_BADGE: Record<AuditCategory, { label: string; cls: string }> = {
  auth: { label: "Authentification", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300" },
  user: { label: "Utilisateurs", cls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300" },
  sso: { label: "SSO Entra", cls: "bg-violet-100 text-violet-800 dark:bg-violet-950/70 dark:text-violet-300" },
  threshold: { label: "Seuils & Codes", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300" },
  rule: { label: "Règles", cls: "bg-teal-100 text-teal-800 dark:bg-teal-950/70 dark:text-teal-300" },
  maintenance: { label: "Maintenance", cls: "bg-orange-100 text-orange-800 dark:bg-orange-950/70 dark:text-orange-300" },
  connection: { label: "Connexion", cls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  function_app: { label: "Function App", cls: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" },
  channel: { label: "Canal alerte", cls: "bg-cyan-100 text-cyan-800 dark:bg-cyan-950/70 dark:text-cyan-300" },
  incident: { label: "Incident", cls: "bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300" },
  probe: { label: "Sonde", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300" },
  status_share: { label: "Page de statut", cls: "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-950/70 dark:text-fuchsia-300" },
  config: { label: "Configuration", cls: "bg-lime-100 text-lime-800 dark:bg-lime-950/70 dark:text-lime-300" },
};

const items = computed(() => auditQ.data.value?.items ?? []);
const total = computed(() => auditQ.data.value?.total ?? 0);
const stats = computed(() => auditQ.data.value?.stats);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const fromIdx = computed(() => (total.value === 0 ? 0 : page.value * pageSize + 1));
const toIdx = computed(() => Math.min(total.value, (page.value + 1) * pageSize));

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

async function handleExport() {
  exportErr.value = "";
  exporting.value = true;
  try {
    await admin.downloadAuditCsv({ category: category.value, status: status.value, q: q.value });
  } catch (e) {
    exportErr.value = e instanceof Error ? e.message : "Erreur d'export";
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <section class="space-y-4">
    <!-- Bandeau d'indicateurs compact -->
    <div class="card-surface grid grid-cols-2 divide-y divide-slate-100 sm:grid-cols-4 sm:divide-x sm:divide-y-0 dark:divide-slate-800">
      <div class="px-4 py-3">
        <p class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Événements conservés</p>
        <p class="mt-0.5 font-mono text-xl font-semibold text-slate-900 dark:text-white">
          {{ stats ? stats.total.toLocaleString("fr-FR") : "—" }}
        </p>
      </div>
      <div class="px-4 py-3">
        <p class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Activité (24 h)</p>
        <p class="mt-0.5 font-mono text-xl font-semibold text-slate-900 dark:text-white">
          {{ stats ? stats.last24h.toLocaleString("fr-FR") : "—" }}
        </p>
      </div>
      <div class="px-4 py-3">
        <p class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Connexions réussies (24 h)</p>
        <p class="mt-0.5 font-mono text-xl font-semibold text-sky-600 dark:text-sky-400">
          {{ stats ? stats.logins24h.toLocaleString("fr-FR") : "—" }}
        </p>
      </div>
      <div class="px-4 py-3">
        <p class="text-[11px] font-medium text-slate-500 dark:text-slate-400">Échecs / refus (24 h)</p>
        <p
          class="mt-0.5 font-mono text-xl font-semibold"
          :class="(stats?.failures24h ?? 0) > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'"
        >
          {{ stats ? stats.failures24h.toLocaleString("fr-FR") : "—" }}
        </p>
      </div>
    </div>

    <!-- Barre de filtres & actions sur une seule ligne -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <SearchBox v-model="q" label="Rechercher dans le journal d'audit" placeholder="Utilisateur, action, cible…" />
        <select v-model="category" aria-label="Filtrer par catégorie" class="input-surface h-8 px-2.5 text-xs font-medium">
          <option v-for="cat in CATEGORIES" :key="cat.id" :value="cat.id">
            {{ cat.id === 'all' ? 'Toutes catégories' : cat.label }}
          </option>
        </select>
        <select v-model="status" aria-label="Filtrer par statut" class="input-surface h-8 px-2.5 text-xs font-medium">
          <option value="all">Tous statuts</option>
          <option value="ok">Succès</option>
          <option value="error">Échecs</option>
        </select>
      </div>

      <div class="flex items-center gap-2">
        <ViewToggle v-model="view" />
        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
          @click="auditQ.refetch()"
        >
          <span :class="auditQ.isFetching.value ? 'animate-spin' : ''"><Icon name="refresh" class="h-3.5 w-3.5" /></span>
          <span>Actualiser</span>
        </button>
        <button
          type="button"
          :disabled="exporting"
          class="inline-flex h-8 items-center gap-1.5 rounded-lg bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          @click="handleExport"
        >
          <Icon name="download" class="h-3.5 w-3.5" />
          <span>{{ exporting ? "Export…" : "CSV" }}</span>
        </button>
      </div>
    </div>
    <p v-if="exportErr" class="text-xs text-red-600 dark:text-red-400">{{ exportErr }}</p>

    <!-- Tableau du journal -->
    <div class="card-surface" :class="view === 'table' ? 'overflow-x-auto' : ''">
      <table v-if="view === 'table'" class="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
        <thead class="bg-slate-50/70 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:bg-slate-900/60 dark:text-slate-400">
          <tr>
            <th class="px-4 py-3">Date</th>
            <th class="px-4 py-3">Acteur</th>
            <th class="px-4 py-3">Catégorie</th>
            <th class="px-4 py-3">Action &amp; détail</th>
            <th class="px-4 py-3">Statut</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100 dark:divide-slate-800/70">
          <tr v-if="!items.length">
            <td colspan="5" class="px-4 py-8 text-center text-slate-400">
              {{ auditQ.isPending.value ? "Chargement du journal…" : "Aucun événement d'audit pour ces filtres." }}
            </td>
          </tr>
          <tr v-for="e in items" :key="e.id" class="align-top hover:bg-slate-50/50 dark:hover:bg-slate-900/40">
            <td class="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {{ fmtDate(e.at) }}
            </td>
            <td class="px-4 py-2.5">
              <p class="font-semibold text-slate-900 dark:text-white">
                {{ e.actorName }}
                <span class="ml-1 font-normal text-[10px] text-slate-400">({{ e.actorRole }})</span>
              </p>
              <p class="font-mono text-[11px] text-slate-400">
                {{ e.actorEmail ?? e.authMode }}<span v-if="e.ip"> · {{ e.ip }}</span>
              </p>
            </td>
            <td class="whitespace-nowrap px-4 py-2.5">
              <span class="rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="CAT_BADGE[e.category]?.cls">
                {{ CAT_BADGE[e.category]?.label ?? e.category }}
              </span>
            </td>
            <td class="px-4 py-2.5">
              <p class="font-medium text-slate-800 dark:text-slate-200">{{ e.summary }}</p>
              <div class="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <code class="font-mono">{{ e.action }}</code>
                <span v-if="e.targetName || e.targetId">· {{ e.targetName ?? e.targetId }}</span>
                <button
                  v-if="e.meta"
                  type="button"
                  class="text-sky-600 hover:underline dark:text-sky-400"
                  @click="expandedId = expandedId === e.id ? null : e.id"
                >
                  {{ expandedId === e.id ? "Masquer détails" : "Détails" }}
                </button>
              </div>
              <pre
                v-if="expandedId === e.id && e.meta"
                class="mt-2 max-w-xl overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
              >{{ JSON.stringify(e.meta, null, 2) }}</pre>
            </td>
            <td class="whitespace-nowrap px-4 py-3">
              <span
                class="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                :class="
                  e.status === 'ok'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
                    : 'bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300'
                "
              >
                {{ e.status === "ok" ? "OK" : "Échec" }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Vignettes -->
      <ul v-else class="grid gap-3 p-3 sm:grid-cols-2" aria-label="Journal d'audit">
        <li v-if="!items.length" class="col-span-full py-6 text-center text-xs text-slate-400">
          {{ auditQ.isPending.value ? "Chargement du journal…" : "Aucun événement d'audit pour ces filtres." }}
        </li>
        <li v-for="e in items" :key="e.id" class="flex min-w-0 flex-col gap-2 break-words rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="CAT_BADGE[e.category]?.cls">{{ CAT_BADGE[e.category]?.label ?? e.category }}</span>
            <span class="rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="e.status === 'ok' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300' : 'bg-red-100 text-red-800 dark:bg-red-950/70 dark:text-red-300'">{{ e.status === "ok" ? "OK" : "Échec" }}</span>
          </div>
          <p class="font-medium text-slate-800 dark:text-slate-200">{{ e.summary }}</p>
          <div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            <code class="break-all font-mono">{{ e.action }}</code>
            <span v-if="e.targetName || e.targetId" class="break-all">· {{ e.targetName ?? e.targetId }}</span>
            <button v-if="e.meta" type="button" class="text-sky-600 hover:underline dark:text-sky-400" @click="expandedId = expandedId === e.id ? null : e.id">{{ expandedId === e.id ? "Masquer détails" : "Détails" }}</button>
          </div>
          <pre v-if="expandedId === e.id && e.meta" class="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-2 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">{{ JSON.stringify(e.meta, null, 2) }}</pre>
          <div class="mt-auto text-[11px] text-slate-500 dark:text-slate-400">
            <span class="font-semibold text-slate-900 dark:text-white">{{ e.actorName }}</span> ({{ e.actorRole }})
            <span class="block break-all font-mono">{{ e.actorEmail ?? e.authMode }}<span v-if="e.ip"> · {{ e.ip }}</span></span>
            <span class="block font-mono">{{ fmtDate(e.at) }}</span>
          </div>
        </li>
      </ul>

      <!-- Pagination -->
      <div
        v-if="total > 0"
        class="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400"
      >
        <span>Affichage {{ fromIdx }}–{{ toIdx }} sur {{ total.toLocaleString("fr-FR") }}</span>
        <div class="flex items-center gap-2">
          <button
            type="button"
            :disabled="page === 0"
            class="rounded border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="page--"
          >
            Précédent
          </button>
          <span>Page {{ page + 1 }} / {{ totalPages }}</span>
          <button
            type="button"
            :disabled="page + 1 >= totalPages"
            class="rounded border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="page++"
          >
            Suivant
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
