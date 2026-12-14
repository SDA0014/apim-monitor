<script setup lang="ts">
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { useNow } from "../../composables/useNow";
import { cycleTheme, themeMode } from "../../composables/useTheme";
import { api } from "../../lib/api";
import { connectionId } from "../../lib/connection";
import { selectedRange } from "../../lib/range";
import { livePaused, paletteOpen } from "../../lib/shell";
import ConnectionSelect from "../ConnectionSelect.vue";
import RangeSelect from "../RangeSelect.vue";
import Icon, { type IconName } from "./Icon.vue";
import UserMenu from "./UserMenu.vue";

const route = useRoute();
const qc = useQueryClient();
const now = useNow(1000);

const refetchInterval = computed(() => (livePaused.value ? false : 30_000));
const hasConn = computed(() => Boolean(connectionId.value));
const overview = useQuery({ queryKey: ["overview", connectionId, "1h"], queryFn: () => api.overview(connectionId.value, "1h"), enabled: hasConn, refetchInterval });
const incidents = useQuery({ queryKey: ["incidents", connectionId], queryFn: () => api.incidents(connectionId.value), enabled: hasConn, refetchInterval });

const openIncidents = computed(() => (incidents.data.value ?? []).filter((i) => !i.resolvedAt).length);

const links: { label: string; to: string; names: string[]; badge?: boolean }[] = [
  { label: "Vue d'ensemble", to: "/", names: ["overview", "api"] },
  { label: "Plateformes", to: "/global", names: ["global"] },
  { label: "Statut", to: "/status", names: ["status"] },
  { label: "Topologie", to: "/topology", names: ["topology"] },
  { label: "Explorateur", to: "/explorer", names: ["explorer"] },
  { label: "Incidents", to: "/incidents", names: ["incidents"], badge: true },
  { label: "Changements", to: "/changes", names: ["changes"] },
  { label: "Administration", to: "/admin", names: ["admin"] },
  { label: "Aide", to: "/aide", names: ["help"] },
];
const isActive = (names: string[]) => names.includes(String(route.name));

const statusMeta = computed(() => {
  if (!connectionId.value) return { dot: "bg-slate-300", text: "Aucune connexion configurée" };
  const list = overview.data.value ?? [];
  const down = list.filter((a) => a.health === "down").length;
  const degraded = list.filter((a) => a.health === "degraded").length;
  if (overview.isError.value) return { dot: "bg-slate-400", text: "Statut indisponible" };
  if (down) return { dot: "bg-red-500", text: `${down} API en panne` };
  if (degraded) return { dot: "bg-amber-500", text: `${degraded} API dégradée(s)` };
  if (overview.data.value) return { dot: "bg-emerald-500", text: "Tout est opérationnel" };
  return { dot: "bg-slate-300", text: "Chargement…" };
});

const updatedAgo = computed(() => {
  const at = overview.dataUpdatedAt.value;
  if (!at) return "—";
  const s = Math.max(0, Math.round((now.value - at) / 1000));
  return s < 5 ? "à l'instant" : s < 60 ? `il y a ${s} s` : `il y a ${Math.round(s / 60)} min`;
});

const themeMeta = computed<{ icon: IconName; label: string }>(() => {
  if (themeMode.value === "dark") return { icon: "moon", label: "Thème sombre (passer en système)" };
  if (themeMode.value === "system") return { icon: "monitor", label: "Thème système (passer en clair)" };
  return { icon: "sun", label: "Thème clair (passer en sombre)" };
});

const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
const refresh = () => qc.invalidateQueries();
const ghostBtn =
  "grid h-7 w-7 place-items-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white";
</script>

<template>
  <header class="border-b border-slate-200/90 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95">
    <!-- Ligne 1 : Marque + Source / Contrôles globaux -->
    <div class="mx-auto flex h-12 max-w-7xl items-center justify-between gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
      <div class="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <RouterLink to="/" class="flex shrink-0 items-center gap-2 text-sm font-semibold tracking-tight text-slate-900 dark:text-white">
          <span class="grid h-6 w-6 place-items-center rounded-md bg-sky-600 text-white">
            <Icon name="activity" class="h-3.5 w-3.5" />
          </span>
          <span class="hidden sm:inline">APIM Monitor</span>
        </RouterLink>
        <span class="text-slate-300 dark:text-slate-700" aria-hidden="true">/</span>
        <ConnectionSelect :status-dot="statusMeta.dot" :status-title="statusMeta.text" />
      </div>

      <div class="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <template v-if="hasConn">
          <RangeSelect v-model="selectedRange" />

          <span class="mx-1 hidden h-4 w-px bg-slate-200 sm:block dark:bg-slate-800" aria-hidden="true" />

          <button
            type="button"
            class="hidden h-7 items-center gap-1.5 rounded-md px-2 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 sm:flex dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            title="Recherche rapide (Ctrl+K ou /)"
            @click="paletteOpen = true"
          >
            <Icon name="search" class="h-3.5 w-3.5" />
            <kbd class="rounded border border-slate-200 bg-slate-50 px-1 text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
              {{ isMac ? "⌘K" : "Ctrl K" }}
            </kbd>
          </button>
          <button type="button" :class="[ghostBtn, 'sm:hidden']" aria-label="Rechercher" @click="paletteOpen = true">
            <Icon name="search" class="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            :class="ghostBtn"
            :title="livePaused ? 'Reprendre l\'auto-actualisation' : `Auto-actualisation active (${updatedAgo})`"
            :aria-label="livePaused ? 'Reprendre l\'auto-actualisation' : 'Mettre en pause l\'auto-actualisation'"
            :aria-pressed="livePaused"
            @click="livePaused = !livePaused"
          >
            <Icon :name="livePaused ? 'play' : 'pause'" class="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            :class="ghostBtn"
            :title="`Rafraîchir maintenant (actualisé ${updatedAgo})`"
            :aria-label="`Rafraîchir les données (actualisé ${updatedAgo})`"
            @click="refresh"
          >
            <span :class="overview.isFetching.value ? 'animate-spin' : ''"><Icon name="refresh" class="h-3.5 w-3.5" /></span>
          </button>
        </template>

        <button type="button" :class="ghostBtn" :title="themeMeta.label" :aria-label="themeMeta.label" @click="cycleTheme">
          <Icon :name="themeMeta.icon" class="h-3.5 w-3.5" />
        </button>

        <span class="mx-1 hidden h-4 w-px bg-slate-200 sm:block dark:bg-slate-800" aria-hidden="true" />
        <UserMenu />
      </div>
    </div>

    <!-- Ligne 2 : Navigation par onglets épurée -->
    <div class="border-t border-slate-100 dark:border-slate-800/80">
      <nav aria-label="Navigation principale" class="scroll-hint mx-auto -mb-px flex h-10 max-w-7xl items-center gap-1 overflow-x-auto px-4 sm:px-6 lg:px-8">
        <RouterLink
          v-for="l in links"
          :key="l.to"
          :to="l.to"
          :aria-current="isActive(l.names) ? 'page' : undefined"
          class="flex h-full items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 text-[13px] transition-colors"
          :class="
            isActive(l.names)
              ? 'border-sky-600 font-semibold text-slate-900 dark:border-sky-400 dark:text-white'
              : 'border-transparent font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
          "
        >
          {{ l.label }}
          <span
            v-if="l.badge && openIncidents"
            class="rounded-full bg-red-600 px-1.5 text-[10px] font-semibold leading-4 text-white"
          >
            {{ openIncidents }}<span class="sr-only"> incident(s) en cours</span>
          </span>
        </RouterLink>
      </nav>
    </div>
  </header>
</template>
