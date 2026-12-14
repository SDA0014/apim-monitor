import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp } from "vue";
import App from "./App.vue";
import { isChunkLoadError, reloadForNewVersion, reportError } from "./lib/errors";
import { router } from "./router";
import "./style.css";

const app = createApp(App);

// Dernier filet : toute erreur non rattrapée par un ErrorBoundary s'affiche en notification
// au lieu de casser silencieusement l'interface.
app.config.errorHandler = (err, _instance, info) => reportError(err, info);

// Page introuvable après un redéploiement (anciens fichiers JS supprimés) : rechargement unique.
router.onError((err, to) => {
  if (isChunkLoadError(err) && reloadForNewVersion(to.fullPath)) return;
  reportError(err, "navigation");
});

window.addEventListener("unhandledrejection", (e) => {
  // Requête annulée volontairement (changement de page, rafraîchissement) : pas une erreur.
  if (e.reason instanceof DOMException && e.reason.name === "AbortError") return;
  reportError(e.reason, "promesse non gérée");
});

app.use(router).use(VueQueryPlugin).mount("#app");
