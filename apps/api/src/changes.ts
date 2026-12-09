import { createHash } from "node:crypto";
import type { ChangeEvent, ChangeKind } from "./types.js";

// Classification des opérations du journal d'activité. La première règle qui correspond gagne.
// Les lectures, listings de clés ou téléchargements de profils de publication ne correspondent à rien: ignorés.
const RULES: [RegExp, ChangeKind][] = [
  [/^microsoft\.web\/sites\/(?:slots\/)?slotsswap\/action$/, "slot_swap"],
  [/^microsoft\.web\/sites\/(?:slots\/)?(?:applyslotconfig|resetslotconfig)\/action$/, "slot_swap"],
  [/^microsoft\.web\/sites\/(?:slots\/)?restart\/action$/, "restart"],
  [/^microsoft\.web\/sites\/(?:slots\/)?(?:stop|start)\/action$/, "stop_start"],
  [
    /^microsoft\.web\/sites\/(?:slots\/)?(?:sourcecontrols\/(?:write|delete|action)|extensions\/write|host\/sync\/action|syncfunctiontriggers\/action|deployments?\/(?:write|action))$/,
    "deployment",
  ],
  [/^microsoft\.web\/sites\/(?:slots\/)?(?:write|config\/(?:[^/]+\/)?(?:write|delete))$/, "config"],
  // APIM: tout ce qui touche une API (définition, opérations, policies, révisions, releases).
  [/^microsoft\.apimanagement\/service\/apis\/(?:.+\/)?(?:write|delete)$/, "api_change"],
  // APIM: configuration du service (policies globales, backends, valeurs nommées, certificats, produits).
  [
    /^microsoft\.apimanagement\/service\/(?:write|delete|policies\/(?:write|delete)|backends\/(?:write|delete)|namedvalues\/(?:write|delete)|certificates\/(?:write|delete)|products\/(?:.+\/)?(?:write|delete))$/,
    "config",
  ],
];

export function classifyOperation(operation: string): ChangeKind | null {
  const op = operation.toLowerCase();
  return RULES.find(([re]) => re.test(op))?.[1] ?? null;
}

const WEB = /\/providers\/microsoft\.web\/sites\/([^/]+)(?:\/slots\/([^/]+))?/i;
const APIM = /\/providers\/microsoft\.apimanagement\/service\/([^/]+)(?:\/apis\/([^/;]+))?/i;

export function parseResourceId(id: string) {
  const web = WEB.exec(id);
  if (web) return { resourceType: "function_app" as const, resource: web[1]!, slot: web[2] ?? null, apiId: null };
  const apim = APIM.exec(id);
  // "monapi;rev=2" -> "monapi": le ApiId des logs de passerelle n'inclut pas la révision.
  if (apim) return { resourceType: "apim" as const, resource: apim[1]!, slot: null, apiId: apim[2] ?? null };
  return null;
}

export type ActivityRow = {
  time: Date | string;
  operation: string;
  status: string;
  resourceId: string;
  correlationId?: string | null;
  caller?: string | null;
};

export function toChangeEvents(rows: ActivityRow[], opts: { includeActor: boolean }): ChangeEvent[] {
  const byId = new Map<string, ChangeEvent>();
  for (const r of rows) {
    const kind = classifyOperation(r.operation);
    const res = parseResourceId(r.resourceId);
    if (!kind || !res) continue;
    const time = new Date(r.time).toISOString();
    const status = /fail/i.test(r.status) ? "failed" : "succeeded";
    // Une même opération génère souvent plusieurs lignes (même corrélation): on n'en garde qu'une.
    const key = [r.correlationId ?? Math.floor(Date.parse(time) / 60_000), r.resourceId.toLowerCase(), r.operation.toLowerCase(), status].join("|");
    const id = createHash("sha1").update(key).digest("hex").slice(0, 16);
    if (byId.has(id)) continue;
    const ev: ChangeEvent = { id, time, kind, status, ...res, operation: r.operation };
    if (opts.includeActor && r.caller) ev.actor = r.caller;
    byId.set(id, ev);
  }
  return [...byId.values()].sort((a, b) => b.time.localeCompare(a.time));
}

// Rattache les changements de Function App aux API qu'elles servent (configuration de la connexion).
// Sans aucune Function App configurée, le lien est inconnu: ces changements concernent toutes les API.
export function annotateChanges(events: ChangeEvent[], apps: { name: string; apiIds: string[] }[]): ChangeEvent[] {
  if (!apps.length) return events;
  const byName = new Map(apps.map((a) => [a.name.toLowerCase(), a.apiIds]));
  // Function App non configurée alors que d'autres le sont: elle ne concerne aucune API en particulier.
  return events.map((e) => (e.resourceType === "function_app" ? { ...e, apiIds: byName.get(e.resource.toLowerCase()) ?? [] } : e));
}

export function concernsApi(e: ChangeEvent, apiId: string): boolean {
  if (e.resourceType === "apim") return e.apiId === null || e.apiId === apiId;
  return e.apiIds === undefined || e.apiIds.includes(apiId);
}
