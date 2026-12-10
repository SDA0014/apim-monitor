import type { Health, HealthReason, OperationAnomaly } from "./types.js";

// Fenêtre glissante (minutes) utilisée pour juger de la santé "actuelle" d'une API.
export const HEALTH_WINDOW_MIN = 5;
// Fenêtre (minutes) utilisée pour détecter une route isolée en anomalie.
export const OP_HEALTH_WINDOW_MIN = 15;
// Référence pour détecter une chute de trafic: la même fenêtre, 24 h plus tôt.
export const BASELINE_OFFSET_MIN = 24 * 60;

// Sous ce volume, un taux d'erreur ne veut rien dire (1 erreur sur 2 requêtes).
export const MIN_REQUESTS_FOR_ERRORS = 10;
// Seuils minimaux pour signaler une opération en erreur sans faux positif.
export const MIN_OP_REQUESTS_FOR_ERRORS = 5;
export const MIN_OP_ERRORS_COUNT = 3;
// Une API trop peu sollicitée à cette heure-là n'a pas de "trafic habituel" fiable.
export const MIN_BASELINE_REQUESTS = 30;

export type HealthThresholds = {
  downErrorRate: number; // défaut 0.10 (10 %)
  degradedErrorRate: number; // défaut 0.02 (2 %)
  degradedP95Ms: number; // défaut 800 ms
  trafficDropRatio: number; // défaut 0.20 (20 %)
  sloTarget: number; // défaut 0.999 (99.9 %)
  errorCodes?: string[]; // codes comptés en erreur (défaut ["5xx"])
  ignoredCodes?: number[]; // codes ignorés dans les erreurs/SLO (ex. [404])
  allowedIps?: string[]; // adresses IP / CIDR autorisées à superviser (vide = toutes)
  enableErrors?: boolean; // activer détection taux d'erreur global (défaut true)
  enableLatency?: boolean; // activer détection latence p95 (défaut true)
  enableTrafficDrop?: boolean; // activer détection chute de trafic vs veille (défaut true)
  enableSilence?: boolean; // activer détection silence total (défaut true)
  enableOperationErrors?: boolean; // activer détection route isolée en erreur (défaut true)
  confirmChecks?: number | null; // vérifications mauvaises avant incident (null = valeur serveur)
  resolveChecks?: number | null; // vérifications OK avant rétablissement (null = valeur serveur)
  runbookUrl?: string | null; // lien vers procédure / runbook injecté dans les alertes
  customMessage?: string | null; // contexte métier / consigne injecté dans les alertes
};

export const DEFAULT_THRESHOLDS: Required<HealthThresholds> = {
  downErrorRate: 0.1,
  degradedErrorRate: 0.02,
  degradedP95Ms: 800,
  trafficDropRatio: 0.2,
  sloTarget: 0.999,
  errorCodes: ["5xx"],
  ignoredCodes: [],
  allowedIps: [],
  enableErrors: true,
  enableLatency: true,
  enableTrafficDrop: true,
  enableSilence: true,
  enableOperationErrors: true,
  confirmChecks: null,
  resolveChecks: null,
  runbookUrl: null,
  customMessage: null,
};

export type HealthInput = {
  requests: number; // sur la fenêtre récente
  errors: number; // erreurs sur la fenêtre récente
  p95Ms: number;
  baselineRequests?: number; // même fenêtre, la veille
  operations?: { operation: string; requests: number; errors: number }[];
};
export type HealthResult = {
  health: Health;
  reason: HealthReason | null;
  failingOperations?: OperationAnomaly[];
};

function detectFailingOperations(
  ops: { operation: string; requests: number; errors: number }[] | undefined,
  t: HealthThresholds,
): OperationAnomaly[] {
  if (!ops?.length) return [];
  const anomalies: OperationAnomaly[] = [];
  for (const op of ops) {
    if (op.requests < MIN_OP_REQUESTS_FOR_ERRORS || op.errors < MIN_OP_ERRORS_COUNT) continue;
    const errorRate = op.errors / op.requests;
    if (errorRate < t.degradedErrorRate) continue;
    anomalies.push({
      operation: op.operation,
      requests: op.requests,
      errors: op.errors,
      errorRate,
      severity: errorRate >= t.downErrorRate ? "down" : "degraded",
    });
  }
  return anomalies
    .sort((a, b) => (a.severity === b.severity ? b.errors - a.errors : a.severity === "down" ? -1 : 1))
    .slice(0, 5);
}

// Seule la santé côté serveur compte: les 4xx sont des erreurs clientes, pas une panne de l'API.
// Le silence et la chute de trafic comptent aussi: une API injoignable ne produit aucune erreur 5xx.
export function computeHealth(s: HealthInput, t: HealthThresholds = DEFAULT_THRESHOLDS): HealthResult {
  const hasBaseline = (s.baselineRequests ?? 0) >= MIN_BASELINE_REQUESTS;
  const failingOperations = t.enableOperationErrors !== false ? detectFailingOperations(s.operations, t) : [];
  const attach = (health: Health, reason: HealthReason | null): HealthResult =>
    failingOperations.length ? { health, reason, failingOperations } : { health, reason };

  if (s.requests === 0) {
    return t.enableSilence !== false && hasBaseline ? attach("down", "silence") : attach("unknown", null);
  }

  if (t.enableErrors !== false && s.requests >= MIN_REQUESTS_FOR_ERRORS) {
    const errorRate = s.errors / s.requests;
    if (errorRate >= t.downErrorRate) return attach("down", "errors");
    if (errorRate >= t.degradedErrorRate) return attach("degraded", "errors");
  }
  if (t.enableLatency !== false && s.p95Ms >= t.degradedP95Ms) return attach("degraded", "latency");
  if (t.enableTrafficDrop !== false && hasBaseline && s.requests < s.baselineRequests! * t.trafficDropRatio) {
    return attach("degraded", "traffic_drop");
  }
  if (failingOperations.length > 0) {
    return { health: "degraded", reason: "operation_errors", failingOperations };
  }
  return { health: "ok", reason: null };
}
