<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 04 · Un bac à sable public

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish.

Étape : v1. Lot : hors lot.

## Pourquoi

Le visiteur du site d'Escouade doit pouvoir essayer tout de suite, sans rendez-vous ni compte
nominatif. Une instance ouverte au public, le bac à sable public, le permet, à condition qu'un inconnu
ne puisse ni s'en servir contre l'exploitant ou contre d'autres, ni lire ce qu'un autre visiteur a
fait, ni dépasser le budget.

## Objectifs et non-objectifs

Objectifs :

- Un visiteur essaie une équipe de collègues IA sur des données fictives, sans donner d'e-mail.
- Son compte et ses données disparaissent au plus tard 25 heures après la création.
- Le coût du bac à sable public est borné, par visiteur et en tout.

Non-objectifs :

- L'ordinateur du collègue IA (navigateur, shell) : coupé en mode bac à sable.
- Les applications réelles d'un visiteur (messagerie, Microsoft 365, Notion, Docs).
- Un modèle hors d'Albert et de Mistral (arbitrage de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68)).
- Garder quoi que ce soit d'un visiteur au-delà des durées annoncées (« Ce qui est affiché »).
- Un administrateur parmi les visiteurs.

## Ce qui existe déjà

- **L'ordinateur du collègue IA** : un navigateur et un shell bash (`server/src/computer/headless-tools.ts`),
  qui peut tourner en root (`docs/architecture.md`). Sa sortie réseau se règle par une liste blanche
  (`allowlist_only`) ou se ferme (`deny_all`, `agent-computer/src/egress.ts`). Le filtre passe par un
  proxy : une socket brute qui l'ignore n'est pas arrêtée (`docs/configuration.md`). Les ordinateurs
  peuvent tourner sous gVisor (`COMPUTER_RUNTIME=runsc`).
- **L'identité** : le serveur refuse de démarrer sans fournisseur d'identité, sauf en mode un seul
  administrateur (`OPENBOT_SINGLE_USER`, `server/src/auth/dev-actor.ts`), où chaque personne qui
  arrive est administrateur. Un compte a un e-mail unique et non nul (`users.email`,
  `server/src/db/schema/core.ts`). Better Auth, la bibliothèque d'authentification du serveur,
  propose un greffon `anonymous` qui crée un compte avec une adresse générée.
- **D'autres fonctions qui sortent du déploiement ou agissent sans la personne** que l'ordinateur :
  les applications (serveurs MCP), les agents externes branchés par adresse, les routines et les
  points de suivi, les notifications, la téléphonie, la dictée et la voix. La liste s'allonge à
  chaque version.
- **Le paquet de l'instance** livre des collègues et des compétences, mais refuse d'accorder un droit
  d'application (`server/src/tenant-package.ts`) : il faut aujourd'hui un administrateur pour
  brancher une application et en accorder les outils.
