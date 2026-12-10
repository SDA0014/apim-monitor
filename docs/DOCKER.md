# Guide Docker — Construction, configuration et exécution

Ce guide explique comment préparer la configuration, construire l'image Docker d'**APIM Monitor** et la lancer (en mono-conteneur ou via Docker Compose).

> [!TIP]
> Pour un déploiement complet sur Azure Container Apps + Azure Files, consultez ensuite [GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md](./GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md) ou [DEPLOY_AZURE.md](./DEPLOY_AZURE.md).

---

## 1. Les deux architectures Docker disponibles

Le dépôt fournit deux façons de conteneuriser l'application :

| Mode | Fichier(s) | Conteneurs | Port | Cas d'usage |
| :--- | :--- | :--- | :---: | :--- |
| **Mono-conteneur *(recommandé)*** | [Dockerfile](../Dockerfile) | **1** (`node:24-alpine`, API Fastify + SPA Vue dans `/app/public`) | `3000` | Production, Azure Container Apps, App Service, test rapide d'une image unique |
| **Multi-conteneurs (Compose)** | [docker-compose.yml](../docker-compose.yml) + [apps/api/Dockerfile](../apps/api/Dockerfile) + [apps/web/Dockerfile](../apps/web/Dockerfile) | **2** (`api` Node + `web` Nginx `1.27-alpine`) | `8080` → `80` | Stack locale avec reverse-proxy Nginx dédié ([nginx.conf](../apps/web/nginx.conf)) |

En mode **mono-conteneur**, le [Dockerfile](../Dockerfile) à la racine :
1. Installe les dépendances et compile `apps/api` (`tsc`) et `apps/web` (`vite build`) dans une étape `build`.
2. Copie uniquement les dépendances de production de l'API (`npm ci -w apps/api --omit=dev`), le code compilé `apps/api/dist` et le front statique `/app/public`.
3. Configure `NODE_ENV=production`, `PORT=3000`, `DATA_DIR=/data`, `WEB_DIST_DIR=/app/public`.
4. Crée `/data`, bascule sur l'utilisateur non-root `node` et expose un `HEALTHCHECK` sur `http://127.0.0.1:3000/api/health`.

---

## 2. Ce qu'il faut vérifier ou modifier AVANT de construire l'image

### A. Contrôles qualité et lockfile

Toutes les builds Docker utilisent `npm ci`, qui échoue si `package-lock.json` n'est pas synchronisé avec les `package.json` du monorepo. Avant de lancer `docker build` :

```powershell
# Windows PowerShell (ou npm sous Linux/macOS / Git Bash)
npm.cmd run typecheck
npm.cmd test -w apps/api
```

Si vous avez ajouté ou mis à jour un package npm, exécutez `npm install` à la racine avant le build pour mettre à jour [package-lock.json](../package-lock.json).

### B. Contexte de build et secrets (`.dockerignore`)

Le fichier [.dockerignore](../.dockerignore) exclut automatiquement du contexte Docker :
- `.env` et `.env.*` (sauf `.env.example`),
- `**/node_modules`, `**/dist`, `**/data`, `.git`,
- les bases SQLite et clés locales (`*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite`, `*.sqlite3`, `secret.key`),
- les exports et journaux (`*.csv`, `*.log`, `samples/`).

> [!CAUTION]
> **Ne copiez jamais `.env`, `secret.key` ou `apim-monitor.db` dans l'image.** Les secrets (`APP_SECRET_KEY`, `ADMIN_TOKEN`, `ENTRA_CLIENT_SECRET`) doivent être injectés uniquement au **démarrage du conteneur** via des variables d'environnement ou un gestionnaire de secrets.

### C. Fichiers à modifier éventuellement avant le build

Dans la grande majorité des cas, **aucun fichier source n'a besoin d'être modifié** avant de construire l'image. Vérifiez toutefois les points suivants selon votre environnement :

1. **Reverse-proxy Nginx (uniquement mode `docker-compose`) — [apps/web/nginx.conf](../apps/web/nginx.conf)** :
   - Adaptez les directives `proxy_pass` / en-têtes `X-Forwarded-*` ou la `Content-Security-Policy` si votre front est servi sous un autre chemin ou avec des domaines autorisés spécifiques.
2. **En-tête `Content-Security-Policy` en mono-conteneur — [apps/api/src/app.ts](../apps/api/src/app.ts)** (`HTML_CSP`) :
   - Par défaut, la CSP autorise `'self'` ainsi que `https://fonts.googleapis.com` et `https://fonts.gstatic.com`.
   - Si vous déployez en réseau strictement isolé (air-gapped) ou derrière un proxy qui réécrit les CSP, ajustez `HTML_CSP` avant le build.
