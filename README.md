# APIM Monitor

Supervision des API exposées par **Azure API Management** (et des **Azure Functions** qui les servent), à partir des journaux **Log Analytics** et **Application Insights**.

L'application répond à trois questions, en continu, sans ouvrir le portail Azure :

1. **Est-ce que mes API vont bien en ce moment ?** Santé, disponibilité, erreurs et latence par API et par route.
2. **Qui doit être prévenu, et comment ?** Incidents détectés automatiquement, notifiés sur Teams, Slack, Discord, e-mail, PagerDuty, Freshservice ou webhook.
3. **Qu'est-ce qui a changé ?** Déploiements, configuration, échanges de slot et modifications APIM, rapprochés des incidents.

```
apps/web  Vue 3 + Vite + TypeScript + Tailwind + ECharts + TanStack Query   (interface)
apps/api  Fastify + TypeScript + SQLite (node:sqlite)                        (API, surveillance, notifications)
          → Log Analytics (KQL) et Application Insights via @azure/identity
```

## Fonctionnalités

| Domaine | Ce que fait l'application |
|---|---|
| **Tableaux de bord** | Vue d'ensemble par connexion, vue multi-plateformes, page de statut métier et mode écran TV, topologie APIM → API → Function Apps → dépendances |
| **Investigation** | Explorateur de requêtes et traces de bout en bout, détail par API (routes, consommateurs, backend, codes HTTP), comparateur avant / après un changement |
| **Détection** | Santé calculée chaque minute (erreurs, latence, chute de trafic, silence, route isolée), seuils fixes ou **dynamiques**, règles d'alerte avancées, fenêtres de maintenance |
| **Notifications** | 7 types de canaux, routage par connexion / API / gravité / plage horaire, **regroupement des alertes simultanées**, messages Teams et tickets Freshservice personnalisables, suspension d'un canal |
| **Changements** | Journal d'activité Azure : déploiements, configuration, slots, redémarrages, modifications APIM |
| **Accès** | SSO Microsoft Entra ID, rôles Lecteur / Opérateur / Administrateur, restriction par connexion, journal d'audit |
| **Exploitation** | Export / import de la configuration (DEV → PROD, sauvegarde), données chiffrées, image Docker mono-conteneur |

## Démarrage rapide (développement)

Prérequis : **Node.js 22.13 ou plus récent** (24 recommandé, comme l'image Docker ; le module `node:sqlite` est utilisé) et npm.

```bash
npm install
npm run dev              # interface : http://localhost:5173   API : http://localhost:3000
```

Au premier démarrage, l'application est vide :

1. Ouvrir **Administration → Connexions** et ajouter un workspace Log Analytics (voir [Brancher une APIM](./docs/ADMINISTRATION.md#1-connexions--brancher-une-apim)).
2. Ajouter un **canal** (Teams par exemple) dans **Administration → Canaux** pour être prévenu des incidents.
3. Ajuster les **seuils** dans **Administration → Seuils & SLO** si les valeurs par défaut ne conviennent pas.

Pour essayer sans Azure, démarrer l'API avec `ENABLE_DEMO=true` : une connexion « Démo (données fictives) » est créée.

```bash
npm test         # tests de l'API (node:test) puis de l'interface (Vitest)
npm run build    # build de production des deux applications
```

## Documentation

| Document | Pour qui | Contenu |
|---|---|---|
| [Guide utilisateur](./docs/GUIDE_UTILISATEUR.md) | Tous les utilisateurs | Les écrans, la navigation, les plages de temps, le mode TV |
| [Administration](./docs/ADMINISTRATION.md) | Administrateurs, opérateurs | Connexions, Function Apps, seuils, règles, maintenances, canaux, utilisateurs, audit, export / import |
| [Alertes et notifications](./docs/ALERTES_ET_NOTIFICATIONS.md) | Administrateurs, exploitation | Comment un incident est détecté, notifié, regroupé et clos ; formats par canal |
| [Authentification et sécurité](./docs/AUTHENTIFICATION_ET_SECURITE.md) | Administrateurs, sécurité | SSO Entra ID, rôles et permissions, comptes, protections en place |
| [Configuration](./docs/CONFIGURATION.md) | Déploiement | Toutes les variables d'environnement |
| [API REST](./docs/API_REST.md) | Intégrateurs | Les routes de l'API et les droits requis |
| [Développement](./docs/DEVELOPPEMENT.md) | Développeurs | Architecture, organisation du code, tests, conventions |
| [Docker](./docs/DOCKER.md) | Déploiement | Image mono-conteneur et stack docker-compose |
| [Déploiement Azure](./docs/DEPLOY_AZURE.md) · [Guide Container Apps + Azure Files](./docs/GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md) | Déploiement | Architectures et coûts, pas à pas PowerShell |
| [Identité managée Azure](./docs/IDENTITE_MANAGEE_AZURE.md) | Déploiement | Lire Log Analytics sans secret |

## Points d'attention en production

- **Une seule instance de l'API** : la surveillance tourne dans le processus de l'API ; deux instances enverraient chaque notification en double (et SQLite est un fichier local).
- **`APP_SECRET_KEY` obligatoire et à sauvegarder à part** : elle chiffre les secrets en base ; sans elle, ils sont illisibles.
- **`PUBLIC_URL`** : URL publique de l'application, utilisée dans les liens des notifications (sinon les boutons pointent vers `localhost`).
- Détails : [Configuration](./docs/CONFIGURATION.md) et [Authentification et sécurité](./docs/AUTHENTIFICATION_ET_SECURITE.md).
