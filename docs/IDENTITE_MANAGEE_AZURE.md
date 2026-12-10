# Connexion par Identité Managée Azure (*Managed Identity*)

L'authentification par **identité managée** (appelée **« Identité de la machine (`az login` / identité managée) »** dans APIM Monitor) permet au serveur d'interroger Azure Log Analytics et Application Insights **sans créer, copier ni renouveler de secret client (`ClientSecret`)**.

---

## 1. Principe de fonctionnement

Lorsque vous configurez une connexion APIM avec le mode d'authentification `host` (*Identité de la machine*) au lieu de `service_principal` :

- Aucun `Tenant ID`, `Client ID` ni `Secret client` n'est enregistré dans la base SQLite d'APIM Monitor.
- Côté backend ([apps/api/src/services/registry.ts](../apps/api/src/services/registry.ts)), l'application instancie `DefaultAzureCredential` (de `@azure/identity`) et le transmet à `LogsQueryClient` (`@azure/monitor-query`).

### Flux d'authentification à l'exécution

```text
┌───────────────────────────┐
│ APIM Monitor (apps/api)   │
│ auth = "host"             │
│ -> DefaultAzureCredential │
└─────────────┬─────────────┘
              │ 1. Demande un jeton pour https://api.loganalytics.io/.default
              ▼
┌──────────────────────────────────────────────────────────┐
│ Environnement d'exécution                                │
│ • Sur Azure (Container Apps / App Service / VM / AKS) :  │
│   endpoint local de métadonnées (IDENTITY_ENDPOINT/IMDS) │
│ • En local (poste de dev) :                              │
│   session Azure CLI (`az login`)                         │
└─────────────┬────────────────────────────────────────────┘
              │ 2. Jeton OAuth2 éphémère signé par Entra ID
              ▼
┌──────────────────────────────────────────────────────────┐
│ Microsoft Entra ID vérifie les rôles RBAC attribués      │
│ à cette identité, puis Azure Monitor exécute la requête  │
│ KQL sur le Workspace ID configuré.                       │
└──────────────────────────────────────────────────────────┘
```

Les jetons obtenus sont **à durée de vie courte** (~1 h à 24 h), renouvelés automatiquement en mémoire par `@azure/identity`, et jamais stockés sur disque.

---

## 2. Comment `DefaultAzureCredential` choisit l'identité

En mode `host`, `DefaultAzureCredential` essaie automatiquement plusieurs sources dans l'ordre jusqu'à en trouver une disponible :

| Environnement | Source utilisée | Détail |
| :--- | :--- | :--- |
| **Azure Container Apps / App Service / Functions** | `ManagedIdentityCredential` | Utilise la variable interne `IDENTITY_ENDPOINT` injectée par Azure |
| **Machine virtuelle Azure (VM)** | `ManagedIdentityCredential` | Interroge l'endpoint local IMDS (`169.254.169.254`) |
| **AKS (Workload Identity)** | `WorkloadIdentityCredential` | Utilise le jeton fédéré projeté dans le pod Kubernetes |
| **Poste de développement local** | `AzureCliCredential` (ou VS Code / PowerShell) | Réutilise votre session `az login` locale |
| **Conteneur avec variables d'env** | `EnvironmentCredential` | Utilisé si `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` et `AZURE_CLIENT_SECRET` sont définis |

> **Conséquence pratique :** Vous pouvez développer en local avec `az login`, puis déployer exactement la même image Docker sur Azure avec une identité managée **sans changer le code ni la configuration de la connexion dans APIM Monitor**.

---

## 3. Identité système (*System-Assigned*) vs utilisateur (*User-Assigned*)

Azure propose deux types d'identités managées :

1. **System-Assigned Managed Identity (recommandée pour un déploiement simple)**
   - Créée directement sur la ressource hôte (ex. votre Azure Container App).
   - Liée au cycle de vie de la ressource : elle est supprimée si le Container App est supprimé.
   - **Aucune variable d'environnement** supplémentaire n'est nécessaire dans APIM Monitor.

2. **User-Assigned Managed Identity (recommandée en IaC / multi-ressources)**
   - Ressource Azure autonome créée indépendamment, puis attachée à un ou plusieurs Container Apps / VMs.
   - Permet d'attribuer les droits RBAC **avant** même de déployer le conteneur.
   - **Important :** si vous utilisez une *User-Assigned Managed Identity* (ou si plusieurs identités sont attachées au conteneur), vous devez définir la variable d'environnement suivante sur le conteneur `apps/api` :
     ```env
     AZURE_CLIENT_ID=<client-id-de-l-identite-managee>
     ```
     Sans `AZURE_CLIENT_ID`, `DefaultAzureCredential` ne saura pas quelle identité utilisateur sélectionner.

---

## 4. Permissions RBAC Azure requises

Une identité managée ne possède aucun droit par défaut. Vous devez lui attribuer les rôles suivants (principe du moindre privilège) :

| Ressource Azure cible | Rôle RBAC requis | Pourquoi |
| :--- | :--- | :--- |
| **Workspace Log Analytics (APIM)** | **Log Analytics Reader** | Lire les tables `ApiManagementGatewayLogs` et `AzureActivity` via KQL |
| **Workspace du journal d'activité** *(si distinct)* | **Log Analytics Reader** | Lire `AzureActivity` lorsque les événements d'activité arrivent dans un autre workspace |
| **Chaque ressource Application Insights** *(Function Apps)* | **Monitoring Reader** | Lire `requests`, `exceptions`, `dependencies` et `traces` pour la télémétrie backend |

