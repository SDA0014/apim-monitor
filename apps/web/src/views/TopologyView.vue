<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import HealthBadge from "../components/HealthBadge.vue";
import Icon from "../components/layout/Icon.vue";
import NoConnectionState from "../components/ui/NoConnectionState.vue";
import SkeletonBlock from "../components/ui/SkeletonBlock.vue";
import SlideOver from "../components/ui/SlideOver.vue";
import { api } from "../lib/api";
import { connectionId } from "../lib/connection";
import { selectedRange as range } from "../lib/range";
import { livePaused } from "../lib/shell";
import type { Health } from "../types";

type SelectedNode =
  | { kind: "gateway" }
  | { kind: "api"; id: string }
  | { kind: "app"; id: string }
  | { kind: "dep"; id: string };

const selected = ref<SelectedNode | null>(null);

const topoQ = useQuery({
  queryKey: ["topology", connectionId, range],
  queryFn: () => api.topology(connectionId.value, range.value),
  enabled: computed(() => Boolean(connectionId.value)),
  refetchInterval: computed(() => (livePaused.value ? false : 30_000)),
});

const data = computed(() => topoQ.data.value);
const fmt = (n: number) => n.toLocaleString("fr-FR");

// Chemin surligné amont/aval lors de la sélection d'un nœud.
const highlighted = computed(() => {
  const s = selected.value;
  const d = data.value;
  if (!s || !d) return null;

  const apis = new Set<string>();
  const apps = new Set<string>();
  const deps = new Set<string>();

  if (s.kind === "gateway") {
    d.apis.forEach((a) => apis.add(a.apiId));
    d.functionApps.forEach((f) => apps.add(f.name));
    d.dependencies.forEach((dep) => deps.add(dep.name));
  } else if (s.kind === "api") {
    apis.add(s.id);
    const apiNode = d.apis.find((a) => a.apiId === s.id);
    apiNode?.functionApps.forEach((fn) => {
      apps.add(fn);
      d.functionApps.find((f) => f.name === fn)?.dependencies.forEach((dn) => deps.add(dn));
    });
  } else if (s.kind === "app") {
    apps.add(s.id);
    const appNode = d.functionApps.find((f) => f.name === s.id);
    appNode?.apiIds.forEach((aid) => apis.add(aid));
    appNode?.dependencies.forEach((dn) => deps.add(dn));
  } else if (s.kind === "dep") {
    deps.add(s.id);
    const depNode = d.dependencies.find((dep) => dep.name === s.id);
    depNode?.fromApps.forEach((fn) => {
      apps.add(fn);
      d.functionApps.find((f) => f.name === fn)?.apiIds.forEach((aid) => apis.add(aid));
    });
  }
  return { apis, apps, deps };
});

const isDimmed = (kind: "api" | "app" | "dep", id: string) => {
  if (!highlighted.value) return false;
  if (kind === "api") return !highlighted.value.apis.has(id);
  if (kind === "app") return !highlighted.value.apps.has(id);
  return !highlighted.value.deps.has(id);
};

const apiRing = (h: Health) =>
  h === "down"
    ? "border-red-300 bg-red-50/40 dark:border-red-800 dark:bg-red-950/30"
    : h === "degraded"
      ? "border-amber-300 bg-amber-50/40 dark:border-amber-800 dark:bg-amber-950/25"
      : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900/90";

const inspectDetail = computed(() => {
  const s = selected.value;
  const d = data.value;
  if (!s || !d) return null;
  if (s.kind === "gateway") {
    return {
      title: d.gateway.name,
      subtitle: "Passerelle Azure API Management",
      metrics: [
        { label: "Disponibilité", value: `${(d.gateway.availability * 100).toFixed(2)} %` },
        { label: "Requêtes", value: fmt(d.gateway.requests) },
        { label: "Erreurs 5xx", value: fmt(d.gateway.errors) },
        { label: "Latence p95", value: `${d.gateway.p95Ms} ms` },
      ],
      apiId: null,
    };
  }
  if (s.kind === "api") {
    const a = d.apis.find((x) => x.apiId === s.id);
    if (!a) return null;
    return {
      title: a.apiId,
      subtitle: `API APIM · ${a.functionApps.length ? `servie par ${a.functionApps.join(", ")}` : "aucune Function App rattachée"}`,
      metrics: [
        { label: "Disponibilité", value: `${(a.availability * 100).toFixed(2)} %` },
        { label: "Requêtes", value: fmt(a.requests) },
        { label: "Taux 5xx", value: `${(a.errorRate * 100).toFixed(2)} %` },
        { label: "p95 (APIM / Back)", value: `${a.gatewayP95Ms} / ${a.backendP95Ms} ms` },
      ],
      apiId: a.apiId,
    };
  }
  if (s.kind === "app") {
    const f = d.functionApps.find((x) => x.name === s.id);
    if (!f) return null;
    return {
      title: f.name,
      subtitle: `Function App · ${f.instances} instance(s) · sert ${f.apiIds.join(", ") || "aucune API"}`,
      metrics: [
        { label: "Requêtes", value: fmt(f.requests) },
        { label: "Échecs", value: fmt(f.failed) },
        { label: "Exceptions", value: fmt(f.exceptions) },
        { label: "Latence p95", value: `${f.p95Ms} ms` },
      ],
      apiId: f.apiIds[0] ?? null,
    };
  }
  const dep = d.dependencies.find((x) => x.name === s.id);
  if (!dep) return null;
  return {
    title: dep.name,
    subtitle: `${dep.type} · ${dep.target || "cible externe"} · appelée par ${dep.fromApps.join(", ")}`,
    metrics: [
      { label: "Appels", value: fmt(dep.count) },
      { label: "Échecs", value: fmt(dep.failed) },
      { label: "Taux d'échec", value: `${((dep.failed / Math.max(1, dep.count)) * 100).toFixed(2)} %` },
      { label: "Latence p95", value: `${dep.p95Ms} ms` },
    ],
    apiId: null,
  };
});

