# Guide pas à pas : Déployer APIM Monitor sur Azure Container Apps + Azure Files

Ce guide détaille étape par étape le déploiement d'**APIM Monitor** en **mono-conteneur** sur **Azure Container Apps (Consumption)** avec persistance SQLite sur **Azure Files (SMB)** — l'architecture conteneurisée la plus économique sur Azure (**~0 à 6 €/mois**).

---

## Vue d'ensemble de l'architecture

```mermaid
flowchart LR
  User["Navigateur / Équipe"] -->|HTTPS| Ingress["Ingress ACA (TLS managé)"]
  Ingress -->|Port 3000| App["Conteneur APIM Monitor\n(Fastify API + SPA Vue)\n0.25 vCPU · 0.5 GiB · 1 réplica"]
  App -->|SMB /data\njournal=DELETE| Files["Azure Files Standard LRS\napim-monitor.db"]
  App -->|Identité Managée| LA["Azure Log Analytics\n& App Insights"]
  App -->|OIDC PKCE| Entra["Microsoft Entra ID (SSO)"]
  App -->|Webhooks HTTPS| Notify["Teams / Slack / Webhook"]
```

### Estimation du coût mensuel (`francecentral`)

| Composant | Configuration | Coût estimé |
| :--- | :--- | :---: |
| **Azure Container Apps** | Consumption `0.25 vCPU / 0.5 GiB`, `min=1 max=1` | **~0 à 5 €/mois** *(couvert en grande partie par le free grant mensuel : 180 000 vCPU-s & 360 000 GiB-s)* |
| **Azure Files (Standard LRS)** | Compte StorageV2, partage `5 Gio` | **~0,06 à 0,30 €/mois** |
| **Registre d'images** | **GHCR (`ghcr.io`)** = **0 €** *(ou ACR Basic = ~4,50 €/mois)* | **0 €** (avec GHCR) |
| **Total estimé** | | **~0 à 6 €/mois** |

---

## Étape 1 — Prérequis et variables du projet

### Outils nécessaires sur votre poste Windows (PowerShell)
1. **Azure CLI (`az`)** installé et connecté :
   ```powershell
   az login
   az account show --query "{Nom:name, SubscriptionId:id}" -o table
   ```
2. **Docker Desktop** (uniquement si vous poussez vers GHCR) **OU** rien en local si vous utilisez `az acr build`.
3. Être placé à la racine du projet `<dossier-du-projet>`.

