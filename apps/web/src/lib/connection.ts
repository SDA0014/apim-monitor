import { ref, watch } from "vue";

const KEY = "apim-monitor.connection";

// Connexion APIM active, partagée par toutes les vues et mémorisée entre les visites.
// Un lien de notification peut imposer la connexion (?c=<id>), sinon on reprend la dernière utilisée.
const fromUrl = new URLSearchParams(location.search).get("c");
export const connectionId = ref(fromUrl ?? localStorage.getItem(KEY) ?? "");
watch(connectionId, (v) => {
  if (v) localStorage.setItem(KEY, v);
  else localStorage.removeItem(KEY);
});
