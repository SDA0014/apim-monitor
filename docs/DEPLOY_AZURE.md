# Déploiement dans Azure en conteneur (Architecture la moins chère)

> [!TIP]
> **Guide détaillé pas à pas (Windows PowerShell) :** Pour la solution retenue **Azure Container Apps + Azure Files**, suivez directement le guide complet [GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md](./GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md).

Ce guide explique comment déployer **APIM Monitor** dans Azure avec un **coût mensuel minimal**, en regroupant l'API Fastify + SQLite et le frontend Vue dans **un seul conteneur** (grâce au [Dockerfile mono-conteneur](../Dockerfile) à la racine).

---

## 1. Architecture & comparatif des coûts

Le mono-conteneur sert directement les fichiers statiques du frontend (`WEB_DIST_DIR=/app/public`) depuis le serveur Fastify (port `3000`) :

- **1 seul conteneur** au lieu de 2 (pas de conteneur Nginx séparé) ;
- **0 surcoût CORS / reverse-proxy** entre front et API ;
- **0 base de données managée** : SQLite vit sur un petit volume persistant monté sur `/data` ;
- **0 secret Azure requis pour les logs** si vous activez l'**Identité Managée** (*Managed Identity*).

| Option Azure | SKU recommandé | Coût estimé / mois | Avantages | Limites |
| :--- | :--- | :---: | :--- | :--- |
| **Option 1 : Azure Container Apps (Recommandée)** | Consumption (`0,25 vCPU / 0,5 GiB`) + **GHCR (gratuit)** + Azure Files LRS | **~0 à 6 € / mois** (souvent **0 €** dans le free grant mensuel) | Le moins cher en conteneur pur, scale-to-zero possible, HTTPS gratuit | Nécessite `minReplicas=1` pour la surveillance Teams/Slack 24/7 (sinon ~0 € en usage bureau) |
| **Option 2 : App Service Linux (Conteneur)** | Plan **Basic B1** (`1,75 Go RAM`) + `/home/data` inclus | **~11 à 12 € / mois** (forfait fixe) | Tout inclus sans Azure Files séparé, prix prévisible, Easy Auth intégré possible | Plus cher si l'app tourne peu |
| Option à éviter pour réduire la facture | ACR Standard + App Gateway + Azure SQL | > 60 € / mois | Inutile pour ce besoin | Surdimensionné |

> [!TIP]
> **Astuce registre d'images gratuit :** Hébergez l'image Docker sur **GitHub Container Registry (`ghcr.io`)** (gratuit pour un repo privé/public) plutôt que de créer un *Azure Container Registry* (~4,50 €/mois en Basic). Sinon, ACR Basic reste simple avec `az acr build`.

> [!IMPORTANT]
> **Règle SQLite & surveillance 24/7 :** Conservez toujours **`maxReplicas = 1`** (1 seule instance) : SQLite est un fichier local et deux instances enverraient les alertes Teams/Slack en double.

---

## 2. Variables obligatoires en production

Générez une clé de chiffrement AES-256 (32 octets base64) pour chiffrer les secrets en base SQLite :

```bash
openssl rand -base64 32
```

Variables d'environnement clés à injecter dans votre conteneur :

| Variable | Valeur exemple (Production) | Rôle |
| :--- | :--- | :--- |
| `NODE_ENV` | `production` | Active les contrôles de sécurité production |
| `PORT` | `3000` | Port d'écoute du conteneur |
| `DATA_DIR` | `/data` | Dossier du fichier SQLite (`apim-monitor.db`) |
| `SQLITE_JOURNAL_MODE` | `DELETE` *(sur Azure Files)* | Évite les problèmes de verrous/WAL sur partage réseau SMB Azure Files |
| `WEB_DIST_DIR` | `/app/public` | Sert le frontend SPA directement depuis Fastify |
| `APP_SECRET_KEY` | *(résultat `openssl rand -base64 32`)* | Chiffre les secrets SSO et webhooks en base |
| `PUBLIC_URL` | `https://apim-monitor.<votre-domaine>` | URL publique (liens Teams + callback OAuth2) |
| `WEB_ORIGIN` | `https://apim-monitor.<votre-domaine>` | Origine CORS |
| `AUTH_REQUIRED` | `true` | Redirige automatiquement vers `/login` |
| `AUTH_DEMO_LOGIN` | `false` *(ou `true` temporairement)* | Désactive les comptes démo en prod ; laissez `true` au premier lancement si vous n'avez pas encore saisi le SSO |
| `ADMIN_TOKEN` | *(chaîne ≥ 16 car., optionnel si SSO utilisé)* | Jeton de secours API/Admin |
| `MONITOR_INTERVAL_SECONDS` | `60` | Fréquence du moteur d'alertes (en secondes) |

---

## 3. Option 1 (La moins chère) : Azure Container Apps

> [!TIP]
> Consultez [DOCKER.md](./DOCKER.md) pour la check-list complète avant build (`package-lock.json`, `.dockerignore`, CSP, variables runtime) et les tests Docker en local.

