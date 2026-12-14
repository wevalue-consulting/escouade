<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 03 · La première connexion

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish, puis selon le retour de Félix sur la PR
[#72](https://github.com/wevalue-consulting/escouade/pull/72) : défaut de « Vigilance renforcée »
(§1), format et destination des propositions (§3), choix de la carte et bulle déjà vue (§4), outil
de vérification d'accessibilité.

Spec 16 (7 décembre 2026, décision de Yacine confirmée par Félix le même jour) : l'accueil ne met plus de chef
d'équipe en tête. Il suit l'ordre du paquet. Voir la [spec 16](16-sans-chef-d-equipe-marque.md).
Depuis la décision D12 (14 décembre 2026, #1346), le paquet par défaut place l'Assistant général en
premier et ne livre plus « Chef d'équipe ».

Étape : v1. Lot : hors lot.

## Pourquoi

Un agent qui arrive sur Escouade doit comprendre en une minute ce que fait un collègue IA, ce qui lui
sera toujours demandé avant d'agir, et réussir une première tâche.

## Objectifs et non-objectifs

Objectifs :

- Arriver dans la conversation de départ en trois clics au plus.
- Y trouver des propositions de première tâche qui parlent des collègues IA installés.
- Comprendre la carte de validation sur la première vraie carte qui s'affiche.
- Revoir ces explications plus tard, sans les subir à chaque connexion.

Non-objectifs :

- Un tutoriel obligatoire : chaque étape se passe.
- Une visite qui surligne l'interface élément par élément.
- Une première tâche qui écrit dans des données partagées.

## Ce qui existe déjà

- **Le parcours d'accueil** (`app/src/routes/_authed/onboarding.tsx`) : une étape Bienvenue, avec une
  animation, la phrase de ce que les collègues IA demandent toujours (« avant de supprimer,
  d'envoyer, de partager, de publier ou de payer », `app/src/components/approvals/ask-first-copy.ts`)
  et l'interrupteur « Vigilance renforcée » ; puis une étape Nom, sautée quand le nom est déjà connu.
  Après ces deux étapes, la personne arrive dans l'application.
- **« Vigilance renforcée »** est `approval_preferences.enabled` (`server/src/db/schema/approvals.ts:27`),
  une ligne par personne. Activée, toute action qui n'est pas une lecture demande une validation.
  Sans ligne, le serveur lit une valeur par défaut, `false` dans les deux éditions
  (`server/src/approvals/store.ts:30-43`), à deux endroits : l'interrupteur et la file des
  demandes (`store.ts:92-104`), et la décision de validation (`store.ts:408-420`). L'interrupteur de
  Bienvenue n'écrit que quand on le bascule (`app/src/components/onboarding/ask-first-switch.tsx:58`).
  Une ligne naît aussi quand la personne change un autre réglage des validations : elle reprend
  alors la valeur lue à ce moment (`store.ts:443-451`).
- **La conversation de départ** : la première conversation d'une personne avec un seul des deux
  collègues intégrés de départ (`shared/starter-tour.ts:2-4`) est retenue dans `users.preferences`,
  sous `starterTourChannelId` (`server/src/user-preferences.ts:34-50`,
  `server/src/channels/routes.ts:1480-1486`). Elle montre des propositions cliquables, chacune un
  titre et un message envoyé comme un message de la personne
  (`app/src/components/starter-tour/suggestions.ts`). Leur contenu vient du projet d'origine : un
  graphique de Hacker News, une visite de Google Maps.
- **La carte de validation** (`app/src/components/approvals/inline-approval.tsx:112-122`) montre au
  plus quatre choix :
  - une carte ordinaire : « Autoriser une fois », « Pour cette conversation », « Toujours ici » et
    « Refuser » ;
  - une carte fermée : « Autoriser une fois » et « Refuser » (`shared/standing-rule.ts:21-31`). Elle
    s'ouvre pour un outil que le catalogue fait toujours demander
    (`server/src/approvals/always-ask.ts:35-50`), pour un genre d'action que l'administration a fermé
    (`server/src/approvals/policy.ts:915-930`), ou pour l'action d'une tâche. Une règle d'équipe qui
    demande ouvre en revanche une carte ordinaire (`policy.ts:1123-1131`), alors qu'elle bat toute
    autorisation de la personne (`policy.ts:142-145`) : « Pour cette conversation » et « Toujours
    ici » n'y prennent jamais effet, et la carte revient ;
  - une carte « à faire soi-même » (comportement `hand_off`) : « Je l'ai fait moi-même » et « Ne pas
    le faire ».

  Chaque choix a déjà sa phrase (`CHOICE_WORDS`, `inline-approval.tsx:26-78`) : « Toujours ici »,
  par exemple, dit « Le collègue IA le fait maintenant, puis ici sans demander à l'avenir ».
- **Un réglage « déjà vu » par personne existe** : `selfHostBannerDismissed`, un booléen de
  `users.preferences` (`shared/user-preferences.ts:34-35`), que la route des préférences accepte
  (`server/src/user-preferences-routes.ts:15`). *Retiré depuis avec la bannière (#106) : la clé
  reste dans les lignes déjà écrites, mais n'est plus lue.*
- **L'entrée « Escouade pour les organisations »** dans la barre de navigation (dialogue
  `team-features`, « OpenBot for Business » dans le projet d'origine), et le lien vers l'édition
  commerciale de l'amont sur la page d'accueil (`business-link.tsx`). Elles présentent une offre
  qu'Escouade n'a pas.
- **Des tests de l'app lancent déjà Chromium** par `playwright-core`
  (`app/tests/onboarding-orb-room.test.tsx:81-83`, `package.json:48`). Aucun outil de vérification
  d'accessibilité n'est installé.

## Ce qu'on ajoute

### 1. Bienvenue

- Une phrase sur ce qu'est un collègue IA, en plus de ce qui existe.
- **Le défaut de « Vigilance renforcée » devient un réglage du déploiement**, la variable
  `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT`, lue dans `server/src/config.ts`. Le refus d'une valeur mal
  écrite est une règle nouvelle : aucune variable booléenne ne refuse aujourd'hui de démarrer
  (`OPENBOT_GENERATIVE_UI`, par exemple, ne s'ouvre que sur `true` et reste fermée sur toute autre
  valeur, `config.ts:1715-1723`) :
  - `true` ou `1` : activée par défaut ; `false` ou `0` : désactivée par défaut ;
  - absente : `false`, la valeur d'aujourd'hui ;
  - toute autre valeur : le serveur refuse de démarrer, avec, pour la valeur `oui` : « La valeur
    “oui” de OPENBOT_ASK_BEFORE_CHANGES_DEFAULT n'est pas reconnue : les valeurs admises sont true, 1,
    false et 0. »
- **Portée** : la variable remplace la valeur par défaut des deux éditions, aux deux endroits où le
  serveur la lit. Elle vaut pour toute personne sans ligne dans `approval_preferences`, au moment de
  la lecture. Elle n'écrit ni ne réécrit jamais une ligne. Une personne qui a basculé l'interrupteur,
  ou changé un autre réglage des validations, a sa ligne : changer la variable ne la touche plus.
  « Passer » n'écrit rien.
- **Valeurs livrées** :
  - le profil `.env.souverain.example` d'une administration : `true` ;
  - la première instance : `true` d'abord, puis `false` une fois
    [#88](https://github.com/wevalue-consulting/escouade/issues/88) livrée. Aucune entrée Grist
    n'existe sur `main` : c'est #88 qui la crée et y marque les écritures `alwaysAsk` (spec 05 §1 ;
    `server/src/plugins/catalogue.ts:211` est le champ du type). Avant #88, une écriture Grist
    passerait sans carte ; après, elle demandera toujours une validation, même vigilance
    désactivée. `false` ne s'y pose qu'après #88.
- La personne peut toujours changer l'interrupteur, sur Bienvenue ou dans les Paramètres.

### 2. Vos collègues IA

- Afficher jusqu'à quatre collègues visibles avec leur avatar et leur rôle. Conserver le premier
  collègue du paquet comme choix par défaut ou, sans paquet, le premier collègue intégré.
  La personne peut choisir un autre collègue et afficher la liste complète.
- Garder le choix de la personne, la cible du service et l'Assistant général s'il est disponible.
  Dans l'édition équipe, réserver ensuite une place à un collègue déjà installé depuis le
  catalogue, en privilégiant une première tâche disponible. Éviter les homonymes dans la
  sélection courte. Ils restent accessibles avec des libellés distincts dans la liste complète.
- « Écrire à… » ouvre le sujet en cours du collègue choisi ou un nouveau sujet, sans envoi.
  Avec le choix par défaut, trois clics au plus suffisent depuis Bienvenue, deux si le nom est connu.

### 3. Première tâche guidée

- **Format.** Dans le paquet de l'instance, un collègue porte une liste `starter_suggestions`, trois
  au plus. Ses clés sont en anglais, comme celles du paquet (`system_prompt`, `role_description`).
  Chacune a trois champs :
  - `title` : le texte du bouton, 60 caractères au plus ;
  - `message` : ce qui part au collègue, comme un message de la personne ;
  - `tools` : les outils que la tâche demande, chacun `serveur/outil` ; une liste vide pour une
    tâche sans application.

  Une fiche du catalogue porte le même champ (spec 02). Les propositions du projet d'origine
  disparaissent.
- **Ne faire que lire.** Chaque outil d'une proposition doit passer `reviewedRead`
  (`server/src/plugins/catalogue.ts:1149-1157`) : il figure dans la liste de lecture relue
  (`readTools`) de son application, pas dans sa liste d'écriture, et l'application ne le dit pas
  destructeur. Un outil intégré, sans entrée au catalogue des applications, ne passe pas : une
  proposition ne peut pas l'exiger.
- **Au chargement du paquet**, une proposition dont un outil n'est pas dans une liste de lecture
  relue est écartée, le serveur démarre, et le journal du serveur le dit : « Proposition “Lister les
  subventions” écartée : elle demande grist/add_records, qui n'est pas une lecture relue. » Un test
  charge le paquet livré et échoue si une proposition est écartée.
- **Pour chaque personne**, le serveur vérifie que chaque lecture est accordée au collègue qui
  l'exécute. L'application doit être ouverte pour le service et connectée par la personne si
  elle demande son propre compte. Les propositions d'une équipe installée suivent la
  [règle du lecteur unique](02-catalogue.md#les-collègues-installés-à-laccueil).
- **Les trois montrées.** Prendre la première proposition retenue de chaque collègue, puis les
  deuxièmes et les troisièmes, jusqu'à trois en tout. À chaque rang, commencer par le destinataire
  par défaut, puis les installations les plus récentes dans l'ordre des membres de leur fiche,
  puis les autres collègues du paquet dans leur ordre. En cas de doublon avec une installation
  (même nom de collègue et même titre), garder la première occurrence. Chaque collègue conserve
  ses propres propositions dans son sujet. Sans proposition retenue, afficher trois tâches
  générales sans application.
- **Destination.** Chaque proposition montre l'avatar et le nom du collègue qui la porte.
  La choisir envoie son message à ce collègue dans une conversation avec lui seul, même si
  la proposition demande la lecture d'un autre membre de son équipe.
- **La conversation de départ.** La première conversation avec un seul collègue qui porte une
  proposition retenue devient la conversation de départ, retenue par `starterTourChannelId` comme
  aujourd'hui. Le test de `shared/starter-tour.ts` s'étend à ces collègues ; les deux collègues
  intégrés gardent leur place quand il n'y a pas de paquet. Une fois la conversation retenue, elle ne
  montre plus que les propositions de son collègue.
- **Sans proposition retenue**, la conversation de départ est la première qu'ouvre le bouton de « Vos
  collègues IA » ; elle montre les trois tâches générales. Aujourd'hui, les propositions ne
  s'affichent que pour un collègue de départ (`isStarterTourAgent`,
  `app/src/components/starter-tour/starter-suggestions.tsx:24`) : sans cette règle, les tâches
  générales ne s'afficheraient nulle part.

### 4. La carte expliquée

- **Une règle d'équipe qui demande ouvre une carte fermée**, « Autoriser une fois » et « Refuser »,
  comme un outil toujours soumis : montrer un choix qui ne prend jamais effet n'est pas acceptable.
  Cela vaut pour une règle posée à l'écran Validations comme pour une règle de fiche (spec 02).
  Décision de la session de pilotage de Félix, le 4 décembre 2026. Le serveur refuse alors « Pour
  cette conversation » et « Toujours ici » sur cette carte, comme sur les autres cartes fermées.
- À la première carte de validation de la personne, quelle que soit la demande qui l'ouvre, une
  bulle explique chacun des choix affichés sur cette carte, et seulement ceux-là : quatre sur une
  carte ordinaire, deux sur une carte fermée ou « à faire soi-même ». Elle reprend les phrases de
  `CHOICE_WORDS` et rappelle que « Refuser » est sans conséquence.
- La bulle ne bloque pas la carte : la personne peut répondre sans la fermer. Elle est reliée à la
  carte pour un lecteur d'écran, se ferme par Échap ou par son bouton, et rend alors le focus à la
  carte.
- **Bulle déjà vue** : un booléen `approvalCardExplained` dans `users.preferences`, faux par défaut,
  comme l'était `selfHostBannerDismissed` (retiré par #106). Il passe à vrai quand la personne ferme la bulle ou répond à la
  carte. Une bulle affichée puis perdue par un rechargement, sans réponse, se remontre.

### 5. Découvrir

- Une entrée du menu du compte qui rejoue Bienvenue, Vos collègues IA et la bulle de la carte, à la
  demande, sans changer `approvalCardExplained` ni la conversation de départ. Escouade n'a pas de
  menu d'aide. Précisé par le pilotage le 5 décembre 2026 (PR 163) ; Félix et Yacine peuvent y
  revenir.

### 6. Retrait

- Retrait de l'entrée « Escouade pour les organisations » et du lien vers l'édition commerciale, si
  la PR de ménage ([#57](https://github.com/wevalue-consulting/escouade/pull/57), ouverte le
  4 décembre 2026) ne l'a pas déjà fait.

Contraintes :

- Tout en français, selon le glossaire de `docs/souverainete/glossaire-interface.md`.
- Rien de bloquant : chaque étape a un bouton « Passer ».
- Accessible (RGAA, le référentiel d'accessibilité des services publics) : chaque étape se fait au
  clavier, la bulle est lue par un lecteur d'écran, et l'animation s'arrête sous
  `prefers-reduced-motion`, comme les têtes des collègues IA aujourd'hui.
- **Outil de vérification d'accessibilité** : `axe-core` par `@axe-core/playwright` (licence
  MPL-2.0), ajouté en dépendance de développement de `app/`, avec le Chromium que les tests lancent
  déjà. Le script vient de `node_modules`, jamais d'un CDN. Il vérifie les règles WCAG 2.1 A et AA
  (étiquettes `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`). Il ne remplace pas un audit RGAA, qui
  relève du lot Homologation.

## Autres voies écartées

1. **Une visite guidée qui surligne l'interface élément par élément.** Écartée : longue, fragile à
   chaque changement d'écran, difficile à rendre accessible, et contraire aux trois clics.
2. **Une vidéo de présentation.** Écartée : elle n'apprend pas la carte de validation, qui est le point
   à comprendre, et demande des sous-titres et une transcription à tenir à jour.
3. **Garder les propositions de départ du projet d'origine.** Écartée : elles parlent de Hacker News et
   de Google Maps, et demandent un navigateur qu'une administration peut ne pas ouvrir.
4. **Expliquer la carte de validation dès l'accueil, sur une carte factice.** Écartée : une carte vue
   hors contexte ne s'apprend pas ; la vraie carte, à la première écriture, est le bon moment.
5. **Écrire le défaut de « Vigilance renforcée » dans une ligne à la première connexion.** Écartée :
   une ligne écrite pour chaque personne figerait la valeur du jour, et changer la variable ne
   toucherait plus personne.
6. **Envoyer toutes les propositions au chef d'équipe, qui délègue.** Écartée : la première tâche
   dépendrait d'une délégation réussie, et la proposition d'un spécialiste serait vérifiée sur des
   outils que le chef d'équipe n'a pas.

## Risques et mesures

| Risque | Mesure |
|---|---|
| La première carte touche une vraie donnée de l'administration. | Une proposition n'exige que des lectures relues ; la bulle s'affiche avant le choix, et « Refuser » ne coûte rien. |
| Le modèle tente quand même une écriture pendant une première tâche. | Les règles habituelles s'appliquent : une écriture Grist ou Docs demande toujours une validation (`alwaysAsk`), et une écriture qui supprime, envoie, partage, publie ou paie aussi. |
| La bulle habitue à cliquer « Toujours ici ». | La bulle dit ce que fait chaque choix, sans en recommander un, et rappelle que « Refuser » est sans conséquence. |
| Une proposition vise un collègue dont l'application n'est pas connectée. | Le serveur ne retient que les propositions dont chaque outil est accordé au collègue et utilisable par la personne. |
| Changer la variable de vigilance surprend des personnes qui avaient choisi. | La variable ne touche que les personnes sans ligne ; une personne qui a choisi garde son choix, test à l'appui. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`. |

## Questions ouvertes

1. Quelles tâches générales quand aucun collègue n'a de proposition retenue (point 3) ? Proposition :
   trois tâches sur un texte collé par la personne (résumer, reformuler, extraire les dates), sans
   application.

## Terminé quand

- Une personne nouvelle arrive dans la conversation de départ en trois clics au plus, deux quand son
  nom est connu, test à l'appui.
- Bienvenue dit ce qu'est un collègue IA, test à l'appui.
- Avec `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true`, une personne sans ligne voit l'interrupteur activé et
  une écriture ordinaire lui demande une validation ; variable absente, ni l'un ni l'autre ; valeur
  invalide, le serveur refuse de démarrer avec le message du point 1 ; une personne qui a déjà sa
  ligne garde sa valeur quand la variable change, test à l'appui pour chaque cas.
- `.env.souverain.example` porte `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true`.
- L'étape « Vos collègues IA » respecte la cible du service et le choix de la personne, y compris
  après réduction de la liste et en présence d'un collègue installé homonyme, test à l'appui.
- Un paquet dont une proposition exige un outil hors des lectures relues charge sans elle, et le
  journal le dit ; le paquet livré charge sans proposition écartée, test à l'appui.
- La conversation de départ montre au plus trois propositions, dans l'ordre du point 3, chacune avec
  l'avatar et le nom de son collègue, et seulement celles dont les outils sont accordés et
  utilisables par la personne ; sans proposition retenue, les trois tâches générales, dans la
  première conversation ouverte par le bouton de « Vos collègues IA » ; aucune proposition du projet
  d'origine, test à l'appui.
- Choisir la proposition d'un spécialiste envoie son message à ce spécialiste, dans une conversation
  avec lui seul, retenue comme conversation de départ, test à l'appui.
- La première carte de validation de la personne affiche la bulle, qui explique les choix de cette
  carte et seulement eux : quatre sur une carte ordinaire, « Autoriser une fois » et « Refuser » sur
  une carte fermée, « Je l'ai fait moi-même » et « Ne pas le faire » sur une carte « à faire
  soi-même », test à l'appui pour les trois.
- Une règle d'équipe qui demande ouvre une carte fermée, et le serveur refuse « Pour cette
  conversation » et « Toujours ici » sur cette carte, test à l'appui.
- Une fois la bulle fermée ou la carte répondue, `approvalCardExplained` vaut vrai et la bulle ne
  revient plus, test à l'appui.
- Chaque étape a un bouton « Passer », et « Passer » sur Bienvenue n'écrit aucune ligne dans
  `approval_preferences`, test à l'appui.
- L'entrée « Découvrir » rejoue Bienvenue, Vos collègues IA et la bulle de la carte, sans changer
  `approvalCardExplained`, démonstration enregistrée.
- Chaque étape et la bulle se font au clavier ; la bulle se ferme par Échap et rend le focus à la
  carte ; l'animation s'arrête sous `prefers-reduced-motion` ; `@axe-core/playwright` ne trouve
  aucune violation d'impact « serious » ou « critical » sur Bienvenue, Nom, Vos collègues IA, la
  conversation de départ et la bulle, test à l'appui.
- L'entrée « Escouade pour les organisations » et le lien vers l'édition commerciale ont disparu,
  test à l'appui.
- Page du guide `docs/guide/agents.md` à jour, et la variable décrite dans
  `docs/guide/administrateurs.md`.

## Découpage en issues

Toutes dans le dépôt `escouade`.

1. En deux issues, pour que le parcours reste hors zone sensible :
   - 1a. Validations : défaut de « Vigilance renforcée » par le déploiement, carte fermée pour une
     règle d'équipe qui demande (v1, [#132](https://github.com/wevalue-consulting/escouade/issues/132) ; zone sensible : `server/src/approvals/`). Prérequis :
     aucun.
   - 1b. Parcours de première connexion : Bienvenue, Vos collègues IA, propositions de départ portées
     par le paquet, carte expliquée, retrait de l'entrée commerciale (v1, [#84](https://github.com/wevalue-consulting/escouade/issues/84)). Prérequis :
     spec 01, issues 1 et 2 (chef d'équipe à présenter), et 1a.
2. Entrée « Découvrir » (v1). Prérequis : 1b. [#85](https://github.com/wevalue-consulting/escouade/issues/85).
