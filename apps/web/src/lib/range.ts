import { ref, watch } from "vue";
import type { Range } from "../types";

export const VALID_RANGES = ["1h", "6h", "24h", "7d"] as const;
const KEY = "apim-monitor.range";

export function isRange(v: unknown): v is Range {
  return typeof v === "string" && (VALID_RANGES as readonly string[]).includes(v);
}

const fromUrl = typeof location !== "undefined" ? new URLSearchParams(location.search).get("range") : null;
const fromStorage = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;

// Période globale partagée par tous les écrans et mémorisée entre les visites.
export const selectedRange = ref<Range>(isRange(fromUrl) ? fromUrl : isRange(fromStorage) ? fromStorage : "1h");

watch(selectedRange, (v) => {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    // ignore storage quota errors
  }
});
