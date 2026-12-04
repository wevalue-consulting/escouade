<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 04 · Un bac à sable public

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), puis selon la seconde
revue. Étape : v1. Lot : hors lot.

## Pourquoi

Le visiteur du site d'Escouade doit pouvoir essayer tout de suite, sans rendez-vous ni compte
nominatif. Une instance de démonstration ouverte au public le permet, à condition qu'un inconnu ne
puisse ni s'en servir contre nous ou contre d'autres, ni lire ce qu'un autre visiteur a fait, ni faire
exploser la facture.

## Objectifs et non-objectifs

Objectifs :

- Un visiteur essaie une équipe de collègues IA sur des données fictives, sans donner d'e-mail.
- Son compte et ses données disparaissent au bout de 24 heures.
- Le coût de la démonstration est borné, par visiteur et en tout.

Non-objectifs :

- L'ordinateur du collègue IA (navigateur, shell) : coupé dans le bac à sable.
- Les applications réelles d'un visiteur (messagerie, Microsoft 365, Notion, Docs).
- Un modèle hébergé hors de France : seulement Albert ou Mistral.
- Garder quoi que ce soit d'un visiteur au-delà des durées annoncées (« Ce qui est affiché »).

## Ce qui existe déjà

- **L'ordinateur du collègue IA** : un navigateur et un shell bash (`server/src/computer/headless-tools.ts`),
  qui peut tourner en root (`docs/architecture.md`). Sa sortie réseau se règle par une liste blanche
  (`allowlist_only`) ou se ferme (`deny_all`, `agent-computer/src/egress.ts`). Le filtre passe par un
  proxy : une socket brute qui l'ignore n'est pas arrêtée (`docs/configuration.md`). Les ordinateurs
  peuvent tourner sous gVisor (`COMPUTER_RUNTIME=runsc`).
- **L'identité** : le serveur refuse de démarrer sans fournisseur d'identité, sauf en mode un seul
  administrateur (`server/src/auth/dev-actor.ts`). Un compte a un e-mail unique et non nul
  (`users.email`, `server/src/db/schema/core.ts`).
- **D'autres fonctions qui sortent du déploiement ou agissent sans la personne** que l'ordinateur :
  les applications (serveurs MCP), les agents externes branchés par adresse, les routines et les
  points de suivi (check-ins), les notifications, la téléphonie, la dictée et la voix. La liste
  s'allonge à chaque version.