### 3.1 Construire et pousser l'image mono-conteneur

**Avec GHCR (0 €/mois)** :

```bash
docker build -t ghcr.io/<VOTRE_USER_GITHUB>/apim-monitor:latest .
docker push ghcr.io/<VOTRE_USER_GITHUB>/apim-monitor:latest
```

*(Ou avec Azure Container Registry Basic ~4,50 €/mois : `az acr build --registry <ACR_NAME> --image apim-monitor:latest .`)*

### 3.2 Créer le Resource Group, le stockage SQLite (~0,06 €/mois) et l'environnement

```bash
RG="rg-apim-monitor"
LOC="francecentral"
STORAGE="stapimmonitordata"   # nom unique globalement en minuscules
ENV_NAME="cae-apim-monitor"
APP_NAME="ca-apim-monitor"

az group create --name $RG --location $LOC

# Compte de stockage Standard LRS pour persister /data (SQLite)
az storage account create \
  --name $STORAGE --resource-group $RG --location $LOC \
  --sku Standard_LRS --kind StorageV2 --min-tls-version TLS1_2

STORAGE_KEY=$(az storage account keys list -g $RG -n $STORAGE --query '[0].value' -o tsv)

az storage share-rm create \
  --resource-group $RG --storage-account $STORAGE \
  --name apim-data --quota 5

# Environnement Container Apps (Consumption = facturation à la seconde + free grant)
az containerapp env create \
  --name $ENV_NAME --resource-group $RG --location $LOC

az containerapp env storage set \
  --name $ENV_NAME --resource-group $RG \
  --storage-name sqlite-store \
  --azure-file-account-name $STORAGE \
  --azure-file-account-key "$STORAGE_KEY" \
  --azure-file-share-name apim-data \
  --access-mode ReadWrite
```

### 3.3 Déployer le conteneur (`0.25 vCPU / 0.5 GiB`, 1 réplica)

```bash
SECRET_KEY=$(openssl rand -base64 32)
ADMIN_TOK=$(openssl rand -hex 24)

az containerapp create \
  --name $APP_NAME --resource-group $RG --environment $ENV_NAME \
  --image ghcr.io/<VOTRE_USER_GITHUB>/apim-monitor:latest \
  --target-port 3000 --ingress external \
  --cpu 0.25 --memory 0.5Gi \
  --min-replicas 1 --max-replicas 1 \
  --system-assigned \
  --secrets "app-secret=$SECRET_KEY" "admin-token=$ADMIN_TOK" \
  --env-vars \
    NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    SQLITE_JOURNAL_MODE=DELETE \
    WEB_DIST_DIR=/app/public \
    AUTH_REQUIRED=true \
    AUTH_DEMO_LOGIN=true \
    APP_SECRET_KEY=secretref:app-secret \
    ADMIN_TOKEN=secretref:admin-token
```

> **Note :** Avec `--min-replicas 1`, votre conteneur tourne 24/7 pour évaluer les incidents/règles et notifier Teams/Slack. Le *free grant* mensuel d'Azure Container Apps couvre environ **180 000 vCPU-s** et **360 000 GiB-s** gratuits par mois : pour `0.25 vCPU / 0.5 GiB`, le surplus revient en général à **~0 à 5 €/mois**. Si vous n'avez besoin des alertes que lorsque quelqu'un consulte le portail, passez `--min-replicas 0` (coût proche de **0 €**).

### 3.4 Monter le volume `/data` et fixer `PUBLIC_URL`

```bash
FQDN=$(az containerapp show -n $APP_NAME -g $RG --query properties.configuration.ingress.fqdn -o tsv)
echo "URL de l'app : https://$FQDN"

# Met à jour PUBLIC_URL / WEB_ORIGIN
az containerapp update -n $APP_NAME -g $RG \
  --set-env-vars "PUBLIC_URL=https://$FQDN" "WEB_ORIGIN=https://$FQDN"
```

Montez ensuite le volume `sqlite-store` sur `/data`. L'option `SQLITE_JOURNAL_MODE=DELETE` + `busy_timeout=5000` (déjà configurée ci-dessus) rend SQLite fiable sur le protocole réseau SMB d'Azure Files (contrairement au mode `WAL`), en conservant `maxReplicas: 1` :

```bash
az containerapp show -n $APP_NAME -g $RG -o yaml > aca.yaml
```

Dans le fichier `aca.yaml` généré, ajoutez `volumeMounts` et `volumes` sous `properties.template` :

```yaml
properties:
  template:
    containers:
      - name: ca-apim-monitor
        # ...
        volumeMounts:
          - volumeName: sqlite-vol
            mountPath: /data
    volumes:
      - name: sqlite-vol
        storageName: sqlite-store
        storageType: AzureFile
```

Puis appliquez la mise à jour :

```bash
az containerapp update -n $APP_NAME -g $RG --yaml aca.yaml
```

