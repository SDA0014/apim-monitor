import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { AuditRepo } from "../audit.js";
import { resolveRequestPrincipal, SESSION_COOKIE } from "../auth.js";
import { isDemoLoginImplicit, isProduction } from "../config.js";
import { isLoopbackIp } from "../netGuard.js";
import { HttpError } from "../errors.js";
import {
  buildMicrosoftAuthUrl,
  createPkcePair,
  exchangeCodeForTokens,
  parseCookies,
  sanitizeReturnTo,
  signStateCookie,
  verifyMicrosoftIdToken,
  verifyStateCookie,
} from "../oidc.js";
import type { SsoSettingsRepo } from "../ssoSettings.js";
import { createRateLimiter } from "../rateLimit.js";
import type { UserRepo } from "../users.js";

const OAUTH_STATE_COOKIE = "apim_oauth_state";
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 500;

export type AuthErrorCode =
  | "oauth_denied"
  | "sso_unconfigured"
  | "invalid_state"
  | "session_expired"
  | "account_disabled"
  | "auth_failed";

type PendingOAuth = { nonce: string; codeVerifier: string; returnTo: string; createdAt: number };

function serializeCookie(name: string, value: string, maxAgeSec: number, secure: boolean): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSec}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function setSessionCookie(reply: FastifyReply, token: string): void {
  reply.header("Set-Cookie", serializeCookie(SESSION_COOKIE, token, 7 * 86_400, isProduction));
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.header("Set-Cookie", serializeCookie(SESSION_COOKIE, "", 0, isProduction));
}

