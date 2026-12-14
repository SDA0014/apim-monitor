# Guide utilisateur

Ce guide décrit les écrans d'APIM Monitor, du point de vue de quelqu'un qui consulte la supervision. La configuration (connexions, seuils, canaux, utilisateurs) est décrite dans [Administration](./ADMINISTRATION.md).

## Sommaire

1. [Se connecter](#1-se-connecter)
2. [La barre du haut](#2-la-barre-du-haut)
3. [Vue d'ensemble](#3-vue-densemble)
4. [Détail d'une API](#4-détail-dune-api)
5. [Plateformes](#5-plateformes)
6. [Statut et mode écran TV](#6-statut-et-mode-écran-tv)
7. [Topologie](#7-topologie)
8. [Explorateur de requêtes et traces](#8-explorateur-de-requêtes-et-traces)
9. [Incidents](#9-incidents)
10. [Changements](#10-changements)
11. [Page de statut publique](#11-page-de-statut-publique)
12. [Lire la santé d'une API](#12-lire-la-santé-dune-api)
13. [En cas de problème](#13-en-cas-de-problème)

---

## 1. Se connecter

- **Se connecter avec Microsoft** : connexion avec votre compte de l'organisation (SSO Entra ID). À la première connexion, votre compte est créé avec le rôle **Lecteur** ; un administrateur peut ensuite vous donner plus de droits.
- **Comptes démo** : visibles uniquement si l'administrateur les a activés (environnement de test).
- **Se déconnecter** : menu utilisateur en haut à droite → *Se déconnecter*. Vous revenez immédiatement à l'écran de connexion. La session Microsoft n'est pas fermée : un nouveau clic sur *Se connecter avec Microsoft* vous reconnecte sans mot de passe.

Ce que chaque rôle peut faire : [Authentification et sécurité](./AUTHENTIFICATION_ET_SECURITE.md#2-rôles-et-permissions).

## 2. La barre du haut

| Élément | Rôle |
|---|---|
| **Sélecteur de connexion** (à côté du logo) | Choisit l'APIM / le workspace affiché. Le choix est mémorisé. Un lien de notification peut l'imposer (`?c=<id>`). |
| **1h · 6h · 24h · 7d** | Plage de temps des tableaux de bord. Elle est conservée dans l'URL : un lien partagé ouvre la même plage. |
| **Recherche** (`Ctrl+K`, `⌘+K` ou `/`) | Aller directement à une API ou à une page. |
| **Pause** | Suspend l'actualisation automatique (utile pour analyser un graphique sans qu'il bouge). |
| **Rafraîchir** | Recharge les données maintenant ; l'infobulle indique l'heure de la dernière actualisation. |
| **Thème** | Clair → sombre → système. |
| **Menu utilisateur** | Votre nom, votre rôle, la déconnexion. |
| **Onglets** | Vue d'ensemble, Plateformes, Statut, Topologie, Explorateur, Incidents (avec le nombre d'incidents en cours), Changements, Administration. |

**Bandeau d'alerte** : quand une API est en panne ou dégradée, un bandeau rouge apparaît tout en haut, avec un lien vers les erreurs. Le bouton *Activer les notifications* active les notifications du navigateur : vous êtes prévenu même si l'onglet n'est pas au premier plan (tant qu'il reste ouvert).

## 3. Vue d'ensemble

Page d'accueil pour la connexion sélectionnée.

- **Indicateurs** : disponibilité globale (comparée à l'objectif SLO), santé des API (combien sont OK, dégradées, en panne), volume de requêtes, erreurs serveur, latence p95 (avec la part du backend et celle de l'APIM).
- **Tableau des API** : santé et cause, route en anomalie le cas échéant, disponibilité, requêtes et tendance, erreurs 4xx et 5xx, latence p95. Les colonnes se trient, un champ filtre par nom, et des boutons filtrent par santé (*En panne*, *Dégradées*, *OK*, *Sans trafic*). **CSV** exporte le tableau. *Logs* ouvre l'API dans l'Explorateur, filtrée sur ses erreurs.
- **Alertes & règles actives** : API en anomalie et règles déclenchées.
- **Changements des dernières 24 h** : déploiements et modifications récents.
- **Top consommateurs** : abonnements APIM les plus actifs, avec leurs erreurs et leurs refus (429).

## 4. Détail d'une API

Cliquer sur une API ouvre sa page. En haut, un **diagnostic** résume l'état actuel et sa cause probable.

| Onglet | Contenu |
|---|---|
| **Vue globale** | Courbes de trafic, d'erreurs et de latence sur la plage choisie, avec des **repères de changements** (déploiements…). Possibilité de **comparer** avec la période précédente. |
| **Opérations** | Chaque route (`GET /commandes`…) : volume, erreurs 4xx / 5xx, taux d'erreur, p95 total et part backend / APIM. |
| **Consommateurs** | Abonnements APIM qui appellent l'API : volume, erreurs, refus de quota (429), erreurs d'authentification. |
| **Backend & Dépendances** | Télémétrie de la Function App liée (si configurée) : requêtes, échecs, exceptions les plus fréquentes, dépendances appelées, instances. |
| **Erreurs récentes** | Dernières requêtes en erreur ; un clic ouvre la trace. |
| **Alertes & Seuils** | Seuils et règles propres à cette API (modifiables par un opérateur ou un administrateur, voir [Administration](./ADMINISTRATION.md#3-seuils--slo)). |

Sur un repère de changement, **Comparer avant / après** affiche les indicateurs de l'API dans les minutes qui précèdent et qui suivent le changement : utile pour vérifier qu'un déploiement n'a rien dégradé.

## 5. Plateformes

Une ligne par connexion supervisée, sur la plage choisie : statut (*Opérationnel*, *Dégradé*, *Panne majeure*, *Maintenance*, *Injoignable*), API OK / dégradées / en panne, requêtes, erreurs, disponibilité, p95, incidents ouverts, sondes en échec. Cliquer sur une ligne sélectionne la connexion et ouvre sa vue d'ensemble.

## 6. Statut et mode écran TV

Vue « métier », lisible par tous :

- un bandeau global (*Tous les systèmes sont opérationnels*, *Performances dégradées*, *Incident majeur*, *Maintenance programmée*) et la disponibilité sur 7 jours comparée à l'objectif SLO ;
- les maintenances en cours ou planifiées ;
- pour chaque API, une frise de 7 jours (vert / orange / rouge / gris sans données) ;
- les incidents en cours.

**Mode Écran TV** passe la page en plein écran (pour un écran de salle d'exploitation). La page se rafraîchit seule toutes les 30 secondes.

## 7. Topologie

Carte de bout en bout : **APIM → API → Function Apps → dépendances externes** (bases, services appelés), colorée selon la santé. Un clic sur un nœud **isole son chemin** et affiche son détail (requêtes, erreurs, disponibilité, latence p95 ; pour une dépendance : appels, échecs, taux d'échec). Les Function Apps n'apparaissent que si elles ont été déclarées en administration.

## 8. Explorateur de requêtes et traces

Pour enquêter sans écrire de requête KQL.

- **Recherche** : par CorrelationId, opération, adresse IP ou abonnement.
- **Filtres** : API, statut (*erreurs*, *5xx*, *4xx*, *lentes*, *toutes*), méthode HTTP, code, consommateur, latence minimale, intervalle de dates précis.
- **Copier KQL** : copie la requête Log Analytics équivalente, pour la rejouer dans le portail Azure.
- **Trace** : un clic sur une requête ouvre son parcours complet — passage dans l'APIM, exécution dans la Function App, appels aux dépendances, exceptions — à partir de son identifiant de corrélation.
- Un clic sur une IP filtre sur cette IP.

## 9. Incidents

- **Incidents en cours et historique**, avec gravité (*En panne*, *Dégradée*), cause, début, durée.
- **Indicateurs de fiabilité**, dont le **MTTR moyen** (temps moyen de rétablissement).
- **Rapport post-mortem** : pour un incident, un rapport prêt à partager — changements survenus dans l'heure précédente, exceptions backend, traces d'exemple. Boutons **Copier Markdown** et téléchargement du fichier `.md` (à coller dans un ticket, un wiki ou Teams).

Comment un incident s'ouvre et se ferme : [Alertes et notifications](./ALERTES_ET_NOTIFICATIONS.md).

> Les actions « prendre en charge » (acquitter), « résoudre manuellement » et « ajouter une note » existent dans l'API ([API REST](./API_REST.md#administration)) mais n'ont pas encore de bouton dans cette page.

## 10. Changements

Liste issue du **journal d'activité Azure** : déploiements, changements de configuration, échanges de slot, redémarrages et arrêts manuels des Function Apps, modifications d'API et de configuration dans l'APIM. Chaque changement peut être **comparé avant / après**.

- Les changements d'une Function App ne sont rattachés qu'aux API qu'elle sert (si elle a été déclarée), sinon à toutes les API de la connexion.
- L'auteur (e-mail) n'est affiché que si l'administrateur l'a explicitement autorisé.
- Si le journal d'activité n'est pas envoyé vers le workspace, la page l'indique (ce n'est pas une erreur).

## 11. Page de statut publique

Une page de statut en lecture seule, accessible **sans connexion** par un lien secret (`/public/status/<jeton>`), pour partager l'état des services avec des personnes qui n'ont pas de compte (partenaires, métier). Elle affiche la disponibilité sur 30 jours, les maintenances et les incidents en cours, sans aucun lien vers le reste de l'application. Un lien invalide ou expiré affiche un message.

> La création de ces liens se fait aujourd'hui par l'API ([API REST](./API_REST.md#administration)) ; l'écran d'administration correspondant n'existe pas encore.

## 12. Lire la santé d'une API

| État | Signification |
|---|---|
| **OK** | Rien d'anormal sur les 5 dernières minutes. |
| **Dégradée** | Taux d'erreur au-dessus du seuil « dégradé », latence p95 trop élevée, trafic anormalement bas par rapport à la veille, ou une route isolée en erreur. |
| **En panne** | Taux d'erreur au-dessus du seuil « en panne », silence total alors que l'API a habituellement du trafic, ou sonde synthétique en échec. |
| **Sans trafic / inconnue** | Pas de requête et pas d'habitude de trafic à cette heure : aucune conclusion possible. |

Seules les erreurs côté serveur (5xx par défaut) comptent : une 404 ou une 401 est une erreur du client, pas une panne de l'API (réglable par l'administrateur). Le détail des seuils est dans [Alertes et notifications](./ALERTES_ET_NOTIFICATIONS.md#1-calcul-de-la-santé).

## 13. En cas de problème

- **Une page affiche « Cette page a rencontré une erreur »** : cliquez sur *Réessayer*, ou changez d'onglet. Le reste de l'application continue de fonctionner. Pour signaler le problème, cliquez sur **Copier le détail** et transmettez le texte copié.
- **Une notification « Une action a échoué »** apparaît en bas à droite : même principe, *Copier le détail*.
- **Après une mise à jour de l'application**, un onglet resté ouvert se recharge seul une fois pour récupérer la nouvelle version.
- **« Source de données injoignable »** sur une connexion : l'application n'arrive plus à lire Log Analytics (secret expiré, droits retirés). À signaler à un administrateur.
