# Administration

Tout se configure depuis l'interface, onglet **Administration** : aucune connexion ni aucun canal ne se déclare dans un fichier. Les onglets visibles dépendent de votre rôle (voir [Rôles et permissions](./AUTHENTIFICATION_ET_SECURITE.md#2-rôles-et-permissions)).

| Onglet | Rôle minimum |
|---|---|
| Connexions (et Function Apps) | Administrateur |
| Règles, Maintenance, Seuils & SLO | Opérateur |
| Canaux | Administrateur |
| Utilisateurs, Audit, Export / import | Administrateur |

## Sommaire

1. [Connexions : brancher une APIM](#1-connexions--brancher-une-apim)
2. [Function Apps](#2-function-apps)
3. [Seuils & SLO](#3-seuils--slo)
4. [Règles d'alerte](#4-règles-dalerte)
5. [Maintenances](#5-maintenances)
6. [Canaux de notification](#6-canaux-de-notification)
7. [Utilisateurs et SSO](#7-utilisateurs-et-sso)
8. [Audit](#8-audit)
9. [Export / import de la configuration](#9-export--import-de-la-configuration)
10. [Fonctions disponibles uniquement par l'API](#10-fonctions-disponibles-uniquement-par-lapi)

---

## 1. Connexions : brancher une APIM

Une **connexion** = un workspace Log Analytics qui reçoit les journaux d'une APIM.

**Prérequis côté Azure**

1. Dans l'APIM, activer un *diagnostic setting* vers le workspace, table **`ApiManagementGatewayLogs`** (mode *resource-specific*).
2. Donner le rôle **Log Analytics Reader** sur le workspace à l'identité utilisée par l'application : un service principal, ou l'identité de la machine / l'identité managée ([guide](./IDENTITE_MANAGEE_AZURE.md)).
3. Pour la page *Changements* : envoyer le **journal d'activité** de l'abonnement vers un workspace (catégorie *Administrative*).

**Champs du formulaire**

| Champ | Description |
|---|---|
| Nom | Nom affiché dans le sélecteur de connexion. |
| Workspace ID Log Analytics | GUID du workspace qui reçoit `ApiManagementGatewayLogs`. |
| Workspace du journal d'activité (optionnel) | Si les déploiements / changements arrivent dans un autre workspace. |
| Authentification | **Identité de la machine** (identité managée, `az login` en local) ou **service principal** (Tenant ID, Client ID, Secret client). |
| Adresses IP autorisées (optionnel) | Limite toute la supervision au trafic de ces IP / plages CIDR (voir [Seuils](#3-seuils--slo)). |

**Enregistrer et tester** vérifie l'accès et indique l'historique réellement disponible dans le workspace. Le secret est chiffré (AES-256-GCM) et n'est jamais renvoyé à l'interface. Une connexion peut être désactivée : elle n'est alors plus surveillée.

Si l'application n'arrive plus à lire une connexion (secret expiré, droits retirés), un incident **« source de données injoignable »** est ouvert : la supervision est aveugle, et c'est signalé comme tel.

## 2. Function Apps

Dans la carte d'une connexion, déclarer les **Function Apps** qui servent les API :

| Champ | Description |
|---|---|
| Nom de la Function App | Nom affiché. |
| Identifiant de ressource Application Insights | Portail : Application Insights → Propriétés → ID de ressource. |
| API servies | Les API APIM qui appellent cette Function App. |

Effets :

- l'onglet **Backend & Dépendances** d'une API affiche la télémétrie de sa Function App ;
- la **Topologie** et les **traces** de l'Explorateur descendent jusqu'aux dépendances ;
- les **changements** d'une Function App ne sont rattachés qu'aux API qu'elle sert ;
- les règles de la famille *Backend* deviennent utilisables.

Rôle requis pour l'identité sur chaque Application Insights : **Monitoring Reader**. Le bouton **Tester** indique ce qui manque.

## 3. Seuils & SLO

Les seuils déterminent quand une API est **dégradée** ou **en panne**. Ils se règlent à deux niveaux :

- **par connexion** : onglet *Seuils & SLO* ;
- **par API** : page de l'API → onglet *Alertes & Seuils* (prioritaire sur la connexion ; *Réinitialiser* revient aux valeurs de la connexion).

| Réglage | Défaut | Description |
|---|---|---|
| 5xx dégradée | 2 % | Taux d'erreur à partir duquel l'API est dégradée. |
| 5xx en panne | 10 % | Taux d'erreur à partir duquel l'API est en panne. |
| Latence p95 | 800 ms | Latence p95 à partir de laquelle l'API est dégradée. |
| Chute de trafic | 20 % | Dégradée si le trafic tombe sous X % de celui de la veille à la même heure. |
| Objectif SLO | 99,9 % | Objectif de disponibilité affiché sur les tableaux de bord et la page de statut. |
| Codes considérés comme erreurs | `5xx` | Codes comptés comme erreurs serveur (ex. ajouter `429`). |
| Codes ignorés | aucun | Codes exclus des erreurs, du SLO et des alertes (ex. `404` attendu). |
| Adresses IP autorisées | toutes | Ne prendre en compte que le trafic de ces IP / plages CIDR. |
| Critères actifs | tous | Activer / désactiver individuellement : taux d'erreur, latence, chute de trafic, silence total, route isolée en erreur. |
| Vérifs avant incident / avant rétablissement | 2 / 3 | Anti-bruit : nombre de vérifications consécutives (une par minute). |
| Lien runbook | — | Ajouté aux alertes (bouton *Ouvrir le Runbook*). |
| Consigne | — | Texte ajouté aux alertes (« Appeler l'astreinte N2… »). |

### Seuils dynamiques

Option **Seuils dynamiques** : au lieu de seuils fixes, l'API est comparée à **sa valeur habituelle** (même heure la veille et il y a 7 jours, fenêtres d'une heure).

| Réglage | Défaut | Description |
|---|---|---|
| Dégradée au-delà de | 3 × | L'API est dégradée si la latence p95 ou le taux d'erreur dépasse N fois l'habitude. |
| Latence minimale pour alerter | 300 ms | En dessous, jamais « lente » (évite d'alerter pour 40 ms → 150 ms). |

Exemples avec 3 × : une API habituellement à 10 s n'alerte qu'au-delà de 30 s ; une API habituellement à 5 % d'erreurs n'est dégradée qu'au-delà de 15 %. Les seuils d'erreur fixes restent un **plancher**, et le seuil « en panne » s'applique toujours. Sans historique suffisant (API nouvelle, moins de 100 requêtes de référence), les seuils fixes s'appliquent automatiquement. Détail du calcul : [Alertes et notifications](./ALERTES_ET_NOTIFICATIONS.md#2-seuils-dynamiques).

## 4. Règles d'alerte

Les règles complètent la santé automatique avec des conditions précises. Onglet *Règles* (toutes les connexions) ou onglet *Alertes & Seuils* d'une API. Des **modèles** prêts à l'emploi sont proposés (disponibilité < 99,5 %, taux de 429, pic 401/403, dépendance en échec, policy APIM modifiée…).

**Familles et métriques**

| Famille | Métriques |
|---|---|
| **Passerelle APIM** | codes HTTP précis (volume ou %), erreurs / taux d'erreur / latence p95 d'une route, taux d'erreur global, disponibilité, latence p95 et p99, volume de requêtes, erreurs / throttling 429 / erreurs d'authentification 401-403 par consommateur |
| **Backend Function App** | type d'exception Application Insights, échecs et latence p95 d'une dépendance externe, démarrages / arrêts d'hôtes |
| **Activité Azure** | déploiement ou opération en échec, type de changement (déploiement, configuration, échange de slot, modification d'API, redémarrage), opération Azure personnalisée |

**Réglages d'une règle**

| Réglage | Description |
|---|---|
| Cible | Code(s) HTTP, route, consommateur, dépendance… selon la métrique. |
| API | Une API précise, ou toute la connexion. |
| Opérateur et seuil | `≥`, `>`, `≤`, `<` ; en volume, en %, en ms selon la métrique. |
| Fenêtre | `5m`, `15m` (évaluées chaque minute), `1h`, `6h`, `24h`, `7d` (évaluées périodiquement). |
| Gravité | *Info*, *Dégradée*, *En panne*. |
| Notification | Vers les canaux qui correspondent, ou vers des **canaux précis** choisis dans la règle. |
| Vérifications avant alerte, délai de relance | Anti-bruit : la condition doit tenir N vérifications ; pas de nouvelle alerte avant le délai de relance. |
| Plage horaire | Évaluer seulement à certains jours / heures. |
| Runbook, consigne | Ajoutés au message d'alerte. |

**Tester** évalue la règle tout de suite, sans notifier.

## 5. Maintenances

Une fenêtre de maintenance (connexion entière ou une API, motif, début, fin) **suspend l'ouverture d'incidents** et les notifications associées pendant sa durée. Elle apparaît sur la page *Statut* (en cours ou planifiée). Un incident déjà ouvert peut toujours se rétablir pendant la maintenance.

## 6. Canaux de notification

Onglet *Canaux* → **Ajouter un canal**.

| Type | Ce qu'il reçoit |
|---|---|
| **Microsoft Teams** | Carte Adaptive via un *Workflow* Teams (« Publier dans un canal lorsqu'une demande de webhook est reçue »). |
| **Slack** | Message enrichi via Incoming Webhook. |
| **Discord** | Embed coloré par gravité. |
| **E-mail (SMTP)** | E-mail HTML + texte (STARTTLS, TLS ou sans chiffrement). |
| **PagerDuty** | Événement Events API v2, résolu automatiquement au rétablissement. |
| **Freshservice** | Ticket via l'API Tickets v2 (avec résolution automatique), ou JSON pour un Workflow Automator. |
| **Webhook JSON** | `POST` JSON structuré, avec en-tête d'authentification et signature HMAC-SHA256 optionnels. |

### Réglages communs

| Réglage | Description |
|---|---|
| Gravité minimale | Tout incident, ou *En panne uniquement*. |
| Regroupement des alertes | Un seul message quand plusieurs API tombent en même temps (à partir de 2, 3, 5 ou 10 API). Voir [Regroupement](./ALERTES_ET_NOTIFICATIONS.md#5-regroupement-des-alertes-anti-tempête). Teams, Slack, Discord, e-mail, Freshservice (API Tickets). |
| Événements envoyés | Incidents et règles, rétablissements, changements Azure et règles *Info*. |
| Plage horaire | Jours et heures d'envoi (fuseau `Europe/Paris` ou autre fuseau IANA). |
| Connexions, API ciblées | Limiter le canal à certaines connexions / API (aucune = toutes). |

**Enregistrer et envoyer un test** enregistre puis envoie un message de test. L'**historique des envois récents** (en bas de l'onglet) montre chaque tentative, son statut et l'erreur éventuelle.

**Suspendre / Réactiver** : arrête les envois automatiques d'un canal sans perdre sa configuration (badge « ⏸ Suspendu »). *Envoyer un test* reste possible sur un canal suspendu. Chaque suspension est tracée dans l'audit.

### Teams : personnalisation du message

| Réglage | Description |
|---|---|
| Titre | Gabarit avec variables : `{titre}` (titre par défaut), `{connexion}`, `{api}`, `{gravite}`, `{cause}`, `{evenement}`, `{debut}`, `{regle}`, `{mesure}`, `{ressource}`. Un clic sur une variable l'insère. |
| Texte d'en-tête / de pied | Sous le titre / en bas en petit. Variables acceptées. |
| Mentions @ | Une par ligne : `alice@contoso.com` ou `Bob Martin <bob@contoso.com>` (20 max). Les personnes doivent être membres du canal. Par défaut, uniquement sur les alertes ; une case l'active aussi sur rétablissements et changements. |
| Aperçu | La carte exacte qui sera envoyée, pour un exemple de panne, dégradation, rétablissement, règle, changement ou test. |

La mention « … used a Workflow template » est ajoutée par Teams ; l'application ne peut pas la retirer.

### Freshservice : personnalisation du ticket

| Réglage | Description |
|---|---|
| Objet, introduction | Gabarits à variables (mêmes variables que Teams). L'introduction est placée en tête de la description. |
| Priorité selon la gravité | Priorité, urgence et impact pour *En panne*, *Dégradée* et règle *Info* (aussi appliqués lors d'une aggravation). Les tickets de test restent en priorité basse. |
| Classification | Type (Incident / Service Request), catégorie, sous-catégorie, élément, ID département, ID agent assigné, ID espace de travail (comptes multi-espaces uniquement). Les catégories doivent correspondre exactement aux valeurs de Freshservice. |
| Champs personnalisés | Une ligne par champ `nom = valeur` (nom interne du champ). `30` → nombre, `true` / `false` → case à cocher, `"30"` → texte forcé. Variables acceptées. |
| Aperçu | Objet, priorités, classification, description rendue et JSON exact envoyé. |

*Envoyer un test* crée un **vrai ticket** (priorité basse) : à fermer manuellement sur une instance de production.

### Points de vigilance

- **Teams (Workflows)** : l'application considère l'envoi réussi quand Power Automate répond `202`. Si le message n'arrive pas, consulter l'*historique des exécutions* du flux dans Power Automate.
- Les URL de webhook sont limitées à des domaines autorisés (Microsoft, Slack, Discord…) et les adresses internes sont refusées (protection anti-SSRF).
- Définir `PUBLIC_URL` pour que les liens des messages pointent vers l'application ([Configuration](./CONFIGURATION.md)).

## 7. Utilisateurs et SSO

### Comptes

- **Connexion Microsoft** : le compte est créé automatiquement à la première connexion, avec le rôle **Lecteur**. Aucun compte ne devient administrateur automatiquement (sauf membre du *groupe admin Entra*, voir ci-dessous).
- **Créer un compte à l'avance** : e-mail professionnel, nom, rôle, périmètre. La personne est reconnue par son e-mail à sa première connexion et garde le rôle prévu.
- **Rôle** : Lecteur, Opérateur, Administrateur ([permissions](./AUTHENTIFICATION_ET_SECURITE.md#2-rôles-et-permissions)).
- **Périmètre** : limiter un utilisateur à certaines connexions (aucune = toutes).
- **Désactiver** un compte coupe ses sessions et bloque ses connexions. **Révoquer les sessions** déconnecte la personne partout.
- Le **dernier administrateur actif** ne peut être ni rétrogradé, ni désactivé, ni supprimé.

### Configuration SSO Microsoft Entra ID

| Champ | Description |
|---|---|
| Activer | Active le bouton *Se connecter avec Microsoft*. |
| Tenant ID | GUID de votre organisation (`common`, `organizations` et `consumers` sont refusés). |
| Application (Client) ID, Client Secret | Inscription d'application Entra ID (secret chiffré). |
| URI de redirection (optionnel) | Par défaut `<PUBLIC_URL>/api/auth/microsoft/callback` ; à déclarer dans l'inscription d'application (bouton *Copier*). |
| Groupe / rôle admin Entra (optionnel) | ID d'un groupe ou nom d'un rôle d'application : ses membres sont **Administrateurs à chaque connexion** (une rétrogradation faite dans l'application serait annulée). Laisser vide pour gérer les rôles uniquement dans l'application. |
| Authentification obligatoire | Redirige vers la page de connexion toute personne non connectée. |
| Comptes démo | Connexion en un clic avec des comptes fictifs (à désactiver en production). |

**Tester** vérifie que le tenant existe. Pour **réserver l'accès** à certaines personnes, activer « Affectation requise » sur l'application d'entreprise dans Entra ID et y assigner les utilisateurs ou groupes autorisés.

## 8. Audit

Journal de toutes les connexions (réussies ou non) et actions d'administration : qui, quand, depuis quelle IP, sur quoi, avec quel résultat. Filtres par catégorie (connexions, utilisateurs, SSO, seuils, règles, maintenances, sources Azure, Function Apps, canaux, incidents, sondes, pages de statut, export / import), par statut et par recherche libre. Bouton **CSV** pour l'export.

## 9. Export / import de la configuration

Onglet *Export / import* (administrateur).

**Exporter** télécharge un fichier JSON contenant : canaux, seuils (connexion et API), règles, Function Apps, sondes, maintenances en cours ou à venir, utilisateurs et rôles.

**Jamais exportés** : URL des webhooks, mots de passe SMTP, clés API (Freshservice, PagerDuty), en-têtes d'authentification et secrets HMAC des webhooks, valeurs des en-têtes des sondes, secrets des connexions, sessions, comptes démo.

**Importer**

1. Choisir le fichier.
2. Cocher les **sections** à importer (par défaut toutes sauf *Utilisateurs & rôles*, qui écrase les rôles des comptes existants).
3. **Associer les connexions** du fichier aux connexions de cette instance (associées par défaut par identifiant, puis par nom) ; *Ne pas importer* ignore une connexion.
4. **Aperçu (sans rien modifier)** : exécute l'import puis l'annule, et affiche ce qui serait créé, mis à jour ou ignoré, avec les avertissements.
5. **Importer**.

Règles d'import :

- les éléments existants sont **mis à jour** (canaux, règles, Function Apps, sondes par leur nom ; utilisateurs par leur e-mail) : un même fichier peut être importé plusieurs fois sans créer de doublons ;
- les **canaux créés arrivent suspendus** : saisir leur URL ou leur secret, puis les réactiver ; un canal existant garde son URL, ses secrets et son état ;
- les règles sont rattachées aux canaux **par leur nom** ;
- les sondes importées sans leurs en-têtes sont signalées (« en-têtes à ressaisir ») ;
- les maintenances terminées sont ignorées ;
- chaque élément est validé avec les mêmes règles que les formulaires ; un élément invalide est ignoré et signalé, sans bloquer le reste ;
- les connexions elles-mêmes ne sont pas créées par l'import : créez-les d'abord dans l'environnement cible.

Chaque export et chaque import est tracé dans l'audit.

## 10. Fonctions disponibles uniquement par l'API

Ces fonctions existent côté serveur mais n'ont pas encore d'écran dans l'administration ; elles s'utilisent via l'[API REST](./API_REST.md#administration) :

- **Sondes synthétiques** : appel HTTP périodique d'une URL (méthode, en-têtes, code attendu, latence maximale, intervalle). Une sonde en échec met l'API **en panne** même si les journaux ne montrent rien. Les sondes existantes apparaissent dans la vue *Plateformes* et dans l'export de configuration.
- **Liens de statut public** : création et révocation des liens `/public/status/<jeton>` (avec libellé et durée de validité). Le jeton n'est affiché qu'une fois, à la création.
- **Incidents** : prise en charge (acquittement), résolution manuelle et notes.
