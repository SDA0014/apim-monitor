import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(3000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  // Active la connexion de démonstration (données fictives génériques). Désactivé par défaut pour démarrer vierge.
  ENABLE_DEMO: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // Dossier de la base SQLite (et de la clé de chiffrement en dev).
  DATA_DIR: z.string().default("./data"),
  // Mode de journalisation SQLite: WAL en local/disque bloc, DELETE ou TRUNCATE recommandé sur Azure Files (SMB).
  SQLITE_JOURNAL_MODE: z.enum(["WAL", "DELETE", "TRUNCATE"]).default("WAL"),
  // Jeton exigé pour l'administration. Obligatoire en production (sauf SSO Entra ID configuré).
  ADMIN_TOKEN: z.string().min(16, "ADMIN_TOKEN: 16 caractères minimum").optional(),
  // ID de groupe ou rôle Entra ID donnant le rôle Administrateur (via Azure Easy Auth ou OIDC).
  ENTRA_ADMIN_GROUP: z.string().optional(),
  // Faire confiance aux en-têtes d'identité injectés par un proxy / Azure Easy Auth (x-ms-client-principal, x-auth-user).
  // Laisser à false sauf si un reverse proxy garantit leur suppression côté client.
  TRUST_PROXY_AUTH: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // Faire confiance aux en-têtes X-Forwarded-For / X-Forwarded-Proto (défaut: true en production).
  TRUST_PROXY: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  // SSO Microsoft Entra ID (OIDC Authorization Code + PKCE).
  ENTRA_TENANT_ID: z.string().trim().min(1).optional(),
  ENTRA_CLIENT_ID: z.string().trim().min(1).optional(),
  ENTRA_CLIENT_SECRET: z.string().min(1).optional(),
  ENTRA_REDIRECT_URI: z.string().url().optional(),
  // Exiger une authentification (cookie SSO/démo ou en-tête Easy Auth) sur toute l'application.
  AUTH_REQUIRED: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  // Activer la connexion rapide démo (défaut: true en dev, false en production).
  AUTH_DEMO_LOGIN: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  // Clé AES-256 (32 octets en base64) qui chiffre les secrets des connexions. Obligatoire en production.
  APP_SECRET_KEY: z.string().optional(),

  // --- Surveillance en tâche de fond ---
  // Fréquence des vérifications (secondes). 0 = surveillance désactivée.
  // Une seule instance de l'API doit tourner: plusieurs enverraient chaque notification en double.
  MONITOR_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(60),
  MONITOR_CONFIRM_CHECKS: z.coerce.number().int().min(1).default(2),
  MONITOR_RESOLVE_CHECKS: z.coerce.number().int().min(1).default(3),
  MONITOR_SOURCE_FAILURE_CHECKS: z.coerce.number().int().min(1).default(3),
  MONITOR_INCLUDE_DEMO: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // Fréquence de recherche de nouveaux déploiements / changements (secondes) pour les notifier.
  MONITOR_CHANGES_SECONDS: z.coerce.number().int().min(30).default(300),
  // Afficher qui a fait un changement (e-mail du journal d'activité). Donnée personnelle: désactivé par défaut.
  EVENTS_SHOW_ACTOR: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  // URL publique de l'interface (liens des notifications). Défaut: WEB_ORIGIN.
  PUBLIC_URL: z.string().url().optional(),
  // Dossier buildé du front (apps/web/dist) pour servir l'interface directement depuis l'API (mono-conteneur).
  WEB_DIST_DIR: z.string().trim().min(1).optional(),
  // Domaines autorisés pour les webhooks Teams (séparés par des virgules).
  WEBHOOK_ALLOWED_HOSTS: z
    .string()
    .default("webhook.office.com,logic.azure.com,api.powerplatform.com,powerplatform.com")
    .transform((v) => v.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean)),
});

export const config = schema.parse(process.env);
export const isProduction = config.NODE_ENV === "production";
// 1 saut (ingress Azure Container Apps ou Nginx) afin d'empêcher l'usurpation de X-Forwarded-For côté client.
export const trustProxy: false | ((address: string, hop: number) => boolean) =
  (config.TRUST_PROXY ?? isProduction) ? (_address: string, hop: number) => hop < 1 : false;
export const isMicrosoftSsoConfigured = Boolean(
  config.ENTRA_TENANT_ID && config.ENTRA_CLIENT_ID && config.ENTRA_CLIENT_SECRET,
);
export const isDemoLoginEnabled = config.AUTH_DEMO_LOGIN ?? !isProduction;
// Vrai quand la connexion démo n'est active que par défaut (NODE_ENV non production, AUTH_DEMO_LOGIN non défini) :
// elle est alors limitée aux requêtes locales, pour qu'un lancement sans NODE_ENV n'expose pas un accès admin sans mot de passe.
export const isDemoLoginImplicit = config.AUTH_DEMO_LOGIN === undefined && !isProduction;
export const microsoftRedirectUri =
  config.ENTRA_REDIRECT_URI ?? `${(config.PUBLIC_URL ?? config.WEB_ORIGIN).replace(/\/$/, "")}/api/auth/microsoft/callback`;