3. **À noter pour `apps/web/vite.config.ts`** :
   - Les options `server.allowedHosts` (ex. `.trycloudflare.com`) et `server.proxy` dans [vite.config.ts](../apps/web/vite.config.ts) ne concernent que le serveur de **développement** (`npm run dev`). Elles n'ont aucun impact sur l'image Docker de production (`vite build`).

### D. Ce qui NE nécessite PAS de reconstruire l'image

Ces éléments se règlent **au runtime** (sans `docker build`) :
- **Variables d'environnement** : `APP_SECRET_KEY`, `ADMIN_TOKEN`, `PUBLIC_URL`, `WEB_ORIGIN`, `AUTH_REQUIRED`, `AUTH_DEMO_LOGIN`, `ENTRA_*`, `SQLITE_JOURNAL_MODE`, `WEBHOOK_ALLOWED_HOSTS`, `MONITOR_*`.
- **Configuration métier (stockée dans `/data/apim-monitor.db`)** : connexions Azure Log Analytics, adresses IP / CIDR autorisées, Function Apps, seuils de santé & SLO, codes HTTP d'erreur/ignorés, règles personnalisées, fenêtres de maintenance, canaux Teams/Slack/Webhook et utilisateurs/SSO Entra ID.

---

## 3. Construire et lancer l'image mono-conteneur (`Dockerfile`)

### 3.1 Construire l'image

Exécutez depuis la racine du dépôt :

```powershell
# Build standard (architecture locale)
docker build -t apim-monitor:latest .
```

Si vous buildez sur un poste ARM64 (ex. Mac Apple Silicon) pour déployer sur Linux x86_64 (Azure Container Apps, App Service, VM Linux) :

```bash
docker build --platform linux/amd64 -t apim-monitor:latest .
```

### 3.2 Générer les clés obligatoires

En mode production (`NODE_ENV=production`), l'application **refuse de démarrer** sans `APP_SECRET_KEY` (clé AES-256-GCM de 32 octets en base64). `ADMIN_TOKEN` (16 caractères minimum) est également indispensable si vous n'utilisez pas uniquement le SSO Entra ID.

**Windows PowerShell :**

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$APP_SECRET_KEY = [Convert]::ToBase64String($bytes)

$tokBytes = New-Object byte[] 24
[System.Security.Cryptography.RandomNumberGenerator]::Fill($tokBytes)
$ADMIN_TOKEN = -join ($tokBytes | ForEach-Object { $_.ToString("x2") })

Write-Output "APP_SECRET_KEY=$APP_SECRET_KEY"
Write-Output "ADMIN_TOKEN=$ADMIN_TOKEN"
```

**Linux / macOS / Git Bash :**

```bash
export APP_SECRET_KEY=$(openssl rand -base64 32)
export ADMIN_TOKEN=$(openssl rand -hex 24)
```

> [!IMPORTANT]
> **Sauvegardez `APP_SECRET_KEY` en lieu sûr, séparément du volume `/data`.** Si cette clé est perdue ou change, les secrets enregistrés dans SQLite (secrets Azure Service Principal, URLs de webhooks Teams/Slack, secret client Entra ID) deviennent indéchiffrables.

### 3.3 Lancer le conteneur avec volume persistant

**Windows PowerShell :**

```powershell
docker run -d `
  --name apim-monitor `
  --restart unless-stopped `
  -p 3000:3000 `
  -v apim_data:/data `
  -e NODE_ENV=production `
  -e PORT=3000 `
  -e DATA_DIR=/data `
  -e WEB_DIST_DIR=/app/public `
  -e PUBLIC_URL="http://localhost:3000" `
  -e WEB_ORIGIN="http://localhost:3000" `
  -e AUTH_REQUIRED=true `
  -e AUTH_DEMO_LOGIN=true `
  -e APP_SECRET_KEY="$APP_SECRET_KEY" `
  -e ADMIN_TOKEN="$ADMIN_TOKEN" `
  apim-monitor:latest
```

**Linux / macOS / Git Bash :**

```bash
docker run -d \
  --name apim-monitor \
  --restart unless-stopped \
  -p 3000:3000 \
  -v apim_data:/data \
  -e NODE_ENV=production \
  -e PORT=3000 \
  -e DATA_DIR=/data \
  -e WEB_DIST_DIR=/app/public \
  -e PUBLIC_URL="http://localhost:3000" \
  -e WEB_ORIGIN="http://localhost:3000" \
  -e AUTH_REQUIRED=true \
  -e AUTH_DEMO_LOGIN=true \
  -e APP_SECRET_KEY="$APP_SECRET_KEY" \
  -e ADMIN_TOKEN="$ADMIN_TOKEN" \
  apim-monitor:latest
```