### Définir vos variables de session PowerShell
Exécutez ce bloc une fois dans votre terminal PowerShell (gardez ce terminal ouvert jusqu'à la fin) :

```powershell
$RG       = "rg-apim-monitor"
$LOC      = "francecentral"
$STORAGE  = "stapimmonitordata"   # IMPORTANT: uniquement minuscules et chiffres, 3-24 car., unique dans Azure
$SHARE    = "apim-data"
$ENV_NAME = "cae-apim-monitor"
$APP_NAME = "ca-apim-monitor"
```

---

## Étape 2 — Construire et publier l'image Docker mono-conteneur

> [!TIP]
> Consultez [DOCKER.md](./DOCKER.md) pour savoir quoi vérifier ou adapter avant de lancer `docker build` (`.dockerignore`, lockfile, CSP, variables d'environnement et tests en local).

Le [Dockerfile](../Dockerfile) à la racine compile l'API et le frontend Vue dans **une seule image** (`port 3000`). Choisissez l'une des deux options :

### Option A — GitHub Container Registry (`ghcr.io`) — 0 €/mois (Recommandée)
1. Créez un *Personal Access Token (classic)* GitHub avec le droit `write:packages`.
2. Construisez et poussez l'image (remplacez `<GITHUB_USER>` par votre identifiant GitHub en minuscules) :
   ```powershell
   $GITHUB_USER = "<votre-compte-github>"
   $IMAGE = "ghcr.io/$GITHUB_USER/apim-monitor:latest"

   docker build -t $IMAGE .
   echo "<VOTRE_TOKEN_GITHUB>" | docker login ghcr.io -u $GITHUB_USER --password-stdin
   docker push $IMAGE
   ```
   > **Note :** Si le package GHCR est **privé**, vous passerez `--registry-server ghcr.io --registry-username $GITHUB_USER --registry-password "<TOKEN>"` à l'étape 5. S'il est public, aucune authentification registre n'est requise.

### Option B — Azure Container Registry Basic (~4,50 €/mois, sans Docker local)
Si vous ne voulez pas installer Docker sur votre poste :
```powershell
$ACR_NAME = "acrapimmonitor01" # unique dans Azure, minuscules/chiffres uniquement

az acr create -g $RG -n $ACR_NAME --sku Basic --admin-enabled true -l $LOC
az acr build --registry $ACR_NAME --image apim-monitor:latest .

$IMAGE = "$ACR_NAME.azurecr.io/apim-monitor:latest"
```

---

## Étape 3 — Créer le Resource Group et le partage Azure Files

Créez d'abord le groupe de ressources, puis un compte de stockage **Standard LRS** (le moins cher) et un partage SMB de `5 Gio` pour `apim-monitor.db` :

```powershell
az group create --name $RG --location $LOC

az storage account create `
  --name $STORAGE `
  --resource-group $RG `
  --location $LOC `
  --sku Standard_LRS `
  --kind StorageV2 `
  --min-tls-version TLS1_2

$STORAGE_KEY = az storage account keys list -g $RG -n $STORAGE --query "[0].value" -o tsv

az storage share-rm create `
  --resource-group $RG `
  --storage-account $STORAGE `
  --name $SHARE `
  --quota 5
```

---

## Étape 4 — Créer l'environnement Container Apps et déclarer le stockage

Activez les providers Azure nécessaires (la première fois) et l'extension `containerapp` :

```powershell
az extension add --name containerapp --upgrade
az provider register --namespace Microsoft.App
az provider register --namespace Microsoft.OperationalInsights
```

Créez ensuite l'environnement **Consumption** et liez-lui le partage Azure Files sous le nom `sqlite-store` :

```powershell
az containerapp env create `
  --name $ENV_NAME `
  --resource-group $RG `
  --location $LOC

az containerapp env storage set `
  --name $ENV_NAME `
  --resource-group $RG `
  --storage-name sqlite-store `
  --azure-file-account-name $STORAGE `
  --azure-file-account-key "$STORAGE_KEY" `
  --azure-file-share-name $SHARE `
  --access-mode ReadWrite
```

---

## Étape 5 — Déployer le conteneur (1 réplica + Identité Managée)

Générez les 2 clés cryptographiques directement en PowerShell :
- `APP_SECRET_KEY` (32 octets base64 pour AES-256-GCM)
- `ADMIN_TOKEN` (jeton admin de secours)

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
$APP_SECRET_KEY = [Convert]::ToBase64String($bytes)

$tokBytes = New-Object byte[] 24
[System.Security.Cryptography.RandomNumberGenerator]::Fill($tokBytes)
$ADMIN_TOKEN = -join ($tokBytes | ForEach-Object { $_.ToString("x2") })
```

*(Sous Linux / Git Bash : `APP_SECRET_KEY=$(openssl rand -base64 32)` et `ADMIN_TOKEN=$(openssl rand -hex 24)`.)*

Déployez l'application :

```powershell
az containerapp create `
  --name $APP_NAME `
  --resource-group $RG `
  --environment $ENV_NAME `
  --image $IMAGE `
  --target-port 3000 `
  --ingress external `
  --cpu 0.25 `
  --memory 0.5Gi `
  --min-replicas 1 `
  --max-replicas 1 `
  --system-assigned `
  --secrets "app-secret=$APP_SECRET_KEY" "admin-token=$ADMIN_TOKEN" `
  --env-vars `
    NODE_ENV=production `
    PORT=3000 `
    DATA_DIR=/data `
    SQLITE_JOURNAL_MODE=DELETE `
    WEB_DIST_DIR=/app/public `
    AUTH_REQUIRED=true `
    AUTH_DEMO_LOGIN=true `
    MONITOR_INTERVAL_SECONDS=60 `
    APP_SECRET_KEY=secretref:app-secret `
    ADMIN_TOKEN=secretref:admin-token
```

> [!IMPORTANT]
> **Pourquoi ces 3 réglages ?**
> - `SQLITE_JOURNAL_MODE=DELETE` : évite les blocages WAL sur le protocole réseau SMB d'Azure Files.
> - `--min-replicas 1 --max-replicas 1` : garantit **une seule instance** (indispensable pour SQLite et pour ne pas envoyer les alertes Teams/Slack en double). Si vous n'avez pas besoin d'alertes en arrière-plan 24/7, passez `--min-replicas 0` pour tendre vers **0 €/mois**.
> - `AUTH_DEMO_LOGIN=true` : activé *temporairement* le temps de vous connecter la première fois et de saisir votre SSO Microsoft Entra ID (nous le passerons à `false` à l'étape 8).

*(Si votre registre est privé — GHCR privé ou ACR avec `--admin-enabled true` — ajoutez `--registry-server ... --registry-username ... --registry-password ...` à la commande `create`, ou configurez-le via Portail Azure → **Settings → Containers → Registry credentials**.)*

---

## Étape 6 — Monter le volume `/data` et configurer l'URL publique

1. Récupérez l'URL HTTPS générée par Azure et injectez `PUBLIC_URL` + `WEB_ORIGIN` :
   ```powershell
   $FQDN = az containerapp show -n $APP_NAME -g $RG --query "properties.configuration.ingress.fqdn" -o tsv
   $APP_URL = "https://$FQDN"
   Write-Output "URL de l'application : $APP_URL"

   az containerapp update -n $APP_NAME -g $RG `
     --set-env-vars "PUBLIC_URL=$APP_URL" "WEB_ORIGIN=$APP_URL"
   ```

2. Exportez la définition YAML pour attacher le partage `sqlite-store` sur `/data` :
   ```powershell
   az containerapp show -n $APP_NAME -g $RG -o yaml > aca.yaml
   ```

3. Ouvrez `aca.yaml` et modifiez **uniquement** les deux blocs `volumeMounts` et `volumes` sous `properties.template` :
   ```yaml
   properties:
     template:
       containers:
         - name: ca-apim-monitor
           # ... gardez tout le reste identique ...
           volumeMounts:
             - volumeName: sqlite-vol
               mountPath: /data
       volumes:
         - name: sqlite-vol
           storageName: sqlite-store
           storageType: AzureFile
   ```

4. Appliquez la mise à jour puis supprimez le fichier temporaire :
   ```powershell
   az containerapp update -n $APP_NAME -g $RG --yaml aca.yaml
   Remove-Item aca.yaml
   ```

5. Vérifiez que la base SQLite est bien créée **sur Azure Files** :
   ```powershell
   az storage file list --account-name $STORAGE --account-key "$STORAGE_KEY" --share-name $SHARE -o table
   ```
   Vous devez voir apparaître **`apim-monitor.db`**.

---

## Étape 7 — Donner l'accès en lecture aux logs Azure (sans secret !)

Accordez à l'**Identité Managée** du conteneur les droits minimaux sur votre Workspace Log Analytics (et sur vos Application Insights si vous supervisez aussi les Function Apps) :

```powershell
$PRINCIPAL_ID = az containerapp show -n $APP_NAME -g $RG --query "identity.principalId" -o tsv

# Lecture des logs APIM (Log Analytics)
az role assignment create `
  --assignee-object-id "$PRINCIPAL_ID" `
  --assignee-principal-type ServicePrincipal `
  --role "Log Analytics Reader" `
  --scope "/subscriptions/<SUB_ID>/resourceGroups/<RG_LOGS>/providers/Microsoft.OperationalInsights/workspaces/<WORKSPACE_NAME>"

# Optionnel : Lecture backend Function Apps (Application Insights)
az role assignment create `
  --assignee-object-id "$PRINCIPAL_ID" `
  --assignee-principal-type ServicePrincipal `
  --role "Monitoring Reader" `
  --scope "/subscriptions/<SUB_ID>/resourceGroups/<RG_APPS>/providers/microsoft.insights/components/<APPINSIGHTS_NAME>"
```

Plus tard dans l'interface (**Administration → Connexions**), sélectionnez **Authentification : Identité de la machine** : aucun secret ne sera jamais stocké ni à renouveler.

---

## Étape 8 — Activer le SSO Microsoft Entra ID (et couper le mode démo)

1. Dans le **Portail Azure → Microsoft Entra ID → App registrations → New registration** :
   - **Name** : `APIM Monitor`
   - **Supported account types** : *Accounts in this organizational directory only (Single tenant)*
   - **Redirect URI** (`Web`) :
     ```text
     https://<VOTRE_FQDN>/api/auth/microsoft/callback
     ```
2. Copiez **Directory (tenant) ID** et **Application (client) ID**.
3. Allez dans **Certificates & secrets → New client secret** et copiez la **Value** (le secret).
4. Ouvrez `$APP_URL` dans votre navigateur :
   - Connectez-vous en 1 clic avec le compte démo **Administrateur (Démo)**.
   - Allez dans **Administration → Utilisateurs & Droits**.
   - Remplissez **Configuration SSO Microsoft Entra ID** :
     - Cochez **Activer le SSO Microsoft**
     - Saisissez `Tenant ID`, `Application (Client) ID`, `Client Secret`
     - Cochez **Exiger une connexion au démarrage**
     - Ajoutez votre e-mail professionnel Microsoft dans **Utilisateurs & Périmètre d'accès** avec le rôle **Administrateur**.
   - Cliquez sur **Tester le Tenant Entra ID** puis **Enregistrer la configuration SSO**.
5. Ouvrez une fenêtre de navigation privée sur `$APP_URL`, cliquez sur **Se connecter avec Microsoft** et validez que votre compte Entra ID arrive bien en tant qu'Administrateur.
6. Coupez définitivement les comptes démo en production :
   - Décochez **Autoriser les boutons de connexion démo** dans **Administration → Utilisateurs & Droits**, **ET** mettez à jour la variable ACA :
     ```powershell
     az containerapp update -n $APP_NAME -g $RG --set-env-vars "AUTH_DEMO_LOGIN=false"
     ```

---

## Étape 9 — Checklist de validation finale

- [ ] `Invoke-RestMethod "$APP_URL/api/health"` retourne `{"status":"ok"}`.
- [ ] Accès sans session à `$APP_URL/` redirige vers `/login`.
- [ ] Connexion SSO Microsoft réussie, utilisateur visible dans **Administration → Journal d'audit** (`auth.login.microsoft`).
- [ ] `az storage file list --share-name $SHARE ...` montre `apim-monitor.db`.
- [ ] Après un redémarrage de révision (`az containerapp revision restart ...`), vos connexions Azure, utilisateurs, seuils et audit sont toujours présents.
- [ ] `Administration → Connexions → Tester` remonte bien le nombre de requêtes et d'API de votre Log Analytics APIM.

---

## Étape 10 — Exploitation courante (Jour 2)

### Déployer une mise à jour de l'application
```powershell
docker build -t $IMAGE .
docker push $IMAGE

az containerapp update -n $APP_NAME -g $RG --image $IMAGE
```
Le conteneur redémarre sur le même montage `/data` et applique automatiquement les éventuelles migrations SQLite.

### Consulter les logs en direct
```powershell
az containerapp logs show -n $APP_NAME -g $RG --follow
```

### Sauvegarder la base SQLite (`apim-monitor.db`)
Vous pouvez télécharger une copie à chaud ou activer des snapshots Azure Files sur le partage `$SHARE` :
```powershell
# Télécharger une sauvegarde locale datée
az storage file download `
  --account-name $STORAGE --account-key "$STORAGE_KEY" `
  --share-name $SHARE --path "apim-monitor.db" `
  --dest "backup-apim-monitor-$(Get-Date -Format 'yyyyMMdd').db"

# Créer un snapshot instantané côté Azure Files (quasi gratuit, incrémental)
az storage share snapshot --account-name $STORAGE --account-key "$STORAGE_KEY" --name $SHARE
```

### Dépannage rapide

| Symptôme | Cause probable | Solution |
| :--- | :--- | :--- |
| `502` / conteneur redémarre au boot | `APP_SECRET_KEY` absent ou volume `/data` non monté | Vérifier `az containerapp logs show` et la section `volumeMounts` dans `aca.yaml` |
| `SQLITE_BUSY` / erreur disque sur `/data` | `WAL` actif ou plus d'un réplica | Vérifier `SQLITE_JOURNAL_MODE=DELETE` et `minReplicas=1, maxReplicas=1` |
| `AADSTS50011` au login Microsoft | URI de redirection différente dans Azure | Copier l'URL exacte affichée dans **Administration → Utilisateurs & Droits** dans Azure App Registration |
| `Source de données injoignable` au test connexion | RBAC Managed Identity manquant ou propagation en cours | Attendre 2–5 min après `az role assignment create` (`Log Analytics Reader`) |
