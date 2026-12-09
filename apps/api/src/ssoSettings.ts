import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "./crypto.js";
import { HttpError } from "./errors.js";
import { isForbiddenMultiTenant } from "./oidc.js";

export type SsoEnvFallback = {
  enabled: boolean;
  tenantId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  customRedirectUri: string | null;
  defaultRedirectUri: string;
  adminGroup: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
};

export type SsoRuntimeConfig = {
  enabled: boolean;
  configured: boolean;
  tenantId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string;
  customRedirectUri: string | null;
  adminGroup: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
  source: "db" | "env" | "none";
};

export type SsoSettingsDto = {
  enabled: boolean;
  configured: boolean;
  tenantId: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  redirectUri: string;
  customRedirectUri: string | null;
  defaultRedirectUri: string;
  adminGroup: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
  source: "db" | "env" | "none";
  updatedAt: string | null;
};

export type SsoSettingsInput = {
  enabled: boolean;
  tenantId?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  clearClientSecret?: boolean;
  redirectUri?: string | null;
  adminGroup?: string | null;
  authRequired: boolean;
  demoLoginEnabled: boolean;
};

export type SsoTestResult = {
  ok: boolean;
  message: string;
  issuer?: string;
  authorizationEndpoint?: string;
};

type Row = {
  id: string;
  enabled: number;
  tenant_id: string | null;
  client_id: string | null;
  client_secret_enc: string | null;
  redirect_uri: string | null;
  admin_group: string | null;
  auth_required: number;
  demo_login_enabled: number;
  updated_at: string;
};

const ROW_ID = "microsoft";
const optStr = (v?: string | null) => (v && v.trim() ? v.trim() : null);

export class SsoSettingsRepo {
  constructor(
    private db: DatabaseSync,
    private secretKey: Buffer,
    private envFallback: SsoEnvFallback,
  ) {}

  private readRow(): Row | undefined {
    return this.db.prepare("SELECT * FROM sso_settings WHERE id = ?").get(ROW_ID) as unknown as Row | undefined;
  }

  getRuntime(): SsoRuntimeConfig {
    const row = this.readRow();
    if (!row) {
      const f = this.envFallback;
      const configured = Boolean(f.enabled && f.tenantId && f.clientId && f.clientSecret);
      return {
        enabled: f.enabled,
        configured,
        tenantId: f.tenantId,
        clientId: f.clientId,
        clientSecret: f.clientSecret,
        redirectUri: f.customRedirectUri ?? f.defaultRedirectUri,
        customRedirectUri: f.customRedirectUri,
        adminGroup: f.adminGroup,
        authRequired: f.authRequired,
        demoLoginEnabled: f.demoLoginEnabled,
        source: configured ? "env" : "none",
      };
    }

    const clientSecret = row.client_secret_enc ? decrypt(this.secretKey, row.client_secret_enc) : null;
    const enabled = row.enabled === 1;
    const configured = Boolean(enabled && row.tenant_id && row.client_id && clientSecret);
    return {
      enabled,
      configured,
      tenantId: row.tenant_id,
      clientId: row.client_id,
      clientSecret,
      redirectUri: row.redirect_uri ?? this.envFallback.defaultRedirectUri,
      customRedirectUri: row.redirect_uri,
      adminGroup: row.admin_group,
      authRequired: row.auth_required === 1,
      demoLoginEnabled: row.demo_login_enabled === 1,
      source: "db",
    };
  }

  getDto(): SsoSettingsDto {
    const row = this.readRow();
    const rt = this.getRuntime();
    return {
      enabled: rt.enabled,
      configured: rt.configured,
      tenantId: rt.tenantId,
      clientId: rt.clientId,
      hasClientSecret: Boolean(rt.clientSecret),
      redirectUri: rt.redirectUri,
      customRedirectUri: rt.customRedirectUri,
      defaultRedirectUri: this.envFallback.defaultRedirectUri,
      adminGroup: rt.adminGroup,
      authRequired: rt.authRequired,
      demoLoginEnabled: rt.demoLoginEnabled,
      source: rt.source,
      updatedAt: row?.updated_at ?? null,
    };
  }

