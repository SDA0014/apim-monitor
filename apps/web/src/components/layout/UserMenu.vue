<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { PERMISSION_LABELS, ROLE_META, useAuth } from "../../lib/auth";
import Icon from "./Icon.vue";

const route = useRoute();
const router = useRouter();
const { meQ, user, authenticated, loginDemo, logout } = useAuth();

const open = ref(false);
const rootEl = ref<HTMLElement | null>(null);

const initials = computed(() => {
  const name = user.value?.displayName?.trim() || "?";
  const parts = name.split(/\s+/);
  return parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}`.toUpperCase() : name.slice(0, 2).toUpperCase();
});

const roleBadge = computed(() => (user.value ? ROLE_META[user.value.role] : null));

function onDocClick(e: MouseEvent) {
  if (open.value && rootEl.value && !rootEl.value.contains(e.target as Node)) {
    open.value = false;
  }
}

onMounted(() => document.addEventListener("click", onDocClick));
onBeforeUnmount(() => document.removeEventListener("click", onDocClick));

async function switchDemo(email: string) {
  open.value = false;
  await loginDemo(email);
}

async function handleLogout() {
  open.value = false;
  await logout();
  if (meQ.data.value?.authRequired) {
    await router.push("/login");
  }
}
</script>

<template>
  <div ref="rootEl" class="relative">
    <button
      v-if="authenticated && user"
      type="button"
      class="flex h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-sky-600 text-[9px] font-bold text-white">
        {{ initials }}
      </span>
      <span class="hidden max-w-28 truncate md:inline">{{ user.displayName }}</span>
      <span v-if="roleBadge" class="hidden rounded px-1.5 py-0 text-[10px] font-semibold lg:inline" :class="roleBadge.badge">
        {{ roleBadge.label }}
      </span>
      <Icon name="chevron" class="h-3 w-3 rotate-90 text-slate-400" />
    </button>

    <RouterLink
      v-else
      :to="{ path: '/login', query: route.fullPath !== '/login' ? { redirect: route.fullPath } : undefined }"
      class="flex h-7 items-center gap-1.5 rounded-md border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
    >
      <Icon name="shield" class="h-3.5 w-3.5" />
      <span class="hidden sm:inline">Connexion</span>
    </RouterLink>

    <!-- Menu contextuel utilisateur -->
    <div
      v-if="open && authenticated && user"
      class="absolute right-0 top-9 z-40 w-72 rounded-xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-slate-800 dark:bg-slate-900"
    >
      <div class="border-b border-slate-100 pb-2.5 dark:border-slate-800">
        <div class="flex items-center justify-between gap-2">
          <p class="truncate text-sm font-semibold text-slate-900 dark:text-white">{{ user.displayName }}</p>
          <span v-if="roleBadge" class="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold" :class="roleBadge.badge">
            {{ roleBadge.label }}
          </span>
        </div>
        <p v-if="user.email" class="truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ user.email }}</p>
        <p class="mt-1 text-[11px] text-slate-400">
          Mode : {{ user.authMode === "microsoft" ? "SSO Microsoft Entra ID" : user.authMode === "entra" ? "Easy Auth" : "Compte démo" }}
        </p>
      </div>

      <div class="py-2.5">
        <p class="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Droits actifs</p>
        <ul class="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
          <li v-for="p in user.permissions" :key="p" class="flex items-center gap-1.5">
            <Icon name="check" class="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>{{ PERMISSION_LABELS[p] }}</span>
          </li>
        </ul>
      </div>

      <div v-if="meQ.data.value?.demoLoginEnabled && meQ.data.value.demoUsers?.length" class="border-t border-slate-100 py-2.5 dark:border-slate-800">
        <p class="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Basculer (démo)</p>
        <div class="space-y-1">
          <button
            v-for="du in meQ.data.value.demoUsers"
            :key="du.email"
            type="button"
            class="flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-xs transition-colors"
            :class="du.email === user.email ? 'bg-sky-50 font-semibold text-sky-700 dark:bg-sky-950/60 dark:text-sky-300' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'"
            @click="switchDemo(du.email)"
          >
            <span class="truncate">{{ du.displayName }}</span>
            <span class="text-[10px] opacity-75">{{ ROLE_META[du.role].label }}</span>
          </button>
        </div>
      </div>

      <div class="border-t border-slate-100 pt-2 dark:border-slate-800">
        <button
          type="button"
          class="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          @click="handleLogout"
        >
          Se déconnecter
        </button>
      </div>
    </div>
  </div>
</template>
