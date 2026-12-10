# APIM Monitor

Supervision d'APIs (Azure Functions derrière Azure API Management).

```
apps/web  Vue 3 + Vite + TS + Tailwind + ECharts + TanStack Query
apps/api  Fastify + TS (BFF) -> Log Analytics (KQL) via @azure/identity
```

## Démarrage

```bash
npm install
npm run dev              # web: http://localhost:5173  api: http://localhost:3000
```

Au premier démarrage, l'application est vierge : rendez-vous dans **Administration → Connexions** pour ajouter votre premier workspace Azure Log Analytics.

## Brancher une APIM (page Administration)
Les APIM se gèrent depuis l'interface (**Administration** > *Ajouter une connexion*), pas dans `.env`:
1. Activer les *diagnostic settings* d'APIM vers un workspace Log Analytics (table `ApiManagementGatewayLogs`, mode resource-specific).
2. Donner le rôle **Log Analytics Reader** sur le workspace à l'identité utilisée (service principal, ou identité de la machine via `az login` / identité managée — voir [docs/IDENTITE_MANAGEE_AZURE.md](./docs/IDENTITE_MANAGEE_AZURE.md)).
3. Renseigner le workspace ID (et tenant / client / secret pour un service principal). **Enregistrer et tester** affiche l'historique réellement disponible.

Les secrets sont chiffrés (AES-256-GCM) dans la base SQLite et ne sont jamais renvoyés à l'interface. Le sélecteur en haut à droite change de connexion.

