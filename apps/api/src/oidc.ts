import { createHash, createHmac, createPublicKey, timingSafeEqual, verify, type JsonWebKey, randomBytes } from "node:crypto";

export type MicrosoftIdClaims = {
  sub: string;
  oid: string | null;
  email: string;
  name: string;
  groups: string[];
  roles: string[];
  tid: string | null;
};

export const FORBIDDEN_MULTI_TENANTS = new Set(["common", "organizations", "consumers"]);

export function isForbiddenMultiTenant(tenantId: string): boolean {
  return FORBIDDEN_MULTI_TENANTS.has(tenantId.trim().toLowerCase());
}

type JwkKey = JsonWebKey & { kid?: string; kty?: string; use?: string };
type JwksProvider = (tenantId: string, forceRefresh?: boolean) => Promise<JwkKey[]>;

const jwksCache = new Map<string, { keys: JwkKey[]; fetchedAt: number }>();
const JWKS_TTL_MS = 60 * 60 * 1000;

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function buildMicrosoftAuthUrl(opts: {
  tenantId: string;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const url = new URL(`https://login.microsoftonline.com/${encodeURIComponent(opts.tenantId)}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", opts.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", opts.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", "openid profile email");
  url.searchParams.set("state", opts.state);
  url.searchParams.set("nonce", opts.nonce);
  url.searchParams.set("code_challenge", opts.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeCodeForTokens(opts: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<{ id_token: string; access_token?: string }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const endpoint = `https://login.microsoftonline.com/${encodeURIComponent(opts.tenantId)}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.codeVerifier,
  });
  const res = await fetchFn(endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await res.json().catch(() => null)) as { id_token?: string; access_token?: string; error?: string; error_description?: string } | null;
  if (!res.ok || !data?.id_token) {
    throw new Error(data?.error_description ?? data?.error ?? `Échec d'échange OAuth2 (${res.status})`);
  }
  return { id_token: data.id_token, access_token: data.access_token };
}

async function fetchMicrosoftJwks(tenantId: string, forceRefresh = false): Promise<JwkKey[]> {
  const now = Date.now();
  const cached = jwksCache.get(tenantId);
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/discovery/v2.0/keys`, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Impossible de récupérer les clés JWKS Microsoft (${res.status})`);
  const body = (await res.json()) as { keys?: JwkKey[] };
  const keys = body.keys ?? [];
  jwksCache.set(tenantId, { keys, fetchedAt: now });
  return keys;
}

function decodeJwtPart<T>(b64url: string): T {
  const json = Buffer.from(b64url, "base64url").toString("utf8");
  return JSON.parse(json) as T;
}

export async function verifyMicrosoftIdToken(
  idToken: string,
  opts: {
    tenantId: string;
    clientId: string;
    expectedNonce: string;
    allowMultiTenant?: boolean;
    jwksProvider?: JwksProvider;
    nowSec?: number;
  },
): Promise<MicrosoftIdClaims> {
  if (!opts.allowMultiTenant && isForbiddenMultiTenant(opts.tenantId)) {
    throw new Error("Les tenants multi-organisations (common, organizations, consumers) sont interdits : renseigne le GUID de ton tenant");
  }
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Jeton ID malformé");
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];

  const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Algorithme ou identifiant de clé JWT non supporté");
  }

  const provider = opts.jwksProvider ?? fetchMicrosoftJwks;
  let keys = await provider(opts.tenantId, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await provider(opts.tenantId, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error("Clé publique Microsoft introuvable pour ce jeton");

  const pubKey = createPublicKey({ key: jwk, format: "jwk" });
  const sigValid = verify(
    "RSA-SHA256",
    Buffer.from(`${headerB64}.${payloadB64}`),
    pubKey,
    Buffer.from(sigB64, "base64url"),
  );
  if (!sigValid) throw new Error("Signature du jeton ID Microsoft invalide");

  const payload = decodeJwtPart<Record<string, unknown>>(payloadB64);
  const audMatch = Array.isArray(payload.aud)
    ? payload.aud.includes(opts.clientId)
    : payload.aud === opts.clientId;
  if (!audMatch) throw new Error("Audience (aud) du jeton invalide");

  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now - 60) {
    throw new Error("Jeton ID expiré");
  }
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) {
    throw new Error("Jeton ID pas encore valide");
  }
  if (payload.nonce !== opts.expectedNonce) {
    throw new Error("Nonce OIDC invalide");
  }

  const tid = typeof payload.tid === "string" ? payload.tid : null;
  const multiTenant = opts.allowMultiTenant && isForbiddenMultiTenant(opts.tenantId);
  const expectedIssuer = multiTenant
    ? tid
      ? `https://login.microsoftonline.com/${tid}/v2.0`
      : null
    : `https://login.microsoftonline.com/${opts.tenantId}/v2.0`;
  if (!expectedIssuer || payload.iss !== expectedIssuer) {
    throw new Error("Émetteur (iss) Microsoft invalide");
  }

  const emailRaw = payload.email ?? payload.preferred_username ?? payload.upn;
  if (typeof emailRaw !== "string" || !emailRaw.includes("@")) {
    throw new Error("Adresse e-mail absente du jeton Microsoft");
  }

  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const oid = typeof payload.oid === "string" ? payload.oid : null;
  const name = typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : emailRaw;
  const groups = Array.isArray(payload.groups) ? payload.groups.filter((g): g is string => typeof g === "string") : [];
  const roles = Array.isArray(payload.roles) ? payload.roles.filter((r): r is string => typeof r === "string") : [];

  return { sub, oid, email: emailRaw.toLowerCase(), name, groups, roles, tid };
}

export function parseCookies(header?: string): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function signStateCookie(state: string, secret: Buffer): string {
  const sig = createHmac("sha256", secret).update(state).digest("base64url");
  return `${state}.${sig}`;
}

export function verifyStateCookie(cookieVal: string | undefined, secret: Buffer): string | null {
  if (!cookieVal) return null;
  const dot = cookieVal.lastIndexOf(".");
  if (dot <= 0) return null;
  const state = cookieVal.slice(0, dot);
  const sig = cookieVal.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(state).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return state;
}

export function sanitizeReturnTo(raw?: string): string {
  if (!raw || typeof raw !== "string") return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) return "/";
  return trimmed;
}
