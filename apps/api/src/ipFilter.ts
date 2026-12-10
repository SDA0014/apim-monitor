import { BlockList, isIPv4, isIPv6 } from "node:net";

export const MAX_ALLOWED_IPS = 50;

const ALLOWED_IP_CHARS = /^[0-9a-f.:/]+$/;
const SAFE_API_ID = /^[\w.\-]{1,128}$/;
const MAX_BLOCKLIST_CACHE = 128;

const blockListCache = new Map<string, BlockList>();

/** Normalise et valide une adresse IP (v4/v6) ou plage CIDR. Retourne null si invalide. */
export function normalizeIpEntry(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s || !ALLOWED_IP_CHARS.test(s)) return null;

  const parts = s.split("/");
  if (parts.length === 1) {
    return isIPv4(s) || isIPv6(s) ? s : null;
  }
  if (parts.length === 2) {
    const [addr, prefixStr] = parts;
    if (!addr || !prefixStr || !/^\d{1,3}$/.test(prefixStr)) return null;
    const prefix = Number(prefixStr);
    if (isIPv4(addr) && prefix >= 0 && prefix <= 32) return `${addr}/${prefix}`;
    if (isIPv6(addr) && prefix >= 0 && prefix <= 128) return `${addr}/${prefix}`;
    return null;
  }
  return null;
}

/** Indique si une chaîne est une adresse IP (v4/v6) ou plage CIDR valide. */
export function isValidIpEntry(raw: string): boolean {
  return normalizeIpEntry(raw) !== null;
}

/** Normalise, déduplique et borne une liste d'IP / plages CIDR autorisées. */
export function normalizeIpList(ips?: readonly string[]): string[] {
  if (!ips?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ips) {
    const norm = normalizeIpEntry(raw);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
      if (out.length >= MAX_ALLOWED_IPS) break;
    }
  }
  return out;
}

/** Extrait une adresse IP propre depuis CallerIpAddress (gère IPv4:port et [IPv6]:port). */
export function extractCallerIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  const v6Bracket = /^\[([0-9a-fA-F:]+)\](?::\d+)?$/.exec(s);
  if (v6Bracket?.[1]) {
    return isIPv6(v6Bracket[1]) ? v6Bracket[1].toLowerCase() : null;
  }

  const v4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(s);
  if (v4Port?.[1]) {
    return isIPv4(v4Port[1]) ? v4Port[1] : null;
  }

  if (isIPv4(s)) return s;
  if (isIPv6(s)) return s.toLowerCase();
  return null;
}

function getBlockList(normalized: readonly string[]): BlockList {
  const cacheKey = normalized.join(",");
  const cached = blockListCache.get(cacheKey);
  if (cached) return cached;

  const bl = new BlockList();
  for (const entry of normalized) {
    const slash = entry.indexOf("/");
    if (slash !== -1) {
      const addr = entry.slice(0, slash);
      const prefix = Number(entry.slice(slash + 1));
      bl.addSubnet(addr, prefix, isIPv6(addr) ? "ipv6" : "ipv4");
    } else {
      bl.addAddress(entry, isIPv6(entry) ? "ipv6" : "ipv4");
    }
  }

  if (blockListCache.size >= MAX_BLOCKLIST_CACHE) {
    const oldest = blockListCache.keys().next().value;
    if (oldest !== undefined) blockListCache.delete(oldest);
  }
  blockListCache.set(cacheKey, bl);
  return bl;
}

/** Vérifie si l'IP appelante correspond à la liste autorisée (liste vide = toutes autorisées). */
export function matchesAllowedIp(callerIp: string | null | undefined, allowedIps?: readonly string[]): boolean {
  const normalized = normalizeIpList(allowedIps);
  if (normalized.length === 0) return true;

  const ip = extractCallerIp(callerIp);
  if (!ip) return false;

  const bl = getBlockList(normalized);
  return bl.check(ip, isIPv6(ip) ? "ipv6" : "ipv4");
}

/** Construit la condition booléenne KQL sur CallerIpAddress (null si aucune restriction). */
export function kqlAllowedIpCondition(allowedIps?: readonly string[]): string | null {
  const normalized = normalizeIpList(allowedIps);
  if (normalized.length === 0) return null;

  const v4Exact: string[] = [];
  const v4Cidr: string[] = [];
  const v6All: string[] = [];

  for (const entry of normalized) {
    const slash = entry.indexOf("/");
    if (slash === -1) {
      if (isIPv4(entry)) v4Exact.push(entry);
      else if (isIPv6(entry)) v6All.push(`${entry}/128`);
    } else {
      const addr = entry.slice(0, slash);
      if (isIPv4(addr)) v4Cidr.push(entry);
      else if (isIPv6(addr)) v6All.push(entry);
    }
  }

  const parts: string[] = [];
  if (v4Exact.length) {
    parts.push(`CallerIpAddress in (${v4Exact.map((ip) => `"${ip}"`).join(", ")})`);
  }
  if (v4Cidr.length) {
    parts.push(`ipv4_is_in_any_range(CallerIpAddress, dynamic([${v4Cidr.map((c) => `"${c}"`).join(", ")}]))`);
  }
  if (v6All.length) {
    parts.push(`ipv6_is_in_any_range(CallerIpAddress, dynamic([${v6All.map((c) => `"${c}"`).join(", ")}]))`);
  }

  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(" or ")})`;
}

/** Construit une expression booléenne KQL combinant le filtre connexion par défaut et les surcharges par API. */
export function kqlPerApiIpAllowedExpr(
  defaultIps: readonly string[],
  apiOverrides: readonly { apiId: string; allowedIps: readonly string[] }[],
): string | null {
  const defaultCond = kqlAllowedIpCondition(defaultIps);
  const differing = apiOverrides.filter(
    (o) => SAFE_API_ID.test(o.apiId) && kqlAllowedIpCondition(o.allowedIps) !== defaultCond,
  );

  if (!defaultCond && differing.length === 0) return null;
  if (differing.length === 0) return defaultCond;

  const branches = differing.map((o) => `ApiId == "${o.apiId}", ${kqlAllowedIpCondition(o.allowedIps) ?? "true"}`);
  return `case(${branches.join(", ")}, ${defaultCond ?? "true"})`;
}
