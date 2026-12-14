import { createRouter, createWebHistory } from "vue-router";
import { auth } from "../lib/api";
import { isRange, selectedRange } from "../lib/range";
import { APP_NAME, pageTitle } from "../lib/shell";

declare module "vue-router" {
  interface RouteMeta {
    title: string;
    public?: boolean;
  }
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/login", name: "login", component: () => import("../views/LoginView.vue"), meta: { title: "Connexion", public: true } },
    { path: "/public/status/:token", name: "public-status", component: () => import("../views/PublicStatusView.vue"), meta: { title: "Statut Public", public: true } },
    { path: "/", name: "overview", component: () => import("../views/OverviewView.vue"), meta: { title: "Vue d'ensemble" } },
    { path: "/global", name: "global", component: () => import("../views/GlobalOverviewView.vue"), meta: { title: "Plateformes" } },
    { path: "/status", name: "status", component: () => import("../views/StatusView.vue"), meta: { title: "Statut Métier" } },
    { path: "/topology", name: "topology", component: () => import("../views/TopologyView.vue"), meta: { title: "Topologie" } },
    { path: "/explorer", name: "explorer", component: () => import("../views/ExplorerView.vue"), meta: { title: "Explorateur de requêtes" } },
    {
      path: "/apis/:apiId",
      name: "api",
      component: () => import("../views/ApiDetailView.vue"),
      props: true,
      meta: { title: "API" },
    },
    { path: "/incidents", name: "incidents", component: () => import("../views/IncidentsView.vue"), meta: { title: "Incidents" } },
    { path: "/changes", name: "changes", component: () => import("../views/ChangesView.vue"), meta: { title: "Changements" } },
    { path: "/admin", name: "admin", component: () => import("../views/AdminView.vue"), meta: { title: "Administration" } },
    { path: "/aide/:docId?", name: "help", component: () => import("../views/HelpView.vue"), meta: { title: "Aide" } },
  ],
  scrollBehavior: (to, from) => (to.name === "help" ? false : to.path !== from.path ? { top: 0 } : false),
});

router.beforeEach(async (to) => {
  if (to.meta.public) return true;
  try {
    const me = await auth.me();
    if (me.authRequired && !me.authenticated) {
      return { path: "/login", query: { redirect: to.fullPath } };
    }
  } catch {
    // En cas d'indisponibilité réseau transitoire, laisse la vue gérer l'état d'erreur.
  }
  return true;
});

router.afterEach((to) => {
  if (isRange(to.query.range)) selectedRange.value = to.query.range;
  const title = to.name === "api" ? String(to.params.apiId) : to.meta.title;
  pageTitle.value = `${title} · ${APP_NAME}`;
});
