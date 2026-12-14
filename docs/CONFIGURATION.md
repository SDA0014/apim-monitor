# Configuration

L'application se configure par **variables d'environnement** (fichier `.env` à la racine en local, paramètres du conteneur en production — voir `.env.example`). Les connexions Azure, canaux, seuils, règles et utilisateurs ne se configurent **pas** ici : ils se gèrent dans l'interface ([Administration](./ADMINISTRATION.md)).

Source de vérité : [`apps/api/src/config.ts`](../apps/api/src/config.ts).

## Serveur

| Variable | Défaut | Description |
|---|---|---|
| `NODE_ENV` | `development` | `production` active les contrôles de sécurité de production (cookie `Secure`, HSTS, secrets obligatoires…). |
| `PORT` | `3000` | Port d'écoute de l'API. |
| `WEB_ORIGIN` | `http://localhost:5173` | Origine de l'interface (CORS et protection CSRF). |
| `PUBLIC_URL` | `WEB_ORIGIN` | URL publique de l'application : liens des notifications et URI de retour SSO par défaut. **À définir en production.** |
| `WEB_DIST_DIR` | — | Dossier de l'interface buildée (`apps/web/dist`) : l'API sert alors aussi l'interface (image mono-conteneur : `/app/public`). |
| `TRUST_PROXY` | `true` en production | Croire `X-Forwarded-For` / `X-Forwarded-Proto` (un seul saut : ingress ou Nginx). |

## Données

| Variable | Défaut | Description |
|---|---|---|
| `DATA_DIR` | `./data` | Dossier de la base SQLite `apim-monitor.db` (et de la clé de chiffrement générée en développement). |
| `SQLITE_JOURNAL_MODE` | `WAL` | `WAL` sur disque local ; **`DELETE`** ou `TRUNCATE` sur Azure Files (partage SMB). |
| `APP_SECRET_KEY` | générée en dev | Clé AES-256 (32 octets en base64, `openssl rand -base64 32`) qui chiffre les secrets en base. **Obligatoire en production, à sauvegarder séparément** : sans elle, les secrets enregistrés sont illisibles. |
| `ENABLE_DEMO` | `false` | Crée une connexion « Démo (données fictives) » pour essayer l'application sans Azure. |

## Authentification

| Variable | Défaut | Description |
|---|---|---|
| `AUTH_REQUIRED` | `true` | Exiger une connexion sur toute l'application. |
| `AUTH_DEMO_LOGIN` | `true` en dev, `false` en prod | Connexion en un clic avec les comptes démo. Non défini en développement : limitée aux requêtes locales. |
| `ADMIN_TOKEN` | — | Jeton d'accès de secours à l'administration (16 caractères minimum, `openssl rand -hex 24`). |
| `ENTRA_TENANT_ID` | — | Tenant Entra ID (GUID). Valeur initiale : l'écran SSO de l'administration la remplace une fois enregistré. |
| `ENTRA_CLIENT_ID` | — | Client ID de l'inscription d'application. |
| `ENTRA_CLIENT_SECRET` | — | Secret client. |
| `ENTRA_REDIRECT_URI` | `<PUBLIC_URL>/api/auth/microsoft/callback` | URI de retour OAuth2, à déclarer dans l'inscription d'application. |
| `ENTRA_ADMIN_GROUP` | — | ID de groupe ou nom de rôle d'application dont les membres sont Administrateurs. |
| `TRUST_PROXY_AUTH` | `false` | Faire confiance aux en-têtes d'identité d'Azure Easy Auth (`x-ms-client-principal`). **Laisser à `false`** sauf derrière Easy Auth. |

Les réglages SSO saisis dans *Administration → Utilisateurs → SSO* sont prioritaires sur les variables `ENTRA_*`.

## Surveillance

| Variable | Défaut | Description |
|---|---|---|
| `MONITOR_INTERVAL_SECONDS` | `60` | Fréquence des vérifications de santé. `0` désactive la surveillance. |
| `MONITOR_CONFIRM_CHECKS` | `2` | Vérifications mauvaises consécutives avant d'ouvrir un incident (réglable aussi par connexion / API). |
| `MONITOR_RESOLVE_CHECKS` | `3` | Vérifications bonnes consécutives avant de le clore. |
| `MONITOR_SOURCE_FAILURE_CHECKS` | `3` | Échecs de lecture consécutifs avant l'incident « source injoignable ». |
| `MONITOR_CHANGES_SECONDS` | `300` | Fréquence de recherche des changements Azure (et d'évaluation des règles à fenêtre longue). Minimum 30. |
| `MONITOR_INCLUDE_DEMO` | `false` | Surveiller aussi la connexion de démo (pour tester les notifications). |
| `EVENTS_SHOW_ACTOR` | `false` | Afficher l'auteur (e-mail) des changements Azure. Donnée personnelle. |

## Notifications

| Variable | Défaut | Description |
|---|---|---|
| `WEBHOOK_ALLOWED_HOSTS` | `webhook.office.com,logic.azure.com,api.powerplatform.com,powerplatform.com` | Domaines autorisés pour les webhooks Teams (séparés par des virgules). Slack, Discord, PagerDuty et Freshservice ont leurs propres listes. |

## Exemples

**Développement local** : aucun fichier `.env` n'est nécessaire. Pour essayer sans Azure :

```bash
ENABLE_DEMO=true npm run dev
```

**Production (mono-conteneur)** :

```env
NODE_ENV=production
PORT=3000
DATA_DIR=/data
SQLITE_JOURNAL_MODE=DELETE          # si /data est un partage Azure Files
WEB_DIST_DIR=/app/public
APP_SECRET_KEY=<openssl rand -base64 32>
PUBLIC_URL=https://apim-monitor.exemple.com
WEB_ORIGIN=https://apim-monitor.exemple.com
AUTH_REQUIRED=true
AUTH_DEMO_LOGIN=false
ADMIN_TOKEN=<openssl rand -hex 24>
```

Déploiement : [Docker](./DOCKER.md), [Azure](./DEPLOY_AZURE.md), [Container Apps + Azure Files](./GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md).
