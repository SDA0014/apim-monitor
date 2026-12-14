<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink } from "vue-router";
import HealthBadge from "../components/HealthBadge.vue";
import Icon from "../components/layout/Icon.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import { reasonLabel } from "../lib/health";
import { livePaused, tvFullscreen } from "../lib/shell";

const isFullscreen = tvFullscreen;

const q = useQuery({
  queryKey: ["status-page", connectionId],
  queryFn: () => api.statusPage(connectionId.value),
  enabled: computed(() => Boolean(connectionId.value)),
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});

const statusBanner = computed(() => {
  const s = q.data.value?.overallStatus;
  if (s === "major_outage") {
    return {
      title: "Incident majeur en cours",
      subtitle: "Une ou plusieurs API sont actuellement indisponibles.",
      cls: "border-red-300 bg-red-600 text-white dark:border-red-800 dark:bg-red-900",
    };
  }
  if (s === "degraded") {
    return {
      title: "Performances dégradées",
      subtitle: "Des ralentissements ou anomalies sont détectés sur certains services.",
      cls: "border-amber-300 bg-amber-500 text-white dark:border-amber-800 dark:bg-amber-800",
    };
  }
  if (s === "maintenance") {
    return {
      title: "Maintenance programmée en cours",
      subtitle: "Une intervention est en cours sur la plateforme.",
      cls: "border-sky-300 bg-sky-600 text-white dark:border-sky-800 dark:bg-sky-900",
    };
  }
  return {
    title: "Tous les systèmes sont opérationnels",
    subtitle: "Aucune perturbation détectée sur les API supervisées.",
    cls: "border-emerald-300 bg-emerald-600 text-white dark:border-emerald-800 dark:bg-emerald-900",
  };
});

