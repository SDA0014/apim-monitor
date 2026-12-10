import { ref } from "vue";

// État partagé de l'enveloppe applicative (palette de recherche, titre de page, pause auto-refresh, mode TV).
export const paletteOpen = ref(false);
export const pageTitle = ref("APIM Monitor");
export const livePaused = ref(false);
export const tvFullscreen = ref(false);

export const APP_NAME = "APIM Monitor";