  save(input: SsoSettingsInput): SsoSettingsDto {
    const existing = this.readRow();
    const tenantId = optStr(input.tenantId);
    if (tenantId && isForbiddenMultiTenant(tenantId)) {
      throw new HttpError(
        400,
        "Utilise le Tenant ID (GUID) de ton organisation Azure Entra ID : 'common', 'organizations' et 'consumers' ouvriraient l'accès à des comptes externes.",
      );
    }
    const clientId = optStr(input.clientId);
    const redirectUri = optStr(input.redirectUri);
    const adminGroup = optStr(input.adminGroup);

    let secretEnc: string | null;
    if (input.clearClientSecret) {
      secretEnc = null;
    } else if (input.clientSecret && input.clientSecret.trim()) {
      secretEnc = encrypt(this.secretKey, input.clientSecret.trim());
    } else if (existing) {
      secretEnc = existing.client_secret_enc;
    } else if (this.envFallback.clientSecret) {
      secretEnc = encrypt(this.secretKey, this.envFallback.clientSecret);
    } else {
      secretEnc = null;
    }

    const willBeConfigured = Boolean(input.enabled && tenantId && clientId && secretEnc);
    if (input.authRequired && !input.demoLoginEnabled && !willBeConfigured) {
      throw new HttpError(
        400,
        "Impossible de désactiver les comptes démo tant que le SSO Microsoft n'est pas configuré et activé",
      );
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sso_settings (id, enabled, tenant_id, client_id, client_secret_enc, redirect_uri, admin_group, auth_required, demo_login_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           enabled = excluded.enabled,
           tenant_id = excluded.tenant_id,
           client_id = excluded.client_id,
           client_secret_enc = excluded.client_secret_enc,
           redirect_uri = excluded.redirect_uri,
           admin_group = excluded.admin_group,
           auth_required = excluded.auth_required,
           demo_login_enabled = excluded.demo_login_enabled,
           updated_at = excluded.updated_at`,
      )
      .run(
        ROW_ID,
        input.enabled ? 1 : 0,
        tenantId,
        clientId,
        secretEnc,
        redirectUri,
        adminGroup,
        input.authRequired ? 1 : 0,
        input.demoLoginEnabled ? 1 : 0,
        now,
      );

    return this.getDto();
  }

  reset(): SsoSettingsDto {
    this.db.prepare("DELETE FROM sso_settings WHERE id = ?").run(ROW_ID);
    return this.getDto();
  }

  async testDiscovery(tenantOverride?: string | null, fetchImpl?: typeof fetch): Promise<SsoTestResult> {
    const tid = optStr(tenantOverride) ?? this.getRuntime().tenantId;
    if (!tid) {
      return { ok: false, message: "Renseigne d'abord le Tenant ID (GUID) de ton organisation Entra ID" };
    }
    if (isForbiddenMultiTenant(tid)) {
      return {
        ok: false,
        message: "Les valeurs multi-tenants (common, organizations, consumers) sont refusées : utilise le GUID de ton tenant Entra ID.",
      };
    }
    const fetchFn = fetchImpl ?? fetch;
    const url = `https://login.microsoftonline.com/${encodeURIComponent(tid)}/v2.0/.well-known/openid-configuration`;
    try {
      const res = await fetchFn(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
      const data = (await res.json().catch(() => null)) as {
        issuer?: string;
        authorization_endpoint?: string;
        error_description?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.issuer || !data?.authorization_endpoint) {
        return {
          ok: false,
          message: data?.error_description ?? data?.error ?? `Tenant injoignable ou invalide (HTTP ${res.status})`,
        };
      }
      return {
        ok: true,
        message: `Tenant Entra ID valide (${data.issuer})`,
        issuer: data.issuer,
        authorizationEndpoint: data.authorization_endpoint,
      };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}