function toggleTvMode() {
  if (typeof document === "undefined") return;
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function onFsChange() {
  isFullscreen.value = Boolean(document.fullscreenElement);
}
onMounted(() => document.addEventListener("fullscreenchange", onFsChange));
onBeforeUnmount(() => {
  document.removeEventListener("fullscreenchange", onFsChange);
  isFullscreen.value = false;
});

const dayBarColor = (s: "ok" | "degraded" | "down" | "no_data") => {
  if (s === "down") return "bg-red-500 hover:bg-red-600";
  if (s === "degraded") return "bg-amber-500 hover:bg-amber-600";
  if (s === "no_data") return "bg-slate-200 dark:bg-slate-800";
  return "bg-emerald-500 hover:bg-emerald-600";
};

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const fmtWeekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
const fmtDay =(ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Statut des services</h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Vue métier & Mode Écran TV — Historique de disponibilité sur les 7 derniers jours.
      </p>
    </div>
    <button
      type="button"
      class="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      @click="toggleTvMode"
    >
      <Icon name="monitor" class="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
      {{ isFullscreen ? "Quitter le mode TV" : "Mode Écran TV" }}
    </button>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="q.isPending.value" :rows="4" height="h-64" />
  <div v-else-if="q.error.value" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ q.error.value.message }}
  </div>

  <div v-else-if="q.data.value" class="space-y-6">
    <!-- Bandeau météo global -->
    <section class="rounded-2xl border p-6 shadow-sm" :class="statusBanner.cls">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div class="text-xs font-semibold uppercase tracking-wider opacity-85">{{ q.data.value.connectionName }}</div>
          <h2 class="mt-1 text-2xl font-bold tracking-tight">{{ statusBanner.title }}</h2>
          <p class="mt-1 text-sm opacity-90">{{ statusBanner.subtitle }}</p>
        </div>
        <div class="rounded-xl bg-white/15 px-4 py-3 text-right backdrop-blur-xs">
          <div class="text-xs uppercase tracking-wider opacity-85">Disponibilité 7 j</div>
          <div class="text-3xl font-bold tabular-nums">{{ (q.data.value.globalAvailability7d * 100).toFixed(2) }} %</div>
          <div class="text-xs opacity-85">Objectif SLO {{ (q.data.value.sloTarget * 100).toFixed(2) }} %</div>
        </div>
      </div>
    </section>

    <!-- Maintenances actives ou planifiées -->
    <section v-if="q.data.value.maintenances.length" class="card-surface border-sky-200 bg-sky-50/50 p-4 dark:border-sky-900 dark:bg-sky-950/30">
      <h2 class="mb-2 flex items-center gap-2 text-sm font-semibold text-sky-900 dark:text-sky-200">
        <Icon name="clock" class="h-4 w-4" />
        Fenêtres de maintenance ({{ q.data.value.maintenances.length }})
      </h2>
      <ul class="space-y-1.5 text-xs">
        <li v-for="m in q.data.value.maintenances" :key="m.id" class="flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-slate-300">
          <span>
            <span class="mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase" :class="m.active ? 'bg-sky-600 text-white' : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'">
              {{ m.active ? "En cours" : "Planifiée" }}
            </span>
            <strong>{{ m.apiId ?? "Toutes les API" }}</strong> · {{ m.reason }}
          </span>
          <span class="tabular-nums text-slate-500 dark:text-slate-400">{{ fmtDate(m.startsAt) }} → {{ fmtDate(m.endsAt) }}</span>
        </li>
      </ul>
    </section>

    <!-- Liste des services avec frise 7 jours -->
    <section class="card-surface overflow-hidden divide-y divide-slate-100 dark:divide-slate-800">
      <div class="flex items-center justify-between bg-slate-50/70 px-5 py-2 text-[11px] font-medium text-slate-500 dark:bg-slate-950/40 dark:text-slate-400">
        <span>Services supervisés ({{ q.data.value.apis.length }})</span>
        <span>Une barre = un jour · du plus ancien au plus récent (survol : détail)</span>
      </div>
      <div v-for="a in q.data.value.apis" :key="a.apiId" class="px-5 py-3.5">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2.5">
            <RouterLink :to="{ name: 'api', params: { apiId: a.apiId } }" class="font-mono text-sm font-semibold text-slate-900 hover:text-sky-600 dark:text-white dark:hover:text-sky-400">
              {{ a.apiId }}
            </RouterLink>
            <HealthBadge :health="a.health" :reason="a.healthReason" />
            <span
              v-if="a.inMaintenance"
              class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300"
            >
              En maintenance
            </span>
          </div>
          <div class="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
            <span class="tabular-nums">Dispo 7 j : <strong class="text-slate-900 dark:text-white">{{ ((a.availabilityPeriod ?? a.availability7d) * 100).toFixed(2) }} %</strong></span>
            <span class="tabular-nums">p95 : <strong class="text-slate-900 dark:text-white">{{ a.p95Ms }} ms</strong></span>
          </div>
        </div>

        <!-- Barres de statut 7 jours -->
        <div class="mt-2.5 grid grid-cols-7 gap-1.5" role="list" :aria-label="`Historique 7 jours pour ${a.apiId}`">
          <div
            v-for="d in a.days"
            :key="d.date"
            role="listitem"
            class="group relative h-5 rounded-md transition-colors"
            :class="dayBarColor(d.status)"
            :title="`${fmtDay(d.date)} · ${(d.availability * 100).toFixed(2)} % (${d.requests.toLocaleString('fr-FR')} req, ${d.errors} 5xx)`"
          />
        </div>
        <div class="mt-1 grid grid-cols-7 gap-1.5 text-center text-[10px] text-slate-400 dark:text-slate-500" aria-hidden="true">
          <span v-for="d in a.days" :key="d.date" class="truncate">{{ fmtWeekday(d.date) }}</span>
        </div>
      </div>
    </section>

    <!-- Incidents ouverts -->
    <section v-if="q.data.value.openIncidents.length" class="card-surface p-5">
      <div class="mb-3 flex items-center justify-between">
        <h2 class="text-sm font-semibold text-slate-900 dark:text-white">Incidents en cours</h2>
        <RouterLink to="/incidents" class="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">Voir tous les incidents →</RouterLink>
      </div>
      <ul class="space-y-2 text-xs">
        <li v-for="inc in q.data.value.openIncidents" :key="inc.id" class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 dark:border-red-900/60 dark:bg-red-950/30">
          <span>
            <strong class="font-mono text-slate-900 dark:text-white">{{ inc.apiId }}</strong>
            · {{ reasonLabel(inc.reason) }}
          </span>
          <span class="tabular-nums text-slate-500 dark:text-slate-400">Depuis {{ fmtDate(inc.startedAt) }}</span>
        </li>
      </ul>
    </section>
  </div>
</template>