> Ne donnez pas `Contributor` ou `Owner` : la lecture des logs et métriques est strictement en lecture seule.

---

## 5. Mise en place étape par étape (exemple Azure Container Apps)

### Étape 1 — Activer l'identité managée sur l'hôte

Via Azure CLI (exemple *System-Assigned*) :

```bash
az containerapp identity assign \
  --name apim-monitor \
  --resource-group rg-observabilite \
  --system-assigned
```

Récupérez son `principalId` (Object ID dans Entra ID) :

```bash
PRINCIPAL_ID=$(az containerapp show \
  --name apim-monitor \
  --resource-group rg-observabilite \
  --query "identity.principalId" -o tsv)
```

*(Si vous utilisez une User-Assigned Managed Identity, récupérez son `principalId` pour l'étape 2 et son `clientId` pour la variable `AZURE_CLIENT_ID`.)*

### Étape 2 — Attribuer les rôles RBAC en lecture

1. **Sur le workspace Log Analytics de l'APIM :**

```bash
az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Log Analytics Reader" \
  --scope "/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<RG_LOGS>/providers/Microsoft.OperationalInsights/workspaces/<WORKSPACE_NAME>"
```

2. **Sur chaque Application Insights lié à vos Function Apps (optionnel, pour l'onglet Backend & Dépendances) :**

```bash
az role assignment create \
  --assignee-object-id "$PRINCIPAL_ID" \
  --assignee-principal-type ServicePrincipal \
  --role "Monitoring Reader" \
  --scope "/subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<RG_APPS>/providers/microsoft.insights/components/<APP_INSIGHTS_NAME>"
```

*(Répétez l'étape 1 de l'attribution sur le workspace du journal d'activité s'il est distinct.)*

### Étape 3 — Configurer la connexion dans APIM Monitor

1. Ouvrez **Administration → Connexions → Ajouter une connexion**.
2. Renseignez :
   - **Nom** : par exemple `Production APIM`.
   - **Workspace ID Log Analytics** : le GUID du workspace (visible dans Portail Azure → Workspace Log Analytics → *Vue d'ensemble* → *ID de l'espace de travail*).
   - **Workspace du journal d'activité** *(optionnel)* : uniquement si `AzureActivity` est envoyé vers un autre workspace.
   - **Authentification** : sélectionnez **`Identité de la machine (az login / identité managée)`**.
3. Cliquez sur **Enregistrer et tester**.
   - Si tout est correct, APIM Monitor affiche le nombre de requêtes et la plage d'historique détectée dans `ApiManagementGatewayLogs`.

---

## 6. Identité managée vs Service Principal

| Critère | Identité managée (`host`) | Service Principal (`service_principal`) |
| :--- | :--- | :--- |
| **Secret à gérer / renouveler** | **Aucun** | Oui (`ClientSecret` avec date d'expiration) |
| **Stockage sensible en base SQLite** | Aucun identifiant chiffré nécessaire | `clientSecret` chiffré via `APP_SECRET_KEY` |
| **Multi-tenants** | Même tenant Entra ID que l'hôte Azure | Peut cibler un autre tenant Azure |
| **Docker en local (hors Azure)** | Nécessite `az login` monté ou bascule temporaire vers SP | Fonctionne partout avec les identifiants |

> **Attention à ne pas confondre :**
> - L'**identité managée** sert à la connexion **serveur → Azure Monitor / Log Analytics** (lecture des logs KQL).
> - L'**authentification des utilisateurs** dans l'interface web (`ENTRA_TENANT_ID` / `ENTRA_CLIENT_ID` / `ENTRA_CLIENT_SECRET`, ou Azure Easy Auth) reste gérée séparément dans **Administration → Utilisateurs** ou dans `.env`.

---

## 7. Dépannage fréquent

| Erreur au clic sur « Tester » | Cause probable | Solution |
| :--- | :--- | :--- |
| `CredentialUnavailableError` | L'application ne tourne pas sur Azure et `az login` n'est pas actif (ou conteneur Docker local isolé de votre session hôte) | En local, lancez l'API directement (`npm run dev`) après `az login`, ou passez la connexion en `Service principal` pour les tests hors Azure |
| `InsufficientAccessError` / `403 Forbidden` | Rôle RBAC manquant ou propagation en cours | Vérifiez que le rôle **Log Analytics Reader** est attribué à l'identité sur le bon workspace (la propagation Azure prend parfois 1 à 5 minutes) |
| `Unable to find user-assigned managed identity` ou erreur de droits inattendue | Plusieurs identités utilisateur attachées au conteneur, ou `User-Assigned` sans `AZURE_CLIENT_ID` | Définissez `AZURE_CLIENT_ID=<clientId>` dans les variables d'environnement du conteneur |
| Les API APIM remontent mais l'onglet **Backend** échoue | Le rôle **Monitoring Reader** manque sur la ressource Application Insights | Attribuez **Monitoring Reader** à la même identité managée sur chaque ressource Application Insights déclarée dans *Function Apps* |
