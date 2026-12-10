export const REASON_LABEL: Record<string, string> = {
  errors: "erreurs 5xx",
  operation_errors: "route en erreur",
  latency: "latence élevée",
  traffic_drop: "trafic en chute",
  silence: "plus aucun trafic",
  source_unreachable: "source de données injoignable",
  probe_failed: "échec sonde synthétique",
};

export const reasonLabel = (r: string | null) => (r && REASON_LABEL[r]) || "cause inconnue";

export function formatDuration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

export const CHANGE_LABEL: Record<string, string> = {
  deployment: "Déploiement",
  config: "Changement de configuration",
  slot_swap: "Échange de slot",
  restart: "Redémarrage",
  stop_start: "Arrêt / démarrage",
  api_change: "Modification d'API",
};
export const CHANGE_ICON: Record<string, string> = {
  deployment: "🚀",
  config: "⚙️",
  slot_swap: "🔄",
  restart: "♻️",
  stop_start: "⏯️",
  api_change: "🧩",
};

export function agoLabel(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `il y a ${h} h` : `il y a ${Math.round(h / 24)} j`;
}
