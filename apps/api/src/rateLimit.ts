import type { FastifyRequest } from "fastify";
import { HttpError } from "./errors.js";

const MAX_KEYS = 10_000;

/**
 * Limiteur de débit en mémoire par adresse IP et préfixe de route (zéro dépendance externe).
 */
export function createRateLimiter(opts: { windowMs: number; max: number; keyPrefix: string }) {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  function prune(now: number) {
    for (const [k, b] of buckets) {
      if (b.resetAt <= now) buckets.delete(k);
    }
    while (buckets.size >= MAX_KEYS) {
      const oldest = buckets.keys().next().value;
      if (!oldest) break;
      buckets.delete(oldest);
    }
  }

  return async function rateLimitHook(req: FastifyRequest): Promise<void> {
    const now = Date.now();
    if (buckets.size >= MAX_KEYS) prune(now);

    const ip = req.ip || "unknown";
    const key = `${opts.keyPrefix}:${ip}`;
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
      return;
    }

    existing.count += 1;
    if (existing.count > opts.max) {
      throw new HttpError(429, "Trop de requêtes, merci de patienter un instant");
    }
  };
}
