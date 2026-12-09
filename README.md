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

Une connexion **Démo** (données fictives) existe d'office: rien à configurer pour essayer l'app.

## Brancher une APIM (page Administration)
Les APIM se gèrent depuis l'interface (**Administration** > *Ajouter une connexion*), pas dans `.env`:
1. Activer les *diagnostic settings* d'APIM vers un workspace Log Analytics (table `ApiManagementGatewayLogs`, mode resource-specific).
2. Donner le rôle **Log Analytics Reader** sur le workspace à l'identité utilisée (service principal, ou identité de la machine via `az login` / identité managée).
3. Renseigner le workspace ID (et tenant / client / secret pour un service principal). **Enregistrer et tester** affiche l'historique réellement disponible.

Les secrets sont chiffrés (AES-256-GCM) dans la base SQLite et ne sont jamais renvoyés à l'interface. Le sélecteur en haut à droite change de connexion.

## Surveillance et notifications Teams
Le serveur vérifie la santé de chaque connexion toutes les minutes, même sans onglet ouvert, et enregistre les **incidents** (page *Incidents*).
- **Anti-bruit** : un incident s'ouvre après 2 vérifications mauvaises consécutives et se clôt après 3 bonnes. Pas de notification répétée tant qu'il dure, sauf aggravation (dégradée → en panne).
- **Supervision aveugle** : si la source (Azure) devient illisible (secret expiré, droits retirés), c'est signalé comme un incident à part.
- **Teams** : *Administration* > *Notifications Teams* > *Ajouter un canal*. Dans Teams, crée un workflow « Publier dans un canal lorsqu'une demande de webhook est reçue » et colle l'URL. Elle est chiffrée, limitée aux domaines Microsoft en HTTPS, et jamais ré-affichée.
- La connexion de démo n'est pas surveillée (`MONITOR_INCLUDE_DEMO=true` pour tester en dev).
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
```bash
cp .env.example .env     # puis renseigner ADMIN_TOKEN et APP_SECRET_KEY
docker compose up --build   # http://localhost:8080
```
`ADMIN_TOKEN` et `APP_SECRET_KEY` sont obligatoires en production. Les connexions sont dans le volume `data`; **sauvegarde `APP_SECRET_KEY` séparément**, sans elle les secrets enregistrés sont illisibles.

## Prochaines étapes
- Relier chaque API à sa Function App (via le backend APIM) pour des changements ciblés par API
- Autres canaux de notification (e-mail, webhook générique)
- Seuils de santé réglables par connexion / API
- Import de l'historique dans la base locale (au-delà de la rétention Log Analytics)
- Auth utilisateurs Entra ID (rôles admin / lecteur) à la place du jeton unique
- Inventaire ARM (`@azure/arm-apimanagement`), métriques Functions (Application Insights)
- Bicep (`infra/`) + CI GitHub Actions
