import { ref, watch, type Ref } from "vue";

export type ViewMode = "table" | "cards";

const PREFIX = "apim.view.";
const MOBILE_QUERY = "(max-width: 767px)";

/** Vignettes sur petit écran, tableau sinon : le choix de l'utilisateur, une fois fait, prime. */
export function defaultViewMode(): ViewMode {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(MOBILE_QUERY).matches
    ? "cards"
    : "table";
}

/**
 * Mode d'affichage d'une liste (tableau ou vignettes), mémorisé par écran dans le navigateur.
 * Tant que l'utilisateur n'a rien choisi, rien n'est enregistré : le défaut suit la taille de l'écran.
 */
export function useViewMode(screen: string): Ref<ViewMode> {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(PREFIX + screen);
  } catch {
    // stockage indisponible (navigation privée…) : on garde le défaut
  }
  const mode = ref<ViewMode>(saved === "table" || saved === "cards" ? saved : defaultViewMode());
  watch(mode, (v) => {
    try {
      localStorage.setItem(PREFIX + screen, v);
    } catch {
      // ignoré
    }
  });
  return mode;
}
