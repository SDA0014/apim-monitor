import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRouter } from "vue-router";
import type { AuthMe, Permission, UserRole } from "../types";
import { auth } from "./api";

export const ROLE_META: Record<UserRole, { label: string; badge: string; description: string }> = {
  admin: {
    label: "Administrateur",
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-950/80 dark:text-sky-300",
    description: "Accès complet : connexions Azure, canaux d'alerte, utilisateurs, règles et seuils.",
  },
  operator: {
    label: "Opérateur",
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-950/80 dark:text-amber-300",
    description: "Exploitation : modifier seuils SLO, codes HTTP, règles et fenêtres de maintenance.",
  },
  viewer: {
    label: "Lecteur",
    badge: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
    description: "Consultation seule : tableaux de bord, explorateur, traces, statut TV et rapports.",
  },
};

export const PERMISSION_LABELS: Record<Permission, string> = {
  "metrics:read": "Consulter API, traces & rapports",
  "alerts:write": "Configurer seuils, codes HTTP, règles & maintenances",
  "connections:write": "Gérer les connexions Azure & Function Apps",
  "channels:write": "Gérer les webhooks Teams / Slack / Webhook",
  "users:manage": "Gérer les utilisateurs & droits",
};

export function useAuth() {
  const qc = useQueryClient();
  const router = useRouter();
  const meQ = useQuery({ queryKey: ["auth-me"], queryFn: auth.me, staleTime: 30_000 });

  const user = computed(() => meQ.data.value?.user ?? null);
  const authenticated = computed(() => Boolean(meQ.data.value?.authenticated));
  const permissions = computed<readonly Permission[]>(() => user.value?.permissions ?? []);

  function hasPermission(perm: Permission): boolean {
    if (!authenticated.value) return false;
    return permissions.value.includes(perm);
  }

  function loginWithMicrosoft(returnTo = "/") {
    const target = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
    window.location.href = `/api/auth/microsoft/login?returnTo=${encodeURIComponent(target)}`;
  }

  async function loginDemo(email: string) {
    await auth.demoLogin(email);
    await qc.invalidateQueries();
  }

  // Déconnexion immédiate : on n'attend PAS le rechargement des données à l'écran (sans session,
  // chaque requête échoue puis est retentée 3 fois : la redirection prenait ~12 s).
  async function logout() {
    const authRequired = meQ.data.value?.authRequired ?? true;
    try {
      await auth.logout();
    } catch {
      // Même si l'appel échoue (réseau), on termine la session côté navigateur.
    }
    // 1. L'interface considère tout de suite l'utilisateur comme déconnecté.
    qc.setQueryData<AuthMe>(["auth-me"], (old) => (old ? { ...old, authenticated: false, user: null } : old));
    // 2. On quitte la page protégée avant de vider le cache (sinon elle relancerait ses requêtes).
    if (authRequired) await router.replace({ path: "/login" });
    // 3. On arrête les requêtes en cours et on efface les données de l'utilisateur précédent.
    await qc.cancelQueries();
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== "auth-me" });
    void qc.invalidateQueries({ queryKey: ["auth-me"] });
  }

  return {
    meQ,
    user,
    authenticated,
    permissions,
    hasPermission,
    loginWithMicrosoft,
    loginDemo,
    logout,
  };
}