const inspectorOpen = computed({
  get: () => Boolean(inspectDetail.value),
  set: (v: boolean) => {
    if (!v) selected.value = null;
  },
});
</script>

<template>
  <div class="mb-5 flex flex-wrap items-center justify-between gap-3">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Topologie & Chaîne de dépendances</h1>
      <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Vue de bout en bout APIM → APIs → Function Apps → Dépendances externes. Clique sur un nœud pour isoler son chemin.
      </p>
    </div>
  </div>

  <NoConnectionState v-if="!connectionId" />
  <SkeletonBlock v-else-if="topoQ.isPending.value" :rows="4" height="h-80" />
  <div v-else-if="topoQ.error.value" class="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
    Erreur: {{ topoQ.error.value.message }}
  </div>

  <template v-else-if="data">
    <!-- Architecture en 4 couches (stables sans saut vertical lors de la sélection) -->
    <div class="grid gap-4 lg:grid-cols-4">
      <!-- Colonne 1: Passerelle APIM -->
      <div class="space-y-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <Icon name="shield" class="h-3.5 w-3.5" />
          1. Passerelle APIM
        </div>
        <button
          type="button"
          class="card-surface w-full p-4 text-left cursor-pointer transition-all hover:border-sky-400"
          :class="selected?.kind === 'gateway' ? 'ring-2 ring-sky-500' : ''"
          @click="selected = { kind: 'gateway' }"
        >
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-semibold text-slate-900 dark:text-white">{{ data.gateway.name }}</span>
            <span class="rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 dark:bg-sky-950 dark:text-sky-300">
              {{ (data.gateway.availability * 100).toFixed(2) }} %
            </span>
          </div>
          <dl class="mt-3 grid grid-cols-2 gap-2 text-xs">
            <div><dt class="text-slate-400">Requêtes</dt><dd class="font-semibold tabular-nums">{{ fmt(data.gateway.requests) }}</dd></div>
            <div><dt class="text-slate-400">Erreurs 5xx</dt><dd class="font-semibold tabular-nums text-red-600 dark:text-red-400">{{ fmt(data.gateway.errors) }}</dd></div>
            <div><dt class="text-slate-400">p95 global</dt><dd class="font-semibold tabular-nums">{{ data.gateway.p95Ms }} ms</dd></div>
            <div><dt class="text-slate-400">APIs actives</dt><dd class="font-semibold tabular-nums">{{ data.apis.length }}</dd></div>
          </dl>
        </button>
      </div>

      <!-- Colonne 2: APIs -->
      <div class="space-y-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <Icon name="api" class="h-3.5 w-3.5" />
          2. APIs publiées ({{ data.apis.length }})
        </div>
        <div class="space-y-2.5">
          <button
            v-for="a in data.apis"
            :key="a.apiId"
            type="button"
            class="w-full rounded-xl border p-3.5 text-left cursor-pointer transition-all hover:border-sky-400"
            :class="[apiRing(a.health), selected?.kind === 'api' && selected.id === a.apiId ? 'ring-2 ring-sky-500' : '', isDimmed('api', a.apiId) ? 'opacity-40' : '']"
            @click="selected = { kind: 'api', id: a.apiId }"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-mono text-xs font-semibold text-slate-900 dark:text-white">{{ a.apiId }}</span>
              <HealthBadge :health="a.health" />
            </div>
            <div class="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span class="tabular-nums">{{ fmt(a.requests) }} req</span>
              <span class="tabular-nums" :class="a.errors ? 'font-semibold text-red-600 dark:text-red-400' : ''">{{ (a.errorRate * 100).toFixed(2) }} % 5xx</span>
              <span class="tabular-nums">{{ a.p95Ms }} ms</span>
            </div>
            <div v-if="a.functionApps.length" class="mt-2 flex flex-wrap gap-1">
              <span v-for="fn in a.functionApps" :key="fn" class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                → {{ fn }}
              </span>
            </div>
          </button>
        </div>
      </div>

      <!-- Colonne 3: Function Apps -->
      <div class="space-y-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <Icon name="server" class="h-3.5 w-3.5" />
          3. Function Apps ({{ data.functionApps.length }})
        </div>
        <div v-if="!data.functionApps.length" class="card-surface p-4 text-xs text-slate-500 dark:text-slate-400">
          Aucune Function App déclarée. Ajoute-les dans <RouterLink to="/admin" class="text-sky-600 underline">Administration</RouterLink>.
        </div>
        <div v-else class="space-y-2.5">
          <button
            v-for="f in data.functionApps"
            :key="f.name"
            type="button"
            class="card-surface w-full p-3.5 text-left cursor-pointer transition-all hover:border-sky-400"
            :class="[selected?.kind === 'app' && selected.id === f.name ? 'ring-2 ring-sky-500' : '', isDimmed('app', f.name) ? 'opacity-40' : '']"
            @click="selected = { kind: 'app', id: f.name }"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono text-xs font-semibold text-slate-900 dark:text-white">{{ f.name }}</span>
              <span
                class="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                :class="
                  !f.ok || f.failureRate > 0.05
                    ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                "
              >
                {{ f.ok ? `${f.instances} inst.` : "Injoignable" }}
              </span>
            </div>
            <div class="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span class="tabular-nums">{{ fmt(f.requests) }} req</span>
              <span class="tabular-nums" :class="f.exceptions ? 'font-medium text-amber-600 dark:text-amber-400' : ''">{{ fmt(f.exceptions) }} exc.</span>
              <span class="tabular-nums">{{ f.p95Ms }} ms</span>
            </div>
          </button>
        </div>
      </div>

      <!-- Colonne 4: Dépendances externes -->
      <div class="space-y-3">
        <div class="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          <Icon name="database" class="h-3.5 w-3.5" />
          4. Dépendances ({{ data.dependencies.length }})
        </div>
        <div v-if="!data.dependencies.length" class="card-surface p-4 text-xs text-slate-500 dark:text-slate-400">
          Aucune dépendance remontée sur la période.
        </div>
        <div v-else class="space-y-2.5">
          <button
            v-for="dep in data.dependencies"
            :key="`${dep.type}-${dep.name}`"
            type="button"
            class="card-surface w-full p-3.5 text-left cursor-pointer transition-all hover:border-sky-400"
            :class="[
              dep.failed ? 'border-red-200 dark:border-red-900/70' : '',
              selected?.kind === 'dep' && selected.id === dep.name ? 'ring-2 ring-sky-500' : '',
              isDimmed('dep', dep.name) ? 'opacity-40' : '',
            ]"
            @click="selected = { kind: 'dep', id: dep.name }"
          >
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="truncate text-xs font-semibold text-slate-900 dark:text-white" :title="dep.name">{{ dep.name }}</div>
                <div v-if="dep.target" class="truncate font-mono text-[10px] text-slate-400" :title="dep.target">{{ dep.target }}</div>
              </div>
              <span class="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {{ dep.type }}
              </span>
            </div>
            <div class="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span class="tabular-nums">{{ fmt(dep.count) }} appels</span>
              <span class="tabular-nums" :class="dep.failed ? 'font-semibold text-red-600 dark:text-red-400' : ''">{{ fmt(dep.failed) }} échecs</span>
              <span class="tabular-nums">{{ dep.p95Ms }} ms</span>
            </div>
            <div v-if="dep.fromApps.length" class="mt-2 flex flex-wrap gap-1">
              <span v-for="fn in dep.fromApps" :key="fn" class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                ← {{ fn }}
              </span>
            </div>
          </button>
        </div>
      </div>
    </div>

    <!-- Tiroir d'inspection latéral (aucun chevauchement ni décalage de grille) -->
    <SlideOver
      v-model:open="inspectorOpen"
      :title="inspectDetail?.title ?? 'Détail du nœud'"
      :subtitle="inspectDetail?.subtitle"
    >
      <div v-if="inspectDetail" class="space-y-5">
        <dl class="grid grid-cols-2 gap-3">
          <div v-for="m in inspectDetail.metrics" :key="m.label" class="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
            <dt class="text-xs text-slate-500 dark:text-slate-400">{{ m.label }}</dt>
            <dd class="mt-0.5 text-base font-semibold tabular-nums text-slate-900 dark:text-white">{{ m.value }}</dd>
          </div>
        </dl>

        <div class="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 dark:border-slate-800">
          <RouterLink
            v-if="inspectDetail.apiId"
            :to="{ name: 'api', params: { apiId: inspectDetail.apiId } }"
            class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            Ouvrir la fiche API →
          </RouterLink>
          <RouterLink
            v-if="inspectDetail.apiId"
            :to="{ path: '/explorer', query: { api: inspectDetail.apiId, status: 'errors', range } }"
            class="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            Voir les erreurs
          </RouterLink>
          <button
            type="button"
            class="ml-auto rounded-lg px-3 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            @click="selected = null"
          >
            Réinitialiser la sélection
          </button>
        </div>
      </div>
    </SlideOver>
  </template>
</template>
