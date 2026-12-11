<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Glossaire de l'interface (français)

L'interface d'Escouade est en français. Ce glossaire complète les libellés des maquettes
([`docs/maquettes/README.md`](../maquettes/README.md), qui priment). C'est la seule table des mots.
Le skill de rédaction, [`.claude/skills/openbot-copy/SKILL.md`](../../.claude/skills/openbot-copy/SKILL.md),
en garde un extrait, les mots les plus courants, et renvoie ici ; il porte les règles de style (dire
ce qui s'est passé puis quoi faire, phrases complètes pour les explications, mots simples, pas de
jargon hors administration), la frontière entre ce que lit la personne et ce que lit le modèle, et la
règle des codes d'erreur. Qui change ce glossaire relit l'extrait du skill.

Mécanisme : `t("français", "english")` importé de `@/lib/i18n` (`app/src/lib/i18n/index.ts`),
`plural()` pour les accords, `intlLocale()` pour les dates et les nombres.

Mécanisme des erreurs du serveur : une réponse d'erreur d'une route porte un `code` stable, en
anglais, `domaine.raison` (`dictation.not_configured`), et ses `params` ; ses deux textes, français et
anglais, sont au catalogue des codes, que l'application lit par `app/src/lib/i18n/`. `error` garde la
phrase anglaise, en repli. Le catalogue (proposé : `shared/person-messages.ts`) arrive avec #187 pour
la dictée et les pièces jointes ; le reste du serveur suit (#196). Spec 11, §2.

Registre : administration française, sobre et direct. Vouvoiement. Casse de phrase pour les titres
et les boutons (« Nouveau collègue IA », pas « Nouveau Collègue IA »). Guillemets « » avec espaces.
Espace simple avant « : », « ? », « ! » et « ; ». Apostrophe droite ('), jamais l'apostrophe courbe
(’) : `bun scripts/apostrophe-droite.ts` la remplace côté français, et
`app/tests/glossaire-cote-francais.test.ts` le vérifie (#197). Pas de tiret cadratin dans
l'interface.
Dates, heures et nombres : `fr-FR` en français, par `intlLocale()`
(`toLocaleDateString(intlLocale())`, `Intl.DateTimeFormat(intlLocale())`), jamais une langue écrite
en dur.

## Un mot pour une chose

| Anglais (code et ancien texte) | Français | À éviter |
|---|---|---|
| OpenBot (le produit) | le `product_name` du paquet, Escouade par défaut (`PRODUCT`, `deProduit()` et `queProduit()` de `app/src/lib/product-name.ts`) ; « ce déploiement » pour une instance | OpenBot, CopilotKit, « Escouade » écrit en dur |
| Bot, Bots, coworker | collègue IA, collègues IA (« Collègue IA » en début de phrase) | agent (l'agent, c'est la personne), assistant (sauf le nom propre « Assistant général »), bot |
| person, user (la personne qui utilise Escouade) | agent, agente, la personne | utilisateur |
| agent (programme d'un framework externe, page de connexion d'un agent) | agent externe | |
| app (Gmail, Drive, Notion) ; plugin, connector | application, partout, administration comprise | connecteur, plugin |
| Connections | Connexions | comptes liés |
| connect / disconnect / reconnect | connecter / déconnecter / reconnecter | lier |
| Capabilities | Capacités | |
| skill | compétence | commande, prompt |
| admin | administrateur (« l'administrateur ») ; la DSI quand il s'agit de l'organisation | admin |
| Admin (la section) | Administration | |
| turn on / turn off | activer / désactiver | |
| conversation | conversation : tout échange avec un ou plusieurs collègues IA. La conversation de la personne avec un collègue IA seul est un **sujet** (ligne suivante) ; un groupe, la conversation d'une tâche confiée et une consultation restent des conversations | chat, fil |
| topic (a person's conversation with one Bot, not an assigned task's) | sujet : « Ce sujet », « Supprimer le sujet… », « Pour ce sujet », « ce sujet est trop long pour le modèle. Commencez un nouveau sujet » (spec 15, #505) | conversation pour un sujet ; fil, discussion, thème |
| New topic / Topics / Current topic | Nouveau sujet / Sujets / Sujet en cours : le bouton qui ouvre l'accueil d'un nouveau sujet avec ce collègue IA, la liste de ses sujets, et celui où la personne a écrit en dernier | Nouvelle conversation pour un sujet |
| Topic with no messages | Sujet sans message : dans **Sujets**, un sujet qui n'a ni nom ni message. Jamais « Nouveau sujet », le mot du bouton | Nouveau sujet pour un sujet existant |
| previous topic (above the current one) | sujet précédent : dans le sujet en cours, un sujet d'avant avec le même collègue IA, affiché au-dessus sous une ligne « titre · date » ; « Le sujet précédent n'a pas pu être chargé. », « Au-dessus, le sujet précédent : <titre>. » (#509) | ancien sujet, historique, conversation précédente |
| Picked up from the previous topic / Picking up the previous topic… / Remove | Repris du sujet précédent / Reprise du sujet précédent… / Retirer : en tête d'un sujet, le résumé du sujet précédent que le collègue IA a reçu, la ligne qui s'affiche pendant qu'il s'écrit, et le bouton qui l'ôte des tours suivants (#507) | résumé de la conversation précédente, contexte ; « Supprimer » pour le résumé, qui reste dans le sujet |
| Conversations / Groups (sidebar sections) | Conversations / Groupes : les deux sections de la barre de gauche, une ligne par collègue IA, puis les conversations de groupe (spec 15 §3, #506). « Collègues IA » reste l'entrée du pied de barre vers `/bots` | Collègues IA pour la section |
| New message (the sidebar's + button) | Nouveau message : un seul collègue IA choisi fait un nouveau sujet, plusieurs font un groupe (#506) | Nouvelle conversation pour ce bouton |
| View profile | Voir le profil : le menu de la ligne d'un collègue IA, vers sa page | Ouvrir le profil, Profil |
| Delegated task (a task started from a check-in, `server/src/tasks/`) | Tâche confiée : la tâche que la personne démarre depuis un point de suivi, et la conversation à part où le collègue IA la fait ; **Sujets** marque cette conversation « Tâche confiée ». Jamais pour un passage de relais (#740). « Tâche » seul reste le mot courant du travail qu'on demande à un collègue IA (« Confiez une tâche ») | tâche assignée ; Assigned task en anglais ; « Tâche confiée » pour un passage de relais |
| channel | canal, canaux | |
| Settings | Paramètres | Réglages |
| Sign in / Sign out / Sign up | Se connecter / Se déconnecter / Créer un compte ; bouton « S'identifier avec ProConnect » | |
| account | compte | |
| email, e-mail | courriel, courriels | e-mail |
| Memory | Mémoire | |
| approval, approve, deny | validation, valider, refuser | approbation |
| Approve once / for this conversation / always | Autoriser une fois / Pour cette conversation / Toujours ici ; sur la carte d'un sujet, « Pour ce sujet » (Allow for this topic) et « Autorisé dans ce sujet » | |
| Boundary rules, action rules ; enforced / dry run | Règles d'action ; Appliquée / Essai | |
| Allowed / denied / approved by user | AUTORISÉ / REFUSÉ / VALIDÉ PAR L'AGENT | |
| People / Models / Recent | Personnes / Modèles / Récents | |
| Read · file / Modified · file | Lu · fichier / Modifié · fichier | |
| routine, Routines | tâche programmée, Tâches programmées | routine |
| check-in | point de suivi | |
| responsibility | responsabilité | |
| handoff, bring in a Bot ; Delegated task (in a Bot's Activity) | passage de relais, faire intervenir un collègue IA, passer le relais. Dans l'activité du collègue IA, sa ligne porte « Passage de relais », puis « Confié à <nom> » ou « Demandé par <nom> » ; « Impossible d'arrêter le passage de relais » (#740). L'anglais d'origine de l'activité reste « Delegated task » | tâche confiée, qui est la tâche d'un point de suivi |
| Recorder | Enregistreur | |
| Bot computer, the computers Bots work on | ordinateur du collègue IA | bac à sable, conteneur |
| browser (of a Bot) | navigateur du collègue IA | |
| model | modèle | LLM |
| provider (of models) | fournisseur | |
| front end / backend / database | interface / serveur / base de données | front, back, Postgres (hors administration) |
| audit log | registre (titre complet : Registre d'audit) | journal |
| gallery (components) | galerie | |
| team | équipe | |
| workspace | espace de travail | |
| owner | propriétaire | |
| member | membre | |
| Save / Cancel / Delete / Edit / Close / Back / Next / Done / Retry | Enregistrer / Annuler / Supprimer / Modifier / Fermer / Retour / Suivant / Terminé / Réessayer | |
| Loading… | Chargement… | |
| Queued (a message written while a Bot works, read on a later turn) | En attente : sous le message, dans un sujet, dans la conversation d'une tâche confiée comme dans un groupe (#427, #425, #1019) | En attente du réseau, pour ce message |
| Waiting for the network (a message written offline, not sent yet) | En attente du réseau : jamais « En attente » seul, qui dit que le message est parti (#527, #556) | En attente |
| Reaction (a Bot's mark under a person's message) | réaction : 👀 « Lu par » suivi du nom, 👍 « D'accord », ✅ « Fait », 🙏 « Merci », ⏳ « Je m'en occupe » ; un lecteur d'écran lit « D'accord, réaction de » suivi du nom (#428, #429) | Terminé, pour ✅ |
| Catalogue (the Admin screen) | Catalogue : l'écran **Administration → Catalogue**, qui propose des collègues IA préparés pour l'administration (spec 02, #97) | magasin, marketplace, store |
| catalogue entry | fiche : ce que le catalogue décrit d'un collègue IA ou d'une équipe ; « Fiches », « Fiche « Veille », version 1 » (#96, #97) | modèle, template, recette |
| rejected entry, rejected starter task | fiche écartée, proposition écartée : toujours avec sa raison, qui commence par « Fiche écartée : » (#96, #97) | rejetée, invalide |
| install (an entry) ; installed Bot | installer, « Installer… » ; collègue IA installé : un collègue IA créé depuis une fiche (#97) | déployer ; ajouter, pour une fiche |
| update (an installed Bot) ; Updates | mettre à jour, « Mettre à jour « Veille » », « Passer à la version 2 » ; la section « Mises à jour » de l'écran Catalogue (#98) | mise à niveau, upgrade |
| conflict (an update) | conflit : une partie qu'une mise à jour change et que l'administrateur a modifiée depuis l'installation ; « La vôtre » ou « Celle de la fiche », la sienne cochée d'avance (#98) | collision, divergence |
| Entry instructions ; Added instructions | Consignes de la fiche : celles qu'une fiche livre, qu'une mise à jour peut remplacer ; Consignes ajoutées : celles de l'administration, qu'aucune mise à jour ne touche (#98) | prompt, consignes personnalisées, surcharge |
| set up (an app, on this deployment) | branchée : une application ajoutée dans **Administration → Applications** et que la configuration du déploiement ouvre ; « Branchée sur ce déploiement », « Pas encore branchée sur ce déploiement » (#97) | connectée (une connexion est le compte d'une personne), installée |
| Where models are served ; European Union / Outside the European Union / On this deployment / Unknown location | Lieu de service : où un fournisseur sert un modèle, lu de l'adresse écrite dans la configuration ; « Union européenne », « Hors Union européenne », « Sur ce déploiement » (une adresse locale ou privée), « Lieu inconnu » (#589) | localisation, région, hébergement, souverain |
| European Union required / not required | Union européenne exigée / non exigée : `MODELES_EN_UE=exige` dans la configuration ; un modèle refusé l'est « : ce déploiement exige l'Union européenne » (#589) | UE seul, Europe pour l'Union européenne |
| Search | Rechercher | |
| New … | Nouveau … / Nouvelle … | |

Tranché par le pilotage le 5 décembre 2026 (spec 11, questions 3 à 5,
[`docs/produit/11-un-seul-chemin-de-traduction.md`](../produit/11-un-seul-chemin-de-traduction.md)) :

- **« application »**, partout, pour ce que le code et les anciens textes appellent app, plugin ou
  connector, administration comprise. L'écran « Plugins » de l'administration s'appelle
  « Applications » (#197) ; les guides suivent pour leurs chemins de menu (#191).
- **L'apostrophe droite** ('), celle des maquettes, et **« courriel »**, celui des guides.
- **« Assistant général »**, premier collègue IA du paquet par défaut
  (`examples/service-public/agents.yaml`), garde son nom : c'est un nom propre. « assistant » reste
  écarté comme nom commun d'un collègue IA.

**Ne jamais écrire Intelligence ni CopilotKit** dans un texte affiché (les tests
`no-intelligence-in-user-copy` et `plain-setup-words` le vérifient). Les noms de variables
d'environnement, les adresses et le code gardent leur orthographe.

## Ce qui ne se traduit pas

- Les identifiants, clés, noms de variables, routes, valeurs envoyées au serveur ou lues par lui.
- Les commentaires de code et les journaux serveur (non affichés).
- Le texte destiné au modèle (descriptions d'outils, consignes système) : c'est un changement de
  comportement à part. Exception : le paquet de déploiement par défaut (`examples/service-public`)
  écrit ses consignes en français pour que les collègues IA répondent en français.
- Les noms de marques (Gmail, Google Drive, Notion, GitHub, Slack).

## Règles pour la traduction du code

- Importer `t` (et au besoin `plural`, `intlLocale`) depuis `@/lib/i18n`, puis remplacer chaque
  texte affiché `"Sign in"` par `t("Se connecter", "Sign in")`. L'anglais reste **mot pour mot**
  celui d'origine : les tests hérités tournent en anglais et le vérifient.
- Un texte construit (`` `${n} files` ``) devient `` t(`${n} fichiers`, `${n} files`) `` ou utilise
  `plural()`. Les attributs lus par une personne ou un lecteur d'écran (`aria-label`, `title`,
  `placeholder`, `alt`) se traduisent aussi.
- `"en-US"` codé en dur pour les dates et les nombres devient `intlLocale()`.
- Une constante de module qui contient du texte peut appeler `t()` : la langue est fixée avant le
  premier rendu.