- **Les conversations** sont dans Postgres par défaut (`THREAD_STORE=postgres`) ; l'autre mode les
  confie à CopilotKit Intelligence, un service de l'amont que la v1 retire
  ([#9](https://github.com/wevalue-consulting/escouade/issues/9), point 3 de
  [`docs/v1.md`](../v1.md)). Le bac à sable public vient après : aucune conversation n'y est tenue
  hors de Postgres.
- **Les interrupteurs de capacités** (`server/src/admin/capabilities.ts`) coupent une fonction à deux
  points de contrôle : la porte HTTP (`server/src/admin/gate.ts`) pour ce qui vient du navigateur,
  `headlessTurnRefusal` pour les tours sans navigateur. L'édition personnelle les fixe par un profil
  (`PERSONAL_CAPABILITIES`, `server/src/edition.ts`). La porte HTTP laisse passer toute route
  qu'aucune règle ne nomme.
- **Le registre** (`audit_events`) refuse toute suppression hors de sa durée de conservation
  (`AUDIT_RETENTION_DAYS`, migration 0007) : on ne peut pas en retirer les entrées d'un seul compte.
- **La liste blanche des modèles** par la configuration (`MODEL_ALLOWLIST`,
  [#49](https://github.com/wevalue-consulting/escouade/pull/49)).
- **Rien ne compte les jetons** aujourd'hui : c'est l'objet de
  [#69](https://github.com/wevalue-consulting/escouade/issues/69).

## Ce qu'on ajoute

### 1. Une instance à part

Le bac à sable public a son adresse propre et n'est jamais l'instance WeValue : sa base, ses secrets
et ses clés de modèle sont séparés. WeValue l'opère : sa configuration et son paquet vivent donc dans
le dépôt privé `escouade-wevalue`. Le dépôt d'Escouade ne reçoit que le mode bac à sable, générique,
décrit ci-dessous. Personne ne l'administre depuis l'interface : sa configuration change par un
redéploiement.

### 2. Ce que le mode bac à sable impose

Un réglage du déploiement active le mode bac à sable. Le mode est une liste blanche, appliquée aux
trois portes par où passe une fonction :

- **les routes HTTP** : en mode bac à sable, la porte HTTP refuse toute route `/api` qui n'est pas sur
  la liste ;
- **les outils proposés au modèle** : seuls ceux de la liste ;
- **les tâches lancées au démarrage** : seules celles de la liste démarrent.

Le mode réutilise les interrupteurs de capacités et leurs deux points de contrôle, avec un profil
fixe, comme l'édition personnelle. Une fonction ajoutée par une version future reste coupée tant
qu'elle n'est pas sur la liste : un test énumère les routes et les tâches de démarrage, et échoue sur
toute entrée qu'aucune liste ne classe. Sont sur la liste :

- les conversations avec les collègues IA, les sous-agents et les consultations (spec 01), avec deux
  consultations par tour au plus et moins de pas par tour qu'ailleurs ;
- l'application Grist de la spec 05, en mode bac à sable (point 4), et aucune autre ;
- les pièces jointes, dans les plafonds du point 5 ;
- les modèles d'Albert ou de Mistral ;
- le compte jetable comme seul accès.

En plus, le serveur refuse de démarrer si la configuration contredit ce mode, pour que l'exploitant
ne croie pas actif un réglage que le mode coupe :

- un ordinateur du collègue IA (sa sortie réseau est en plus fermée, `deny_all`) ;
- une autre application, un agent externe, une routine ou un point de suivi activé ;
- une notification, la téléphonie, la dictée ou la voix ;
- un fournisseur d'identité réel, `OPENBOT_SINGLE_USER` ou `INITIAL_ADMIN_EMAILS` ;
- un modèle hors de la liste ;
- une durée de conservation du registre absente ou plus longue que celle de la question 3.

### 3. Le compte jetable

- Un lien « Essayer » sur le site (dépôt `escouade-site`) ouvre la page d'accès du bac à sable
  public.
- Le visiteur passe une preuve de travail : un calcul de quelques secondes demandé à son navigateur,
  qui freine la création de comptes en masse, sans service tiers. Elle vient d'une bibliothèque libre
  existante, par exemple ALTCHA (licence MIT), à confirmer dans l'issue.
- Le serveur crée un compte sans e-mail réel, par le greffon `anonymous` de Better Auth s'il
  convient : l'adresse est générée, unique, sur un domaine réservé qui ne reçoit rien. Ce chemin de
  connexion n'existe qu'en mode bac à sable.
- Le compte vit 24 heures. L'expiration est vérifiée à chaque requête : passé ce délai, la session est
  refusée par un message de refus.

### 4. Les données fictives, une copie par compte

- Une préfecture imaginaire, un tableau Grist de suivi de subventions et quelques documents texte
  joints à la conversation de départ.
- À la création du compte, le serveur copie pour lui le tableau Grist modèle, dans un espace Grist
  réservé au bac à sable public. Le temps d'une copie est mesuré dans le chiffrage du point 5 ; une
  réserve de copies préparées à l'avance ne viendra que si la mesure la demande.
- L'application Grist est celle de la spec 05, servie par Escouade, en mode bac à sable : elle prend
  l'identifiant du document dans la session du compte, jamais dans ce que demande le modèle, et
  n'offre pas l'outil de liste. Comme partout, elle n'a aucun outil qui supprime ou touche au schéma
  et aux formules. Sa clé de service appartient à un compte Grist dédié, membre du seul espace du bac
  à sable public.
- Grist tourne dans la composition de la spec 05 (gVisor, `REQUEST` coupée), sans sortie réseau.
- L'équipe est livrée par le paquet du bac à sable public (format étendu par la spec 01) : un chef
  d'équipe et « Suivi des subventions ». Le mode accorde l'application Grist à ces collègues : elle
  n'atteint le compte d'aucune personne réelle, et aucun administrateur n'a à intervenir. Ce chemin
  d'octroi n'existe qu'en mode bac à sable ; partout ailleurs, le paquet continue de refuser tout
  droit d'application (`server/src/tenant-package.ts`).

### 5. Les plafonds

- Par compte : des jetons par jour et un nombre de conversations, contrôlés par le compteur de #69 ;
  une taille et un nombre de pièces jointes, plus bas que les plafonds actuels. Un usage inconnu est
  refusé, comme #69 le prévoit pour le bac à sable : un appel qui ne rend pas son nombre de jetons
  arrête le tour.
- Le contrôle se fait avant chaque tour, aux deux portes d'admission (spec 01, point 5) : un tour
  lancé depuis le navigateur y passe comme les autres. Un plafond ne coupe pas un tour en cours
  (#69, décision de Yacine, mainteneur, le 4 décembre 2026) : le dépassement est borné à un tour par
  compte actif, par les limites d'un tour en mode bac à sable et par le plafond de comptes actifs.
  Un contrôle à chaque pas, dans l'enveloppe du modèle qui additionne déjà l'usage de chaque pas
  (`toolkit/src/copilotkit/last-step.ts`), le réduirait à un pas : écarté pour la v1, à reprendre
  si le dépassement se révèle coûteux.
- Pour l'instance : un budget global de jetons par jour, et un nombre de comptes actifs en même temps
  (chaque document Grist ouvert lance son propre moteur). Quand l'un est atteint, la page « Essayer »
  dit que le bac à sable public est complet pour le moment.
- Par adresse : un nombre de comptes créés par jour, compté par adresse IPv4 et par bloc IPv6 /64,
  avec une liste d'exceptions réglable pour une administration derrière une seule adresse.
- Côté fournisseur : les quotas de la clé d'Albert, ou un plafond de dépense sur la clé de Mistral
  s'il existe. Sinon cette mesure tombe, et le budget global reste le seul rempart.
- Le chiffrage se fait avant d'ouvrir, dans l'issue des plafonds : jetons d'un tour moyen et au pire,
  visiteurs par jour visés, budget en euros, mémoire d'un document Grist ouvert, temps d'une copie
  Grist.
- Un visiteur qui atteint un plafond reçoit un message de refus qui nomme le plafond et dit quand il
  se rouvre.

### 6. La purge

Toutes les heures, une tâche supprime les comptes expirés et tout ce qui leur appartient :
conversations, fils de sous-agents, de consultations et de relais, pièces jointes, documents Grist
copiés (supprimés pour de bon, corbeille et instantanés compris), et ce que les collègues IA ont
mémorisé pour ce compte. Aucune conversation n'est tenue hors de Postgres (#9). Un compte et ses
données disparaissent donc au plus tard 25 heures après la création.

Restent, chacun pour une durée écrite dans l'information RGPD :

- le registre, que la base ne laisse pas purger compte par compte : il suit la durée de conservation
  de l'instance (question 3), et il garde ce qu'il garde partout, actions et arguments d'outils
  compris ;
- les adresses IP, pour la même durée ;
- les journaux du serveur et les sauvegardes de la base, pour une durée au plus égale ;
- ce que garde le fournisseur de modèles, selon ses conditions.

### 7. Ce qui est affiché

- Un bandeau permanent : « Bac à sable public : n'y mettez aucune donnée personnelle ni
  professionnelle. »
- Des mentions légales et une information RGPD, sur le bac à sable public et sur le site : aucune
  donnée personnelle demandée, adresse IP gardée pour limiter les abus, durée de chaque copie
  (point 6).

## Autres voies écartées

1. **Garder le navigateur, limité à une liste de sites publics.** Écartée (arbitrage de Félix,
   [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : le navigateur fait partie d'un
   ordinateur qui a un shell, et la liste blanche passe par un proxy qu'une socket brute contourne.
   N'importe qui pourrait faire visiter n'importe quel site depuis le serveur du bac à sable public.
2. **Un modèle d'un autre fournisseur, signalé sur le bandeau.** Écartée (même arbitrage) : un bandeau
   n'efface pas la contradiction d'un bac à sable souverain servi par un modèle étranger.
3. **Des données fictives communes à tous les visiteurs.** Écartée : un visiteur lirait et modifierait
   ce qu'un autre a fait, et pourrait y laisser un texte piégé pour le collègue IA du suivant.
4. **Des comptes nominatifs, par e-mail ou ProConnect.** Écartée : de la friction, des données
   personnelles à gérer, et ProConnect n'est ouvert qu'aux agents publics.
5. **Un espace de démonstration dans l'instance WeValue.** Écartée : des visiteurs anonymes à côté des
   données réelles des Valuers.
6. **Une purge seulement la nuit.** Écartée : un compte vivrait jusqu'à 48 heures.
7. **Une liste des fonctions à couper.** Écartée : chaque version ajoute des fonctions qui sortent du
   déploiement, et une liste noire en oublie. Le mode est une liste blanche.
8. **Le serveur MCP communautaire de Grist, avec un filtre sur les identifiants que demande le
   modèle.** Écartée : il n'a qu'une clé pour tout l'espace, il offre des outils de liste, de schéma
   et de formule, et il suffit d'une erreur de filtre pour qu'un visiteur lise le document d'un
   autre. Le document vient de la session, pas du modèle.
9. **Une clé Grist par compte jetable.** Écartée : il faudrait créer un compte Grist par visiteur et
   le purger avec lui, pour l'isolement que donne déjà le document pris dans la session.
10. **Le mode un seul administrateur pour se passer de fournisseur d'identité.** Écartée : chaque
    visiteur y serait administrateur.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Le serveur du bac à sable public sert de relais anonyme vers Internet. | Mode en liste blanche ; pas d'ordinateur du collègue IA, sortie réseau fermée en plus ; le serveur refuse de démarrer sinon. |
| Un visiteur lit ou modifie les données d'un autre, ou y laisse un texte piégé. | Une copie des données par compte ; document pris dans la session ; aucun outil de liste ; clé d'un compte Grist limité à l'espace du bac à sable public. |
| Une version future ajoute une fonction qui sort du déploiement. | Liste blanche aux trois portes ; le test d'énumération échoue sur toute route ou tâche non classée. |
| Le chemin d'octroi du mode sert hors du bac à sable. | Il n'existe qu'en mode bac à sable ; refusé ailleurs, test à l'appui. |
| Une formule Grist, écrite par un visiteur ou un contenu piégé, exécute du code. | Outils de schéma et de formule absents ; Grist sous gVisor, sans `REQUEST` ni sortie réseau. |
| Un tour coûteux dépasse le plafond d'un compte, ou des visiteurs simultanés dépassent le budget global. | Contrôle avant chaque tour, aux deux portes ; dépassement borné à un tour par compte actif ; deux consultations par tour au plus ; budget global et quotas du fournisseur en dernier rempart. |
| Trop de documents Grist ouverts épuisent la mémoire. | Plafond de comptes actifs ; « complet pour le moment » au-delà. |
| Le nouveau chemin de connexion ouvre une porte sur une vraie instance. | Il n'existe qu'en mode bac à sable, et ce mode refuse de démarrer avec un fournisseur d'identité réel ou un administrateur. Revue de zone sensible (`server/src/auth/`). |
| Des comptes en masse épuisent le budget (déni de service). | Preuve de travail, comptes par adresse IPv4 et par bloc IPv6 /64, budget global. |
| Une administration derrière une seule adresse est bloquée. | Liste d'exceptions réglable. |
| Un visiteur saisit des données réelles. | Bandeau permanent, purge à 25 heures au plus. |
| Un visiteur fait produire au collègue IA un contenu illicite. | Ce contenu n'est vu que de lui : pas de partage. Mentions légales ; registre gardé pour traiter un abus (question 3). Aucune modération n'est garantie par le fournisseur (question 4). |
| Une donnée survit à la purge. | La purge suit une liste de ce qu'un compte possède ; chaque copie restante a une durée écrite ; un test crée un compte complet et vérifie qu'il ne reste rien hors du registre. |

## Questions ouvertes

1. Ouvre-t-on avant ou après que l'instance WeValue a servi quelques semaines ? Proposition : après,
   une fois le parcours de la spec 03 et le compteur de #69 en place.
2. Albert ou Mistral ? Proposition : Albert si ses conditions d'utilisation permettent un bac à sable
   public ouvert par un prestataire ; Mistral sinon, après avoir cité, avec leur date, le lieu
   d'hébergement et les conditions de l'offre retenue. Vérifié dans l'issue 4, avant d'ouvrir.
3. Combien de temps garder le registre et les adresses IP, pour traiter un abus ? Proposition : sept
   jours (`AUDIT_RETENTION_DAYS=7`).
4. Faut-il un filtre de contenu dans Escouade, faute de modération garantie chez le fournisseur ?
   Proposition : non en v1, puisque rien n'est partagé ; à revoir au premier abus.

## Terminé quand

- Un visiteur essaie sans compte nominatif ; passé 24 heures, sa session est refusée, et ses données
  ont disparu dans l'heure qui suit, hors du registre, test à l'appui (horloge simulée).
- En mode bac à sable, une route `/api` hors de la liste est refusée ; un test énumère les routes et
  les tâches de démarrage et échoue sur toute entrée non classée ; le serveur refuse de démarrer pour
  chaque configuration contraire du point 2, un test par cas.
- Le mode accorde l'application Grist aux collègues du paquet, et cet octroi est refusé hors du mode
  bac à sable, test à l'appui.
- Un visiteur ne lit ni ne modifie les données d'un autre, même quand le modèle demande le document
  d'un autre compte ; aucun outil de liste, de suppression, de schéma ou de formule n'est offert,
  test à l'appui.
- La preuve de travail est exigée, et le plafond par adresse compte un bloc IPv6 /64 comme une seule
  adresse, test à l'appui.
- Un appel sans nombre de jetons arrête le tour, test à l'appui.
- Un visiteur qui dépasse un plafond reçoit un message de refus qui le nomme, que son tour parte du
  navigateur ou non, test à l'appui.
- Quand le budget global ou le plafond de comptes actifs est atteint, la page « Essayer » le dit,
  démonstration enregistrée.
- Le bandeau s'affiche sur chaque écran, démonstration enregistrée.
- Le chiffrage du point 5 est écrit dans l'issue des plafonds, et le plafond chez le fournisseur est
  posé ou déclaré absent avant d'ouvrir.
- Mentions légales et information RGPD publiées, sur le bac à sable public et sur le site.
- Pages du guide `docs/guide/administrateurs.md` (le mode bac à sable, ses plafonds, sa purge) et
  `docs/guide/rssi.md` (son modèle de menace) à jour.

## Découpage en issues

1. Mode bac à sable et compte jetable : liste blanche aux trois portes, refus de démarrer, preuve de
   travail, expiration, purge, bandeau (v1, dépôt `escouade`, zone sensible : authentification).
   Prérequis : [#9](https://github.com/wevalue-consulting/escouade/issues/9).
2. Données du bac à sable public : application Grist de la spec 05 en mode bac à sable (document pris
   dans la session, sans outil de liste), copie du modèle à la création du compte, octroi par le
   mode, refusé ailleurs (v1, dépôt `escouade`). Prérequis : issue 1, spec 05 issue 2.
3. Plafonds du bac à sable public, contrôlés aux deux portes, et chiffrage (v1, dépôt `escouade`).
   Prérequis : issue 1, [#69](https://github.com/wevalue-consulting/escouade/issues/69).
4. Bac à sable public déployé : paquet, configuration, mentions légales et information RGPD,
   plafond chez le fournisseur, conditions d'Albert ou de Mistral vérifiées (v1, dépôt
   `escouade-wevalue`). Prérequis : issues 1 à 3, spec 01 issues 1 à 3.
5. Lien « Essayer » et information RGPD sur le site (v1, dépôt `escouade-site`). Prérequis : issue 4.