> [!NOTE]
> `AUTH_DEMO_LOGIN=true` n'est utile que pour un essai local ou la toute première connexion afin de configurer le SSO Entra ID dans l'interface. En production exposée, passez **`AUTH_DEMO_LOGIN=false`** dès que votre SSO (ou votre accès admin) est configuré.

### 3.4 Vérifier le démarrage

```powershell
docker ps --filter "name=apim-monitor"
docker logs -f apim-monitor
Invoke-RestMethod http://localhost:3000/api/health   # doit retourner { status: "ok" }
```

### 3.5 Publier l'image sur un registre (GHCR / ACR)

**GitHub Container Registry (`ghcr.io`) :**

```powershell
$IMAGE = "ghcr.io/<votre-user-github>/apim-monitor:1.0.0"
docker build -t $IMAGE .
echo "<VOTRE_TOKEN_GITHUB>" | docker login ghcr.io -u <votre-user-github> --password-stdin
docker push $IMAGE
```

**Azure Container Registry (`az acr build`, sans Docker local requis) :**

```powershell
az acr build --registry <ACR_NAME> --image apim-monitor:1.0.0 .
```

---

## 4. Construire et lancer avec Docker Compose (`docker-compose.yml`)

Le fichier [docker-compose.yml](../docker-compose.yml) lance deux services : `api` (port interne `3000`, volume `data:/data`) et `web` (Nginx sur le port hôte `8080`, proxy `/api/` vers `api:3000`).

### 4.1 Préparer le fichier `.env`

1. Copiez [.env.example](../.env.example) à la racine sous le nom `.env` :
   ```powershell
   Copy-Item .env.example .env
   ```
2. Renseignez au minimum dans `.env` :
   - `APP_SECRET_KEY=<clé base64 de 32 octets>`
   - `ADMIN_TOKEN=<jeton d'au moins 16 caractères>`

### 4.2 Points à adapter dans `docker-compose.yml` avant le lancement

Avant de lancer `docker compose up --build`, vérifiez [docker-compose.yml](../docker-compose.yml) :
- **`WEB_ORIGIN`** : vaut `"http://localhost:8080"` par défaut. Remplacez par l'URL publique exacte si vous exposez derrière un domaine (ex. `https://monitor.exemple.com`).
- **Variables supplémentaires** : si vous souhaitez utiliser `PUBLIC_URL`, `AUTH_DEMO_LOGIN`, `AUTH_REQUIRED`, `ENTRA_*`, `WEBHOOK_ALLOWED_HOSTS` ou `MONITOR_*` avec Compose, ajoutez-les sous `services.api.environment` (ou ajoutez `env_file: .env` sur le service `api`).
- **Port exposé** : `8080:80` sur le service `web` (modifiable selon vos besoins).

### 4.3 Commandes Docker Compose

```powershell
# Construire les 2 images et démarrer en arrière-plan
docker compose up --build -d

# Suivre les logs
docker compose logs -f

# Arrêter sans supprimer la base SQLite (ne pas ajouter -v)
docker compose down
```

Accès navigateur : `http://localhost:8080`.

---

## 5. Référence des variables d'environnement Docker

Toutes les variables sont validées au démarrage dans [apps/api/src/config.ts](../apps/api/src/config.ts).

