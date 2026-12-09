import type { FastifyRequest } from "fastify";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { parseCookies } from "./oidc.js";
import { ROLE_PERMISSIONS, type Permission, type UserRepo, type UserRole } from "./users.js";

export const SESSION_COOKIE = "apim_session";

export type PrincipalRole = "admin" | "viewer";
export type PrincipalInfo = {
  authMode: "entra" | "token" | "open";
  authenticated: boolean;
  role: PrincipalRole;
  user: string | null;
};

export type AuthPrincipal = {
  id: string | null;
  email: string | null;
  displayName: string;
  role: UserRole;
  permissions: readonly Permission[];
  allowedConnections: string[];
  authMode: "microsoft" | "entra" | "demo";
};

type EasyAuthPrincipal = {
  userDetails?: string;
  userRoles?: string[];
  claims?: { typ?: string; val?: string }[];
};

function parseEasyAuth(header: string): EasyAuthPrincipal | null {
  try {
    const json = Buffer.from(header, "base64").toString("utf8");
    const parsed = JSON.parse(json) as EasyAuthPrincipal;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Résout l'identité SSO Entra ID (Azure App Service Easy Auth `x-ms-client-principal`
 * ou reverse-proxy `x-auth-user` / `x-auth-roles`) et détermine le rôle `admin` ou `viewer`.
 * Désactivé par défaut (`trustProxyAuth` requis) pour empêcher l'usurpation d'en-têtes HTTP.
 */
export function resolvePrincipal(
  req: FastifyRequest,
  entraAdminGroup?: string,
  opts?: { trustProxyAuth?: boolean },
): PrincipalInfo | null {
  if (!opts?.trustProxyAuth) return null;

  const easyHeader = req.headers["x-ms-client-principal"];
  if (typeof easyHeader === "string" && easyHeader.trim()) {
    const p = parseEasyAuth(easyHeader.trim());
    if (p) {
      const roles = new Set((p.userRoles ?? []).map((r) => r.toLowerCase()));
      const claims = p.claims ?? [];
      const claimValues = new Set(claims.map((c) => (c.val ?? "").toLowerCase()));
      const adminTarget = entraAdminGroup?.trim().toLowerCase();
      const isAdmin =
        roles.has("admin") ||
        roles.has("administrator") ||
        (Boolean(adminTarget) && (roles.has(adminTarget!) || claimValues.has(adminTarget!)));
      const nameClaim = claims.find((c) => c.typ === "name" || c.typ === "preferred_username")?.val;
      return {
        authMode: "entra",
        authenticated: true,
        role: isAdmin ? "admin" : "viewer",
        user: p.userDetails ?? nameClaim ?? "utilisateur-entra",
      };
    }
  }

  const proxyUser = req.headers["x-auth-user"];
  if (typeof proxyUser === "string" && proxyUser.trim()) {
    const proxyRoles = String(req.headers["x-auth-roles"] ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const adminTarget = entraAdminGroup?.trim().toLowerCase();
    const isAdmin =
      proxyRoles.includes("admin") ||
      proxyRoles.includes("administrator") ||
      (Boolean(adminTarget) && proxyRoles.includes(adminTarget!));
    return {
      authMode: "entra",
      authenticated: true,
      role: isAdmin ? "admin" : "viewer",
      user: proxyUser.trim(),
    };
  }

  return null;
}

/**
 * Résout l'utilisateur complet (cookie session OIDC/démo ou en-têtes Easy Auth) et ses droits RBAC.
 */
export function resolveRequestPrincipal(
  req: FastifyRequest,
  users: UserRepo,
  entraAdminGroup?: string,
  opts?: { trustProxyAuth?: boolean },
): AuthPrincipal | null {
  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE];
  if (sessionToken) {
    const u = users.getUserBySessionToken(sessionToken);
    if (u) {
      return {
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        permissions: u.permissions,
        allowedConnections: u.allowedConnections,
        authMode: u.provider === "demo" ? "demo" : "microsoft",
      };
    }
  }

  const headerSso = resolvePrincipal(req, entraAdminGroup, {
    trustProxyAuth: opts?.trustProxyAuth ?? config.TRUST_PROXY_AUTH,
  });
  if (headerSso) {
    const email = headerSso.user?.includes("@") ? headerSso.user : null;
    if (email) {
      const dbUser = users.getByEmail(email);
      if (dbUser) {
        if (!dbUser.active) {
          throw new HttpError(403, "Compte utilisateur désactivé");
        }
        return {
          id: dbUser.id,
          email: dbUser.email,
          displayName: dbUser.displayName,
          role: headerSso.role === "admin" ? "admin" : dbUser.role,
          permissions: ROLE_PERMISSIONS[headerSso.role === "admin" ? "admin" : dbUser.role],
          allowedConnections: dbUser.allowedConnections,
          authMode: "entra",
        };
      }
    }
    return {
      id: null,
      email,
      displayName: headerSso.user ?? "utilisateur-entra",
      role: headerSso.role,
      permissions: ROLE_PERMISSIONS[headerSso.role],
      allowedConnections: [],
      authMode: "entra",
    };
  }

  return null;
}
