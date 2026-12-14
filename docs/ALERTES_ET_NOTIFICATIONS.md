# Alertes et notifications

Comment APIM Monitor décide qu'une API va mal, ouvre un incident, prévient les bonnes personnes et clôt l'incident. Les réglages correspondants sont décrits dans [Administration](./ADMINISTRATION.md).

## Sommaire

1. [Calcul de la santé](#1-calcul-de-la-santé)
2. [Seuils dynamiques](#2-seuils-dynamiques)
3. [Cycle de vie d'un incident](#3-cycle-de-vie-dun-incident)
4. [Règles d'alerte](#4-règles-dalerte)
5. [Regroupement des alertes (anti-tempête)](#5-regroupement-des-alertes-anti-tempête)
6. [Choix des canaux destinataires](#6-choix-des-canaux-destinataires)
7. [Contenu des messages par canal](#7-contenu-des-messages-par-canal)
8. [Freshservice : vie d'un ticket](#8-freshservice--vie-dun-ticket)
9. [Changements Azure](#9-changements-azure)
10. [Fiabilité de l'envoi](#10-fiabilité-de-lenvoi)

---

## 1. Calcul de la santé

La surveillance tourne **dans le serveur**, même sans aucun navigateur ouvert, toutes les **60 secondes** par défaut (`MONITOR_INTERVAL_SECONDS`). À chaque passage, pour chaque connexion active, la santé de chaque API est calculée sur les **5 dernières minutes** :

| Ordre | Condition | Résultat |
|---|---|---|
| 1 | Aucune requête, alors que l'API en reçoit habituellement à cette heure (≥ 30 requêtes la veille sur la même fenêtre) | **En panne** — *plus aucun trafic* |
| 2 | Taux d'erreur ≥ seuil « en panne » (10 %) — à partir de 10 requêtes | **En panne** — *erreurs 5xx* |
| 3 | Taux d'erreur ≥ seuil « dégradé » (2 %) | **Dégradée** — *erreurs 5xx* |
| 4 | Latence p95 ≥ seuil (800 ms) | **Dégradée** — *latence élevée* |
| 5 | Trafic < 20 % de celui de la veille à la même heure | **Dégradée** — *trafic en chute* |
| 6 | Une route isolée en erreur sur 15 minutes (≥ 5 requêtes et ≥ 3 erreurs, au-dessus du seuil dégradé) | **Dégradée** — *route en erreur* |
| 7 | Sinon | **OK** |

- Sans trafic ni habitude de trafic : état **inconnu**, aucune décision n'est prise.
- Une **sonde synthétique** en échec met l'API **en panne** (*échec sonde synthétique*) même si les journaux paraissent normaux.
- Les **codes comptés comme erreurs** (5xx par défaut), les **codes ignorés** (ex. 404) et les **adresses IP autorisées** s'appliquent à tous ces calculs.
- Chaque critère (erreurs, latence, chute de trafic, silence, route isolée) peut être désactivé, par connexion ou par API.

## 2. Seuils dynamiques

Quand l'option est activée, l'application lit en plus une **référence** : la même heure **la veille** et **il y a 7 jours** (deux fenêtres d'une heure, de −30 min à +30 min). Les seuils appliqués deviennent :

| Seuil | Calcul (facteur N, 3 par défaut) |
|---|---|
| Latence « dégradée » | `max(latence minimale, p95 de référence × N)` |
| Taux d'erreur « dégradé » | `max(seuil fixe dégradé, taux de référence × N)` |
| Taux d'erreur « en panne » | `max(seuil fixe en panne, seuil dégradé dynamique)` |

- Si la référence compte **moins de 100 requêtes** (API nouvelle, peu utilisée à cette heure), les **seuils fixes** s'appliquent.
- La requête de référence n'est exécutée que si l'option est activée sur la connexion ou sur au moins une de ses API ; si elle échoue, les seuils fixes s'appliquent.
- La chute de trafic et le silence comparaient déjà à la veille : ils ne changent pas.

## 3. Cycle de vie d'un incident

Un incident est suivi par **API** (et un incident à part pour la connexion elle-même si la source est injoignable).

```
OK ──(2 vérifications mauvaises)──▶ Incident ouvert ──(3 vérifications bonnes)──▶ Rétabli
                                        │
                                        └─ dégradée → en panne : aggravation notifiée
```

| Étape | Règle | Notification |
|---|---|---|
| **Ouverture** | N vérifications mauvaises consécutives (`MONITOR_CONFIRM_CHECKS`, 2 par défaut, réglable par connexion / API) | Oui |
| **Aggravation** | Passage de *dégradée* à *en panne* | Oui |
| **Amélioration / va-et-vient** | *en panne* → *dégradée*, ou oscillation | Non |
| **Rétablissement** | N vérifications bonnes consécutives (`MONITOR_RESOLVE_CHECKS`, 3 par défaut) | Oui (si le canal accepte les rétablissements) |
| **Maintenance** | Pendant une fenêtre de maintenance, aucun incident n'est ouvert ni aggravé ; un rétablissement reste possible | — |
| **Source injoignable** | Après N échecs de lecture consécutifs (`MONITOR_SOURCE_FAILURE_CHECKS`, 3 par défaut) | Oui (incident « source de données injoignable ») |
| **Connexion désactivée** | Ses incidents ouverts sont clos sans notification | Non |

Chaque notification d'ouverture ou d'aggravation contient les **changements de l'heure précédente** liés à l'API (déploiements, configuration…) : un rapprochement de dates, pas une preuve de cause.

## 4. Règles d'alerte

- Les règles à fenêtre **5m** et **15m** sont évaluées **à chaque passage** (chaque minute) ; les fenêtres plus longues le sont à chaque recherche de changements (`MONITOR_CHANGES_SECONDS`, 5 min par défaut).
- Une règle se **déclenche** quand sa condition est vraie pendant *N vérifications* consécutives ; elle ne renvoie pas d'alerte avant la fin du **délai de relance** ; elle est notifiée **rétablie** quand la condition redevient fausse.
- Elle respecte sa **plage horaire** et les **maintenances** de son API.
- Gravité *Info* : envoyée seulement aux canaux qui acceptent « changements et règles Info ».
- Si la règle désigne des **canaux précis**, seuls ceux-ci la reçoivent ; sinon, les canaux sont choisis comme pour un incident (connexion, API, gravité).

## 5. Regroupement des alertes (anti-tempête)

Quand un composant partagé tombe (backend commun, réseau, déploiement), plusieurs API passent en anomalie **au même passage**. Plutôt qu'un message par API :

1. pendant un passage, les ouvertures, aggravations et rétablissements d'une même connexion sont **collectés** — sans délai supplémentaire ;
2. **pour chaque canal**, si au moins *N* API (son seuil de regroupement) sont concernées, il reçoit **un seul message** qui les liste ; en dessous, les messages restent individuels ;
3. alertes et rétablissements forment deux groupes séparés.

| Canal | Comportement |
|---|---|
| Teams, Slack, Discord, e-mail | Un message : titre (« 🔴 5 API en panne · APIM Prod »), cause commune si toutes partagent la même, une ligne par API (état, cause, début), changements récents. Au-delà de 15 API : « … et N autres API ». |
| Freshservice (API Tickets) | **Un ticket** pour le groupe (voir [§ 8](#8-freshservice--vie-dun-ticket)). |
| PagerDuty | Toujours individuel (PagerDuty regroupe déjà les alertes de son côté). |
| Webhook JSON, Freshservice (Workflow Automator) | Toujours individuel (le système destinataire attend un événement par incident). |

- L'incident « source de données injoignable » n'est jamais regroupé.
- La personnalisation Teams s'applique aussi aux messages groupés (`{api}` vaut alors « 5 API », `{gravite}` « en panne », « dégradées » ou « en anomalie »).
- Seuil par défaut : **3 API** ; *Désactivé* rétablit un message par API.

## 6. Choix des canaux destinataires

Un événement d'incident est envoyé à un canal si **toutes** ces conditions sont vraies :

| Condition | Réglage du canal |
|---|---|
| Le canal est actif (non suspendu) | Suspendre / Réactiver |
| Il accepte les incidents (et les rétablissements, pour un rétablissement) | Événements envoyés |
| La gravité atteint son minimum | Gravité minimale |
| La connexion et l'API font partie de sa cible | Connexions, API ciblées |
| On est dans sa plage horaire (non vérifié pour un rétablissement) | Plage horaire |

Les changements Azure ne sont envoyés ni à PagerDuty ni à Freshservice.

## 7. Contenu des messages par canal

| Canal | Format |
|---|---|
| **Teams** | Carte Adaptive : titre coloré, faits (connexion, cause, début, durée au rétablissement, consigne, changements récents), boutons *Ouvrir dans APIM Monitor* et *Ouvrir le Runbook*. Personnalisable (titre, en-tête, pied, mentions). |
| **Slack** | Résumé + pièce jointe colorée avec les mêmes informations et un lien. |
| **Discord** | Embed coloré (rouge, orange, vert) avec les mêmes informations. |
| **E-mail** | HTML soigné + version texte ; objet `[APIM Monitor] En panne · orders-api (APIM Prod)`. |
| **PagerDuty** | Events API v2 : `trigger` puis `resolve` avec la même clé de déduplication (`apim-monitor:<connexion>:<api>`), gravité *critical* / *warning*. |
| **Freshservice** | Ticket (API v2) ou JSON plat pour Workflow Automator (`subject`, `priority_num`, `urgency_num`, `impact_num`, `dedup_key`, `runbook_url`, classification, champs personnalisés). |
| **Webhook JSON** | Voir ci-dessous. |

### Webhook JSON

`POST` (ou `PUT`) avec `Content-Type: application/json` :

```json
{
  "source": "apim-monitor",
  "kind": "incident",
  "event": "opened",
  "connectionId": "…",
  "connectionName": "APIM Prod",
  "apiId": "orders-api",
  "health": "down",
  "reason": "errors",
  "startedAt": "2026-12-14T10:00:00.000Z",
  "resolvedAt": null,
  "customMessage": null,
  "runbookUrl": null,
  "recentChanges": [],
  "url": "https://apim-monitor.exemple.com/apis/orders-api?c=…"
}
```

- `event` : `opened`, `escalated`, `resolved` ou `test` ; `kind` vaut aussi `change` ou `rule` pour les changements et les règles.
- En-tête `X-APIM-Monitor-Event` : type d'événement (ex. `incident.opened`).
- En-tête d'authentification optionnel (nom et valeur configurables, valeur chiffrée), et en-têtes personnalisés.
- **Signature HMAC-SHA256** optionnelle : en-têtes `X-APIM-Monitor-Timestamp` (secondes Unix) et `X-APIM-Monitor-Signature: sha256=<hex>`, où l'empreinte est calculée sur `"<timestamp>.<corps brut>"` avec le secret partagé. Côté récepteur : recalculer l'empreinte, la comparer en temps constant, et refuser un horodatage trop ancien.

## 8. Freshservice : vie d'un ticket

Mode **API Tickets v2** :

| Événement | Action |
|---|---|
| Ouverture | Création d'un ticket (objet, description, priorité / urgence / impact selon la gravité, groupe, tags, classification, champs personnalisés). L'identifiant du ticket est mémorisé. |
| Aggravation | Note privée « Aggravation détectée » et passage du ticket à la priorité *En panne* configurée. |
| Rétablissement | Note privée « rétabli automatiquement (durée) » ; si la résolution automatique est activée, ticket passé au statut **Résolu**. |
| Alerte groupée | **Un ticket** pour toutes les API du groupe, chacune rattachée au ticket. Chaque rétablissement ajoute une note (« Encore N API en anomalie sur ce ticket ») ; le ticket n'est résolu qu'au rétablissement de **la dernière** API. |
| Règle | Ticket à l'ouverture, note et résolution au rétablissement. |

Mode **Webhook Workflow Automator** : un JSON plat par événement, à mapper dans Freshservice.

## 9. Changements Azure

Toutes les 5 minutes (`MONITOR_CHANGES_SECONDS`), l'application cherche les nouveaux changements dans le journal d'activité et les notifie aux canaux qui acceptent les changements. **Au premier passage** sur une connexion, l'existant est enregistré **sans notification** (pas de rafale au démarrage).

## 10. Fiabilité de l'envoi

- Un envoi en échec pour une raison réseau est **retenté 2 fois** (après 1 s puis 4 s). Une erreur de configuration (URL refusée, clé absente) n'est pas retentée.
- Chaque envoi est enregistré dans l'**historique des envois** du canal (succès ou erreur), et le dernier statut s'affiche sur la carte du canal.
- Un échec de notification n'empêche jamais l'incident d'être enregistré.
- Pour Teams via Workflows, « envoyé » signifie que Power Automate a accepté la requête ; la publication elle-même se vérifie dans l'historique des exécutions du flux.
- **Une seule instance** de l'API doit tourner : deux instances enverraient chaque notification en double.
