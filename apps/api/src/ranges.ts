import type { Range } from "./types.js";

export const RANGE_KQL: Record<Range, { ago: string; bin: string }> = {
  "1h": { ago: "1h", bin: "1m" },
  "6h": { ago: "6h", bin: "5m" },
  "24h": { ago: "24h", bin: "15m" },
  "7d": { ago: "7d", bin: "1h" },
};
