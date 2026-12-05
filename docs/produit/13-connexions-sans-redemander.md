<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 13 · Des connexions sans redemander

Statut : en revue. Écrite le 5 décembre 2026 ([#219](https://github.com/wevalue-consulting/escouade/issues/219)),
après une étude interne du même jour sur Grok Bot (xAI) et dots (OpenAI). L'étude met en tête des
fonctions à reprendre des mots de passe dont le collègue IA se sert seul. Relue le même jour par un
agent qui ne l'avait pas écrite. Les références au code sont relues sur `main` au commit `0eecf16`.

Étape proposée : issues 1 à 3 avant l'homologation, issue 4 au pilote administration (question 6).
Lot : hors lot.

« Mots de passe » désigne ici l'écran de Paramètres et ce qu'il garde. Le mot « coffre » est laissé
aux clés et jetons du déploiement, comme dans `docs/guide/rssi.md` et la [spec 08](08-defauts-fermes.md).

## Pourquoi

Un collègue IA qui travaille seul, dans une tâche programmée ou un objectif, doit souvent se
connecter à un site au nom de la personne : un portail, un outil métier, un espace partenaire.
Escouade sait déjà le faire sans que le modèle voie le mot de passe. Mais chaque connexion passe par
la personne, même quand son identifiant est enregistré. C'est en le choisissant dans le formulaire
qu'elle confirme, et le serveur ne remplit jamais un identifiant enregistré sans ce choix
(`server/src/passwords/service.ts:26-28`).

Le navigateur du collègue IA garde ses sessions, même après un redémarrage de l'ordinateur
(`agent-computer/src/profiles.ts`, `agent-computer/src/session-cookies.ts`). La demande revient donc
quand le site met fin à la session : chaque jour ou chaque semaine pour beaucoup de portails. Une
tâche programmée s'arrête alors sur la demande, et la personne ne l'apprend qu'en ouvrant Escouade.
Si elle ne l'ouvre pas, la tâche attend sans fin : rien ne ferme une demande échue (voir « Ce qui
existe déjà »).

Grok Bot se sert seul de son coffre, sans que le modèle voie l'identifiant. dots demande une
confirmation à chaque nouvelle connexion, comme Escouade : c'est sur lui qu'OpenBot a réglé ce choix
(« Dot » dans `service.ts:27`). Cette spec prend une voie entre les deux : la personne donne son
accord une fois, pour un site et un collègue IA.

La relecture du code a trouvé deux défauts de l'existant, que la spec corrige en premier :
- le nom d'utilisateur reste lisible par le modèle après la saisie ;
- une demande échue n'est jamais fermée.

Aucune page du guide ne décrit le formulaire de connexion ni l'écran « Mots de passe ».

## Objectifs et non-objectifs

Objectifs :

- Une personne permet une fois à un collègue IA de se connecter à un site avec l'un de ses
  identifiants enregistrés pour ce site. Ensuite, ce collègue IA s'y connecte pour elle sans
  formulaire.
- Elle voit ces accords dans « Mots de passe » et peut les retirer, même quand l'administrateur a
  coupé la fonction. Chaque accord donné, retiré ou utilisé est au registre.
- L'administrateur décide qui peut donner des accords. Par défaut, personne (question 1).
- Comme aujourd'hui, le modèle ne reçoit ni le nom d'utilisateur, ni le mot de passe, ni le code. Le
  nom d'utilisateur cesse d'être lisible dans la page (issue 2).
- Une demande échue est fermée, et le tour qui l'attendait reprend (issue 3).
- Le guide décrit les Mots de passe pour la personne, l'administrateur et le RSSI.

Non-objectifs :

- Un gestionnaire de mots de passe externe, auto-hébergé ou dans le nuage (question 5).
- Les clés d'API et les jetons utilisés dans une commande ou un appel réseau (question 4).
- Les codes de vérification lus seuls dans une boîte aux lettres (question 5).
- Des identifiants partagés par une équipe.
- Changer le chiffrement. La clé est déjà vérifiée au démarrage (`server/src/config.ts:576-594`), et
  [#179](https://github.com/wevalue-consulting/escouade/issues/179) durcit ce contrôle.

## Ce qui existe déjà

### Les Mots de passe

- **La table `saved_logins`** (`server/src/db/schema/passwords.ts:22`) garde, pour une personne :
  - le site, sous forme d'origine exacte (schéma, hôte, port, sans chemin), `http` compris
    (`server/src/passwords/types.ts:148-151`) ;
  - le nom d'utilisateur, en clair ;
  - le mot de passe, chiffré en AES-GCM sous `KEY_ENCRYPTION_KEY`, la clé du déploiement
    (`server/src/credentials.ts:170-195`) ;
  - la date de dernière utilisation.

  Un identifiant est unique par personne, site et nom d'utilisateur. L'enregistrer de nouveau met à
  jour son mot de passe et garde son id (`server/src/passwords/store.ts:103-114`). Aucune route ne
  rend le mot de passe.
- **L'écran « Mots de passe »** de Paramètres (`app/src/components/passwords/passwords-page.tsx`)
  liste les identifiants (site, nom d'utilisateur, dernière utilisation) et permet de les supprimer.
  On n'y ajoute rien directement : on enregistre depuis le formulaire de connexion. Sa description
  dit : « Gérez les identifiants de sites web enregistrés. Les collègues IA ne voient pas vos mots de
  passe, et vous validez chaque utilisation. » Quand la fonction est coupée, l'écran n'affiche aucune
  liste.
- **La capacité `passwordManager`** (`server/src/admin/capabilities.ts:27`, libellé `:76-79`) est
  ouverte par défaut (`:119`). C'est une capacité résolue pour chaque personne (organisation, rôle,
  groupes : `capabilities.ts:8-15`, `:143-191`), lue à chaque usage (`server/src/index.ts:1061-1065`).
  Coupée :
  - aucun identifiant n'est proposé ni enregistré ;
  - le formulaire sert encore à taper un identifiant une fois (`service.ts:51-58`) ;
  - `server/src/admin/gate.ts:130-134` refuse les écritures (POST, PUT, PATCH) sur `/api/passwords`,
    mais pas la suppression.
- **Le registre** note `password.saved` et `password.deleted` (`server/src/audit.ts:380-381`).

### La demande de connexion

Elle passe par deux chemins.

- **Sans navigateur** (tâche programmée, relais, reprise) : l'outil `computer_request_sign_in`
  (`server/src/computer/headless-tools.ts:275`) ouvre la demande et suspend le tour. Le collègue IA
  est celui du siège, calculé par le serveur (`headless-tools.ts:53`). Le modèle ne donne que le site
  et la raison (`:277`). La demande est notifiée dès sa création (`:298`).
- **Dans la conversation ouverte** : l'outil vit dans le navigateur
  (`app/src/lib/copilot/sign-in-tool.tsx:73-149`). Il passe par `POST /api/sign-in-requests`
  (`server/src/passwords/routes.ts:73-92`), sans notification, et attend jusqu'à 15 minutes
  (`sign-in-tool.tsx:28-29`). Le `botId` vient du corps de la requête ; le serveur vérifie seulement
  que la personne peut utiliser ce collègue IA. Le navigateur construit lui-même le résultat rendu au
  modèle (`:118-130`).

Dans les deux cas :

- **Le formulaire privé** (`/sign-in/<demande>`, `app/src/components/passwords/sign-in-form.tsx`) se
  tient hors de la conversation. Il offre quatre réponses :
  - « Utiliser un identifiant enregistré », puis « Confirmer et se connecter » ;
  - saisir un identifiant, avec « Enregistrer dans les mots de passe » ;
  - « Prendre la main pour se connecter » ;
  - « Refuser ».
- **Un identifiant enregistré ne sert que sur son site** (`service.ts:658`).
- **Sur l'ordinateur, trois refus passent avant toute saisie** (`agent-computer/src/sign-in.ts:14-19`) :
  - la page doit être exactement sur le site demandé ;
  - elle doit montrer un formulaire de connexion ;
  - une connexion qui change de site entre le nom d'utilisateur et le mot de passe n'est pas suivie.

  C'est le contrôle contre la page d'hameçonnage. dots le confie à un second modèle ; ici, il est
  déterministe.
- **Le code de vérification** est demandé après le mot de passe, seulement si le site l'exige (statut
  `code_required`).
- **Le modèle ne reçoit que le résultat.** Sans navigateur, c'est `signInToolResult`
  (`service.ts:93-114`), qui dit comment la personne a répondu (`METHOD_WORDS`). La contrainte
  `sign_in_requests_method_check` n'admet que `typed`, `saved` et `takeover`
  (`server/src/db/schema/passwords.ts:92-95`).
- **Le masquage.** Le mot de passe est tapé comme un secret, et les champs sensibles sont masqués
  dans l'instantané, la capture et l'écran en direct (`agent-computer/src/secret-masking.ts`). Mais le
  nom d'utilisateur est rempli sans être marqué (`sign-in.ts:268-270`), et un champ de nom
  d'utilisateur n'est pas dans `SENSITIVE_FIELD_SELECTOR` (`secret-masking.ts:47-55`). L'instantané
  de page suivant peut donc le lire, par exemple après un échec.
- **Le registre** note `computer.sign_in_requested`, `_code_requested`, `_completed`, `_failed` et
  `_cancelled` (`server/src/audit.ts:373-378`). Il dit le site, la demande et la façon de répondre,
  jamais le nom d'utilisateur, le mot de passe ou le code.
- **La demande de connexion n'est pas une action gouvernée.** `computer_request_sign_in` n'est pas
  dans le vocabulaire des règles d'action (`server/src/approvals/rule-vocabulary.ts:55-94`), et
  `gateway.signIn` ne passe pas par leur contrôle (`server/src/computer/gateway.ts:1356-1364`). Ni les
  règles d'action, ni le contrôle du contenu extérieur (`server/src/approvals/outside-content.ts`) ne
  voient le remplissage.

### Quand personne ne regarde

- Un tour sans navigateur suspendu par la demande reprend quand elle reçoit sa réponse
  (`server/src/passwords/resume.ts:23`).
- Le lien vers le formulaire part par `deliveryNotifications`, vers le canal de livraison de la
  conversation (`resume.ts:131-170`). La [spec 09](09-retirer-le-non-retenu.md) ne retient aucun canal en v1. Tchap
  ([#10](https://github.com/wevalue-consulting/escouade/issues/10)) et le courriel
  ([#5](https://github.com/wevalue-consulting/escouade/issues/5)) viendront ensuite.
- **Une demande échue n'est jamais fermée si personne ne la relit.** Elle n'est close qu'au moment où
  on la charge (`service.ts:160-198`). La liste des demandes en attente écarte les demandes échues
  sans les fermer (`store.ts:60`), et aucun balayage ne lit `sign_in_requests`. Une tâche programmée
  dont personne n'ouvre le lien reste donc suspendue sans fin.

### Le navigateur et l'ordinateur

- **Un navigateur par personne et par collègue IA** (`seatOf`, `server/src/computer/computer-key.ts:110-125`),
  sauf pour un collègue IA « isolé ». Celui-ci a son propre ordinateur, partagé par tous ceux qui
  l'utilisent (`computer-key.ts:10-15`).
- **Les collègues IA d'une même personne partagent son ordinateur.** Les connexions restent séparées
  par profil de navigateur, mais une commande de l'un peut lire le disque, donc les profils des autres
  (`computer-key.ts:20-26`).

### Autour

- **`computer_request_secret`** (`headless-tools.ts:261`) demande à la personne de taper un secret
  dans le champ de la page. Rien n'est enregistré.
- **Le refus `sensitive_tool_arguments`** empêche l'argument d'un outil d'application de porter un
  mot de passe ou une clé (`server/src/plugins/plugin-store/calls.ts`, `docs/guide/rssi.md:355-358`).
- **Le guide** ne parle que de la carte de validation pour un mot de passe que le collègue IA taperait
  lui-même : « Je l'ai fait moi-même » ou « Ne pas le faire » (`docs/guide/agents.md`, section
  « Valider ou refuser une action »). Ni le formulaire privé, ni l'écran « Mots de passe », ni la
  capacité de l'administrateur n'y sont décrits.

## Ce qu'on ajoute

### 1. Le nom d'utilisateur masqué (issue 2)

L'ordinateur marque le champ du nom d'utilisateur comme un secret quand il le remplit, comme il le
fait pour le mot de passe (`markElementSecret`). Le marquage tient même après un échec. Un test
vérifie qu'un instantané de page pris après une connexion, réussie ou non, ne contient pas le nom
d'utilisateur.

### 2. La demande échue fermée (issue 3)

Un balayage ferme les demandes échues et reprend le tour qui les attendait, avec le résultat
« expired » que `load` construit déjà. Il le fait sur le modèle du balayage des validations
(`server/src/approvals/resume-sweep.ts`). Une demande ouverte par une consultation qui a rendu la
main est fermée de la même façon.

### 3. L'accord : un identifiant, un site, un collègue IA, une personne (issue 4)

**Dans le formulaire.** Quand la personne confirme un identifiant enregistré, ou en saisit un qu'elle
enregistre, une case lui propose : « Laisser <nom du collègue IA> s'en servir sur <site> sans me
redemander ». La case est décochée par défaut. Elle n'apparaît que si la personne peut donner des
accords (§5) et si le collègue IA peut en recevoir (§4).

**La création.** L'accord est créé par le serveur seulement, après une connexion réussie par le
formulaire. Il est donné pour le collègue IA et la personne de la demande. Aucune route ne crée un
accord à partir d'un `botId` qu'on lui passe. Les conditions de §4 et §5 sont vérifiées côté serveur,
pas seulement en cachant la case.

**Ce qui est gardé.** Un accord relie un identifiant enregistré à un collègue IA, pour la personne qui
l'a donné. Il note sa date de création, sa dernière utilisation, et s'il est suspendu (voir plus
bas). Nom proposé : table `saved_login_grants`, unique par identifiant et collègue IA. Elle demande
une migration.

**À la demande suivante.** Le collègue IA demande une connexion comme aujourd'hui. Dans
`service.request`, commun aux deux chemins, le serveur remplit lui-même, sans ouvrir de formulaire,
si toutes ces conditions sont réunies :

1. le collègue IA et la personne de la demande sont ceux de l'accord ;
2. le site est exactement celui de l'identifiant, en `https` ;
3. cette personne n'a donné à ce collègue IA qu'un accord pour ce site ;
4. l'accord n'est pas suspendu, et aucune autre demande du même collègue IA, pour la même personne et
   le même site, n'est ouverte ;
5. le navigateur est celui de la personne : son siège à elle, ou celui d'un collègue IA isolé dont
   elle est seule utilisatrice (§4) ;
6. les deux capacités sont ouvertes pour la personne, `passwordManager` et celle des accords (§5) ;
7. le collègue IA n'est pas supprimé, la personne peut encore l'utiliser et utiliser l'ordinateur,
   et elle n'est pas retirée de l'instance ;
8. la règle du contenu extérieur le permet (question 3).

Il passe par le même chemin que la confirmation d'un identifiant enregistré (`fill`), avec les trois
refus de l'ordinateur. Le tour continue sans être suspendu. Si une condition manque, le formulaire
s'ouvre comme aujourd'hui.

**Ce qui revient au modèle.** Une valeur de méthode nouvelle dit que la personne a permis à ce
collègue IA de se servir d'un de ses identifiants sur ce site. Nom proposé : `granted`, ajoutée à la
contrainte `sign_in_requests_method_check` dans la même migration. `METHOD_WORDS` reçoit sa phrase.
Le chemin automatique rend `signInToolResult`, jamais la vue de la demande, qui porte les noms
d'utilisateur enregistrés pour le site (`service.ts:229-235`). Dans la conversation ouverte, la vue
rendue au navigateur porte le résultat construit par le serveur, et le navigateur le rend tel quel
au modèle. Nom proposé du champ : `toolResult`.

**Pas de notification.** Une connexion faite par un accord n'envoie rien. La notification ne part que
si le formulaire s'ouvre : pas d'accord, un code demandé, ou un échec.

**Quand il faut encore la personne :**

- **le site exige un code** : la demande passe à `code_required`, et la personne est demandée comme
  aujourd'hui ;
- **la connexion échoue**, par exemple parce que le mot de passe a changé : une seule tentative, puis
  la demande revient au formulaire avec le message d'échec. L'accord est alors suspendu. Il reprend à
  la prochaine connexion réussie par le formulaire pour ce collègue IA et ce site. Ainsi, une tâche
  programmée qui revient chaque matin ne retente pas chaque fois un mot de passe périmé, au risque de
  bloquer le compte.

**Le registre.**

- La connexion par accord est notée `computer.sign_in_completed` (ou `_failed`) avec la méthode
  `granted`, l'accord et l'initiateur du tour (la personne, une tâche programmée, une consultation, un
  relais).
- Deux évènements nouveaux notent un accord donné et un accord retiré. Noms proposés :
  `password.grant_added` et `password.grant_removed`, comme `password.saved`.
- Une suspension est notée avec l'échec qui l'a causée.

### 4. Les collègues IA qui peuvent recevoir un accord

- **Le navigateur doit être celui de la personne.** Un collègue IA isolé que d'autres utilisent ne
  reçoit pas d'accord. Sinon, chacun de ses utilisateurs agirait sur le site au nom de celle qui a
  donné l'accord, dans le seul navigateur de ce collègue IA.
- **Les consignes doivent être sous contrôle.** Proposition (question 2) : les collègues IA que la
  personne a créés, et ceux du paquet de l'instance, dont l'administrateur écrit les consignes et qu'on
  tient pour de confiance. Pas un collègue IA publié par une autre personne.
- **Sous-agents, consultations, relais.** L'accord appartient au collègue IA dont le navigateur se
  connecte, c'est-à-dire celui du siège. Un sous-agent tourne avec le collègue IA de son parent. Une
  consultation tourne avec le spécialiste, un relais avec le collègue IA qui le reçoit. Aucun collègue
  IA ne demande donc au nom d'un autre. L'accord d'un spécialiste sert quand un chef d'équipe le
  consulte : c'est voulu, et le registre nomme l'initiateur.

### 5. Le réglage de l'administrateur

Une capacité nouvelle rejoint `passwordManager` dans `server/src/admin/capabilities.ts`. Elle permet à
une personne de donner des accords. Nom proposé : `savedLoginGrants`. Son libellé suit ceux des
autres capacités (`capabilities.ts:45-103`) ; texte proposé : « Connexions sans redemander ».

- Elle se résout pour chaque personne, comme `passwordManager`, et se lit à chaque remplissage.
- Elle n'a d'effet que si `passwordManager` est ouverte.
- Elle est fermée par défaut (question 1), y compris dans `PERSONAL_CAPABILITIES`
  (`server/src/edition.ts:28`).

### 6. Voir et retirer ses accords

- **L'écran « Mots de passe »** montre, sous chaque identifiant, les collègues IA qui peuvent s'en
  servir. Pour chacun, il indique la dernière utilisation, une suspension éventuelle, et propose un
  bouton « Retirer ». Le retrait vaut tout de suite. Il passe par une suppression, que
  `gate.ts:130-134` laisse passer : on peut retirer un accord même quand la fonction est coupée.
  L'écran montre donc ses accords dans ce cas aussi.
- **Sa description devient** : « Gérez les identifiants de sites web enregistrés. Les collègues IA ne
  voient pas vos mots de passe. Vous choisissez ceux qui peuvent s'en servir sans vous redemander. »
- **Un accord est supprimé** quand l'identifiant est supprimé. Les autres cas sont vérifiés à chaque
  remplissage (condition 7), parce que les suppressions du code sont douces :
  - un collègue IA supprimé garde sa ligne (`server/src/agents/profile-store.ts:967`) ;
  - un collègue IA du paquet peut être rendu avec le même id et de nouvelles consignes
    (`server/src/tenant-package.ts:1596-1612`) ;
  - une personne retirée garde sa ligne (`server/src/people/store.ts:298-313`).

### 7. Le guide

- **`docs/guide/agents.md`** reçoit une section « Mots de passe et connexions ». Elle décrit :
  - le formulaire privé et ses quatre réponses ;
  - le code de vérification ;
  - l'enregistrement d'un identifiant ;
  - l'accord : comment le donner, le retirer, et quand il est suspendu ;
  - ce que le collègue IA voit et ne voit pas.

  Le paragraphe sur le mot de passe dans « Valider ou refuser une action » renvoie vers cette section.
- **`docs/guide/administrateurs.md`** décrit les deux capacités.
- **`docs/guide/rssi.md`** décrit :
  - le chiffrement ;
  - ce que garde le registre ;
  - les trois refus de l'ordinateur ;
  - les conditions de l'accord ;
  - les risques ci-dessous.

L'issue 1 décrit l'existant. Chaque issue suivante met le guide à jour dans le même commit que son
code (CLAUDE.md).

## Autres voies écartées

| Voie | Pourquoi on l'écarte |
|---|---|
| Remplir dès qu'un identifiant est enregistré pour le site, sans accord par collègue IA, comme Grok Bot | La personne ne choisirait plus quel collègue IA se sert de quel identifiant. |
| Un accord par site, valable pour tous les collègues IA | Trop large. Chaque collègue IA a son propre navigateur, et l'accord doit suivre ce découpage. |
| Un gestionnaire dans le nuage (1Password, Bitwarden en ligne, les coffres de ChatGPT ou de Grok) | Les mots de passe sortiraient du déploiement. |
| Un gestionnaire auto-hébergé (Vaultwarden, par le SDK Agent Access de Bitwarden) | Le SDK est encore en alpha, et l'écran « Mots de passe » suffit au pilote (question 5). |
| Un second modèle qui juge la page avant de remplir, comme dots | Le contrôle de l'origine exacte, sur l'ordinateur, est déterministe et plus strict. |
| Donner au modèle un nom à la place du mot de passe, remplacé au dernier moment, comme le `sensitive_data` de Browser Use | Le modèle manipulerait le secret indirectement. Escouade le garde hors du modèle. |
| Faire de la connexion une action gouvernée, soumise aux règles d'action | Une carte de validation avant chaque connexion par accord reviendrait au formulaire. La question 3 traite le risque visé. |

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un courriel, un fichier ou une page piégés, lus pendant une tâche programmée, poussent le collègue IA à se connecter par accord, puis à agir sur le site. Une règle « toujours autoriser » laisserait ensuite passer ses actions. | La question 3 : l'accord ne sert pas après un contenu extérieur venu d'ailleurs que le site. Les actions qui suivent restent soumises aux règles d'action. La connexion et son initiateur sont au registre. |
| La tentative de connexion elle-même : le site la compte et peut alerter la personne. | Une seule tentative par demande, et l'accord suspendu après un échec. |
| Le site redirige vers une fausse page de connexion. | L'ordinateur refuse de remplir hors de l'origine exacte, et ne suit pas un changement de site en cours de connexion (`sign-in.ts:14-19`). Pas d'accord sur une origine `http`. |
| Un collègue IA isolé et partagé rendrait l'accord de l'un utilisable par tous. | Condition 5 : pas d'accord sur un navigateur que d'autres utilisent. Un test le vérifie. |
| La personne qui publie un collègue IA change ses consignes pour qu'il se serve de l'identifiant d'une autre. | Question 2 : pas d'accord pour un collègue IA publié par une autre personne. |
| Une fois connecté, la session reste dans le profil du collègue IA. Un autre collègue IA de la même personne, qui lance des commandes sur son ordinateur, peut la lire (`computer-key.ts:20-26`). Sur le fournisseur `shared`, un seul ordinateur sert tout le déploiement (`server/src/config.ts:1514-1526`). | Rien de nouveau : c'est déjà vrai d'une connexion par le formulaire. Le guide du RSSI le dit, et l'accord rend ces sessions plus fréquentes. Un collègue IA qui doit rester à part est isolé. |
| La personne oublie ce qu'elle a permis. | L'écran montre chaque accord, sa dernière utilisation et sa suspension. Le registre garde chaque usage. |
| La base est volée. | Rien de nouveau : les mots de passe restent chiffrés sous `KEY_ENCRYPTION_KEY`, et la table des accords ne contient aucun secret. |

## Questions ouvertes

1. **La capacité des accords, ouverte ou fermée par défaut ?** Proposition : fermée, comme les autres
   défauts fermés de la spec 08. L'administrateur l'ouvre à qui il veut.
2. **Quels collègues IA peuvent recevoir un accord ?** Proposition : ceux que la personne a créés, et
   ceux du paquet de l'instance, l'administrateur étant tenu pour de confiance. Pas un collègue IA
   publié par une autre personne, puisque celle qui donne l'accord n'en contrôle pas les consignes.
   Autre voie : tout collègue IA que la personne peut utiliser, l'accord tombant quand ses consignes
   changent.
3. **L'accord après un contenu extérieur.** `hasReadOutsideContent` (`outside-content.ts:264`) ne dit
   pas d'où vient le contenu. Or une page du site lui-même compte, et le collègue IA doit l'ouvrir
   avant de demander la connexion. Refuser l'accord dès qu'un contenu extérieur a été lu le rendrait
   donc inutile. Proposition : l'accord ne sert pas quand le tour a lu un courriel, un fichier, la
   réponse d'un sous-agent, un relais, ou une page d'un autre site que celui de l'accord. L'issue 4
   ajoute le site d'origine aux pages lues. Autre voie : l'accord sert toujours, et seules les règles
   d'action protègent la suite.
4. **Les clés d'API et les jetons.** Comment donner une clé au collègue IA pour une commande ou un
   appel réseau, sans qu'il la voie ? Deux voies :
   - la taper dans un champ de page, comme `computer_request_secret`, à partir d'un secret
     enregistré ;
   - la faire ajouter par la sortie réseau de l'ordinateur, pour un seul hôte nommé.

   Sans proposition : à trancher avant d'écrire une spec. Ce n'est pas l'objet de celle-ci.
5. **Le gestionnaire auto-hébergé et les codes lus dans une boîte aux lettres.** Proposition : plus
   tard. Le gestionnaire se rouvre si une administration l'exige. Les codes attendent la messagerie
   du collègue IA (#5) et une règle d'accord du même type.
6. **L'étape.** Proposition :
   - l'issue 1 (le guide de l'existant) avec
     [#191](https://github.com/wevalue-consulting/escouade/issues/191), qui aligne les guides sur le
     code, avant l'homologation ;
   - les issues 2 et 3, qui corrigent deux défauts de l'existant, avant l'homologation ;
   - l'issue 4 au pilote administration.

   À décider par un humain : un agent ne change pas l'ordre du Project.

## Terminé quand

Issue 2 :

- Après une connexion par le formulaire, réussie ou non, l'instantané de page ne contient pas le nom
  d'utilisateur. Vérifié par un test.

Issue 3 :

- Une demande échue est fermée sans que personne la relise, et le tour qui l'attendait reprend avec le
  résultat « expired ». Vérifié par un test.

Issue 4 :

- La capacité ouverte et l'accord donné, une demande de ce collègue IA pour ce site se remplit sans
  formulaire, sans suspendre le tour ni notifier personne. Vérifié par un test, sur les deux chemins
  (sans navigateur et conversation ouverte).
- Le modèle reçoit la phrase de la méthode `granted`, et jamais la vue de la demande. Vérifié par un
  test.
- Le formulaire s'ouvre comme aujourd'hui dans chacun de ces cas, vérifiés par des tests :
  - sans accord ;
  - la capacité fermée par défaut, ou `passwordManager` fermée ;
  - un autre collègue IA ;
  - une autre personne avec le même collègue IA ;
  - un collègue IA isolé que d'autres utilisent ;
  - un collègue IA publié par une autre personne (si la question 2 est tranchée ainsi) ;
  - un autre site, sous-domaine ou `http` compris ;
  - deux accords sur le même site ;
  - un accord suspendu, ou une autre demande ouverte pour le même site ;
  - un contenu extérieur au sens de la question 3 ;
  - un collègue IA supprimé, une personne qui n'y a plus accès, une personne retirée.
- Un échec par accord fait une seule tentative, rouvre le formulaire et suspend l'accord ; une
  connexion réussie par le formulaire le rétablit. Vérifié par des tests.
- Retirer l'accord, y compris capacité fermée, ou supprimer l'identifiant : la demande suivante ouvre
  le formulaire. Vérifié par des tests.
- Ni le résultat de l'outil, ni les lignes du registre, ni les journaux du serveur sur ces chemins ne
  portent le nom d'utilisateur ou le mot de passe. Vérifié par un test qui lit les trois.
- Le registre note l'accord donné, retiré, suspendu, et chaque connexion par accord avec son
  initiateur. Vérifié par un test.
- L'écran « Mots de passe » montre les accords et permet de les retirer. Vérifié par une
  démonstration filmée ou un test de l'app.
- Les pages `agents.md`, `administrateurs.md` et `rssi.md` du guide sont à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`, lot hors lot.

1. **Guide : les Mots de passe tels qu'ils sont** (§7, sans l'accord).
   - Zone sensible : non. Prérequis : aucun.
   - Elle touche `docs/guide/administrateurs.md`, qu'un test lit (CLAUDE.md, « PR de documentation
     seule ») : sa PR passe par la CI, pas par la voie de la documentation seule.
   - Étape proposée : avec #191 (question 6).
   - [#222](https://github.com/wevalue-consulting/escouade/issues/222).
2. **Le nom d'utilisateur masqué après une connexion** (§1).
   - Zone sensible : non. Prérequis : aucun.
   - Étape proposée : avant l'homologation.
   - [#223](https://github.com/wevalue-consulting/escouade/issues/223).
3. **Une demande de connexion échue fermée, et le tour repris** (§2).
   - Zone sensible : non. Prérequis : aucun.
   - Étape proposée : avant l'homologation.
   - [#224](https://github.com/wevalue-consulting/escouade/issues/224).
4. **L'accord de connexion** (§3 à §7).
   - Zone sensible : oui, migration `server/drizzle/`, et `server/src/identity/` si l'issue y touche.
     Une revue de sécurité est demandée en plus, car l'issue touche aux identifiants des personnes.
   - Prérequis : les issues 1, 2 et 3 (#222, #223, #224). Les questions 1 à 3 sont tranchées
     avant de coder.
   - Étape proposée : pilote administration.
   - [#225](https://github.com/wevalue-consulting/escouade/issues/225).
