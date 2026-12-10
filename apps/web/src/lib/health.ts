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
