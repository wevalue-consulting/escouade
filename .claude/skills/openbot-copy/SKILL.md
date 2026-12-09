---
name: openbot-copy
description: "Les mots et la voix de tout texte qu'une personne lit dans Escouade : titres et descriptions d'écran, boutons, états vides, avis, cartes de la conversation, messages d'erreur et de refus du serveur qui arrivent au navigateur, textes enregistrés par défaut. Renvoie au glossaire de l'interface (docs/souverainete/glossaire-interface.md), seule table des mots, et en garde un extrait ; fixe le registre, la typographie et le style, la frontière entre ce que lit la personne et ce que lit le modèle, et la règle des codes d'erreur. À utiliser pour écrire ou modifier un texte montré à une personne, nommer un écran, une section, un bouton ou un état, écrire un message d'erreur ou de refus, ou relire un diff qui ajoute des textes affichés sous app/src, server/src ou shared. Pas pour le texte écrit pour le modèle (descriptions d'outils, consignes, prompts système, résultats d'outils), ni pour les commentaires de code, ni pour les documents de docs/."
---

<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Rédaction des textes d'Escouade

`openbot-copy` est un nom hérité de l'amont. Il reste en v1, comme les noms hérités de la spec 10
(§8 et question 6).

## Quand l'utiliser

Pour tout texte qu'une personne lit : un titre, une description, un bouton, un texte d'aide, un état
vide, un avis, une carte dans la conversation, une erreur du serveur que le navigateur montre, un
texte enregistré par défaut qu'elle relira (la description d'un collègue IA créé sans consignes). Les
messages du serveur comptent : un refus qui dit quoi faire est lu par une personne autant qu'un écran.

Pas pour le texte écrit pour le modèle : descriptions d'outils, consignes, prompts, résultats
d'outils. Ils orientent ce que fait un collègue IA ; changer leurs mots est un changement de
comportement, avec sa propre revue. Pas pour les commentaires de code, les journaux du serveur, ni
`docs/`, qui a son propre registre.

## Les mots

Le glossaire de l'interface, `docs/souverainete/glossaire-interface.md`, est la seule table des mots.
Les libellés des maquettes (`docs/maquettes/README.md`) priment sur lui. Ce skill n'en garde qu'un
extrait, les mots les plus courants : pour un mot qui n'est pas ici, ou en cas de doute, lire le
glossaire. Qui change le glossaire relit cet extrait.