| Variable | Défaut | Obligatoire en prod | Rôle |
| :--- | :--- | :---: | :--- |
| `NODE_ENV` | `development` | **Oui** (`production`) | Active les protections production (`APP_SECRET_KEY` exigée, HSTS, `TRUST_PROXY` auto) |
| `APP_SECRET_KEY` | *(vide)* | **Oui** | Clé AES-256 (32 octets base64) chiffrant les secrets en base SQLite |
| `ADMIN_TOKEN` | *(vide)* | Recommandé (≥ 16 car.) | Jeton d'administration de secours ; si absent et sans SSO ni mode démo, l'admin est désactivée |
| `PORT` | `3000` | Non | Port HTTP d'écoute de l'API Fastify |
| `DATA_DIR` | `./data` (`/data` en Docker) | Non | Dossier contenant `apim-monitor.db` |
| `SQLITE_JOURNAL_MODE` | `WAL` | Non (`DELETE` sur SMB) | Mode de journalisation SQLite (`WAL`, `DELETE`, `TRUNCATE`). Utiliser `DELETE` sur Azure Files (SMB) |
| `WEB_DIST_DIR` | *(vide)* (`/app/public` dans `Dockerfile`) | Mono-conteneur | Dossier des fichiers statiques Vue servis par Fastify |
| `WEB_ORIGIN` | `http://localhost:5173` | **Oui** (URL réelle) | Origine CORS et origine autorisée pour la protection CSRF |
| `PUBLIC_URL` | `WEB_ORIGIN` | Recommandé | URL publique utilisée dans les liens Teams/Slack et comme base du callback OIDC |
| `TRUST_PROXY` | `true` en prod | Non | Fait confiance à `X-Forwarded-For` / `X-Forwarded-Proto` (1 saut proxy) |
| `AUTH_REQUIRED` | `true` | Non | Exige une authentification sur l'interface et l'API |
| `AUTH_DEMO_LOGIN` | `false` en prod | Non | Active les boutons de connexion démo (`false` recommandé en production) |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_REDIRECT_URI`, `ENTRA_ADMIN_GROUP` | *(vides)* | Non | Pré-configuration OIDC Microsoft Entra ID (peut aussi être saisie dans *Administration → Utilisateurs & Droits*) |
| `TRUST_PROXY_AUTH` | `false` | Non | À activer **uniquement** derrière Azure Easy Auth / proxy supprimant les en-têtes côté client |
| `MONITOR_INTERVAL_SECONDS` | `60` | Non | Intervalle de vérification de santé en secondes (`0` désactive le moteur) |
| `MONITOR_CONFIRM_CHECKS` / `MONITOR_RESOLVE_CHECKS` | `2` / `3` | Non | Anti-bruit : checks mauvais pour ouvrir / bons pour clore un incident |
| `MONITOR_SOURCE_FAILURE_CHECKS` | `3` | Non | Échecs consécutifs Log Analytics avant incident « supervision aveugle » |
| `MONITOR_CHANGES_SECONDS` | `300` | Non | Intervalle (≥ 30 s) de détection des changements `AzureActivity` |
| `WEBHOOK_ALLOWED_HOSTS` | `webhook.office.com,logic.azure.com,api.powerplatform.com,powerplatform.com` | Non | Liste blanche d'hôtes HTTPS autorisés pour les webhooks (anti-SSRF) |
| `EVENTS_SHOW_ACTOR` | `false` | Non | Expose l'e-mail `Caller` dans les événements `AzureActivity` |

---

## 6. Règles d'exploitation et dépannage

- **Une seule instance (1 réplica maximum)** : l'application utilise SQLite localement et embarque le planificateur d'alertes. Ne lancez jamais deux conteneurs sur la même base ou les mêmes alertes (les notifications partiraient en double).
- **Sauvegarde** : sauvegardez `/data/apim-monitor.db` **et** conservez `APP_SECRET_KEY` dans votre coffre de secrets (Key Vault, gestionnaire de mots de passe) indépendamment du volume `/data`.

| Symptôme | Cause probable | Solution |
| :--- | :--- | :--- |
| Erreur au boot : `APP_SECRET_KEY est requis en production` | Variable absente ou longueur ≠ 32 octets base64 | Générer avec `openssl rand -base64 32` (ou le script PowerShell ci-dessus) |
| `npm ci` échoue pendant `docker build` | `package-lock.json` désynchronisé après modif d'un `package.json` | Lancer `npm install` à la racine et commiter `package-lock.json` |
| `401` / impossible d'accéder à l'admin au premier démarrage | `NODE_ENV=production` force `AUTH_DEMO_LOGIN=false` sans SSO configuré | Définir `ADMIN_TOKEN` (≥ 16 car.) ou passer temporairement `AUTH_DEMO_LOGIN=true` le temps de configurer Entra ID |
| Erreur CSRF `403 Origine cross-site refusée` sur `POST`/`PUT`/`DELETE` | `PUBLIC_URL` / `WEB_ORIGIN` ne correspondent pas à l'URL utilisée dans le navigateur | Aligner `PUBLIC_URL` et `WEB_ORIGIN` sur l'URL exacte (`https://...`) |
| `SQLITE_BUSY` sur partage réseau (SMB / Azure Files) | Mode `WAL` incompatible avec SMB | Définir `SQLITE_JOURNAL_MODE=DELETE` et garder 1 seule instance |
| Webhook Slack ou personnalisé refusé | Domaine absent de `WEBHOOK_ALLOWED_HOSTS` | Ajouter le domaine cible (ex. `hooks.slack.com`) dans `WEBHOOK_ALLOWED_HOSTS` |
