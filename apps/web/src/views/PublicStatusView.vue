<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRoute } from "vue-router";
import HealthBadge from "../components/HealthBadge.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import { api } from "../lib/api";
import { reasonLabel } from "../lib/health";

// Page de statut publique (lien partagé, sans authentification) : lecture seule, aucun lien interne.
const route = useRoute();
const token = computed(() => String(route.params.token ?? ""));

const q = useQuery({
  queryKey: ["public-status", token],
  queryFn: () => api.publicStatus(token.value),
  enabled: computed(() => token.value.length > 0),
  refetchInterval: 60_000,
  retry: false,
});

const days = computed(() => q.data.value?.daysWindow ?? 30);
const availability = computed(() => q.data.value?.globalAvailabilityPeriod ?? q.data.value?.globalAvailability7d ?? 0);

const statusBanner = computed(() => {
  const s = q.data.value?.overallStatus;
  if (s === "major_outage") return { title: "Incident majeur en cours", cls: "bg-red-600 text-white dark:bg-red-900" };
  if (s === "degraded") return { title: "Performances dégradées", cls: "bg-amber-500 text-white dark:bg-amber-800" };
  if (s === "maintenance") return { title: "Maintenance programmée en cours", cls: "bg-sky-600 text-white dark:bg-sky-900" };
  return { title: "Tous les systèmes sont opérationnels", cls: "bg-emerald-600 text-white dark:bg-emerald-900" };
});

const dayBarColor = (s: "ok" | "degraded" | "down" | "no_data") => {
  if (s === "down") return "bg-red-500";
  if (s === "degraded") return "bg-amber-500";
  if (s === "no_data") return "bg-slate-200 dark:bg-slate-800";
  return "bg-emerald-500";
};

const pct = (v: number) => `${(v * 100).toFixed(2)} %`;
const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const fmtDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
</script>

<template>
  <main class="mx-auto min-h-screen max-w-4xl px-4 py-8 sm:px-6">
    <SkeletonBlock v-if="q.isPending.value" :rows="4" height="h-64" />

    <div
      v-else-if="q.error.value"
      class="rounded-xl border border-red-200 bg-red-50 p-6 text-center text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
    >
      Ce lien de statut est invalide ou a expiré.
    </div>

    <div v-else-if="q.data.value" class="space-y-6">
      <header>
        <div class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">{{ q.data.value.shareLabel }}</div>
        <h1 class="mt-1 text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">{{ q.data.value.connectionName }}</h1>
        <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Mis à jour le {{ fmtDate(q.data.value.generatedAt) }}</p>
      </header>

      <section class="rounded-2xl p-6 shadow-sm" :class="statusBanner.cls">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <h2 class="text-xl font-bold tracking-tight">{{ statusBanner.title }}</h2>
          <div class="text-right">
            <div class="text-xs uppercase tracking-wider opacity-85">Disponibilité {{ days }} j</div>
            <div class="text-2xl font-bold tabular-nums">{{ pct(availability) }}</div>
            <div class="text-xs opacity-85">Objectif {{ pct(q.data.value.sloTarget) }}</div>
          </div>
        </div>
      </section>

      <section v-if="q.data.value.maintenances.length" class="card-surface p-4">
        <h2 class="mb-2 text-sm font-semibold text-slate-900 dark:text-white">Maintenances</h2>
        <ul class="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
          <li v-for="m in q.data.value.maintenances" :key="m.id" class="flex flex-wrap justify-between gap-2">
            <span><strong>{{ m.apiId ?? "Tous les services" }}</strong> · {{ m.reason }}</span>
            <span class="tabular-nums text-slate-500 dark:text-slate-400">{{ fmtDate(m.startsAt) }} → {{ fmtDate(m.endsAt) }}</span>
          </li>
        </ul>
      </section>

      <section class="card-surface divide-y divide-slate-100 overflow-hidden dark:divide-slate-800">
        <div class="flex justify-between bg-slate-50/70 px-5 py-2 text-[11px] font-medium text-slate-500 dark:bg-slate-950/40 dark:text-slate-400">
          <span>Services ({{ q.data.value.apis.length }})</span>
          <span>Il y a {{ days }} jours → Aujourd'hui</span>
        </div>
        <div v-for="a in q.data.value.apis" :key="a.apiId" class="px-5 py-3.5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-2.5">
              <span class="font-mono text-sm font-semibold text-slate-900 dark:text-white">{{ a.apiId }}</span>
              <HealthBadge :health="a.health" :reason="a.healthReason" />
              <span v-if="a.inMaintenance" class="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">
                En maintenance
              </span>
            </div>
            <span class="text-xs tabular-nums text-slate-500 dark:text-slate-400">
              {{ pct(a.availabilityPeriod ?? a.availability7d) }}
            </span>
          </div>
          <div class="mt-2.5 flex gap-0.5" role="list" :aria-label="`Historique ${days} jours pour ${a.apiId}`">
            <div
              v-for="d in a.days"
              :key="d.date"
              role="listitem"
              class="h-5 flex-1 rounded-sm"
              :class="dayBarColor(d.status)"
              :title="`${fmtDay(d.date)} · ${pct(d.availability)}`"
            />
          </div>
        </div>
      </section>

      <section v-if="q.data.value.openIncidents.length" class="card-surface p-5">
        <h2 class="mb-3 text-sm font-semibold text-slate-900 dark:text-white">Incidents en cours</h2>
        <ul class="space-y-2 text-xs">
          <li
            v-for="inc in q.data.value.openIncidents"
            :key="inc.id"
            class="flex flex-wrap justify-between gap-2 rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 dark:border-red-900/60 dark:bg-red-950/30"
          >
            <span><strong class="font-mono text-slate-900 dark:text-white">{{ inc.apiId }}</strong> · {{ reasonLabel(inc.reason) }}</span>
            <span class="tabular-nums text-slate-500 dark:text-slate-400">Depuis {{ fmtDate(inc.startedAt) }}</span>
          </li>
        </ul>
      </section>
    </div>
  </main>
</template>
