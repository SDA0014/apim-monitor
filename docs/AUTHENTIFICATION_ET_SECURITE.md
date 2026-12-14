# Authentification et sécurité

## Sommaire

1. [Modes de connexion](#1-modes-de-connexion)
2. [Rôles et permissions](#2-rôles-et-permissions)
3. [Cycle de vie des comptes](#3-cycle-de-vie-des-comptes)
4. [Sessions](#4-sessions)
5. [Protections en place](#5-protections-en-place)
6. [Données sensibles](#6-données-sensibles)
7. [Check-list de mise en production](#7-check-list-de-mise-en-production)

---

## 1. Modes de connexion

| Mode | Usage | Activation |
|---|---|---|
| **SSO Microsoft Entra ID** | Connexion normale des utilisateurs (OpenID Connect, *Authorization Code* + PKCE). | *Administration → Utilisateurs → SSO*, ou variables `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`. |
| **Azure Easy Auth** (en-têtes d'identité) | L'application est derrière l'authentification intégrée d'App Service / Container Apps, qui transmet l'identité dans `x-ms-client-principal`. | `TRUST_PROXY_AUTH=true` — **uniquement** si le proxy garantit que ces en-têtes ne peuvent pas venir du client. |
| **Comptes démo** | Tests et démonstrations (Administrateur, Opérateur, Lecteur fictifs). | Actifs par défaut en développement, **uniquement depuis la machine locale** tant que `AUTH_DEMO_LOGIN` n'est pas défini explicitement ; `AUTH_DEMO_LOGIN=false` en production. Désactivables dans l'écran SSO une fois le SSO configuré. |
| **Jeton d'administration** | Accès de secours à l'administration, et scripts (`Authorization: Bearer <ADMIN_TOKEN>`). | Variable `ADMIN_TOKEN` (16 caractères minimum). |

`AUTH_REQUIRED=true` (défaut) : toute personne non connectée est redirigée vers la page de connexion. Seules restent publiques la santé du serveur (`/api/health`) et les [pages de statut publiques](./GUIDE_UTILISATEUR.md#11-page-de-statut-publique).

**Contrôles du SSO** : le tenant doit être un GUID précis (`common`, `organizations`, `consumers` sont refusés pour ne pas ouvrir l'accès à d'autres organisations) ; l'état OAuth, le *nonce* et la signature du jeton d'identité sont vérifiés.

## 2. Rôles et permissions

| Permission | Lecteur | Opérateur | Administrateur |
|---|:---:|:---:|:---:|
| Consulter tableaux de bord, Explorateur, traces, Statut, rapports | ✓ | ✓ | ✓ |
| Modifier seuils & SLO, codes HTTP, règles, maintenances ; agir sur les incidents | | ✓ | ✓ |
| Gérer les connexions Azure et les Function Apps | | | ✓ |
| Gérer les canaux de notification | | | ✓ |
| Gérer les utilisateurs, le SSO, l'audit, l'export / import | | | ✓ |

- **Périmètre** : un utilisateur peut être limité à certaines connexions ; il ne voit ni ne modifie les autres.
- Le **jeton d'administration** donne tous les droits.
- Un membre du **groupe / rôle admin Entra** (réglage SSO ou `ENTRA_ADMIN_GROUP`) est Administrateur à chaque connexion.

## 3. Cycle de vie des comptes

| Situation | Comportement |
|---|---|
| Première connexion Microsoft | Compte créé automatiquement en **Lecteur** (même pour le tout premier compte). |
| Membre du groupe / rôle admin Entra | **Administrateur** à chaque connexion. À la première connexion suivant sa sortie du groupe, le droit accordé par Entra est retiré (retour en **Lecteur**). Un administrateur désigné à la main n'est jamais rétrogradé automatiquement. |
| Compte créé à l'avance par un administrateur | Reconnu par son e-mail à la première connexion ; garde le rôle prévu. Une fois lié à une identité Microsoft, il ne peut plus être repris par une autre identité portant la même adresse e-mail. Un compte de démonstration ne se lie jamais à une identité Microsoft. |
| Changement de rôle dans l'application | Conservé aux connexions suivantes (sauf groupe admin Entra). |
| Compte désactivé | Sessions coupées, connexion refusée (« Ce compte utilisateur est désactivé »). |
| Dernier administrateur actif | Ne peut être ni rétrogradé, ni désactivé, ni supprimé. |

**Nommer le premier administrateur** d'une nouvelle installation : se connecter avec le jeton d'administration (`ADMIN_TOKEN`) ou un compte démo administrateur, puis changer le rôle d'un compte dans *Administration → Utilisateurs* ; ou renseigner le groupe admin Entra.

**Restreindre qui peut se connecter** : par défaut, toute personne de l'organisation Microsoft peut entrer en Lecteur. Pour limiter l'accès, activer « Affectation requise » sur l'application d'entreprise dans Entra ID et y assigner les personnes ou groupes autorisés.

## 4. Sessions

- Cookie de session `HttpOnly`, `SameSite=Lax`, `Secure` en production, valable **7 jours**.
- Côté serveur, seule l'empreinte SHA-256 du jeton est stockée.
- **Se déconnecter** révoque la session côté serveur et efface immédiatement, dans le navigateur, les données de l'utilisateur précédent. La session Microsoft n'est pas fermée.
- Un administrateur peut **révoquer toutes les sessions** d'un utilisateur.

## 5. Protections en place

| Protection | Détail |
|---|---|
| **Chiffrement des secrets** | Secrets des connexions, URL des webhooks, mots de passe SMTP, clés API, secrets HMAC, en-têtes des sondes, secret client SSO : chiffrés en **AES-256-GCM** avec `APP_SECRET_KEY`. Jamais renvoyés à l'interface. |
| **CSRF** | Les requêtes de modification authentifiées par cookie sont refusées si elles viennent d'un autre site (`Sec-Fetch-Site: cross-site` ou `Origin` non autorisée). |
| **En-têtes HTTP** | `Content-Security-Policy` stricte, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Strict-Transport-Security` en production. |
| **Anti-SSRF** | Webhooks limités à des domaines autorisés (Microsoft, Slack, Discord, PagerDuty, Freshservice) ; webhooks génériques et sondes : HTTPS public uniquement, adresses privées / locales refusées (y compris IPv6 embarquant une IPv4 : NAT64, 6to4, Teredo), redirections non suivies. La résolution DNS qui ouvre la connexion est celle qui est contrôlée : pas de « DNS rebinding ». |
| **Limitation de débit** (par minute) | Connexion SSO 20, retour SSO 30, connexion démo 20, administration 120, tests (canaux, connexions, règles…) 15, requêtes lourdes de métriques 30. |
| **Proxy** | En production, seul le premier saut est cru pour `X-Forwarded-For` (empêche l'usurpation d'IP). |
| **Journaux** | Le jeton d'un lien de statut public et le code OAuth sont masqués dans les journaux d'accès. Les réponses de l'API portent `Cache-Control: no-store`. |
| **Audit** | Connexions (réussies et refusées) et toutes les actions d'administration, avec IP et résultat. |
| **Interface** | Une erreur d'affichage ne laisse plus une page blanche ; le détail technique peut être copié pour être signalé. |

## 6. Données sensibles

- **Auteur des changements Azure** (e-mail) : masqué par défaut (`EVENTS_SHOW_ACTOR=false`).
- **Traces et erreurs** : l'application n'affiche pas le contenu (corps) des requêtes ; pour les exceptions backend, seuls le type et la méthode sont affichés.
- **Liens de statut publics** : jeton aléatoire, stocké sous forme d'empreinte SHA-256, révocable, avec date d'expiration optionnelle ; la page publique ne montre ni les consommateurs, ni les messages d'erreur techniques des sondes.
- **Export de configuration** : sans aucun secret (voir [Administration](./ADMINISTRATION.md#9-export--import-de-la-configuration)) ; il contient toutefois les e-mails et rôles des utilisateurs si cette section est exportée.

## 7. Check-list de mise en production

- [ ] `NODE_ENV=production`
- [ ] `APP_SECRET_KEY` défini (32 octets en base64) **et sauvegardé ailleurs que le volume de données**
- [ ] `PUBLIC_URL` et `WEB_ORIGIN` = URL publique HTTPS de l'application
- [ ] SSO Microsoft configuré et testé ; URI de redirection déclarée dans l'inscription d'application
- [ ] Comptes démo désactivés (`AUTH_DEMO_LOGIN=false` ou case décochée)
- [ ] `ADMIN_TOKEN` défini (secours) et conservé dans un coffre, ou retiré si inutile
- [ ] Au moins un administrateur nommé ; groupe admin Entra renseigné si les rôles doivent venir d'Entra
- [ ] « Affectation requise » activée dans Entra ID si l'accès doit être restreint
- [ ] `TRUST_PROXY_AUTH` laissé à `false`, sauf derrière Easy Auth
- [ ] Une seule instance de l'API
- [ ] Sauvegarde régulière du volume de données et export de configuration conservé