| Écrire | Pour | À éviter |
|---|---|---|
| **collègue IA**, collègues IA (« Collègue IA » en début de phrase) | Ce qu'une personne crée, à qui elle parle et confie du travail. Il est « il ». | Bot, assistant, agent, coworker |
| **agent**, agente, la personne | La personne qui utilise Escouade. | utilisateur |
| **agent externe** | Le programme d'un framework externe, là où il s'agit de le connecter. | agent seul (l'agent, c'est la personne) |
| **administrateur** (« l'administrateur ») ; la DSI quand il s'agit de l'organisation | La personne qui gère le déploiement pour tous. | admin |
| **Administration** | La section réservée aux administrateurs. | Admin |
| **application** | Un service qu'un collègue IA utilise (Gmail, Google Drive, Notion), administration comprise. | plugin, connecteur |
| **validation**, valider, refuser | Ce qu'une personne décide avant qu'un collègue IA agisse. | approbation |
| **sujet**, Nouveau sujet, Sujets, Pour ce sujet | La conversation de la personne avec un collègue IA seul, hors tâche confiée. Un groupe, la conversation d'une tâche confiée et une consultation restent des conversations. | conversation pour un sujet ; fil, discussion |
| **Paramètres** | Les choix de la personne, et la section qui les regroupe. | Réglages |
| **registre** (titre complet : Registre d'audit) | La trace des actions. | journal |
| **courriel**, courriels | Le courrier électronique. | e-mail |
| le nom du produit : `PRODUCT`, `deProduit()`, `queProduit()` (`app/src/lib/product-name.ts`) ; « ce déploiement » pour une instance | Le produit et l'instance. | OpenBot, CopilotKit, « Escouade » écrit en dur |

« Assistant général », premier collègue IA du paquet par défaut, garde son nom : c'est un nom propre.
« assistant » reste écarté comme nom commun d'un collègue IA.

L'écran « Plugins » de l'administration s'appelle « Applications » (#197) : un texte qui y renvoie
le nomme ainsi. Un test fixe ces mots du côté français de `t()`, des tables de mots en français
(`…_FR`, propriété `fr`), celles de `shared/` comprises, et du catalogue des messages (#602) :
`app/tests/glossaire-cote-francais.test.ts`.

**Jamais Intelligence ni CopilotKit** dans un texte affiché : nommer la partie (l'interface, le
serveur, la base de données) ou la fonction (Mémoire, Compétences, Apprentissage).
Voir `tests/no-intelligence-in-user-copy.test.ts` et `tests/plain-setup-words.test.ts`. Les noms de
variables d'environnement, les adresses et le code gardent leur orthographe.

**L'administration peut nommer les choses exactes.** Une page d'administration peut citer
`OPENAI_BASE_URL`, OAuth ou un nom de variable, car l'administrateur est celui qui les pose. Une page
que tout le monde ouvre ne le peut pas.

**Ne se traduisent pas** : les identifiants, clés, routes et valeurs échangées avec le serveur ; les
marques (Gmail, Google Drive, Notion, GitHub, Slack) ; le nom des actions d'une application, celui que
l'application leur donne.

## Registre et typographie

Ceux du glossaire :

- administration française, sobre et directe ; vouvoiement : « Vos applications », « vous pouvez » ;
- casse de phrase pour les titres et les boutons : « Nouveau collègue IA », pas « Nouveau Collègue
  IA » ;
- guillemets « » avec une espace à l'intérieur ;
- une espace avant « : », « ? », « ! » et « ; » ;
- l'apostrophe droite ('), jamais l'apostrophe courbe : `bun scripts/apostrophe-droite.ts` remplace
  celles qui restent côté français ;
- pas de tiret cadratin ;
- dates, heures et nombres dans la langue de l'interface : `intlLocale()`, jamais `"en-US"` ni
  `"fr-FR"` écrit en dur.

## Ce que lit la personne, ce que lit le modèle

La frontière passe entre ce que lit la personne et ce que lit le modèle, pas entre le serveur et
l'application (spec 11, §1). Ce que lit la personne suit la langue de l'interface. Ce que lit le
modèle ne change pas.

| Texte | Qui le lit | Chemin |
|---|---|---|
| Écran, bouton, avis écrit dans l'application | la personne | `t("français", "english")` de `@/lib/i18n` |
| Réponse d'erreur d'une route (`{ error }`) | la personne, par le navigateur | un `code` et ses `params` ; les deux textes au catalogue (section suivante) |
| Identifiant montré par ses mots : type d'évènement du registre, état d'une source de Mémoire, contrôle de « Ce qui se passerait », raison de fin d'une aide sur l'ordinateur | la personne | une table de mots en deux langues, lue par `app/src/lib/i18n/` |
| Résultat d'outil, refus derrière `Refused.`, consigne, description d'outil | le modèle | inchangé |
| Le même texte montré sur une carte | la personne | une variante pour la personne : `outcomeForPerson`, ligne `[pour-la-personne]` ou identifiant ; jamais le texte du modèle tel quel |
| Texte écrit par le modèle pour la personne (relecture d'une question au registre) | la personne | la consigne nomme la langue de l'interface, transmise dans la requête (#196, pas encore en place) |
| Texte enregistré par défaut (description d'un collègue IA créé sans consignes) | la personne et le modèle | `t(fr, en)`, dans la langue de l'interface à la création |
| Message envoyé hors de l'interface (notification, messagerie) | la personne, sans navigateur | la langue du déploiement, par le catalogue que lit le serveur (#196, pas encore en place) |

Avec `t()` :

- le français d'abord, l'anglais ensuite : `t("Se connecter", "Sign in")`. L'anglais reste mot pour
  mot celui d'origine : les tests hérités tournent en anglais et le vérifient ;
- un texte construit s'écrit `` t(`${n} fichiers`, `${n} files`) `` ou passe par `plural()` ;
- passent aussi par `t()` : les attributs lus par une personne ou un lecteur d'écran (`aria-label`,
  `title`, `placeholder`, `alt`) et le `fallback` d'un appel à `client` ;
- un texte réservé à l'anglais, dans la branche `locale() === "en"`, n'a pas besoin de `t()` ;
- l'application lit les tables de mots de `shared/` par `app/src/lib/i18n/`, jamais directement ;
  `app/tests/interface-en-francais-imports.test.ts` le vérifie pour `outcomeForPerson` et quatre
  fonctions de `tool-name` (`readToolName`, `ownToolLabel`, `ownToolAttempt`, `appToolName`).

On n'ajoute ni champ doublé par le serveur (comme `detailFr` ou `scheduleFr`), ni phrase de réponse de
route à `SERVER_WORDS_FR` : la spec 11 le réserve aux résultats d'outils, et les réponses des routes
le quittent pour les codes.

## Les erreurs du serveur : un code, deux textes au catalogue

Une erreur d'une route porte un code ; ses deux textes, français et anglais, vont au catalogue
(spec 11, §2). La réponse garde `error` et gagne `code` et `params` :

```json
{
  "error": "'plan.png' is larger than the 8MB limit for images.",
  "code": "attachment.image_too_large",
  "params": { "name": "plan.png", "limitBytes": 8388608 }
}
```

- **`error`** reste la phrase anglaise, mot pour mot celle d'avant. Elle sert de repli à un client
  sans catalogue (l'extension, un script), aux journaux, et aux tests du serveur qui la comparent. Le
  serveur la prend au catalogue : elle n'est écrite qu'une fois.
- **`code`** : un identifiant stable, en anglais, `domaine.raison` (`dictation.not_configured`,
  `attachment.svg_refused`). Un code ne change pas de sens ; un sens nouveau prend un code nouveau.
- **`params`** : les valeurs de la phrase, brutes (nom de fichier, limite en octets). L'application
  les met en forme dans sa langue : `limitBytes` s'écrit « 8 Mo ».
- **Le catalogue** donne pour chaque code le texte français et le texte anglais, en fonction des
  `params`. L'application le lit par `app/src/lib/i18n/`, jamais directement. Le français suit ce
  skill et le glossaire ; pour l'exemple ci-dessus, il donne `« plan.png » dépasse la limite de 8 Mo
  pour une image.`
- **Une erreur levée plus bas** et relayée (`{ error: error.message }`) porte son code dans l'erreur
  levée.
- **Une erreur de saisie que l'interface empêche** (champ manquant, type faux) prend le code générique
  `request.invalid`. Seul ce qu'une personne peut provoquer a un code propre.
- **Une personne ne lit jamais un code seul** : un code sans texte au catalogue montre le repli de
  l'appel.

Le catalogue arrive avec #187 (proposé : `shared/person-messages.ts`). Il couvre d'abord la dictée
(`server/src/dictation/`) et les refus d'une pièce jointe (`server/src/channels/attachments.ts`), avec
un test qui exige un code du catalogue dans chaque réponse d'erreur des fichiers couverts. Le reste de
`server/src` suit (#196) ; la liste des fichiers couverts ne fait que grandir. D'ici là, une erreur
garde sa phrase anglaise dans `error`, que l'interface montre telle quelle, ou traduite si elle est
dans `SERVER_WORDS_FR`.

## Le style

1. **Dire ce qui s'est passé, puis quoi faire.** « Gmail n'est pas connecté. Connectez-le pour que vos
   collègues IA lisent vos courriels. » Pas pourquoi l'écran est fait ainsi.
2. **Des phrases complètes pour expliquer.** Une description de page, un texte d'aide, un avis, le
   corps d'un état vide ont un sujet et un verbe, ou sont une consigne directe (« Connectez vos
   comptes »). Pas de fragment comme « Les applications de vos collègues IA » ou « Ce que fait ce
   collègue IA ». Les titres, libellés, boutons et états courts peuvent être des fragments.
   **Garder l'explication utile, et elle seule** : l'action, le résultat ou la contrainte dont la
   personne a besoin. Retirer ce qui répète le titre. Des phrases de longueur naturelle, pas hachées
   pour tenir un nombre de mots.
3. **Des mots simples.** « utiliser », pas « disposer d'un droit sur » ; « ne peut pas », pas « est
   dans l'incapacité de ».
4. **Pas de texte qui se justifie.** Ni « plutôt que », ni tiret cadratin, ni « c'est pourquoi », ni
   « afin que rien… qui pourrait être faux ». Couper la proposition, ou en faire une phrase.
5. **Pas de jargon hors de l'administration.** Composio, client OAuth, identifiant de connexion,
   jeton, droit accordé, portée, broker, endpoint, Postgres, LLM : dire ce que la personne voit
   (« pas encore activé », « votre compte », « ce collègue IA peut l'utiliser »).
6. **Le vouvoiement.** « Vos applications », « vous pouvez ». Le collègue IA est « il ».
7. **Casse de phrase** pour les titres et les boutons : « Nouveau collègue IA », « Vos connexions ».
8. **Un bouton est un verbe** : Connecter, Demander l'accès, Créer, Enregistrer. Jamais « Cliquez
   ici » ni « OK » quand il fait quelque chose de précis.
9. **Une erreur** dit ce qui a échoué, dans les mots de la personne, et une étape suivante : « Vos
   connexions n'ont pas pu être chargées. Rechargez la page. » Pas de liste de raisons, pas de
   reproche.
10. **Un état vide** dit ce qui apparaîtra et comment : « Aucune compétence pour l'instant. Écrivez-en
    une avec Nouvelle compétence. »

## Avant, après

| Avant | Après |
|---|---|
| Les applications et les comptes que vos collègues IA utilisent en votre nom. Ouvrez-en un pour le connecter ou le modifier. | Connectez vos comptes pour que vos collègues IA utilisent vos applications en votre nom. |
| Vos comptes connectés n'ont pas pu être chargés, donc rien n'est listé ici plutôt qu'une liste qui pourrait être fausse. Rechargez la page, et prévenez un admin si cela persiste. | Vos connexions n'ont pas pu être chargées. Rechargez la page, ou prévenez un administrateur si cela se reproduit. |
| Gmail est une application Composio, et ce déploiement n'a pas de clé Composio. (à une personne qui n'administre pas) | Gmail n'est pas encore activé. Seul un administrateur peut l'activer. |
| L'agent travaille encore sur une autre demande. Merci de patienter ou d'arrêter d'abord cette tâche. | Ce collègue IA travaille encore sur autre chose. Attendez qu'il finisse, ou arrêtez-le. |
| Ce Bot a été supprimé. | Ce collègue IA a été supprimé. Vous pouvez encore lire cette conversation, mais il ne peut plus répondre. |
| La dictée n'est pas configurée. Demandez à un admin. | La dictée n'est pas encore activée. Demandez à un administrateur de l'activer. |
| En attente de votre approbation : envoyer l'e-mail | En attente de votre validation : envoyer le courriel |

## Signaux d'alerte

| Signal | À faire |
|---|---|
| « Bot », « agent » ou « assistant » pour un collègue IA | collègue IA ; « agent », c'est la personne |
| « admin » | administrateur ; Administration pour la section |
| « OpenBot », « CopilotKit », « Escouade » écrit en dur | `PRODUCT`, `deProduit()`, `queProduit()` |
| « Intelligence » | nommer la partie : l'interface, le serveur, la base de données |
| « plugin », « connecteur », « e-mail », « approbation », « Réglages », « utilisateur » | application, courriel, validation, Paramètres, agent ou la personne |
| Une apostrophe courbe ou un tiret cadratin | l'apostrophe droite ; deux phrases courtes |
| Un texte affiché hors de `t()` : texte JSX, `aria-label`, `title`, `placeholder`, `alt`, `fallback` d'un appel à `client` | `t("…", "…")` |
| L'anglais d'origine retouché en ajoutant `t()` | le remettre mot pour mot |
| Une erreur de route qui n'a qu'une phrase, une fois le catalogue en place | un `code`, ses `params`, les deux textes au catalogue |
| Une phrase de réponse de route ajoutée à `SERVER_WORDS_FR` | un code |
| Le texte d'un résultat d'outil montré tel quel sur une carte | une variante pour la personne |
| Une consigne ou une description d'outil traduite au passage | la laisser : c'est un changement de comportement à part |
| Une phrase de plus de 25 mots environ | la couper, ou retirer la proposition qui justifie l'écran |
| « plutôt que », « c'est pourquoi » | deux phrases courtes |
| Une description qui commence par « Les applications… », « Ce que… », « Qui… » ou « Où… » sans verbe principal | une phrase complète, ou rien si elle répète le titre |
| Une variable d'environnement, OAuth, Composio ou « jeton » hors de l'administration | ce que la personne voit |
| `"en-US"` ou `"fr-FR"` écrit en dur | `intlLocale()` |
| Un test qui compare une longue explication | comparer la phrase courte, ou le rôle et les mots clés |