---

## 4. Option 2 (Forfait fixe le plus simple) : App Service Linux B1

Si vous ne voulez pas gérer Azure Files ni YAML de montage, **App Service B1** inclut le disque persistant `/home` (~11–12 €/mois) :

```bash
RG="rg-apim-monitor"
LOC="francecentral"
PLAN="asp-apim-monitor-b1"
WEBAPP="app-apim-monitor-prd"
SECRET_KEY=$(openssl rand -base64 32)
ADMIN_TOK=$(openssl rand -hex 24)

az group create -n $RG -l $LOC
az appservice plan create -n $PLAN -g $RG --is-linux --sku B1

az webapp create -n $WEBAPP -g $RG -p $PLAN \
  --container-image-name ghcr.io/<VOTRE_USER_GITHUB>/apim-monitor:latest

az webapp identity assign -n $WEBAPP -g $RG

az webapp config appsettings set -n $WEBAPP -g $RG --settings \
  WEBSITES_PORT=3000 \
  WEBSITES_ENABLE_APP_SERVICE_STORAGE=true \
  NODE_ENV=production \
  PORT=3000 \
  DATA_DIR=/home/data \
  WEB_DIST_DIR=/app/public \
  AUTH_REQUIRED=true \
  AUTH_DEMO_LOGIN=true \
  PUBLIC_URL="https://$WEBAPP.azurewebsites.net" \
  WEB_ORIGIN="https://$WEBAPP.azurewebsites.net" \
  APP_SECRET_KEY="$SECRET_KEY" \
  ADMIN_TOKEN="$ADMIN_TOK"
```

Activez **Always On** (inclus en B1) pour que le moniteur Teams/Slack tourne 24/7 :

```bash
az webapp config set -n $WEBAPP -g $RG --always-on true
```

---

## 5. Donner l'accès en lecture aux logs Azure (sans secret !)

Grâce à l'**Identité Managée** activée ci-dessus (`--system-assigned` / `identity assign`), donnez simplement les droits de lecture sur votre Workspace Log Analytics (et éventuellement sur vos Application Insights) :

```bash
# Récupérer l'ID de l'identité managée (ACA ou WebApp)
PRINCIPAL_ID=$(az containerapp show -n $APP_NAME -g $RG --query identity.principalId -o tsv)
# (Ou pour App Service : az webapp show -n $WEBAPP -g $RG --query identity.principalId -o tsv)

# Rôle minimal sur le Workspace Log Analytics
az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Log Analytics Reader" \
  --scope "/subscriptions/<SUB_ID>/resourceGroups/<RG_LOGS>/providers/Microsoft.OperationalInsights/workspaces/<WORKSPACE_NAME>"

# Optionnel : rôle minimal sur les Application Insights des Function Apps
az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Monitoring Reader" \
  --scope "/subscriptions/<SUB_ID>/resourceGroups/<RG_APPS>/providers/microsoft.insights/components/<APPINSIGHTS_NAME>"
```

Dans **Administration → Connexions**, choisissez simplement **Authentification : Identité de la machine** — aucun `Client Secret` à gérer ni à renouveler pour lire Azure.

---

## 6. Configurer le SSO Microsoft Entra ID

1. Dans le **Portail Azure → Microsoft Entra ID → App registrations → New registration** :
   - Nom : `APIM Monitor`
   - *Redirect URI (Web)* : `https://<VOTRE_URL>/api/auth/microsoft/callback`
2. Récupérez **Tenant ID** et **Application (Client) ID**, puis créez un **Client Secret** (*Certificates & secrets*).
3. Connectez-vous une première fois à APIM Monitor avec le compte démo Admin (si `AUTH_DEMO_LOGIN=true`), allez dans **Administration → Utilisateurs & Droits**, et saisissez directement :
   - `Tenant ID`, `Client ID`, `Client Secret`
   - Cochez **Activer le SSO Microsoft** et **Exiger une connexion au démarrage**
   - Décochez **Autoriser les boutons de connexion démo** une fois votre premier administrateur Microsoft connecté (ou ajoutez votre e-mail pro en rôle *Administrateur* dans la liste des utilisateurs).
4. Redémarrez/mettez à jour `AUTH_DEMO_LOGIN=false` dans les variables d'environnement une fois validé.

---

## 7. Sauvegarde et exploitation

- **Base SQLite (`/data/apim-monitor.db`)** : la base contient vos connexions, règles, seuils, canaux chiffrés, utilisateurs et le journal d'audit. Sur Azure Files / App Service `/home`, activez les snapshots automatiques Azure Backup (~quelques centimes/mois) ou copiez périodiquement `/data/apim-monitor.db`.
- **Health check** : la sonde HTTP est exposée sur `GET /api/health` (`200 OK {"status":"ok"}`).
- **Logs** : les requêtes, alertes et erreurs sont émises en JSON structuré sur `stdout` (*Container App Console Logs* / *Log Stream*).