export async function authRoutes(
  app: FastifyInstance,
  opts: { users: UserRepo; ssoSettings: SsoSettingsRepo; audit?: AuditRepo; secretKey: Buffer },
): Promise<void> {
  const { users, ssoSettings, audit, secretKey } = opts;
  const pending = new Map<string, PendingOAuth>();
  const loginRateLimit = createRateLimiter({ windowMs: 60_000, max: 20, keyPrefix: "auth-login" });
  const callbackRateLimit = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: "auth-callback" });
  const demoRateLimit = createRateLimiter({ windowMs: 60_000, max: 20, keyPrefix: "auth-demo" });

  function prunePending() {
    const cutoff = Date.now() - PENDING_TTL_MS;
    for (const [k, v] of pending) {
      if (v.createdAt < cutoff) pending.delete(k);
    }
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (!oldest) break;
      pending.delete(oldest);
    }
  }

  // Connexion démo : sans mot de passe, donc jamais accessible à distance quand elle n'est active que par défaut.
  function demoAllowed(req: { ip?: string }): boolean {
    const sso = ssoSettings.getRuntime();
    if (!sso.demoLoginEnabled) return false;
    if (sso.source === "db" || !isDemoLoginImplicit) return true;
    return isLoopbackIp(req.ip);
  }

  app.get("/api/auth/me", async (req) => {
    const sso = ssoSettings.getRuntime();
    const demoOn = demoAllowed(req);
    let principal = null;
    try {
      principal = resolveRequestPrincipal(req, users, sso.adminGroup ?? undefined);
    } catch {
      principal = null;
    }

    const demoUsers = demoOn
      ? users
          .list()
          .filter((u) => u.active && u.provider === "demo")
          .map((u) => ({ email: u.email, displayName: u.displayName, role: u.role }))
      : undefined;

    return {
      authenticated: Boolean(principal),
      user: principal,
      authMode: principal?.authMode ?? null,
      authRequired: sso.authRequired,
      microsoftConfigured: sso.configured,
      demoLoginEnabled: demoOn,
      redirectUri: sso.redirectUri,
      ...(demoUsers ? { demoUsers } : {}),
    };
  });

  app.get("/api/auth/microsoft/login", { preHandler: loginRateLimit }, async (req, reply) => {
    const sso = ssoSettings.getRuntime();
    if (!sso.configured || !sso.tenantId || !sso.clientId) {
      throw new HttpError(503, "SSO Microsoft non configuré (configure-le dans Administration > Utilisateurs & Droits)");
    }
    prunePending();
    const { returnTo } = z.object({ returnTo: z.string().optional() }).parse(req.query);
    const state = randomBytes(24).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const { codeVerifier, codeChallenge } = createPkcePair();

    pending.set(state, {
      nonce,
      codeVerifier,
      returnTo: sanitizeReturnTo(returnTo),
      createdAt: Date.now(),
    });

    const signedState = signStateCookie(state, secretKey);
    reply.header("Set-Cookie", serializeCookie(OAUTH_STATE_COOKIE, signedState, 600, isProduction));

    const url = buildMicrosoftAuthUrl({
      tenantId: sso.tenantId,
      clientId: sso.clientId,
      redirectUri: sso.redirectUri,
      state,
      nonce,
      codeChallenge,
    });
    return reply.redirect(url);
  });

  app.get("/api/auth/microsoft/callback", { preHandler: callbackRateLimit }, async (req, reply) => {
    const sso = ssoSettings.getRuntime();
    const q = z
      .object({
        code: z.string().optional(),
        state: z.string().optional(),
        error: z.string().optional(),
        error_description: z.string().optional(),
      })
      .parse(req.query);

    const failRedirect = (code: AuthErrorCode, auditMsg: string) => {
      audit?.record({
        actorEmail: null,
        actorName: "Inconnu (SSO)",
        actorRole: "viewer",
        authMode: "microsoft",
        ip: req.ip ?? null,
        category: "auth",
        action: "auth.login.failed",
        summary: `Échec connexion SSO Microsoft (${code}) : ${auditMsg.slice(0, 160)}`,
        status: "error",
      });
      reply.header("Set-Cookie", serializeCookie(OAUTH_STATE_COOKIE, "", 0, isProduction));
      return reply.redirect(`/login?auth_error=${code}`);
    };

    if (q.error) {
      return failRedirect("oauth_denied", q.error_description ?? q.error);
    }
    if (!sso.configured || !sso.tenantId || !sso.clientId || !sso.clientSecret) {
      return failRedirect("sso_unconfigured", "SSO Microsoft non configuré");
    }

    const cookies = parseCookies(req.headers.cookie);
    const cookieState = verifyStateCookie(cookies[OAUTH_STATE_COOKIE], secretKey);
    if (!q.code || !q.state || !cookieState || cookieState !== q.state) {
      return failRedirect("invalid_state", "État OAuth2 invalide ou expiré");
    }

    const entry = pending.get(q.state);
    pending.delete(q.state);
    if (!entry || Date.now() - entry.createdAt > PENDING_TTL_MS) {
      return failRedirect("session_expired", "Session d'authentification expirée, merci de réessayer");
    }

    try {
      const tokens = await exchangeCodeForTokens({
        tenantId: sso.tenantId,
        clientId: sso.clientId,
        clientSecret: sso.clientSecret,
        redirectUri: sso.redirectUri,
        code: q.code,
        codeVerifier: entry.codeVerifier,
      });

      const claims = await verifyMicrosoftIdToken(tokens.id_token, {
        tenantId: sso.tenantId,
        clientId: sso.clientId,
        expectedNonce: entry.nonce,
      });

      const targetGroup = sso.adminGroup?.trim().toLowerCase();
      const roleSet = new Set([...claims.roles, ...claims.groups].map((s) => s.toLowerCase()));
      const isEntraAdmin =
        roleSet.has("admin") ||
        roleSet.has("administrator") ||
        Boolean(targetGroup && roleSet.has(targetGroup));

      const user = users.upsertMicrosoftUser({
        externalId: claims.oid ?? claims.sub,
        email: claims.email,
        displayName: claims.name,
        isEntraAdmin,
        provider: "microsoft",
      });

      const session = users.createSession(user.id);
      audit?.record({
        actorEmail: user.email,
        actorName: user.displayName,
        actorRole: user.role,
        authMode: "microsoft",
        ip: req.ip ?? null,
        category: "auth",
        action: "auth.login.microsoft",
        targetType: "user",
        targetId: user.id,
        targetName: user.email,
        summary: `Connexion SSO Microsoft Entra ID (${user.role})`,
        meta: { role: user.role, isEntraAdmin },
      });
      reply.header("Set-Cookie", [
        serializeCookie(OAUTH_STATE_COOKIE, "", 0, isProduction),
        serializeCookie(SESSION_COOKIE, session.token, 7 * 86_400, isProduction),
      ]);
      return reply.redirect(entry.returnTo);
    } catch (e) {
      app.log.warn({ err: e }, "Échec du callback SSO Microsoft");
      const rawMsg = e instanceof Error ? e.message : "Échec de connexion Microsoft";
      const code: AuthErrorCode = e instanceof HttpError && e.statusCode === 403 ? "account_disabled" : "auth_failed";
      return failRedirect(code, rawMsg);
    }
  });

  app.post("/api/auth/demo-login", { preHandler: demoRateLimit }, async (req, reply) => {
    if (!demoAllowed(req)) {
      throw new HttpError(404, "Connexion démo désactivée");
    }
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const user = users.getByEmail(email);
    if (!user || !user.active || user.provider !== "demo") {
      audit?.record({
        actorEmail: email,
        actorName: email,
        actorRole: "viewer",
        authMode: "demo",
        ip: req.ip ?? null,
        category: "auth",
        action: "auth.login.failed",
        summary: `Tentative de connexion démo refusée (${email})`,
        status: "error",
      });
      throw new HttpError(401, "Compte de démonstration inconnu ou inactif");
    }
    const session = users.createSession(user.id);
    setSessionCookie(reply, session.token);
    audit?.record({
      actorEmail: user.email,
      actorName: user.displayName,
      actorRole: user.role,
      authMode: "demo",
      ip: req.ip ?? null,
      category: "auth",
      action: "auth.login.demo",
      targetType: "user",
      targetId: user.id,
      targetName: user.email,
      summary: `Connexion via compte démo (${user.role})`,
      meta: { role: user.role },
    });
    return {
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        permissions: user.permissions,
        allowedConnections: user.allowedConnections,
        authMode: "demo" as const,
      },
    };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE];
    let principal = null;
    try {
      principal = resolveRequestPrincipal(req, users, ssoSettings.getRuntime().adminGroup ?? undefined);
    } catch {
      principal = null;
    }
    if (token) users.revokeSession(token);
    if (principal) {
      audit?.record({
        actorEmail: principal.email,
        actorName: principal.displayName,
        actorRole: principal.role,
        authMode: principal.authMode,
        ip: req.ip ?? null,
        category: "auth",
        action: "auth.logout",
        targetType: "user",
        targetId: principal.id,
        targetName: principal.email,
        summary: "Déconnexion",
      });
    }
    clearSessionCookie(reply);
    return { ok: true };
  });
}
