import { ref } from "vue";

// Erreurs non rattrapées par une page (clic, observateur, promesse rejetée) : affichées en notification.
export type AppError = { id: number; message: string; detail: string };
export const appErrors = ref<AppError[]>([]);
let nextId = 1;

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** Texte complet à copier pour signaler l'erreur (message, pile, page, navigateur). */
export function errorDetail(err: unknown, context?: string): string {
  const stack = err instanceof Error && err.stack ? err.stack : errorMessage(err);
  return [
    stack,
    context ? `Contexte : ${context}` : null,
    `Page : ${location.href}`,
    `Date : ${new Date().toISOString()}`,
    `Navigateur : ${navigator.userAgent}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function reportError(err: unknown, context?: string) {
  console.error(err);
  const message = errorMessage(err);
  // Évite d'empiler la même erreur répétée en boucle (ex. dans un observateur).
  if (appErrors.value.some((e) => e.message === message)) return;
  appErrors.value = [...appErrors.value, { id: nextId++, message, detail: errorDetail(err, context) }].slice(-3);
}

export function dismissError(id: number) {
  appErrors.value = appErrors.value.filter((e) => e.id !== id);
}

// Après un redéploiement, les anciens fichiers JS n'existent plus : un onglet resté ouvert
// échoue en chargeant une page. On recharge alors une seule fois pour récupérer la nouvelle version.
const CHUNK_ERROR_RE = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk \S+ failed/i;
const RELOAD_KEY = "apim-monitor.chunk-reload";

export function isChunkLoadError(err: unknown): boolean {
  return CHUNK_ERROR_RE.test(errorMessage(err));
}

/** Recharge vers `path` si aucun rechargement automatique n'a eu lieu dans les 30 dernières secondes. */
export function reloadForNewVersion(path: string): boolean {
  const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  location.assign(path);
  return true;
}
