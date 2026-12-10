<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { PERMISSION_LABELS, ROLE_META, useAuth } from "../lib/auth";
import Icon from "../components/layout/Icon.vue";

const route = useRoute();
const router = useRouter();
const { meQ, user, authenticated, loginWithMicrosoft, loginDemo, logout } = useAuth();

const busyEmail = ref<string | null>(null);
const errorMsg = ref("");

const redirectTarget = computed(() => {
  const raw = typeof route.query.redirect === "string" ? route.query.redirect : "/";
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
});

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: "Connexion Microsoft annulée ou refusée par le fournisseur d'identité.",
  sso_unconfigured: "Le SSO Microsoft Entra ID n'est pas configuré sur le serveur.",
  invalid_state: "Session OAuth2 invalide ou expirée. Merci de relancer la connexion.",
  session_expired: "La session d'authentification a expiré, merci de réessayer.",
  account_disabled: "Ce compte utilisateur est désactivé. Contacte un administrateur.",
  auth_failed: "Échec de validation du jeton Microsoft Entra ID. Merci de réessayer.",
};

const urlAuthError = computed(() => {
  const code = typeof route.query.auth_error === "string" ? route.query.auth_error : "";
  return AUTH_ERROR_MESSAGES[code] ?? "";
});

async function handleDemoLogin(email: string) {
  errorMsg.value = "";
  busyEmail.value = email;
  try {
    await loginDemo(email);
    await router.push(redirectTarget.value);
  } catch (e) {
    errorMsg.value = e instanceof Error ? e.message : "Échec de connexion";
  } finally {
    busyEmail.value = null;
  }
}

async function handleLogout() {
  await logout();
}
</script>

<template>
  <div class="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12 dark:bg-slate-950">
    <div class="w-full max-w-md space-y-6">
      <!-- En-tête marque -->
      <div class="text-center">
        <RouterLink to="/" class="inline-flex items-center gap-2.5 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
          <span class="grid h-9 w-9 place-items-center rounded-xl bg-sky-600 text-white shadow-sm">
            <Icon name="activity" class="h-5 w-5" />
          </span>
          <span>APIM Monitor</span>
        </RouterLink>
        <p class="mt-2 text-sm text-slate-500 dark:text-slate-400">
          Supervision Azure API Management &amp; Function Apps
        </p>
      </div>

      <!-- Bannière d'erreur OAuth2 éventuelle -->
      <p
        v-if="urlAuthError || errorMsg"
        class="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/70 dark:bg-red-950/60 dark:text-red-300"
      >
        {{ errorMsg || urlAuthError }}
      </p>

      <!-- Carte principale -->
      <div class="card-surface space-y-5 p-6">
        <!-- Déjà connecté -->
        <div v-if="authenticated && user" class="space-y-4">
          <div class="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
            <div>
              <p class="text-sm font-semibold text-slate-900 dark:text-white">{{ user.displayName }}</p>
              <p v-if="user.email" class="text-xs text-slate-500 dark:text-slate-400">{{ user.email }}</p>
            </div>
            <span class="rounded-full px-2.5 py-0.5 text-xs font-semibold" :class="ROLE_META[user.role].badge">
              {{ ROLE_META[user.role].label }}
            </span>
          </div>

          <ul class="space-y-1 text-xs text-slate-600 dark:text-slate-400">
            <li v-for="p in user.permissions" :key="p" class="flex items-center gap-2">
              <Icon name="check" class="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>{{ PERMISSION_LABELS[p] }}</span>
            </li>
          </ul>

          <div class="flex gap-2">
            <RouterLink
              :to="redirectTarget"
              class="flex-1 rounded-lg bg-sky-600 px-4 py-2 text-center text-sm font-semibold text-white hover:bg-sky-500"
            >
              Accéder au tableau de bord
            </RouterLink>
            <button
              type="button"
              class="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              @click="handleLogout"
            >
              Déconnexion
            </button>
          </div>
        </div>

        <!-- SSO Microsoft + Contournement Démo -->
        <template v-else>
          <div class="space-y-3">
            <h1 class="text-base font-semibold text-slate-900 dark:text-white">Connexion SSO</h1>
            <button
              type="button"
              :disabled="!meQ.data.value?.microsoftConfigured"
              class="flex w-full items-center justify-center gap-3 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 shadow-xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-55 dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700"
              @click="loginWithMicrosoft(redirectTarget)"
            >
              <!-- Logo Microsoft 4 carrés -->
              <svg class="h-4 w-4 shrink-0" viewBox="0 0 21 21" aria-hidden="true">
                <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
              </svg>
              <span>Se connecter avec Microsoft</span>
            </button>

            <div
              v-if="meQ.data.value && !meQ.data.value.microsoftConfigured"
              class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400"
            >
              <p class="font-medium text-slate-800 dark:text-slate-200">SSO Microsoft non encore configuré</p>
              <p class="mt-1">
                Connecte-toi ci-dessous avec un compte démo <strong>Administrateur</strong> pour renseigner ton Tenant ID, Client ID et Secret dans
                <strong>Administration → Utilisateurs &amp; Droits</strong>.
              </p>
            </div>
          </div>

          <!-- Comptes démo 1-clic (contourner le SSO) -->
          <div
            v-if="meQ.data.value?.demoLoginEnabled && meQ.data.value.demoUsers?.length"
            class="border-t border-slate-200 pt-5 dark:border-slate-800"
          >
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Comptes démo (contourner le SSO)
              </p>
              <span class="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                1 clic
              </span>
            </div>
            <div class="mt-2.5 space-y-2">
              <button
                v-for="du in meQ.data.value.demoUsers"
                :key="du.email"
                type="button"
                :disabled="busyEmail === du.email"
                class="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-left transition-colors hover:border-sky-400 hover:bg-sky-50/50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900/50 dark:hover:border-sky-700 dark:hover:bg-sky-950/30"
                @click="handleDemoLogin(du.email)"
              >
                <div class="min-w-0">
                  <p class="truncate text-sm font-medium text-slate-900 dark:text-white">{{ du.displayName }}</p>
                  <p class="text-[11px] leading-snug text-slate-500 dark:text-slate-400">{{ ROLE_META[du.role].description }}</p>
                </div>
                <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold" :class="ROLE_META[du.role].badge">
                  {{ busyEmail === du.email ? "…" : ROLE_META[du.role].label }}
                </span>
              </button>
            </div>
          </div>
        </template>
      </div>

      <p v-if="meQ.data.value && !meQ.data.value.authRequired" class="text-center text-xs text-slate-500 dark:text-slate-400">
        <RouterLink to="/" class="hover:text-slate-800 hover:underline dark:hover:text-slate-200">
          Continuer sans authentification (mode ouvert)
        </RouterLink>
      </p>
    </div>
  </div>
</template>
