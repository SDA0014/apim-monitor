# Développement

## Sommaire

1. [Architecture](#1-architecture)
2. [Organisation du code](#2-organisation-du-code)
3. [Commandes](#3-commandes)
4. [Tests](#4-tests)
5. [Base de données et migrations](#5-base-de-données-et-migrations)
6. [Conventions](#6-conventions)
7. [Recettes](#7-recettes)

---

## 1. Architecture

```
Navigateur ──HTTP──▶ apps/web (Vue 3, servi par Vite en dev, par l'API en prod)
                         │  /api/*
                         ▼
                     apps/api (Fastify)
                         ├─ routes : auth, metrics (lecture), admin (écriture)
                         ├─ Monitor : boucle de surveillance (toutes les 60 s)
                         ├─ TeamsNotifier : envoi vers les 7 types de canaux
                         ├─ SQLite (node:sqlite) : configuration, incidents, audit, sessions
                         └─ MetricsService ──KQL──▶ Log Analytics / Application Insights
```

- **Monorepo npm** (`workspaces: apps/*`) : `apps/api` et `apps/web`.
- **API = BFF** : l'interface n'appelle jamais Azure directement ; l'API exécute les requêtes KQL avec `@azure/identity` (service principal ou identité managée).
- **`MetricsService`** est implémenté deux fois : `LogAnalyticsService` (réel) et `MockService` (connexion de démo, données fictives). Le `MetricsRegistry` choisit selon le type de connexion.
- **La surveillance tourne dans le processus de l'API** : une seule instance doit tourner.
- En production, l'image Docker mono-conteneur sert l'interface buildée depuis l'API (`WEB_DIST_DIR`).

## 2. Organisation du code

### `apps/api/src`

| Fichier | Rôle |
|---|---|
| `server.ts`, `app.ts` | Démarrage ; construction de l'application (hooks de sécurité, dépôts, routes). |
| `config.ts` | Variables d'environnement ([Configuration](./CONFIGURATION.md)). |
| `db.ts` | Schéma SQLite et migrations. |
| `routes/auth.ts` · `routes/metrics.ts` · `routes/admin.ts` | Routes d'authentification, de lecture, d'administration. |
| `services/logs.service.ts` · `mock.service.ts` · `registry.ts` | Requêtes KQL, service de démo, choix du service par connexion. |
| `health.ts` | Calcul de la santé, seuils effectifs (fixes ou dynamiques). |
| `monitor.ts` | Boucle de surveillance : incidents, règles, changements, sondes, agrégats. |
| `notify.ts` | Construction et envoi des messages (tous canaux), anti-SSRF, signature HMAC. |
| `alertGroup.ts` | Regroupement des alertes simultanées. |
| `teamsCard.ts` · `freshserviceCustom.ts` | Personnalisation Teams et Freshservice (et aperçus). |
| `configTransfer.ts` | Export / import de la configuration. |
| `channels.ts`, `connections.ts`, `thresholds.ts`, `rules.ts`, `ruleEngine.ts`, `maintenances.ts`, `incidents.ts`, `probes.ts`, `functionApps.ts`, `users.ts`, `ssoSettings.ts`, `audit.ts`, `rollups.ts` | Dépôts (accès SQLite) et logique de chaque domaine. |
| `auth.ts`, `oidc.ts`, `crypto.ts`, `rateLimit.ts`, `ipFilter.ts`, `smtp.ts`, `schedule.ts` | Identité, OIDC Entra ID, chiffrement AES-256-GCM, limitation de débit, filtre IP, SMTP, plages horaires. |

### `apps/web/src`

| Dossier / fichier | Rôle |
|---|---|
| `views/` | Une vue par page (Vue d'ensemble, API, Plateformes, Statut, Topologie, Explorateur, Incidents, Changements, Administration, Connexion, Statut public). |
| `components/` | Panneaux d'administration, graphiques, tiroirs (trace, post-mortem, comparaison), aperçus Teams / Freshservice. |
| `components/layout/` | En-tête, menu utilisateur, palette de recherche, notifications d'erreur. |
| `components/ui/` | Briques génériques (cadre d'erreur `ErrorBoundary`, squelettes, cartes). |
| `lib/api.ts` | Client de l'API (toutes les routes). |
| `lib/auth.ts` | Session, permissions, déconnexion. |
| `lib/errors.ts` | Gestion globale des erreurs et rechargement après redéploiement. |
| `router/` | Routes et garde d'authentification. |
| `types.ts` | Types partagés avec l'API (à tenir synchronisés). |

## 3. Commandes

À la racine :

| Commande | Effet |
|---|---|
| `npm install` | Installe les deux applications. |
| `npm run dev` | API (`:3000`, rechargement automatique) + interface (`:5173`, proxy `/api` vers l'API). |
| `npm run typecheck` | Vérification TypeScript des deux applications. |
| `npm test` | Tests de l'API puis de l'interface. |
| `npm run build` | Build de production. |

Par application : `npm run <script> -w apps/api` ou `-w apps/web` ; `npm run test:watch -w apps/web` relance les tests de l'interface à chaque modification.

## 4. Tests

| Application | Outil | Emplacement |
|---|---|---|
| API | `node:test` + `tsx` | `apps/api/src/*.test.ts` |
| Interface | Vitest + Vue Test Utils + jsdom | `apps/web/src/**/*.test.ts` |

- **API** : logique pure (santé, décisions d'incident, regroupement, seuils dynamiques, personnalisations) et intégration avec une base SQLite en mémoire (`openDb(":memory:")`) ou une instance complète (`buildApp({ dataDir })` + `app.inject`). Les appels réseau passent par un `fetchImpl` simulé.
- **Interface** : composants montés avec une API simulée (`vi.mock("../lib/api")`) ; aucun appel réseau.
- `apps/web/src/test-setup.ts` remplace le `localStorage` expérimental de Node (qui masque celui de jsdom) par un stockage en mémoire.
- Un correctif de bug s'accompagne d'un test qui échoue sans le correctif.

## 5. Base de données et migrations

- Fichier SQLite `<DATA_DIR>/apim-monitor.db`, ouvert par `openDb()` (`db.ts`) avec les clés étrangères activées.
- **Migrations** : le schéma est créé par `CREATE TABLE IF NOT EXISTS`, puis chaque évolution vérifie la présence d'une colonne (`PRAGMA table_info`) avant un `ALTER TABLE … ADD COLUMN`. Les migrations sont **additives** et rejouables ; les valeurs par défaut doivent reproduire le comportement existant.
- Réglages spécifiques à un type de canal : colonne JSON `config_json` (pas de migration nécessaire).
- Secrets : toujours chiffrés via `crypto.ts` avec `APP_SECRET_KEY`, jamais renvoyés par l'API.

## 6. Conventions

- **Langue** : interface, messages d'erreur, commentaires et messages de commit en **français**.
- **Validation** : toute entrée d'API est validée par un schéma `zod` dans la route.
- **Droits** : les routes d'écriture passent par `requirePerm(<permission>)` ; les routes visant une connexion vérifient le périmètre de l'utilisateur.
- **Audit** : toute action d'administration appelle `logAction(...)`.
- **Erreurs** : `HttpError(status, message)` pour une erreur attendue ; le message est montré à l'utilisateur, la cause technique reste dans les journaux.
- **Interface** : TanStack Query pour les données, `useRouteQuery` pour l'état partageable dans l'URL, classes Tailwind existantes (`card-surface`, `input-surface`).
- **Types** : `apps/web/src/types.ts` reflète les DTO de l'API ; modifier les deux ensemble.
- **Commits** : `type(portée): résumé` (`feat`, `fix`, `test`, `docs`, `refactor`…), un sujet par commit.

## 7. Recettes

### Ajouter un réglage de seuil

1. `health.ts` : champ dans `HealthThresholds` et `DEFAULT_THRESHOLDS`.
2. `db.ts` : colonne dans la boucle de migration des tables `connection_thresholds` / `api_thresholds`.
3. `thresholds.ts` : lecture (`mapRow`), normalisation, écriture (`set`, `setForApi`).
4. `routes/admin.ts` : `thresholdsSchema`.
5. Interface : `types.ts`, `ThresholdsPanel.vue` et `ApiAlertsPanel.vue`.
6. Tests dans `apps/api/src/*.test.ts`.

### Ajouter un type de canal

1. `channels.ts` : type dans `ChannelKind`, configuration dans `config_json`, secrets dans `secret_enc`.
2. `notify.ts` : constructeurs de messages (incident, changement, règle), envoi dans `dispatchIncident` / `deliverChange` / `deliverRule`, domaines autorisés.
3. `alertGroup.ts` : décider s'il accepte le regroupement (`groupThresholdFor`).
4. `routes/admin.ts` : schéma et validation (`channelSchema`, `validateAndComputeChannelHost`).
5. `configTransfer.ts` : export des champs non secrets.
6. Interface : `ChannelsPanel.vue`, `types.ts`.

### Mettre à jour la documentation

La documentation vit dans `docs/` et dans le `README.md`. Une fonctionnalité visible par l'utilisateur met à jour le guide concerné dans le même commit.
