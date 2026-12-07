<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 11 · Un seul chemin de traduction

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), relue le même jour par la
session de pilotage de Félix (PR #173). Les questions 1 et 7 sont tranchées le 5 décembre 2026
par Félix et Yacine ; les questions 2 à 6, par le pilotage le même jour.

Spec 16 (7 décembre 2026, décision de Yacine confirmée par Félix le même jour) : les événements du marqueur de
chef d'équipe ne sont plus écrits au registre ; leurs libellés restent pour les lignes déjà écrites.
Voir la [spec 16](16-sans-chef-d-equipe-marque.md).

Étape : v1 pour les erreurs que voient les personnes et pour le registre d'audit (issues 1 à 4 ;
l'issue 2 réduite à la dictée et aux pièces jointes, question 1), pilote administration pour le
reste (issues 5 et 6). Les issues 1 et 3 avant l'ouverture de l'instance aux Valuers, les issues 2
et 4 pendant leurs premières semaines (question 7). Lot : hors lot.

## Pourquoi

L'interface est en français, mais une partie de ce qu'elle montre vient d'ailleurs : du serveur, de
tables partagées, de textes écrits pour le modèle. Ces textes arrivent par six chemins différents,
la plupart en anglais. Un Valuer qui renomme une conversation, dicte un message, joint une image ou
ouvre le registre lit de l'anglais, souvent avec « Bot » ou « admin », deux mots que le glossaire
écarte. Le registre d'audit est l'un des cinq écrans des maquettes ; sa colonne Action est
entièrement en anglais.

Ce n'est pas un oubli écran par écran. Le serveur ne connaît pas la langue de la personne, et chaque
fonction a trouvé sa propre façon de s'en accommoder. Le skill qui guide l'écriture des textes,
`openbot-copy`, est resté celui de l'amont : en anglais, il demande « Bot » et « admin ». Chaque
nouvelle PR qui le suit ajoute des textes à traduire.

## Objectifs et non-objectifs

Objectifs :

- Un chemin, et un seul, pour chaque sorte de texte lu par une personne. Le skill le dit, un test
  le vérifie.
- En v1, ce qu'un Valuer voit en utilisant la première instance est en français : les erreurs des
  pièces jointes et de la dictée, les deux chemins qui contournent `client` ; les textes en dur de
  la conversation et de l'ordinateur du collègue IA ; le registre d'audit. Les autres erreurs du
  serveur (conversation, routage, création d'un collègue IA) passent au pilote (question 1).
- L'interface reste bilingue : en anglais, rien ne s'affiche en français.
- Le skill de rédaction parle français et suit le glossaire, avant toute autre issue.

Non-objectifs :

- Traduire les textes lus par le modèle : résultats d'outils, consignes, descriptions d'outils
  (glossaire, « Ce qui ne se traduit pas »). Exception : la description d'un collègue IA créé sans
  consignes (§5).
- Les textes des fonctions que la spec 09 retire (habillages, Slack et Teams par OpenTag, SMS…) :
  ils partent avec elles.
- Le nom du produit et « OpenBot » dans les textes : spec 10.
- Le nom des actions d'une application, celui que l'application leur donne (section Langue,
  `docs/guide/agents.md:386`).
- Une troisième langue. Le chemin la permettrait ; personne ne la demande.

## Ce qui existe déjà

Relu sur `main` au commit `2eee433`, puis par le pilotage sur `87f20c3`, après la fusion de la PR
#167 (#121), qui a traduit un repli (§7 ci-dessous).

### Six chemins

1. **`t(fr, en)`** (`app/src/lib/i18n/index.ts:55`). La langue est choisie dans le navigateur et
   gardée dans `localStorage` ; « rien n'est demandé au serveur » (`index.ts:11-12`). Le serveur ne
   la connaît donc pas.
2. **`serverWords`** : la table `SERVER_WORDS_FR`, 33 phrases anglaises exactes et leur traduction
   (`app/src/lib/i18n/server-words.ts:22`, `:121-124`). Seul `client` l'applique, et il préfère la
   phrase du serveur au repli de l'appel (`app/src/lib/client.ts:94-105`). Les quelque 210 replis
   écrits avec `t()` ne servent donc que si le serveur n'envoie rien.
3. **La langue en paramètre dans `shared/`** : `outcomeForPerson(text, language)`
   (`shared/approval-outcomes.ts:225`) redit en français l'issue d'une étape (#37) ;
   `shared/tool-name.ts` et `tool-name-fr.ts` les étapes d'un collègue IA (#24). L'application passe
   par `app/src/lib/i18n/server-words.ts` et `tool-words.ts`, jamais directement par `shared/`, ce que
   vérifie `app/tests/interface-en-francais-imports.test.ts`.
4. **Des champs doublés par le serveur** : `detailFr` (`server/src/activity/activity.ts:73`),
   `scheduleFr` (`server/src/routines/store.ts:145`).
5. **Un texte pour la personne à côté de celui du modèle** : la ligne `[pour-la-personne]` d'un refus
   de consultation (`shared/consultation.ts:22`, #82), écrite en français seulement
   (`server/src/agents/equipe.ts:273-303`).
6. **Des phrases du serveur en français seulement**, que l'interface anglaise montre telles quelles :
   refus d'un PDF joint (`server/src/documents/pdf-text.ts:467`), apprentissage
   (`server/src/apprentissage/routes.ts:112`, `:136`, `:182`, `:279`), liste des modèles fixée
   (`server/src/admin/routes.ts:275`).

Les tests : `app/tests/interface-en-francais.test.tsx` vérifie, interface en français, les phrases
connues (issues d'étape, refus de politique, fréquences, erreurs de la table) ;
`tests/no-intelligence-in-user-copy.test.ts` lit par l'arbre syntaxique tous les textes de
l'application et du serveur pour un mot interdit. Aucun test ne relève un texte affiché hors de
`t()`, ni une erreur du serveur sans traduction.

Le skill : le glossaire dit remplacer celui de `openbot-copy` pour les mots
(`docs/souverainete/glossaire-interface.md:3-6`). Le skill n'a pas changé depuis l'import de l'amont
(commit `2db1b39`). Il est en anglais, demande « Bot », « admin » et « OpenBot »
(`.claude/skills/openbot-copy/SKILL.md:24`, `:31`, `:32`), corrige « administrator » en « admin »
(`:98`), parle de l'application de bureau retirée (`:50`), et vaut pour « the server's error and
refusal messages that reach the browser » (`:3`). `openbot-data-access` donne en exemple un repli
anglais hors de `t()` (`.claude/skills/openbot-data-access/SKILL.md:108`).

### Ce que la personne lit encore en anglais

1. **Erreurs du serveur.** Environ 280 phrases distinctes écrites en toutes lettres dans
   `server/src` (`error: "…"`), dont 14 dans la table ; plus d'une centaine de réponses relaient en
   outre le message d'une erreur levée (`{ error: error.message }`). Une vingtaine disent « Bot »,
   une dizaine « admin ». Par exemple « Only the person who started this conversation can rename
   it. » (`server/src/channels/routes.ts:1735`), « More than one Bot has that name. »
   (`server/src/routing/routes.ts:81`). Le guide parle de « messages d'erreur rares du serveur »
   (section Langue, `docs/guide/agents.md:388`).
2. **Dictée et pièces jointes.** Elles appellent `fetch` sans `client` et montrent la phrase du
   serveur mot pour mot (`app/src/lib/dictation/recording.ts:158-178`,
   `app/src/components/channels/composer/attachments.ts:66`, `:96`, `:128`). La dictée, qui passe
   par Albert, refuse en anglais et dit « admin » (« Dictation isn't set up yet. Ask an admin to turn
   it on. », `server/src/dictation/routes.ts:28`, `:77` ; aussi `:92`, `:100`). Une image est
   refusée en anglais (`server/src/channels/attachments.ts:850`, `:863`, `:872-874`), un PDF en
   français (`:859`, `:901`, `:910`) : un même geste, deux langues. L'onde de la dictée garde deux
   textes anglais (`app/src/components/ui/live-waveform.tsx:150`, `:159`).
3. **Conversation et ordinateur du collègue IA**, textes hors de `t()` :
   - « This Bot was deleted. You can still read this conversation, but the Bot can't reply. »
     (`app/src/components/channels/channel-chat.tsx:1785`) ; « Couldn't load voice chats. Reload the
     page. » (`:1756`), si la voix est active ;
   - « You have control. The Bot waits until you hand it back. Open the screen to click and type. »
     (`app/src/components/computer/computer-view.tsx:1041`) ;
   - « All occurrences » (`app/src/components/channels/coding-tool-cards.tsx:319`), « Default »
     (`app/src/components/channels/composer/model-picker.tsx:74`) ;
   - la carte d'aide ajoute à un titre français une raison anglaise
     (`app/src/components/computer/help-request-card.tsx:100`, `:196`), l'une des sept de
     `app/src/lib/computers/handoff.ts` (`:116`, `:127`, `:151`, `:181`, `:194`, `:210`, `:250`),
     qui sont aussi le résultat d'outil que lit le modèle ;
   - dans Mémoire, un état autre que « À jour » s'affiche brut, `running` ou `error`
     (`app/src/components/memory/sources.tsx:166-168`).
4. **Collègue IA créé sans consignes.** `defaultInstructions` enregistre « You are ${name}. Help the
   people you work with… » ou « Connected from … » comme description
   (`app/src/components/agents/new-bot-sheet.tsx:189-195`, `:330`). La fiche l'affiche sous « Ce
   qu'il fait » (`app/src/components/bot-profile/setup.tsx:82-87`) ; pour un collègue IA intégré,
   c'est aussi sa consigne système (`server/src/agents/routes.ts:848`).
5. **Registre d'audit.** La colonne « Action » (« What » en anglais,
   `app/src/components/audit/audit-table.tsx:435`), les filtres par type et le rapport d'activité
   qu'un collègue IA affiche dans une conversation lisent `shared/audit-words.ts`
   (`audit-cells.tsx:227-232`, `audit-filters.tsx:173`, `gallery/activity.tsx:308`). Ce fichier a
   environ 175 libellés distincts, tous anglais (« Open a page », « Save a file », `:20`, `:30` ;
   « Make a Bot a team lead », `:151`), et aucune de ses fonctions ne prend de langue. Une ligne lit
   « Save a file » à côté de « VALIDÉ PAR L'AGENT » (`audit-cells.tsx:695`). Les maquettes écrivent
   cette colonne en français, à l'infinitif (« Ouvrir un terminal », écran 5 de
   `docs/maquettes/maquettes.html`). Le guide dit « certaines actions » (section Langue,
   `docs/guide/agents.md:387`).
6. **Règles d'action.** Le titre de la ligne du mode essai est « Trial mode »
   (`app/src/routes/_authed/admin/boundaries.tsx:165`) ; son interrupteur dit « Mode essai »
   (`:180`).
7. **Administration.**
   - « Ce qui se passerait » : le serveur donne en anglais le titre de chaque contrôle
     (« Boundaries », « Approvals », « App grants », `server/src/what-if-check.ts:138-146`) et les
     résumés (`server/src/what-if.ts:584`, `:619` ; `what-if-check.ts:663`). L'interface les met
     dans une phrase française : « ${decider.title} décide. ${decider.summary} »
     (`app/src/components/what-if/what-if-result.tsx:262-266`). Replis anglais :
     `app/src/lib/what-if/check.ts:42`, `:55`, `:66` ; « (optional) »
     (`app/src/components/what-if/action-chips.tsx:441`). Le repli de
     `app/src/lib/what-if/queries.ts` passe déjà par `t()` depuis la PR #167 (`:21-24`).
   - Composants d'interface : trois replis anglais (`app/src/lib/components/queries.ts:42`, `:68`,
     `:109`).
   - Une question au registre : la phrase qui la relit est écrite par le modèle, sur une consigne
     anglaise qui demande des heures sur 12 heures (`server/src/audit-ask.ts:943`), puis montrée à
     l'administrateur (`app/src/components/audit/ask-the-trail.tsx:149`).
8. **Lignes d'une tâche** écrites par le serveur : « Waiting for your approval: … », « This needs
   you: … » (`server/src/tasks/state.ts:235`), montrées sous la tâche
   (`app/src/components/tasks/task-row.tsx:60`).
9. **Hors de l'interface.** Les messages de Slack et Teams (`server/src/delivery/opentag-agent.ts:313`,
   `:414`, `:562`) et des alertes (`server/src/proactive/ping.ts:68`) sont en anglais et disent
   « Bot » ; une seule réponse est en français (`opentag-agent.ts:607`). Le serveur n'a pas de
   langue de déploiement. #104 (point 2) reprend le fond de la phrase de la ligne 607, pas sa langue.
10. **Galerie de composants** (Paramètres, ouverte à tous ; Administration > Composants
    d'interface) : une centaine de textes d'exemple anglais, montants en dollars
    (`app/src/components/gallery/cards.tsx:277-281`, « Invoice 2043 », « $4,280.00 » ;
    `charts.tsx:755` ; `form.tsx:456` ; `decisions.tsx:323`), passés tels quels
    (`app/src/components/component-preview.tsx:64`).
11. **Vocabulaire et typographie**, côté français de `t()` :
    - « plugin » dans 17 textes, « connecteur » dans 10, pour l'objet que le vocabulaire des specs
      appelle « application » et place dans « Administration > Applications »
      (`docs/produit/README.md:127`). L'écran s'appelle « Plugins »
      (`app/src/components/admin/admin-sidebar.tsx:85`) ; `plugin-page.tsx` dit les deux (`:610`,
      `:1266`). Le glossaire tolère les deux en administration sans choisir
      (`glossaire-interface.md:24`) ;
    - 1 084 textes avec l'apostrophe droite, 159 avec ’, parfois sur un même écran
      (`boundaries.tsx:71`, `:111`). Les maquettes n'ont que la droite ;
    - « e-mail » dans 8 textes (`app/src/components/responsibilities/triggers.tsx:104`,
      `app/src/components/bot-profile/sharing.tsx:360`), « courriel » dans 3
      (`app/src/routes/_authed/admin/approvals_.guidance.tsx:153`). Les guides n'écrivent que
      « courriel ». Le glossaire ne tranche pas ;
    - « Assistant général », premier collègue IA du paquet par défaut
      (`examples/service-public/agents.yaml:16`,
      `app/src/components/settings/message-list-preference.tsx:121`), alors que le glossaire écarte
      « assistant » (`glossaire-interface.md:21`). C'est un nom propre, employé partout dans les
      specs et le guide ; l'exception n'est écrite nulle part.
12. **Guides.** La section Langue (`docs/guide/agents.md:379-389`) ne cite que des restes « rares »
    (`:388`). Le guide des administrateurs dit « règles d'approbation » (section « Où le nom du
    produit apparaît encore », `administrateurs.md:202`), « Et si… ? » pour l'écran « Ce qui se
    passerait » (`:203`) et « les Bots externes » (`:348`). « Réglages » (`:207`, `:601`, `:603`)
    relève de l'issue des guides ouverte avec #170 (#191).

## Ce qu'on ajoute

### 1. Un chemin par sorte de texte

| Texte | Qui le lit | Langue | Chemin |
|---|---|---|---|
| Écrans, boutons, avis écrits dans l'application | la personne | celle de l'interface | `t(fr, en)` |
| Réponse d'erreur d'une route (`{ error }`) | la personne, par le navigateur | celle de l'interface | un `code` et ses `params` ; les mots sont au catalogue (§2) |
| Identifiant montré par ses mots : type d'évènement du registre, état d'une source de Mémoire, contrôle de « Ce qui se passerait », raison de fin d'une aide sur l'ordinateur | la personne | celle de l'interface | une table de mots en deux langues, lue par `app/src/lib/i18n/` |
| Résultat d'outil, refus derrière `Refused.`, consignes, descriptions d'outils | le modèle | inchangée | hors de cette spec, sauf quand une carte le montre (ligne suivante) |
| Le même texte montré sur une carte | la personne | celle de l'interface | une variante pour la personne : `outcomeForPerson`, ligne `[pour-la-personne]`, ou un identifiant ; jamais le texte du modèle tel quel |
| Texte écrit par le modèle pour la personne (relecture d'une question au registre) | la personne | celle de l'interface, transmise dans la requête | la consigne la nomme |
| Message envoyé hors de l'interface | la personne, sans navigateur | celle du déploiement (question 6) | le catalogue, lu par le serveur |
| Texte enregistré par défaut (description d'un collègue IA créé sans consignes) | la personne et le modèle | celle de l'interface à la création | `t(fr, en)` |

La frontière passe donc entre ce que lit le modèle et ce que lit la personne, pas entre le serveur
et l'application. Une personne ne lit jamais un code seul : sans texte au catalogue, elle lit le
repli de l'appel (vocabulaire des specs, « Message de refus »). `SERVER_WORDS_FR` et la traduction
par motif de `outcomeForPerson` restent pour les résultats d'outils, qui sont des textes du modèle ;
les réponses des routes les quittent. `detailFr` et `scheduleFr` restent ; on n'en ajoute pas.

### 2. Les codes d'erreur (question 1)

Une réponse d'erreur garde `error` et gagne deux champs :

```json
{ "error": "More than one Bot has that name.", "code": "routing.bot_name_ambiguous", "params": {} }
```

- **`error`** reste la phrase anglaise d'aujourd'hui, mot pour mot. Elle sert de repli à un client
  sans catalogue (l'extension la lit, `extension/src/shared/openbot-client.ts:87` ; un script, une
  page d'avant), aux journaux, et aux quelque 320 assertions de `server/tests` qui la comparent.
- **`code`** : un identifiant stable, en anglais, `domaine.raison`, comme les types d'évènement du
  registre. Un code ne change pas de sens ; un sens nouveau prend un code nouveau.
- **`params`** : les valeurs de la phrase (nom de fichier, limite en octets). L'application les met
  en forme dans sa langue (`intlLocale()`) : `limitBytes` s'écrit « 10 Mo » (`{limite}` ci-dessous).
- **Le catalogue** (proposition : `shared/person-messages.ts`) donne pour chaque code le texte
  français et le texte anglais, en fonction des `params`. Le serveur y prend la phrase anglaise de
  `error`, écrite une seule fois. L'application lit le catalogue par `app/src/lib/i18n/`, comme
  `tool-words.ts`, jamais directement.
- **Une erreur levée plus bas** et relayée (`{ error: error.message }`) porte son code dans l'erreur
  levée.
- **Une erreur de saisie que l'interface empêche** (champ manquant, type faux : « Agent IDs must be
  unique. ») prend un code générique, `request.invalid`. Seul ce qu'une personne peut provoquer a un
  code propre.
- **La lecture.** `client`, `recording.ts` et `composer/attachments.ts` lisent le code par une même
  fonction de `app/src/lib/i18n/`. Code connu : le texte du catalogue. Sinon, comme aujourd'hui.

Périmètre v1 (question 1, option B) : la dictée (`server/src/dictation/`) et les refus d'une pièce
jointe (`server/src/channels/attachments.ts`). Ce sont les deux chemins qu'un Valuer déclenche et
qui contournent `client` (`recording.ts:158-178`, `composer/attachments.ts:66`) : `SERVER_WORDS_FR`
ne peut pas les traduire, et un refus de pièce jointe porte un nom et une taille. Le format, le
catalogue et le test existent dès la v1 ; ils s'étendent ensuite. Passent au pilote, avec le reste
de `server/src` : les conversations (`server/src/channels/`, hors pièces jointes), le routage
(`server/src/routing/`) et les routes des collègues (`server/src/agents/routes.ts`). Les erreurs
fréquentes de l'authentification et des validations sont déjà dans `SERVER_WORDS_FR`.

Codes proposés, par exemple (en v1, ceux de la dictée et des pièces jointes ; les autres au
pilote) :

| Code | `params` | Texte français |
|---|---|---|
| `conversation.rename_not_owner` | | Seule la personne qui a ouvert cette conversation peut la renommer. |
| `conversation.built_in` | | Cette conversation est intégrée : elle ne peut pas être supprimée. |
| `routing.bot_name_ambiguous` | | Plusieurs collègues IA portent ce nom. |
| `attachment.svg_refused` | `name` | « {name} » ne peut pas être joint : les fichiers SVG ne sont pas acceptés. |
| `attachment.image_too_large` | `name`, `limitBytes` | « {name} » dépasse la limite de {limite} pour une image. |
| `attachment.pdf_too_large` | `name`, `limitBytes` | Le texte actuel de `pdfRefusalMessage` (`pdf-text.ts:471`). |
| `dictation.not_configured` | | La dictée n'est pas encore activée. Demandez à un administrateur de l'activer. |
| `dictation.no_speech` | | Aucune parole n'a été détectée. Enregistrez à nouveau. |
| `dictation.timeout` | | La transcription a pris trop de temps ou a été annulée. Réessayez. |
| `request.invalid` | | La demande n'a pas pu être traitée. Rechargez la page, puis réessayez. |

### 3. Le test de langue

- **Serveur.** Un test lit par l'arbre syntaxique, comme `tests/no-intelligence-in-user-copy.test.ts`,
  chaque objet `{ error }` rendu par `context.json` dans les fichiers couverts, et y exige un `code`
  présent au catalogue. Fichiers couverts : ceux du §2 en v1, tout `server/src` au pilote. La liste
  grandit, elle ne rétrécit pas.
- **Catalogue.** Chaque code a ses deux textes. Interface en français, aucun texte ne contient un mot
  que le glossaire écarte (« Bot », « admin », « approbation », « Réglages », « OpenBot »), ni les
  fragments anglais de `ENGLISH` (`app/tests/interface-en-francais.test.tsx:60`).
- **Interface.** Un test lit `app/src` et échoue sur un texte affiché hors de `t()` : texte JSX,
  attributs lus (`aria-label`, `title`, `placeholder`, `alt`), clé `fallback` d'un appel à `client`.
  Les exceptions sont écrites dans le test avec leur raison (identifiant, marque, exemple de saisie
  comme `https://acme.okta.com`) et doivent encore correspondre, comme `NOT_SHOWN` dans
  `tests/no-intelligence-in-user-copy.test.ts`. Un texte dans la branche anglaise d'un
  `locale() === "en"` est admis (`app/src/routes/_authed/_app/index.tsx:250`). Les habillages que la
  spec 09 retire sont hors du périmètre, avec cette raison. Hors habillages, un premier relevé trouve
  environ 45 textes : une dizaine de vrais textes anglais, le reste des identifiants, des exemples de
  saisie et deux phrases déjà bilingues.
- **Côté français de `t()`** (pilote) : l'apostrophe, le mot du courrier électronique et le mot
  « application » fixés par le glossaire (questions 3 et 4).

### 4. Le skill de rédaction et le glossaire

- **Le skill** `openbot-copy` est réécrit en français pour Escouade. Son déclencheur garde le même
  champ : tout texte lu par une personne, erreurs du serveur comprises. Il contient :
  - les mots, par renvoi au glossaire, qui reste la seule table ; un extrait des plus courants
    (collègue IA, agent, administrateur, application, validation, Paramètres, registre) ;
  - le registre et la typographie du glossaire : vouvoiement, guillemets, espaces ;
  - les règles de style de l'amont qui valent encore (dire ce qui s'est passé puis quoi faire,
    phrases complètes, mots simples, pas de jargon hors administration), avec des exemples avant et
    après en français ;
  - la frontière du §1 et la règle du §2 : une erreur d'une route porte un code, ses deux textes vont
    au catalogue ;
  - plus rien sur l'application de bureau, ni « Bot », « admin » ou « OpenBot » comme mots à
    employer.
  Son nom suit la décision de la spec 10 sur les noms hérités.
- **`openbot-data-access`** : ses exemples de repli passent par `t()` (`SKILL.md:108`, `:129`).
- **Le glossaire** inscrit les questions 3 à 5 tranchées, et une ligne « Mécanisme » pour le
  catalogue des codes.
- **Le guide.** La section Langue (`docs/guide/agents.md:379-389`) dit ce qui reste en anglais,
  sans « rares » ni « certaines ». Chaque issue suivante raccourcit la liste. Dans le guide des
  administrateurs, « règles de validation » remplace « règles d'approbation » (`:202`), « Ce qui se
  passerait » remplace « Et si… ? » (`:203`), « agents externes » remplace « Bots externes »
  (`:348`).

### 5. Ce que voit un Valuer (v1)

**Dictée et pièces jointes.** Les deux chemins lisent le code comme `client`. Les refus d'image, de
type et de taille, et ceux d'un PDF (les raisons de `PdfRefusal`), deviennent des codes : en anglais,
un PDF refusé l'est en anglais. Ce que le modèle lit d'un PDF non lu (`pdfFileRefusal`) ne change pas.
L'onde : « Onde indisponible ; l'enregistrement continue » et « Enregistrement · onde indisponible ».

**Conversation et ordinateur**, avec `t()` :

- « Ce collègue IA a été supprimé. Vous pouvez encore lire cette conversation, mais il ne peut plus
  répondre. »
- « Impossible de charger les conversations vocales. Rechargez la page. », si la spec 09 garde la
  voix.
- « Vous avez la main. Le collègue IA attend que vous la lui rendiez. Ouvrez l'écran pour cliquer et
  taper. »
- « Toutes les occurrences », « Par défaut ».
- Carte d'aide : l'issue d'une attente porte un identifiant de raison à côté de `reason`, que le
  modèle continue de lire en anglais. La carte montre le texte de l'identifiant, par exemple
  « Impossible de suivre cette demande. Rouvrez cette conversation et utilisez le bouton Reprendre la
  tâche pour la vérifier à nouveau. »
- Mémoire : une table d'états, comme `activityStatus` : `running` « Lecture en cours », `error`
  « Échec de la dernière lecture ».
- Règles d'action : le titre « Mode essai ».
- Les replis anglais que le test d'interface relève passent par `t()` dans la même issue : « Ce qui
  se passerait » (`what-if/check.ts:42`, `:55`, `:66`) et Composants d'interface
  (`app/src/lib/components/queries.ts:42`, `:68`, `:109`). Celui de `what-if/queries.ts` est déjà
  traduit (PR #167).

**Collègue IA créé sans consignes.** La description par défaut passe par `t()`, au vouvoiement comme
le paquet `service-public` : « Vous êtes ${nom}. Aidez les personnes avec qui vous travaillez, quel
que soit le sujet, avec des réponses claires et brèves. » ; pour un agent externe, « Connecté depuis
${framework}. » La consigne d'un collègue IA intégré créé en français devient française : c'est voulu,
et testé.

**Registre d'audit.**

- Les fonctions de `shared/audit-words.ts` prennent une langue, `en` par défaut, comme
  `tool-name.ts`. Les tables françaises (proposition : `shared/audit-words-fr.ts`) sont indexées
  comme les anglaises, par le nom enregistré.
- Le français est à l'infinitif, comme la colonne des maquettes : « Ouvrir une page », « Enregistrer
  un fichier », « Faire d'un collègue IA un chef d'équipe ». Les filtres : « Actions de l'ordinateur,
  autorisées », « Appels d'application, réussis », « … bloqués », « … en échec ».
- L'application lit ces mots par `app/src/lib/i18n/`. `interface-en-francais-imports.test.ts`
  interdit l'import direct de `@openbot/shared/audit-words`.
- Ne changent pas : l'export CSV et la recherche, qui gardent les noms enregistrés ; la consigne
  d'une question au registre, qui donne les mots anglais au modèle (`server/src/audit-ask.ts:469`).

### 6. Pour le pilote

- **Tout `server/src` en codes**, conversations, routage et routes des collègues compris
  (question 1), zones sensibles comprises (`server/src/auth/`, `identity/`,
  `approvals/`), et les assistants d'administration (« ${productName()} needs a model key… »,
  `server/src/approvals/rule-translate.ts:516`). `SERVER_WORDS_FR` ne garde que les phrases des
  résultats d'outils.
- **Les phrases écrites en français seulement** (chemin 6, et la ligne `[pour-la-personne]` des
  consultations) passent aux codes : en anglais, l'interface les dit en anglais.
- **« Ce qui se passerait ».** Le serveur donne l'identifiant du contrôle (`WhatIfLayerId`) et un
  code de raison ; l'interface écrit titres et résumés avec les mots du glossaire : « Droits sur les
  applications », « Liste blanche des applications », « Autorisations », « Liste blanche réseau »,
  « Règles d'action », « Exigences de sécurité », « Validations » ; « (facultatif) ».
- **Les lignes d'une tâche** (`tasks/state.ts:235`) : un identifiant et ses paramètres.
- **Une question au registre** : la requête transmet la langue de l'interface, et la consigne demande
  la relecture dans cette langue, heures sur 24 heures en français.
- **Hors de l'interface** : la langue du déploiement (question 6), pour les canaux retenus
  (messagerie, #5 ; Tchap, #10), et pour OpenTag et les SMS si la spec 09 les garde.
- **La galerie** : exemples traduits (question 2).
- **Le glossaire appliqué** : « application » partout en administration, écran compris ;
  l'apostrophe droite ; « courriel » ; le test du côté français de `t()` (§3).

## Autres voies écartées

1. **Le serveur écrit en français.** Écartée : l'interface anglaise montrerait du français, le
   serveur ne connaît pas la langue de la personne, et les tests hérités vérifient l'anglais.
2. **Le serveur envoie deux phrases** (`error` et `errorFr`, comme `detailFr`). Écartée : chaque
   phrase serait écrite deux fois côté serveur, loin du glossaire, sans mise en forme des nombres
   selon la langue. Les deux champs existants restent.
3. **Étendre `SERVER_WORDS_FR` à toutes les phrases**, avec un test. Écartée : une phrase qui porte
   un nom ou un nombre (« '${name}' can't be attached ») ne peut pas être une clé exacte, et une
   phrase anglaise reformulée perd sa traduction sans bruit. La table couvre 14 phrases sur 280.
4. **Traduire à la volée par un modèle.** Écartée : imprévisible, coûteux, et une erreur doit
   s'afficher même quand le modèle ne répond pas.
5. **Une bibliothèque de traduction** (fichiers de messages par langue) à la place de `t(fr, en)`.
   Écartée : `t(fr, en)` garde les deux langues côte à côte dans le code, et deux langues ne
   justifient pas une dépendance.
6. **Cacher la galerie aux personnes.** Pas écartée : question 2.

## Risques et mesures

| Risque | Mesure |
|---|---|
| La migration est longue : environ 280 phrases, plus d'une centaine d'erreurs relayées. | Un périmètre réduit en v1 (§2) ; un code générique pour les erreurs de saisie ; la liste des fichiers couverts par le test ne fait que grandir. |
| Un code renommé ou absent du catalogue : l'interface retombe sur l'anglais. | Le test exige que chaque code émis soit au catalogue, avec ses deux textes. |
| Le modèle lit autre chose qu'avant. | Les résultats d'outils et les consignes ne changent pas. Seule la description par défaut d'un collègue IA créé en français change, avec un test. |
| Les tests hérités vérifient les textes anglais. | Le côté anglais reste mot pour mot celui d'origine ; ces tests tournent en anglais. |
| Le skill et le glossaire divergent de nouveau. | Le skill renvoie au glossaire et n'en garde qu'un extrait ; une issue qui change le glossaire relit l'extrait. |
| On traduit ce que la spec 09 retire. | Les issues sautent les fonctions non retenues ; le test d'interface exclut leurs dossiers, avec la raison. |
| Le remplacement des apostrophes casse des tests qui comparent du français. | Même PR ; le test de typographie fixe la règle. |

## Questions ouvertes

1. **Le serveur parle-t-il français, ou envoie-t-il des codes que l'application traduit avec `t()` ?
   Et quel périmètre en v1 ?** (décision 5 de #170)
   **Tranché le 5 décembre 2026 par Félix et Yacine** : option B. Des codes stables, avec leurs
   paramètres, que l'application traduit ; le serveur garde la phrase anglaise en repli (§2). En v1,
   seulement la dictée et les pièces jointes ; le reste au pilote (issue 5). Taille M. C'est le seul
   chemin qui garde l'interface bilingue sans que le serveur connaisse la langue de la personne.
   Écartées : des codes sur tout le périmètre d'abord écrit, conversations, routage et routes des
   collègues compris (A, taille L) ; pas de codes en v1, quelques phrases fixes ajoutées à
   `SERVER_WORDS_FR` (C, taille S), une dette, car un refus de pièce jointe porte un nom et une
   taille et ne peut pas se traduire ainsi.
2. **La galerie de composants : traduire les exemples, ou la cacher aux personnes ?**
   **Tranché par le pilotage le 5 décembre 2026.** Traduire, au pilote (issue 6), avec des exemples
   d'administration (dossier de subvention, courrier, montants en euros au format `fr-FR`), le côté
   anglais restant celui d'origine. La cacher dans Paramètres laisserait l'anglais dans
   Administration > Composants d'interface.
3. **Un mot pour « plugin » et « connecteur » en administration ?**
   **Tranché par le pilotage le 5 décembre 2026.** « Application », partout, et l'écran « Plugins »
   devient « Applications », comme le dit le vocabulaire des specs. Une seule issue porte cette
   décision : #186, qui l'écrit au glossaire. L'issue des guides ouverte avec #170 (#191) suit #186
   pour ses chemins de menu.
4. **Quelle apostrophe, et quel mot pour le courrier électronique ?**
   **Tranché par le pilotage le 5 décembre 2026.** L'apostrophe droite, celle des maquettes et de
   87 % des textes ; « courriel », celui des guides.
5. **« Assistant général » ?**
   **Tranché par le pilotage le 5 décembre 2026.** Le nom propre est gardé, et l'exception est
   écrite au glossaire : « assistant » reste écarté comme nom commun d'un collègue IA.
6. **En quelle langue le serveur écrit-il ce qui part hors de l'interface ?**
   **Tranché par le pilotage le 5 décembre 2026.** La langue du déploiement, `fr` par défaut, posée
   par une variable, `DEPLOYMENT_LOCALE`, au pilote (issue 5) ; la préférence de chaque personne,
   gardée par le serveur, plus tard.
7. **La langue, avant ou après l'ouverture de l'instance aux Valuers ?**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : option C. Avant l'ouverture : #186, #188 et
   #184 (spec 10). Pendant les premières semaines des Valuers : #189, #187 réduite et #185
   (spec 10). Écartées : tout avant l'ouverture (A : #186, #188, #189 et #187 réduite) ; tout après
   (B), la condition « messages en français » du dépôt de l'instance valant pour ce qui est déjà
   livré (#24, #115, #121).

   #188 corrige ce qu'un Valuer voit à chaque conversation : « Default » dans le sélecteur de modèle
   (`model-picker.tsx:74`), la description anglaise d'un collègue créé sans consignes, la bannière
   d'un collègue supprimé. #184 change la page de connexion, le premier écran vu. #186 passe avant
   #188.

## Terminé quand

V1 (issues 1 à 4) :

- Le skill de rédaction est en français : la table des mots du `SKILL.md` ne propose plus « Bot »,
  « admin » ni « OpenBot » (grep), le skill renvoie à `docs/souverainete/glossaire-interface.md`, et
  dit la frontière du §1 et la règle des codes.
- Le glossaire inscrit les questions 3 à 5 tranchées et la ligne « Mécanisme » des codes. La section
  Langue de `docs/guide/agents.md` ne dit plus « rares » ni « certaines » (grep).
- Toute réponse d'erreur de `server/src/dictation/` et chaque refus d'une pièce jointe
  (`server/src/channels/attachments.ts`) portent un code du catalogue, test à l'appui.
- Chaque code du catalogue a ses deux textes, et le français n'a aucun mot que le glossaire écarte,
  test à l'appui.
- Interface en français, les refus de la dictée et d'une pièce jointe (SVG, type, taille, PDF) sont
  en français, test à l'appui. Interface en anglais, les mêmes sont en anglais, PDF compris, test à
  l'appui.
- Aucun texte affiché hors de `t()` dans `app/src`, hors habillages retirés et exceptions motivées,
  test à l'appui.
- La carte d'aide de l'ordinateur ne montre plus de raison anglaise dans l'interface française, et
  le modèle reçoit la même raison qu'avant, test à l'appui.
- Un collègue IA créé sans consignes, interface en français, a pour description « Vous êtes … »,
  test à l'appui.
- Registre : la colonne Action, les filtres par type et le rapport d'activité sont en français. Un
  test vérifie trois libellés fixés (« Ouvrir une page », « Enregistrer un fichier », « Faire d'un
  collègue IA un chef d'équipe ») et qu'aucune clé de `shared/audit-words.ts` n'a une traduction
  vide ; l'export CSV garde les noms enregistrés, tests à l'appui.
- Chaque issue met à jour la section Langue de `docs/guide/agents.md`.

Pilote (issues 5 et 6) :

- Toute réponse d'erreur de `server/src` porte un code du catalogue, test à l'appui.
  `SERVER_WORDS_FR` ne garde que des phrases de résultats d'outils.
- Interface en français, « Plusieurs collègues IA portent ce nom. » remplace « More than one Bot has
  that name. », test à l'appui.
- Interface en anglais, aucune phrase du serveur ne s'affiche en français, test à l'appui.
- « Ce qui se passerait » donne titres et résumés dans la langue de l'interface, avec les mots du
  glossaire, test à l'appui.
- La relecture d'une question au registre est dans la langue de l'interface, test à l'appui avec un
  modèle simulé qui reçoit la langue.
- Un message hors de l'interface suit la langue du déploiement, test à l'appui.
- Côté français de `t()` : ni « plugin », ni « connecteur », ni « e-mail », une seule apostrophe ;
  galerie en français, montants en euros, tests à l'appui.
- Pages `docs/guide/agents.md` et `docs/guide/administrateurs.md` à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`.

Ordre avec les specs 10 et 12 : voir la spec 10, « Découpage en issues ». Ici : l'issue 1 en
premier, puis les issues 3, 4 et 2 ; l'issue 3 après #184 (spec 10, issue 1), car elles partagent
`new-bot-sheet.tsx`.

1. Skill de rédaction réécrit pour Escouade, en français ; exemples de repli de
   `openbot-data-access` ; glossaire tranché (questions 3 à 5, dont « application ») et ligne
   « Mécanisme » des codes ; section Langue du guide des agents, vocabulaire du guide des
   administrateurs (§4). V1, à faire en premier, avant l'ouverture aux Valuers (question 7).
   Taille S. Zone sensible : non. Prérequis : aucun ; la règle des codes écrite au skill suit la
   question 1. #191 suit cette issue pour le mot « application ». [#186](https://github.com/wevalue-consulting/escouade/issues/186).
2. Codes d'erreur et test de langue du serveur, réduits à la dictée et aux pièces jointes
   (question 1) : format, catalogue, lecture par `client`, la dictée et les pièces jointes ; refus
   d'image et de PDF ; onde de la dictée (§2, §3, §5). V1, pendant les premières semaines des
   Valuers (question 7). Taille M. Zone sensible : non (hors `server/src/auth/`, `identity/`,
   `approvals/`). Prérequis : issue 1. [#187](https://github.com/wevalue-consulting/escouade/issues/187).
3. Test de langue de l'interface et textes en dur : conversation, ordinateur et carte d'aide,
   Mémoire, description par défaut, « Default » du sélecteur de modèle, « Mode essai », replis
   anglais (§3, §5). V1, avant l'ouverture aux Valuers (question 7). Taille M. Zone sensible : non.
   Prérequis : issue 1 ; #184 (spec 10, issue 1), pas en même temps, car les deux modifient
   `new-bot-sheet.tsx`. La PR #167 a déjà traduit le repli de `what-if/queries.ts`. [#188](https://github.com/wevalue-consulting/escouade/issues/188).
4. Registre d'audit en français : langue dans `shared/audit-words.ts`, tables françaises, lecture
   par `app/src/lib/i18n/`, filtres et rapport d'activité (§5). V1, pendant les premières semaines
   des Valuers (question 7) ; ils le voient dans Paramètres > Activité
   (`app/src/routes/_authed/settings/_personal/activity.tsx`). Taille M. Zone sensible : non.
   Prérequis : issue 1. [#189](https://github.com/wevalue-consulting/escouade/issues/189).
5. Le reste du serveur en codes : conversations, routage et routes des collègues (sortis de la v1
   par la question 1), administration, « Ce qui se passerait », phrases en français seulement,
   lignes d'une tâche, question au registre, langue du déploiement `DEPLOYMENT_LOCALE` (§2, §6).
   Pilote. Taille L à XL. Zone sensible : oui, `server/src/auth/`, `server/src/identity/`,
   `server/src/approvals/`. Prérequis : issue 2, spec 09 (canaux retenus). Le point 3 de #150
   (`SUBAGENT_HANDED_BACK` en anglais) est voisin. [#196](https://github.com/wevalue-consulting/escouade/issues/196).
6. Glossaire appliqué : « application » et l'écran renommé, apostrophe, « courriel », galerie en
   français, test du côté français de `t()` (§3, §6). Pilote. Taille M. Zone sensible : non.
   Prérequis : issues 1 et 3, issue des guides ouverte avec #170 (#191, chemins de menu). [#197](https://github.com/wevalue-consulting/escouade/issues/197).