## Surveillance et notifications Teams
Le serveur vérifie la santé de chaque connexion toutes les minutes, même sans onglet ouvert, et enregistre les **incidents** (page *Incidents*).
- **Anti-bruit** : un incident s'ouvre après 2 vérifications mauvaises consécutives et se clôt après 3 bonnes. Pas de notification répétée tant qu'il dure, sauf aggravation (dégradée → en panne).
- **Supervision aveugle** : si la source (Azure) devient illisible (secret expiré, droits retirés), c'est signalé comme un incident à part.
- **Canaux de notification (Teams, Slack, Discord, E-mail SMTP, PagerDuty, Freshservice, Webhook JSON)** : *Administration* > *Canaux* > *Ajouter un canal*. Routage par connexion, API, gravité, plage horaire (`Europe/Paris` / IANA) et type d'événement (incident, rétablissement, changement), avec intégration **Freshservice** (API Tickets v2 avec auto-résolution ou Webhook Workflow Automator), chiffrement AES-256-GCM des URL/secrets (SMTP, PagerDuty `routingKey`, Freshservice API Key, en-tête d'auth et signature **HMAC-SHA256** `X-APIM-Monitor-Signature`), protection anti-SSRF et historique des envois.
- **Règles avancées & anti-bruit** : opérateurs (`≥`, `>`, `≤`, `<`), seuils en volume ou en `%` (taux HTTP, disponibilité, latence p95/p99, consommateurs 429/auth), fenêtres réactives `5m`/`15m` évaluées chaque minute, `confirmChecks` / `cooldownMinutes`, critères de santé activables individuellement par API, et injection de **Runbook** + message personnalisé dans les alertes.
- **Filtrage par adresses IP autorisées** : dans *Administration* (ajout/édition de connexion ou onglet *Seuils & SLO*) et par API (*Alertes & seuils*), il est possible de restreindre toute la supervision (métriques, santé, alertes, consommateurs et explorateur) aux seules IP / plages CIDR autorisées (évite les faux positifs et le bruit d'appelants non autorisés).
- Lancer **une seule instance** de l'API, sinon les notifications partent en double.

Tests de la logique d'incident et des envois : `npm test -w apps/api`.

## Changements (déploiements, configuration, slots, APIM)
La page **Changements** liste, d'après le journal d'activité Azure (table `AzureActivity` du workspace) : déploiements, changements de configuration, échanges de slot, redémarrages/arrêts manuels de Function Apps, et modifications d'API / de configuration dans l'APIM.
- **Repères sur les courbes** de chaque API, et **changements de l'heure précédente** joints à chaque incident et à chaque alerte Teams (un rapprochement de dates, pas une preuve de cause).
- **Notification Teams d'information** : cocher « Prévenir aussi des changements » sur un canal. Au premier passage, l'existant est enregistré sans notification.
- Les Function Apps ne sont pas encore reliées à une API précise : leurs changements comptent pour toutes les API de la connexion.
- L'auteur d'un changement (e-mail) n'est jamais exposé, sauf `EVENTS_SHOW_ACTOR=true`.
- Prérequis : le journal d'activité de l'abonnement doit être envoyé vers le workspace (diagnostic setting, catégorie *Administrative*). Sinon la page l'indique, sans erreur.

## Function Apps (télémétrie backend)
Dans *Administration*, chaque connexion peut déclarer ses **Function Apps** : nom, **identifiant de ressource Application Insights** (portail : Application Insights > Propriétés > ID de ressource) et les **API qu'elles servent**.
- La page d'une API affiche alors la télémétrie backend : requêtes, échecs, exceptions les plus fréquentes (type et méthode, jamais le message), fonctions en échec, instances.
- Les déploiements / changements d'une Function App n'apparaissent que sur **les API qu'elle sert** (sans Function App configurée, ils concernent toutes les API).
- Rôle requis pour le service principal sur chaque Application Insights : **Monitoring Reader**. Le bouton *Tester* indique ce qui manque.
- Champ optionnel « Workspace du journal d'activité » si les déploiements arrivent dans un autre workspace que les logs APIM.

## Navigation
Barre latérale (Supervision, Configuration) avec compteur d'incidents et pastille de santé, fil d'Ariane, statut global et heure de dernière actualisation dans la barre du haut. **Ctrl/⌘ + K** (ou `/`) ouvre la recherche rapide d'API et de pages. Utilisable au clavier et au lecteur d'écran (lien d'évitement, focus visible, menu mobile inerte quand il est fermé).

## Docker

Deux modes sont disponibles (voir le guide complet [docs/DOCKER.md](./docs/DOCKER.md) pour la liste des vérifications préalables, variables d'environnement et dépannage) :

1. **Image mono-conteneur (recommandée, API + SPA Vue sur le port `3000`)** via [Dockerfile](./Dockerfile) :
   ```bash
   docker build -t apim-monitor:latest .
   docker run -d --name apim-monitor -p 3000:3000 -v apim_data:/data \
     -e NODE_ENV=production -e APP_SECRET_KEY="$(openssl rand -base64 32)" \
     -e ADMIN_TOKEN="$(openssl rand -hex 24)" \
     -e WEB_ORIGIN="http://localhost:3000" -e PUBLIC_URL="http://localhost:3000" \
     apim-monitor:latest
   ```
2. **Stack 2 conteneurs (API + Nginx sur le port `8080`)** via [docker-compose.yml](./docker-compose.yml) :
   ```bash
   cp .env.example .env     # renseigner ADMIN_TOKEN (>=16 car.) et APP_SECRET_KEY (32 octets base64)
   docker compose up --build   # http://localhost:8080
   ```

`APP_SECRET_KEY` (et `ADMIN_TOKEN` si vous n'utilisez pas uniquement Entra ID) sont obligatoires en production ; `WEB_ORIGIN` / `PUBLIC_URL` doivent correspondre à l'URL publique pour CORS et la protection CSRF. Conservez **1 seule instance** sur le volume `/data` et **sauvegardez `APP_SECRET_KEY` séparément** : sans elle, les secrets stockés en base SQLite sont illisibles.

Déploiement Azure & identité : [docs/IDENTITE_MANAGEE_AZURE.md](./docs/IDENTITE_MANAGEE_AZURE.md) · [docs/GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md](./docs/GUIDE_DEPLOIEMENT_ACA_AZURE_FILES.md) · [docs/DEPLOY_AZURE.md](./docs/DEPLOY_AZURE.md).

## Prochaines étapes
- Relier chaque API à sa Function App (via le backend APIM) pour des changements ciblés par API
- Autres canaux de notification (e-mail, webhook générique)
- Seuils de santé réglables par connexion / API
- Import de l'historique dans la base locale (au-delà de la rétention Log Analytics)
- Auth utilisateurs Entra ID (rôles admin / lecteur) à la place du jeton unique
- Inventaire ARM (`@azure/arm-apimanagement`), métriques Functions (Application Insights)
- Bicep (`infra/`) + CI GitHub Actions
