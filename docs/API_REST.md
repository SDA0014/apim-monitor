# API REST

L'interface utilise exclusivement cette API ; elle peut aussi servir à automatiser (scripts, intégrations). Toutes les routes sont sous `/api` et échangent du JSON.

## Authentification

| Méthode | Usage |
|---|---|
| Cookie de session | Navigateur, après connexion SSO ou démo. |
| `Authorization: Bearer <ADMIN_TOKEN>` | Scripts et accès de secours : droits administrateur. |
| En-têtes Azure Easy Auth | Si `TRUST_PROXY_AUTH=true` ([Configuration](./CONFIGURATION.md)). |

Les requêtes de modification authentifiées par cookie doivent venir de l'origine de l'application (protection CSRF). Erreurs : code HTTP et corps `{ "error": "message" }` (400 validation, 401 non connecté, 403 droits insuffisants ou connexion hors périmètre, 404 introuvable, 409 conflit, 429 trop de requêtes).

**Rôles** : *L* Lecteur, *O* Opérateur, *A* Administrateur ([permissions](./AUTHENTIFICATION_ET_SECURITE.md#2-rôles-et-permissions)). Toutes les routes `/api/admin/*` exigent au moins *O*.

## Publiques

| Méthode | Route | Description |
|---|---|---|
| GET | `/api/health` | Santé du serveur (`{ "status": "ok" }`). |
| GET | `/api/public/status/:token` | Page de statut publique (30 jours) pour un lien partagé. |

## Authentification

| Méthode | Route | Description |
|---|---|---|
| GET | `/api/auth/me` | Utilisateur connecté, rôle, permissions, réglages de connexion disponibles. |
| GET | `/api/auth/microsoft/login?returnTo=/` | Démarre la connexion Microsoft. |
| GET | `/api/auth/microsoft/callback` | Retour Microsoft (à déclarer dans l'inscription d'application). |
| POST | `/api/auth/demo-login` | `{ "email": "…" }` — connexion avec un compte démo (si activée). |
| POST | `/api/auth/logout` | Révoque la session. |

## Supervision (rôle L)

`:connectionId` = identifiant de connexion ; `range` = `1h`, `6h`, `24h` ou `7d`.

| Méthode | Route | Description |
|---|---|---|
| GET | `/api/connections` | Connexions accessibles. |
| GET | `/api/global/overview?range=` | Synthèse de toutes les connexions (page Plateformes). |
| GET | `/api/c/:connectionId/overview?range=` | Santé et indicateurs de chaque API. |
| GET | `/api/c/:connectionId/apis/:apiId/timeseries?range=` | Courbes d'une API. |
| GET | `/api/c/:connectionId/apis/:apiId/timeseries/compare?range=` | Courbes comparées à la période précédente. |
| GET | `/api/c/:connectionId/apis/:apiId/operations?range=` | Indicateurs par route. |
| GET | `/api/c/:connectionId/apis/:apiId/status-codes?range=` | Répartition des codes HTTP. |
| GET | `/api/c/:connectionId/apis/:apiId/consumers?range=` | Consommateurs d'une API. |
| GET | `/api/c/:connectionId/apis/:apiId/backend?range=` | Télémétrie de la Function App liée. |
| GET | `/api/c/:connectionId/apis/:apiId/thresholds` | Seuils effectifs d'une API. |
| GET | `/api/c/:connectionId/consumers?range=` | Consommateurs de la connexion. |
| GET | `/api/c/:connectionId/requests` | Requêtes (Explorateur), avec filtres. |
| GET | `/api/c/:connectionId/trace/:correlationId` | Trace de bout en bout. |
| GET | `/api/c/:connectionId/topology?range=` | Topologie. |
| GET | `/api/c/:connectionId/status-page?days=7` | Page Statut (7, 30 ou 90 jours). |
| GET | `/api/c/:connectionId/incidents` | Incidents. |
| GET | `/api/c/:connectionId/incidents/:incidentId/notes` | Notes d'un incident. |
| GET | `/api/c/:connectionId/incidents/:incidentId/report` | Rapport post-mortem. |
| GET | `/api/c/:connectionId/changes?range=` | Changements Azure. |
| GET | `/api/c/:connectionId/changes/compare?time=&apiId=&windowMin=60` | Indicateurs avant / après un instant. |
| GET | `/api/c/:connectionId/thresholds` · `/rules` · `/maintenances` · `/probes` · `/channels` | Configuration en lecture (résumé non sensible pour les canaux). |

## Administration

### Connexions et Function Apps (rôle A)

| Méthode | Route | Description |
|---|---|---|
| GET · POST | `/api/admin/connections` | Lister · créer. |
| PUT · DELETE | `/api/admin/connections/:id` | Modifier · supprimer. |
| POST | `/api/admin/connections/:id/test` | Tester l'accès Log Analytics. |
| GET · POST | `/api/admin/connections/:id/function-apps` | Lister · déclarer une Function App. |
| PUT · DELETE | `/api/admin/function-apps/:id` | Modifier · supprimer. |
| POST | `/api/admin/function-apps/:id/test` | Tester l'accès Application Insights. |
| GET | `/api/admin/status` | Mode d'authentification et droits de l'appelant. |

### Seuils, règles, maintenances, incidents, sondes, statut (rôle O)

| Méthode | Route | Description |
|---|---|---|
| PUT · DELETE | `/api/admin/connections/:id/thresholds` | Définir · réinitialiser les seuils de la connexion. |
| PUT · DELETE | `/api/admin/connections/:id/apis/:apiId/thresholds` | Seuils propres à une API. |
| GET · POST | `/api/admin/connections/:id/rules` | Lister · créer une règle. |
| POST | `/api/admin/connections/:id/rules/evaluate` | Évaluer une règle non enregistrée. |
| PUT · DELETE | `/api/admin/rules/:id` | Modifier · supprimer. |
| POST | `/api/admin/rules/:id/test` | Évaluer maintenant (sans notifier). |
| GET · POST | `/api/admin/connections/:id/maintenances` | Lister · créer une maintenance. |
| DELETE | `/api/admin/maintenances/:id` | Supprimer. |
| POST | `/api/admin/incidents/:incidentId/acknowledge` | Prendre en charge (acquitter). |
| POST | `/api/admin/incidents/:incidentId/resolve` | Résoudre manuellement. |
| POST | `/api/admin/incidents/:incidentId/notes` | `{ "content": "…" }` — ajouter une note. |
| GET · POST | `/api/admin/connections/:id/probes` | Lister · créer une sonde synthétique. |
| PUT · DELETE | `/api/admin/probes/:probeId` | Modifier · supprimer. |
| POST | `/api/admin/probes/:probeId/run` | Exécuter maintenant. |
| GET · POST | `/api/admin/connections/:id/status-shares` | Lister · créer un lien de statut public (`{ "label": "…", "expiresInDays": 30 }` ; le jeton n'est renvoyé qu'une fois). |
| DELETE | `/api/admin/connections/:id/status-shares/:tokenId` | Révoquer un lien. |

Exemple — créer une sonde :

```bash
curl -X POST https://apim-monitor.exemple.com/api/admin/connections/<id>/probes \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"apiId":"orders-api","name":"Ping orders","url":"https://api.exemple.com/orders/health","expectedStatus":200,"maxLatencyMs":3000,"intervalSeconds":60}'
```

### Canaux de notification (rôle A)

| Méthode | Route | Description |
|---|---|---|
| GET · POST | `/api/admin/channels` | Lister · créer. |
| PUT · DELETE | `/api/admin/channels/:id` | Modifier (URL et secrets conservés s'ils sont omis) · supprimer. |
| POST | `/api/admin/channels/:id/enabled` | `{ "enabled": false }` — suspendre / réactiver. |
| POST | `/api/admin/channels/:id/test` | Envoyer un message de test. |
| GET | `/api/admin/channels/logs` | Historique des envois. |
| POST | `/api/admin/channels/teams-preview` | Aperçu de la carte Teams pour une personnalisation donnée. |
| POST | `/api/admin/channels/freshservice-preview` | Aperçu du ticket Freshservice. |

### Utilisateurs, SSO, audit, configuration (rôle A)

| Méthode | Route | Description |
|---|---|---|
| GET · POST | `/api/admin/users` | Lister · créer un compte. |
| PUT · DELETE | `/api/admin/users/:id` | Modifier · supprimer. |
| POST | `/api/admin/users/:id/revoke-sessions` | Déconnecter partout. |
| GET · PUT | `/api/admin/sso` | Lire · enregistrer la configuration SSO. |
| POST | `/api/admin/sso/test` | Vérifier le tenant. |
| GET | `/api/admin/audit` | Journal d'audit (filtres, pagination). |
| GET | `/api/admin/audit/export` | Export CSV. |
| GET | `/api/admin/config/export` | Export de la configuration (JSON, sans secrets). |
| POST | `/api/admin/config/import` | Import : `{ "config": <fichier>, "sections": ["rules", …], "connectionMap": { "<id fichier>": "<id cible>" }, "dryRun": true }`. |

Exemple — sauvegarde quotidienne de la configuration :

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" \
  https://apim-monitor.exemple.com/api/admin/config/export \
  -o "apim-monitor-config-$(date +%F).json"
```
