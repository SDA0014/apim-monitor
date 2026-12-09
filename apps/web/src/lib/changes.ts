import type { IconName } from "../components/layout/Icon.vue";
import type { ChangeEvent, ChangeKind } from "../types";

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  deployment: "Déploiement",
  config: "Configuration",
  slot_swap: "Échange de slot",
  restart: "Redémarrage",
  stop_start: "Arrêt / démarrage",
  api_change: "Modification d'API",
};

export const CHANGE_ICON: Record<ChangeKind, string> = {
  deployment: "🚀",
  config: "⚙️",
  slot_swap: "🔄",
  restart: "♻️",
  stop_start: "⏯️",
  api_change: "🧩",
};

export const CHANGE_ICON_NAME: Record<ChangeKind, IconName> = {
  deployment: "deploy",
  config: "sliders",
  slot_swap: "swap",
  restart: "refresh",
  stop_start: "power",
  api_change: "api",
};

export const CHANGE_BADGE_CLASS: Record<ChangeKind, string> = {
  deployment: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  config: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800",
  slot_swap: "bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-800",
  restart: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  stop_start: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  api_change: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
};

export const CHANGE_COLOR: Record<ChangeKind, string> = {
  deployment: "#0284c7",
  config: "#7c3aed",
  slot_swap: "#0891b2",
  restart: "#64748b",
  stop_start: "#64748b",
  api_change: "#6366f1",
};

export function whereOf(c: ChangeEvent): string {
  if (c.apiId) return `${c.apiId} · ${c.resource}`;
  return c.slot ? `${c.resource} (slot ${c.slot})` : c.resource;
}

export function concerns(c: ChangeEvent, apiId: string): boolean {
  if (c.resourceType === "apim") return c.apiId === null || c.apiId === apiId;
  return c.apiIds === undefined || c.apiIds.includes(apiId);
}
