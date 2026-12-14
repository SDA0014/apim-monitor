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
// Seuils dynamiques : sous ce volume de référence, la latence et le taux d'erreur habituels ne sont pas fiables.
export const MIN_REFERENCE_REQUESTS = 100;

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
  dynamicBaseline?: boolean; // seuils dynamiques : comparer à la référence habituelle (défaut false)
  dynamicFactor?: number; // dégradée si la valeur dépasse N × la référence (défaut 3)
  dynamicMinP95Ms?: number; // plancher de latence : en dessous, jamais « lente » (défaut 300 ms)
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
  dynamicBaseline: false,
  dynamicFactor: 3,
  dynamicMinP95Ms: 300,
};

export type HealthInput = {
  requests: number; // sur la fenêtre récente
  errors: number; // erreurs sur la fenêtre récente
  p95Ms: number;
  baselineRequests?: number; // même fenêtre, la veille
  operations?: { operation: string; requests: number; errors: number }[];
  // Référence pour les seuils dynamiques : même heure la veille et il y a 7 jours (fenêtres d'1 h).
  reference?: { requests: number; errors: number; p95Ms: number };
};

export type EffectiveThresholds = {
  degradedErrorRate: number;
  downErrorRate: number;
  latencyMs: number;
  dynamic: boolean; // false : seuils fixes (option désactivée ou référence insuffisante)
};

/**
 * Seuils réellement appliqués à une API. En mode dynamique, une API est « dégradée » quand elle dépasse
 * N fois sa valeur habituelle, sans descendre sous les seuils fixes (taux d'erreur) ni sous le plancher
 * de latence. Le seuil de panne reste un plancher fixe. Sans référence fiable : seuils fixes.
 */
export function effectiveThresholds(t: HealthThresholds, reference?: HealthInput["reference"]): EffectiveThresholds {
  const fixed = { degradedErrorRate: t.degradedErrorRate, downErrorRate: t.downErrorRate, latencyMs: t.degradedP95Ms, dynamic: false };
  if (!t.dynamicBaseline || !reference || reference.requests < MIN_REFERENCE_REQUESTS) return fixed;
  const factor = t.dynamicFactor ?? DEFAULT_THRESHOLDS.dynamicFactor;
  const minP95 = t.dynamicMinP95Ms ?? DEFAULT_THRESHOLDS.dynamicMinP95Ms;
  const refRate = reference.errors / reference.requests;
  const degradedErrorRate = Math.max(t.degradedErrorRate, refRate * factor);
  return {
    degradedErrorRate,
    downErrorRate: Math.max(t.downErrorRate, degradedErrorRate),
    latencyMs: reference.p95Ms > 0 ? Math.max(minP95, Math.round(reference.p95Ms * factor)) : t.degradedP95Ms,
    dynamic: true,
  };
}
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

  const eff = effectiveThresholds(t, s.reference);
  if (t.enableErrors !== false && s.requests >= MIN_REQUESTS_FOR_ERRORS) {
    const errorRate = s.errors / s.requests;
    if (errorRate >= eff.downErrorRate) return attach("down", "errors");
    if (errorRate >= eff.degradedErrorRate) return attach("degraded", "errors");
  }
  if (t.enableLatency !== false && s.p95Ms >= eff.latencyMs) return attach("degraded", "latency");
  if (t.enableTrafficDrop !== false && hasBaseline && s.requests < s.baselineRequests! * t.trafficDropRatio) {
    return attach("degraded", "traffic_drop");
  }
  if (failingOperations.length > 0) {
    return { health: "degraded", reason: "operation_errors", failingOperations };
  }
  return { health: "ok", reason: null };
}