- **Les conversations** sont dans Postgres par défaut (`THREAD_STORE=postgres`) ; l'autre mode les
  confie à CopilotKit Intelligence, un service de l'amont que la v1 retire
  ([#9](https://github.com/wevalue-consulting/escouade/issues/9)).
- **Better Auth**, la bibliothèque d'authentification du serveur, propose un greffon `anonymous` qui
  crée un compte avec une adresse générée.
- **La liste blanche des modèles** par la configuration (`MODEL_ALLOWLIST`,
  [#49](https://github.com/wevalue-consulting/escouade/pull/49)).
- **Rien ne compte les jetons** aujourd'hui : c'est l'objet de
  [#69](https://github.com/wevalue-consulting/escouade/issues/69).

## Ce qu'on ajoute

### 1. Une instance à part

Une instance de démonstration à son adresse propre, jamais l'instance WeValue : sa base, ses secrets
et ses clés de modèle sont séparés. WeValue l'opère : sa configuration et son paquet vivent donc dans
le dépôt privé `escouade-wevalue`. Le dépôt public d'Escouade ne reçoit que le mode générique décrit
ci-dessous.

### 2. Ce que le mode bac à sable impose

Un réglage du déploiement active le mode bac à sable. Le mode est une liste blanche : seul ce qui
suit fonctionne, et toute autre fonction est coupée, y compris une fonction ajoutée par une version
future tant qu'elle n'est pas ajoutée à cette liste.

- les conversations avec les collègues IA, les sous-agents et les consultations (spec 01) ;
- l'application Grist de la démonstration, et aucune autre ;
- les pièces jointes, dans les plafonds du point 5 ;
- les modèles d'Albert ou de Mistral ;
- le compte jetable comme seul accès.

Le serveur refuse de démarrer si la configuration contredit ce mode : un ordinateur du collègue IA
(sa sortie réseau est en plus fermée, `deny_all`), une autre application, un agent externe, une
routine ou un point de suivi activé, une notification, la téléphonie, la dictée ou la voix, un
fournisseur d'identité réel, un modèle hors de la liste, un stockage des conversations autre que
`THREAD_STORE=postgres`, ou un compte administrateur ouvert aux visiteurs.

### 3. Le compte jetable

- Un lien « Essayer » sur le site (dépôt `escouade-site`) ouvre la page d'accès de la démonstration.
- Le visiteur passe une preuve de travail calculée par son navigateur, sans service tiers, avec une
  bibliothèque libre existante.
- Le serveur crée un compte sans e-mail réel, par le greffon `anonymous` de Better Auth s'il
  convient : l'adresse est générée, unique, sur un domaine réservé qui ne reçoit rien. Ce chemin de
  connexion n'existe qu'en mode bac à sable.
- Le compte vit 24 heures. L'expiration est vérifiée à chaque requête : passé ce délai, la session est
  refusée avec une phrase qui le dit.

### 4. Les données fictives, une copie par compte

- Une préfecture imaginaire, un tableau Grist de suivi de subventions et quelques documents texte
  joints à la conversation de départ.
- À la création du compte, le serveur lui attribue une copie du tableau Grist, prise dans une réserve
  de copies préparées à l'avance dans un espace Grist réservé à la démonstration, pour que la
  création du compte n'attende pas Grist. La réserve se remplit en tâche de fond.
- Le connecteur Grist du bac à sable est servi par Escouade, comme celui de Docs
  ([#64](https://github.com/wevalue-consulting/escouade/pull/64)). Il prend l'identifiant du document
  dans la session du compte, jamais dans ce que demande le modèle, et n'a aucun outil qui liste ou
  ouvre un autre document. Sa clé de service n'a accès qu'à l'espace de la démonstration. Un visiteur
  ne lit ni ne modifie donc le document d'un autre.
- L'équipe est livrée par le paquet de l'instance de démonstration (format étendu par la spec 01) :
  un chef d'équipe et « Suivi des subventions ». Aucun administrateur n'a à l'installer.

### 5. Les plafonds

- Par compte : des jetons par jour et un nombre de conversations, contrôlés avant le tour suivant par
  le compteur de #69 ; une taille et un nombre de pièces jointes, plus bas que les plafonds actuels.
  Un appel dont le fournisseur ne rend pas le nombre de jetons est compté au maximum permis pour un
  appel, jamais à zéro.
- Pour l'instance : un budget global de jetons par jour ; quand il est atteint, la page « Essayer » dit
  que la démonstration est complète pour aujourd'hui.
- Par adresse IP : un nombre de comptes créés par jour.
- Côté fournisseur : un plafond de dépense posé sur la clé de la démonstration.
- Un visiteur qui atteint un plafond reçoit une phrase claire, pas une erreur.

### 6. La purge

Toutes les heures, une tâche supprime les comptes expirés et tout ce qui leur appartient :
conversations, fils de sous-agents, de consultations et de relais, pièces jointes, documents Grist
copiés, et ce que les collègues IA ont mémorisé pour ce compte. Comme le mode impose
`THREAD_STORE=postgres`, aucune conversation n'est tenue ailleurs. Un compte et ses données
disparaissent donc au plus tard 25 heures après la création. Seules les entrées du registre restent,
sans le contenu des conversations, pour la durée de la question 3.

### 7. Ce qui est affiché

- Un bandeau permanent : « Bac à sable public : n'y mettez aucune donnée personnelle ni
  professionnelle. »
- Des mentions légales et une information RGPD, sur la démonstration et sur le site : aucune donnée
  personnelle demandée, adresse IP gardée pour limiter les abus, durées de conservation (compte et
  données : 24 heures ; registre et adresses IP : la durée de la question 3).

## Autres voies écartées

1. **Garder le navigateur, limité à une liste de sites publics.** Écartée (arbitrage de Félix, #68) :
   le navigateur fait partie d'un ordinateur qui a un shell, et la liste blanche passe par un proxy
   qu'une socket brute contourne. N'importe qui pourrait faire visiter n'importe quel site depuis notre
   serveur.
2. **Un modèle hébergé hors de France, signalé sur le bandeau.** Écartée : un bandeau ne rend pas la
   démonstration cohérente avec ce qu'elle démontre. Albert ou Mistral, ou pas de bac à sable.
3. **Des données fictives communes à tous les visiteurs.** Écartée : un visiteur lirait et modifierait
   ce qu'un autre a fait, et pourrait y laisser un texte piégé pour le collègue IA du suivant.
4. **Des comptes nominatifs, par e-mail ou ProConnect.** Écartée : de la friction, des données
   personnelles à gérer, et ProConnect n'est ouvert qu'aux agents publics.
5. **Un espace de démonstration dans l'instance WeValue.** Écartée : des visiteurs anonymes à côté des
   données réelles des Valuers.
6. **Une purge seulement la nuit.** Écartée : un compte vivrait jusqu'à 48 heures, contre les
   24 heures annoncées.
7. **Une liste des fonctions à couper.** Écartée : chaque version ajoute des fonctions qui sortent du
   déploiement, et une liste noire en oublie. Le mode est une liste blanche.
8. **Un connecteur Grist qui filtre les identifiants que demande le modèle.** Écartée : il suffit
   d'une erreur de filtre pour qu'un visiteur lise le document d'un autre. Le document vient de la
   session, pas du modèle.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Notre serveur sert de relais anonyme vers Internet. | Mode en liste blanche ; pas d'ordinateur du collègue IA, sortie réseau fermée en plus ; le serveur refuse de démarrer sinon. |
| Un visiteur lit ou modifie les données d'un autre, ou y laisse un texte piégé. | Une copie des données par compte ; document pris dans la session, pas dans la demande du modèle ; clé limitée à l'espace de la démonstration. |
| Un tour coûteux dépasse le plafond d'un compte, contrôlé seulement avant le tour suivant. | Dépassement borné à un tour ; budget global et plafond chez le fournisseur en dernier rempart. |
| Le nouveau chemin de connexion ouvre une porte sur une vraie instance. | Il n'existe qu'en mode bac à sable, et ce mode refuse de démarrer avec un fournisseur d'identité réel. Revue de zone sensible (`server/src/auth/`). |
| Des comptes en masse épuisent le budget (déni de service). | Preuve de travail, comptes par adresse IP, budget global, plafond chez le fournisseur. |
| Un visiteur saisit des données réelles. | Bandeau permanent, purge à 24 heures. |
| Un visiteur fait produire au collègue IA un contenu illicite sous notre nom. | Mentions légales ; registre gardé pour traiter un abus (question 3) ; modération du fournisseur de modèles. |
| Une purge incomplète garde des données au-delà de la durée annoncée. | La purge suit une liste de ce qu'un compte possède ; un test crée un compte complet et vérifie qu'il ne reste rien. |

## Questions ouvertes

1. Ouvre-t-on avant ou après que l'instance WeValue a servi quelques semaines ? Proposition : après,
   une fois le parcours de la spec 03 et le compteur de #69 en place.
2. Albert ou Mistral ? Proposition : Albert si ses conditions d'utilisation permettent une
   démonstration publique ouverte par un prestataire ; Mistral sinon. À vérifier avant d'ouvrir.
3. Combien de temps garder le registre et l'adresse IP d'un compte expiré, pour traiter un abus ?
   Proposition : sept jours, sans le contenu des conversations.

## Terminé quand

- Un visiteur essaie sans compte nominatif ; passé 24 heures, sa session est refusée, et ses données
  ont disparu dans l'heure qui suit, test à l'appui (horloge simulée).
- En mode bac à sable, seules les fonctions de la liste blanche marchent, et le serveur refuse de
  démarrer avec une configuration contraire, test à l'appui.
- Un visiteur ne lit ni ne modifie les données d'un autre, même quand le modèle demande le document
  d'un autre compte, test à l'appui.
- Un visiteur qui dépasse un plafond reçoit une phrase claire, test à l'appui.
- Quand le budget global est atteint, la page « Essayer » le dit.
- Mentions légales et information RGPD publiées, sur la démonstration et sur le site.

## Découpage en issues

Prérequis : [#69](https://github.com/wevalue-consulting/escouade/issues/69), compteur de jetons.

Prérequis aussi : l'issue « Format du paquet » de la spec 01, pour livrer l'équipe.

1. Mode bac à sable et compte jetable : liste blanche, refus de démarrer, preuve de travail,
   expiration, purge (v1, zone sensible).
2. Connecteur Grist du bac à sable : copie par compte, réserve de copies, document pris dans la
   session (v1, zone sensible : nouvel appel sortant).
3. Plafonds du bac à sable (v1).
4. Instance de démonstration déployée, paquet de la démonstration, bandeau, mentions, lien
   « Essayer » sur le site (v1).
