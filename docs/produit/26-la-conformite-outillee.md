<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 26 · La conformité outillée : les droits des personnes et le règlement sur l'IA

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#765](https://github.com/wevalue-consulting/escouade/issues/765)). Proposée par Yacine,
mainteneur, le même jour, après l'analyse du marché souverain. Le palier, l'étape et le lot
ci-dessous sont des propositions, comme toute la spec. Les faits sur le code sont relevés sur `main`
au commit `e82c4e0`, et les numéros de ligne renvoient à ce commit. Les textes de loi ont été lus le
8 décembre 2026, aux sources données au §7 de « Ce qui existe déjà ».

Palier : D, le premier client, l'administration, l'homologation (proposé). Étape : pilote
administration, avant l'ouverture de l'instance d'un premier client (proposée). Lot : homologation
(proposé).

**Cette spec n'est pas un avis juridique.** Elle donne à une administration les outils pour tenir
ses obligations. Elle ne décide ni la base légale d'un traitement, ni ses durées de conservation, ni
s'il faut une analyse d'impact. Ces choix reviennent à l'administration, sur l'avis de son délégué à
la protection des données. Là où un texte se lit de deux façons, la spec pose une question et ne
tranche pas.

Mots de cette spec :

- **Personne concernée** : la personne dont l'instance garde des données. Ici, d'abord l'agent qui
  se sert d'Escouade. Un usager nommé dans une pièce jointe ou dans un courriel lu par un collègue IA
  en est une aussi. La v1 de cette spec ne le couvre pas (question 12).
- **Responsable du traitement** : l'administration qui ouvre l'instance à ses agents. L'exploitant
  qui l'héberge pour elle peut être son sous-traitant. Escouade, le logiciel, n'est ni l'un ni
  l'autre.
- **Fournisseur, déployeur** : les deux rôles du règlement sur l'IA (article 3, points 3 et 4). Le
  fournisseur développe un système d'IA, ou le fait développer, et le met sur le marché ou en service
  sous son nom. Le déployeur l'utilise sous son autorité. Qui est fournisseur d'une instance
  d'Escouade reste à trancher (question 9).
- **Inventaire** : la liste, tenue dans le code, de chaque endroit où l'instance garde une donnée
  sur une personne, avec ce qu'en font l'export et l'effacement (§1 de « Ce qu'on ajoute »).
- **Effacer** : retirer une donnée de la base, ou vider son contenu. **Supprimer**, à l'écran, ne
  fait aujourd'hui souvent que la cacher (« Ce qui existe déjà », 2).
- **La mention** : la phrase fixe qui dit qu'un document ou un message qui sort d'Escouade a été
  rédigé avec un collègue IA (§5 de « Ce qu'on ajoute »).

## Pourquoi

L'utilisateur visé est l'agent d'une administration de l'État ou d'une collectivité. L'administration
qui lui ouvre Escouade traite ses données, et celles des usagers que ses dossiers citent. Elle doit :

- répondre à une demande d'accès dans le mois, avec une copie des données (RGPD, articles 12 et 15) ;
- effacer quand la personne y a droit, sauf exceptions, dont la mission d'intérêt public (article 17) ;
- tenir son registre des traitements, avec les destinataires et les délais d'effacement (article 30) ;
- faire une analyse d'impact quand le traitement présente un risque élevé (article 35) ;
- depuis le 2 août 2026, dire au public qu'un texte publié pour l'informer a été produit par une IA,
  sauf relecture humaine sous responsabilité éditoriale (règlement sur l'IA, article 50) ;
- depuis le 2 février 2025, prendre des mesures pour que ses agents sachent se servir de l'IA
  (article 4).

Aujourd'hui, Escouade ne l'aide presque pas :

- **rien n'exporte ce que l'instance garde sur une personne.** Seul le registre d'audit s'exporte,
  par un administrateur, filtré par personne, à 5 000 lignes au plus ;
- **« Supprimer » ne fait souvent que cacher.** Une conversation supprimée, ses messages et ses
  pièces jointes restent en base, et rien ne les efface ensuite ;
- **rien n'efface une personne.** Retirer son accès arrête ses sessions et ses tâches, mais garde
  tout le reste ;
- **rien ne dit qu'un document vient d'un collègue IA.** Un document créé dans Docs, un fichier
  déposé dans Fichiers ou un courriel part sans mention ;
- **aucune fiche du registre des traitements**, sauf celle de l'apprentissage, et aucune analyse
  d'impact type.

Les cas qui arrivent : une agente qui quitte son poste et demande ses conversations ; un agent qui
demande l'effacement ; le délégué à la protection des données qui demande la fiche du registre
avant l'ouverture ; une note rédigée avec un collègue IA et publiée sur le site de la collectivité.

## Objectifs et non-objectifs

Objectifs :

- **O1, savoir.** Un inventaire, dans le code, de tout ce que l'instance garde sur une personne. Un
  test échoue quand une table nouvelle qui nomme une personne n'y est pas.
- **O2, exporter.** La personne télécharge elle-même ce que l'instance garde sur elle, en formats
  ouverts, sans rien d'une autre personne.
- **O3, effacer.** Ce qu'on supprime est effacé, après un délai. Un administrateur efface une
  personne, et l'écran dit ce qui reste et pourquoi.
- **O4, dire.** La mention sur ce qui sort d'Escouade rédigé par un collègue IA, posée par le serveur
  et réglée par l'exploitant.
- **O5, documenter.** Une fiche du registre des traitements et une analyse d'impact types, tirées de
  l'inventaire, à compléter par l'administration, rangées avec le dossier de sécurité de #551.

Non-objectifs :

- **Un avis juridique**, et les choix qui reviennent à l'administration : base légale, durées,
  nécessité d'une analyse d'impact.
- **Les durées de conservation de chaque donnée.** Une spec à part, après celle-ci, qui s'appuiera
  sur l'inventaire et sur la purge de l'issue 3 (question 10). Celle-ci ne règle que le délai avant
  l'effacement d'une conversation supprimée.
- **Les usagers cités dans les dossiers.** Chercher un nom dans toutes les conversations et toutes
  les pièces jointes, pour répondre à un usager, est plus tard (question 12).
- **Les copies hors de la base** : sauvegardes ([#738](https://github.com/wevalue-consulting/escouade/issues/738)),
  données envoyées au fournisseur du modèle, collecteur OTLP du registre, journaux du serveur. Le
  guide et l'écran d'effacement les nomment ; la spec ne les efface pas.
- **Les systèmes à haut risque** (annexe III du règlement sur l'IA), par exemple une aide à la
  décision sur une prestation ou un recrutement. Le guide dit de ne pas employer un collègue IA à cela
  sans une analyse à part (question 11).
- **La rectification** (RGPD, article 16) au-delà de ce que les écrans permettent déjà.

## Ce qui existe déjà

### 1. Ce que l'instance garde sur une personne

Toutes ces données sont dans la base PostgreSQL du déploiement, sauf les disques des ordinateurs.

| Donnée | Où | Ce que la personne en fait aujourd'hui |
|---|---|---|
| Compte : adresse, nom, groupes, préférences | `users` (`server/src/db/schema/core.ts:64-88`) | Voit son nom et ses préférences |
| Sessions, avec l'adresse IP et le navigateur | `sessions` (`core.ts:91-100`) | Rien |
| Consignes personnelles | `user_instructions` (`core.ts:201`) | Les modifie |
| Conversations et sujets | `channels` (`core.ts:288`), `channel_memberships` (`core.ts:393`), `channel_threads` (`core.ts:518`), fils `local_threads` et `local_thread_runs` (`server/src/db/schema/threads.ts:40-85`) | Les lit, les supprime (2) |
| Groupes | `group_messages` (`server/src/db/schema/group.ts:37`), `group_bot_threads` (`group.ts:14`) | Idem |
| Messages en attente | `queued_messages` (`server/src/db/schema/file-d-attente.ts:47`) | Les retire |
| Appels vocaux, avec leur transcription | `voice_sessions` (`server/src/db/schema/voice.ts:15-33`) | Rien de plus que la conversation |
| Pièces jointes, octets compris | `attachments` (`core.ts:581`) | Les retire avant l'envoi |
| Mémoire, et ses sources | `personal_memories` (`server/src/db/schema/memory.ts:49`), `memory_sources` (`memory.ts:14`) | Lit, modifie, supprime (2) |
| Apprentissage, et compétences apprises | `apprentissage_*` (`server/src/db/schema/apprentissage.ts:38-148`), `skills` (`server/src/db/schema/plugins.ts:893`) | Voit ses propositions, coupe l'interrupteur |
| Comptes connectés et coffre | `credentials` (`core.ts:431`), `mcp_user_credentials` (`plugins.ts:836`), `identity_links` (`server/src/db/schema/identity.ts:23`) | Se déconnecte (#280) |
| Mots de passe des sites, et accords | `saved_logins`, `saved_login_grants` (`server/src/db/schema/passwords.ts:22`, `:67`) | Les supprime |
| Disque de son ordinateur : profil du navigateur, espace de travail | deux volumes par personne (`supervisor/src/docker.ts:585-606`) | Efface le profil (2) |
| Validations, règles, accords de conversation | `approval_requests`, `approval_rules`, `approval_preferences`, `approval_conversation_grants` (`server/src/db/schema/approvals.ts:21-221`) | Retire une règle ou un accord |
| Tâches : programmées, confiées, objectifs, points de suivi, démonstrations | `routines` (`server/src/db/schema/coworker.ts:107`), `bot_tasks` (`server/src/db/schema/tasks.ts:29`), `responsibilities` (`server/src/db/schema/responsibilities.ts:37`), `proactive_*` (`server/src/db/schema/proactive.ts:39-289`), `work_items` (`server/src/db/schema/work.ts:35`), `demonstrations` (`server/src/db/schema/demonstrations.ts:12`) | Les arrête, les supprime |
| Consommation de jetons | `consommation_jetons` (`server/src/db/schema/consommation.ts:32`), `model_usage` (`server/src/db/schema/admin.ts:147`) | Voit un chiffre dans un refus |
| Canaux de remise : liaisons, appareils, boîtes | `server/src/db/schema/delivery.ts:20-105` | Retire une liaison ou un appareil |
| Collègues IA dont elle est propriétaire | `agent_profiles` (`coworker.ts:30-38`) | Les modifie, les supprime |
| Registre d'audit, et actions de l'ordinateur | `audit_events` (`core.ts:454`), `action_records` (`admin.ts:117`) | Rien : l'administrateur les lit |

Trois de ces tables n'ont pas de clé étrangère vers `users` : les fils (`threads.ts:36-38`, « le
propriétaire serveur n'est pas une personne »), le registre (`core.ts:458-463`, « append-only ») et
les liens d'identité (`server/src/identity/retire.ts:34-36`, voulu pour qu'un compte extérieur reste
refusé). Une suppression de la personne par cascade ne les atteindrait pas.

### 2. Ce que « Supprimer » efface

- **Une conversation est cachée, pas effacée.** La ligne, l'historique et le fil restent ; chaque
  lecture filtre sur `deleted_at` (`core.ts:354-359`). La route pose la date
  (`server/src/channels/routes.ts:981-1015`), puis seuls les fils des sous-agents et des
  consultations sont effacés (`server/src/channels/subthreads.ts:492-529`). Les pièces jointes
  restent, filtrées à la lecture (`server/src/channels/attachments.ts:243-261`), comme les messages
  en attente (`server/src/channels/file-d-attente.ts:369`). Aucune purge de ces lignes n'a été
  trouvée dans `server/src`. Les analyses de l'apprentissage, elles, partent avec la conversation
  (`docs/guide/administrateurs.md:3430`).
- **Le guide ne le dit pas.** Il dit que la conversation « disparaît de votre liste »
  (`docs/guide/agents.md:1072-1088`), ce qui est vrai. Le guide du RSSI dit les messages en attente
  « supprimés avec elle » (`docs/guide/rssi.md:1088-1089`), ce que le code ne fait pas : la ligne
  reste, cachée par le filtre. Ce point n'a pas été vérifié par un essai.
- **Un souvenir supprimé est vidé.** Son texte est effacé ; une ligne vide reste, pour qu'une
  synchronisation ne le ramène pas (`server/src/memory/store.ts:353-372`).
- **« Effacer les données du navigateur »** retire le volume du profil, et garde celui de l'espace de
  travail : « les fichiers qu'on a demandés sont du travail » (`supervisor/src/docker.ts:715-735`).
- **Une proposition d'apprentissage décidée** perd son texte au bout de 30 jours
  (`docs/guide/rssi.md:2962`).
- **Le registre** n'accepte ni modification ni suppression, sauf les lignes plus anciennes que
  `AUDIT_RETENTION_DAYS`. Sans cette variable, il garde tout (`docs/guide/rssi.md:2358-2363`,
  `server/src/audit-retention.ts:1-20`, migration `0007_audit_retention_window.sql`). La protection
  contre le compte de l'application est l'objet de
  [#549](https://github.com/wevalue-consulting/escouade/issues/549).

### 3. Retirer une personne

- **Le retrait de l'accès** ferme les sessions, met l'adresse dans `revoked_access` et met en pause
  les tâches programmées (`server/src/people/store.ts:317-354`, `docs/guide/administrateurs.md:1325-1341`).
- **L'annuaire, par SCIM,** fait de même, puis retire les identifiants des connecteurs et arrête les
  ordinateurs (`server/src/auth/scim.ts:83-120`, `server/src/admin/controls.ts:728-747`). Les liens
  d'identité passent à « à reconnecter » et restent (`server/src/identity/retire.ts:30-38`).
- **Rien n'efface.** Conversations, mémoire, fichiers et volumes restent ; l'arrêt d'un ordinateur
  garde son stockage (`supervisor/src/docker.ts:700-701`). Les tours qui agissaient encore au nom
  d'une personne retirée sont l'objet de [#663](https://github.com/wevalue-consulting/escouade/issues/663).
- **Le seul code qui retire une ligne de `users`** retire une personne que la connexion en cours
  vient de créer, sans compte (`server/src/auth/account-issuer.ts:143-177`). Une suppression ordinaire
  emporterait, par cascade, ce que la personne a fait pour d'autres : ses compétences, même partagées
  (`plugins.ts:904-906`), les attributions de collègues IA d'équipe qu'elle a posées
  (`server/src/db/schema/team-bots.ts:74-76`, [#736](https://github.com/wevalue-consulting/escouade/issues/736)).
  Elle laisserait ses collègues IA sans propriétaire (`coworker.ts:36-38`).

### 4. Ce qui s'exporte

- **Le registre**, par un administrateur, en JSON ou en CSV, avec les filtres de la liste, dont la
  personne (`server/src/app.ts:1143-1192`, `shared/audit-filters.ts:177-178`), à 5 000 lignes au
  plus (`server/src/audit.ts:1622`). #549 lève ce plafond.
- **Un message**, par « Copier » ([#529](https://github.com/wevalue-consulting/escouade/issues/529)).
- **Rien d'autre.** Aucune route n'exporte les conversations, la mémoire ou les fichiers d'une
  personne.

### 5. Ce qui sort d'Escouade rédigé par un collègue IA

| Connecteur | Outil qui écrit | Où |
|---|---|---|
| Messagerie (IMAP et SMTP) | `create_draft`, `send_mail` (aux domaines de l'organisation, sur carte) | `server/src/plugins/messagerie.ts:256`, `:301` |
| Microsoft 365 | `create_draft`, `create_event` | `server/src/plugins/microsoft-graph.ts:157`, `:230` |
| Docs | `create_document` | `server/src/plugins/lasuite-docs.ts:121` |
| Fichiers | `upload_file` | `server/src/plugins/lasuite-drive.ts:205` |
| Grist | `add_records`, `update_records` | `server/src/plugins/grist.ts:172`, `:201` |

Aucun ne porte de mention : la recherche de « généré par », « rédigé par », « produit par une IA »
et de leurs équivalents anglais ne trouve rien dans `server/src`, `shared` et `app/src/lib`.

Une règle par défaut soumet à la personne, à chaque fois, la création d'un événement ou d'un
document Docs et l'écriture dans Grist (`server/src/approvals/always-ask.ts:16-24`) ; l'envoi d'un
courriel aussi (`messagerie.ts:302`). Un brouillon n'y est pas soumis. Un connecteur sait déjà
préparer, avant la carte, le texte tel qu'il partira : la carte montre le nom d'un fichier tel que
Fichiers l'écrira (`server/src/plugins/lasuite-drive.ts:711-720`), et les barres obliques sont
retirées du sujet d'un courriel ou du titre d'un document avant la carte (`docs/guide/agents.md:857-866`,
#412).

### 6. Ce que les documents disent déjà

- **Une fiche du registre des traitements**, pour l'apprentissage seulement
  (`docs/souverainete/apprentissage.md:449-461`) : finalité, base, données, destinataire, durées.
- **Les destinataires**, flux par flux : « Ce qui sort du déploiement » (`docs/guide/rssi.md:9-40`).
  Le fournisseur du modèle reçoit les conversations, les titres et le choix du destinataire.
- **Le dossier de sécurité type**, avec la matrice des flux et les données traitées (catégories,
  lieu, durée, chiffrement), est l'objet de
  [#551](https://github.com/wevalue-consulting/escouade/issues/551). Cette spec ne le refait pas :
  elle y range ses deux documents.

### 7. Ce que demandent les textes

Lus le 8 décembre 2026. Le RGPD sur le site de la CNIL. Le règlement sur l'IA dans sa version
consolidée publiée par la Commission européenne, qui intègre les modifications de l'omnibus numérique
sur l'IA. EUR-Lex refuse les lecteurs automatiques : la référence de l'omnibus au Journal officiel
n'a pas été lue à la source. Des sources secondaires le donnent comme le règlement (UE) 2026/1744,
publié en juillet 2026 : **non vérifié**.

RGPD (règlement (UE) 2016/679) :

- **Article 12, paragraphe 3** : réponse dans un mois, prolongeable de deux. Une demande faite par
  voie électronique reçoit sa réponse sous une forme électronique.
- **Article 15** : confirmation, accès et copie des données, avec les finalités, les destinataires et
  la durée de conservation. La copie ne doit pas porter atteinte aux droits et libertés d'autrui
  (paragraphe 4).
- **Article 17** : effacement dans les meilleurs délais quand un motif du paragraphe 1 s'applique.
  Il ne s'applique pas au traitement nécessaire à une obligation légale ou à une mission d'intérêt
  public (paragraphe 3, point b).
- **Article 20** : la portabilité ne vaut que pour un traitement fondé sur le consentement ou un
  contrat. Elle ne vaut pas pour une mission d'intérêt public (paragraphe 3). L'export de cette spec
  sert donc d'abord le droit d'accès.
- **Article 30** : le registre nomme, entre autres, les finalités, les catégories de personnes et de
  données, les destinataires, et « dans la mesure du possible » les délais d'effacement.
- **Article 35** : analyse d'impact avant un traitement susceptible d'engendrer un risque élevé,
  avec le conseil du délégué à la protection des données. L'autorité de contrôle publie la liste des
  traitements qui en demandent une.

Règlement sur l'IA (règlement (UE) 2024/1689, modifié) :

- **Article 2, paragraphe 12** : un système sous licence libre échappe au règlement, **sauf**
  l'article 5 et l'article 50, entre autres. La licence d'Escouade ne la dispense donc pas de
  l'article 50.
- **Article 4**, modifié par l'omnibus : fournisseurs et déployeurs prennent des mesures pour
  soutenir la maîtrise de l'IA de leur personnel. Le texte précise qu'aucun niveau individuel n'est
  exigé. Applicable depuis le 2 février 2025 (article 113, point a).
- **Article 50, paragraphe 1** (fournisseur) : la personne qui interagit avec un système d'IA en est
  informée, sauf si c'est évident pour une personne raisonnablement attentive.
- **Article 50, paragraphe 2** (fournisseur) : un texte de synthèse est marqué dans un format lisible
  par machine. Ne s'applique pas à une fonction d'aide à l'édition courante qui ne change pas
  substantiellement ce que le déployeur a fourni. L'article 111, paragraphe 4, ajouté par l'omnibus,
  donne jusqu'au **2 décembre 2026** aux systèmes mis sur le marché avant le 2 août 2026.
- **Article 50, paragraphe 4** (déployeur) : un texte publié pour informer le public sur des
  questions d'intérêt public dit qu'il a été généré par une IA. L'obligation tombe quand le texte a
  été relu par un humain, ou soumis à un contrôle éditorial, et qu'une personne en porte la
  responsabilité éditoriale.
- **Article 50, paragraphe 5** : l'information est claire et reconnaissable, au plus tard à la
  première interaction, et accessible.
- **Article 113** : application générale le 2 août 2026, donc l'article 50 depuis cette date. Les
  systèmes à haut risque de l'annexe III suivent le 2 décembre 2027, ceux de l'annexe I le 2 août
  2028, depuis l'omnibus.

## Ce qu'on ajoute

### 1. L'inventaire, tenu par un test (issue 1)

Un module du serveur (`server/src/conformite/inventaire.ts`, nom proposé) liste chaque endroit où
l'instance garde une donnée sur une personne. Pour chacun :

- la **catégorie** : compte, conversation, pièce jointe, mémoire, tâche, compte connecté, ordinateur,
  validation, consommation, registre ;
- la **colonne** qui nomme la personne (`user_id`, `owner_user_id`, `owner_id`, `uploaded_by`,
  `actor_user_id`, `assigned_by`, `created_by`…) ;
- ce que fait **l'export** : exportée, ou non exportée avec sa raison (un secret, la ligne d'une
  autre personne) ;
- ce que fait **l'effacement** : effacée, vidée, gardée avec sa raison (le registre), ou à décider
  avant (un collègue IA publié) ;
- la **durée** de conservation d'aujourd'hui, écrite telle qu'elle est : « sans limite » pour la
  plupart.

Le module liste aussi ce qui est hors de la base : les deux volumes de l'ordinateur, les journaux du
serveur, le collecteur OTLP, les sauvegardes, le fournisseur du modèle, la dictée et l'OCR.

**Un test lit le schéma de la base** (les tables Drizzle) et échoue quand une table a une colonne qui
nomme une personne sans ligne dans l'inventaire. Il échoue aussi quand une ligne de l'inventaire
nomme une table qui n'existe plus. L'export, l'effacement et la fiche du registre lisent ce module :
une table oubliée ne peut pas échapper aux trois sans faire échouer la CI.

### 2. Exporter ses données (issue 2)

**Qui.** La personne, pour elle-même, depuis ses paramètres, dans une section « Mes données » (nom
proposé, à passer au glossaire). L'export par un administrateur pour une personne qui n'a plus
d'accès est au §4.

**Ce qu'il contient.** Tout ce que l'inventaire marque « exportée », pour elle :

- son compte : adresse, nom, groupes, préférences, consignes personnelles ;
- ses conversations avec un collègue IA, sujet par sujet ;
- dans un groupe, ses messages et les réponses à ses messages. **Une ligne d'un autre membre est
  remplacée par un repère fixe** (« Message d'un autre membre »), sans son nom ni son texte
  (RGPD, article 15, paragraphe 4 ; spec 17, G2 ; question 1) ;
- ses pièces jointes, en fichiers d'origine ;
- sa mémoire, ses compétences, ses compétences apprises et ses propositions d'apprentissage ;
- ses tâches programmées, confiées, objectifs et points de suivi, avec leurs réglages ;
- ses validations, ses règles et ses accords ;
- ses comptes connectés et les sites de ses mots de passe : **le nom de l'application ou du site et
  l'identifiant, jamais un jeton ni un mot de passe** ;
- sa consommation, par jour ;
- les lignes du registre où elle agit ou qu'elle vise, avec le masquage de l'export du registre, et
  toute autre personne remplacée par son rôle (« un administrateur ») ;
- **ce qu'elle a supprimé et qui n'est pas encore effacé**, dans un dossier à part, avec sa date
  d'effacement (question 2). Tant que l'issue 3 n'est pas livrée, c'est tout ce qu'elle a supprimé.

**Le format.** Une archive ZIP :

- `LISEZMOI.md` : ce qu'il y a dedans, ce qui n'y est pas et pourquoi, la date, le nom du produit ;
- `donnees.json` : tout, structuré, avec un numéro de version du format ;
- `conversations/` : une conversation par fichier Markdown, lisible sans outil ;
- `pieces-jointes/` : les fichiers d'origine ;
- `registre.csv` : ses lignes du registre.

**Le parcours.** La personne demande l'export. Le serveur le prépare en tâche de fond, dans la file
de travail commune à tous les réplicas. Le fichier est gardé en base, comme les pièces jointes, au
plus 48 heures, puis effacé. Seule la personne le télécharge, depuis une session. Un export à la fois
par personne, un par jour au plus. Le registre inscrit la demande et le téléchargement
(`person.data_exported`, nom proposé) avec le nombre d'éléments par catégorie, jamais leur contenu.

### 3. Ce qu'on supprime est effacé (issue 3)

Une conversation supprimée est effacée après un délai (question 4 : 30 jours, réglable par
`OPENBOT_SUPPRESSION_DELAI_JOURS`, nom proposé ; 0 efface au balayage suivant). Le délai laisse au
RSSI le temps d'un incident, et à un sous-agent encore au travail le temps de finir
(`docs/guide/agents.md:1083-1086`).

L'effacement retire la ligne de la conversation, et avec elle, par cascade, ses membres, ses pièces
jointes, ses messages en attente et ses appels vocaux. Il retire à part ce qui n'a pas de clé
étrangère : les fils (`local_threads`, `local_thread_runs`) et les lignes du groupe. Un seul serveur
balaie, sous un verrou consultatif, comme la purge du registre (`server/src/audit-retention.ts`). Le
registre garde la suppression (`channel.deleted`) et inscrit l'effacement (`channel.purged`, nom
proposé), avec les nombres effacés.

Les guides disent ce qui est vrai : `docs/guide/agents.md` (« Supprimer une conversation ») et la
ligne des messages en attente de `docs/guide/rssi.md:1088-1089`.

### 4. Effacer une personne, et exporter pour elle (issue 4)

**Qui.** Un administrateur, dans Administration, sur une personne dont l'accès est déjà retiré.
Retirer d'abord arrête ce qui écrit encore en son nom (#663).

**Le motif**, choisi dans une liste fixe : demande de la personne (RGPD, article 17) ; départ, fin de
la durée décidée par l'administration ; autre, décidé par le délégué à la protection des données.
Jamais un texte libre, qui porterait des données au registre.

**L'écran avant de confirmer** dit, d'après l'inventaire, ce qui sera effacé et ce qui restera, avec
la raison : le registre, jusqu'à sa durée de conservation, et les copies hors de la base. Il propose
d'abord l'export pour elle.

**Ce qui est effacé** : tout ce que l'inventaire marque « effacée », par une procédure en étapes,
jamais par une suppression de la ligne de `users` (« Ce qui existe déjà », 3) :

- ses conversations dont elle est le seul membre, avec leurs fils ;
- **dans un groupe avec d'autres**, le texte de ses messages et ses pièces jointes, remplacés par
  « Message effacé ». Les réponses des collègues IA restent : elles appartiennent au groupe
  (question 5) ;
- sa mémoire, son apprentissage, ses compétences personnelles et apprises, ses tâches, ses
  validations et ses règles, ses préférences, ses consignes, sa consommation et ses canaux de remise ;
- ses identifiants : révoqués chez le fournisseur par le chemin du retrait, puis retirés du coffre ;
- ses mots de passe des sites et leurs accords ;
- les deux volumes de son ordinateur, profil et espace de travail ;
- son compte : nom, image et préférences vidés ; l'adresse de la ligne remplacée par une adresse
  inerte. La ligne reste, pour que le registre et les tables qui la nomment ne déclenchent aucune
  cascade.

**Ce qui reste, avec sa raison** :

- **le registre**, en ajout seul et protégé (#549), jusqu'à `AUDIT_RETENTION_DAYS` : c'est la preuve
  de ce qui a été fait, et son effacement par personne contredirait sa garantie ;
- **son adresse dans `revoked_access`**, tant que l'accès reste retiré : sans elle, une nouvelle
  connexion ouvrirait un compte neuf (question 6) ;
- **ses liens d'identité**, marqués « à reconnecter », pour la même raison (`retire.ts:34-36`) ;
- **ses collègues IA publiés ou d'équipe** : l'effacement est refusé tant qu'un référent ne les a pas
  repris (spec 22, PR 729). Ses collègues IA privés sont effacés (question 7) ;
- **les attributions qu'elle a posées** pour un collègue IA d'équipe : elles restent, ce qu'il faut
  corriger avant (#736).

La procédure se reprend après une panne sans rien refaire de travers, comme le retrait des liens
d'identité (`retire.ts`). Le registre inscrit `person.erased` (nom proposé), avec le motif et le
nombre d'éléments par catégorie.

**Exporter pour une personne sans accès.** L'administrateur lance l'export du §2 pour une personne
dont l'accès est retiré, avec un motif de la même liste. Il le télécharge une fois, pour le lui
remettre. Le registre le dit. Le guide lui demande de transmettre le fichier sans le lire (question
3).

### 5. La mention (issue 5)

**Ce qui la porte** : ce qu'un collègue IA écrit hors d'Escouade, par un outil du tableau du §5 de
« Ce qui existe déjà ». Par défaut (question 8) :

- un document créé dans Docs : un dernier paragraphe ;
- un fichier déposé dans Fichiers : une dernière ligne pour un texte, et les métadonnées du fichier
  quand son format en a (OpenDocument, Word, PDF ; spec 18 pour les formats) ;
- un courriel ou un brouillon : rien par défaut, car il part aux domaines de l'organisation et n'est
  pas publié ; l'exploitant peut l'ouvrir ;
- Grist : jamais, la mention gâterait les données d'un tableau.

**Le texte** est fixe, en français, avec le nom du produit : « Rédigé avec l'aide d'un collègue IA
(Escouade). » La personne peut l'enlever ensuite dans Docs ou dans le fichier : relire et publier
reste sa responsabilité éditoriale, et l'article 50, paragraphe 4, en tient compte. Le guide le dit.

**Le serveur la pose, pas le modèle.** Le connecteur l'ajoute aux arguments de l'appel avant la carte
de validation, comme il prépare déjà le nom d'un fichier (`lasuite-drive.ts:711-720`) : la carte la
montre, et la personne valide ce qui part vraiment. Un brouillon, qui n'a pas de carte, la porte dans
sa boîte, où la personne le relit avant de l'envoyer. Une consigne au modèle se perdrait.

**Le réglage de l'exploitant** : `OPENBOT_MENTION_IA` (nom proposé) vaut `documents` (défaut),
`documents-et-courriels` ou `aucune`. `aucune` se règle par écrit, et le guide du RSSI dit ce que
l'administration prend alors sur elle.

**Le marquage lisible par machine** (article 50, paragraphe 2) : une propriété dans les métadonnées
des fichiers qui en ont, et un en-tête dans les courriels quand la mention y est ouverte. Rien
d'invisible dans le texte : un caractère que l'écran ne montre pas est justement ce que le serveur
retire de ce que lit un modèle (#381). Qui doit ce marquage, et s'il s'applique, est la question 9.

Les specs 21 (Tchap) et 22 (collègue IA de service) écrivent à des personnes qui ne savent pas
toujours qu'elles lisent un collègue IA : la mention de l'article 50, paragraphe 1, est à leur
charge.

### 6. Le registre des traitements et l'analyse d'impact types (issue 6)

Deux documents dans `docs/securite/`, à côté du dossier de #551, qui renvoient à lui sans le
recopier (`registre-des-traitements-type.md` et `analyse-d-impact-type.md`, noms proposés) :

- **la fiche du registre** (RGPD, article 30), un traitement par finalité : assister les agents
  (conversations, tâches, pièces jointes, mémoire), l'apprentissage (la fiche de
  `apprentissage.md`, déplacée), la dictée, l'OCR. Les catégories de données et les durées viennent
  de l'inventaire ; les destinataires, de « Ce qui sort du déploiement ». Ce que l'administration
  complète est marqué : son nom, son délégué, sa base légale, ses durées ;
- **l'analyse d'impact type** (article 35, paragraphe 7) : la description du traitement, sa
  nécessité, les risques et leurs mesures. Les risques propres à Escouade y sont déjà : un contenu
  extérieur qui pousse un collègue IA à agir, une action faite sans carte, une fuite entre services
  (spec 17), ce qui part au fournisseur du modèle, une réponse fausse reprise sans relecture, et un
  usage pour une décision sur une personne. L'administration décide si l'analyse est requise ;
- **une page du guide, « Avant de s'en servir »** (article 4) : ce qu'un collègue IA fait bien, ce
  qu'il fait mal, ce qu'on relit toujours. L'administration s'en sert comme d'une de ses mesures.
  Escouade ne suit pas qui l'a lue.

Un test échoue si une catégorie de l'inventaire manque à la fiche du registre.

### 7. Les guides

Chaque issue met à jour les guides dans son commit : celui des agents (« Mes données », « Supprimer
une conversation », la mention), celui des administrateurs (effacer une personne, le réglage de la
mention), celui du RSSI (une section « Données personnelles » qui renvoie aux deux documents ; « À
venir » mis à jour).

## Autres voies écartées

- **Exporter par le seul registre.** Il ne contient ni les conversations, ni la mémoire, ni les
  fichiers.
- **Effacer une personne par une suppression de la ligne de `users`.** Les cascades emportent ce
  qu'elle a fait pour d'autres (#736, ses compétences partagées) et laissent ses collègues IA sans
  propriétaire. Les fils, le registre et les liens d'identité, sans clé étrangère, resteraient.
- **Effacer tout de suite à « Supprimer ».** Un membre d'un groupe supprime la conversation pour tous
  (`docs/guide/agents.md:1137-1138`). Le RSSI n'aurait plus rien à lire après un incident.
- **Laisser le modèle écrire la mention**, par une consigne. Il l'oublie ou la change, et la carte
  ne montrerait pas ce que le serveur ajoute ensuite.
- **Un filigrane invisible dans le texte.** Fragile, et contraire à la règle des caractères
  invisibles (#381).
- **Une mention sur chaque courriel par défaut.** Un courriel interne n'est pas « publié pour
  informer le public », et la mention gênerait sans servir l'article 50.
- **Laisser l'administrateur lire les conversations d'une personne** pour répondre à une demande
  d'accès. L'export du §2 le fait sans écran de lecture, et le §4 le limite à une personne sans accès.

## Risques et mesures

| Risque | Mesure |
|---|---|
| L'export livre la ligne d'une autre personne | Le repère fixe dans les groupes ; les autres personnes du registre réduites à leur rôle ; un test à deux personnes dans un groupe |
| Un fichier d'export volé | Téléchargé par la personne seule, depuis sa session ; effacé au bout de 48 heures ; registre |
| Une table nouvelle échappe à l'export ou à l'effacement | Le test de l'inventaire (§1) |
| L'effacement d'une personne emporte des données d'autres | Jamais de suppression de `users` ; #736 et la reprise des collègues IA publiés avant ; un test à deux personnes, l'une effacée, l'autre intacte |
| L'effacement s'arrête au milieu | Une procédure en étapes, qui se reprend ; le registre dit ce qui a été fait |
| La purge efface ce qu'un incident demande | Le délai de 30 jours ; le registre garde la suppression et l'effacement |
| La mention se perd ou ment | Posée par le serveur avant la carte ; un test par connecteur ; aucune mention dans Grist |
| Une lecture du texte de loi fausse | La spec ne tranche pas ; les questions 9 et 11 vont au juriste et au délégué à la protection des données |
| Un gros historique fait un export trop lourd | Tâche de fond, un export par jour ; une taille au-delà de laquelle l'export se coupe en plusieurs fichiers, dite dans `LISEZMOI.md` |

## Questions ouvertes

1. **Les autres membres d'un groupe dans l'export.** Proposition : leurs lignes remplacées par un
   repère fixe, sans nom ni texte ; les réponses des collègues IA à leurs messages, retirées aussi.
2. **Ce qui est supprimé mais pas encore effacé.** Proposition : exporté, dans un dossier à part,
   avec sa date d'effacement. C'est une donnée que l'instance garde encore.
3. **L'export par un administrateur.** Proposition : seulement pour une personne dont l'accès est
   retiré, avec un motif de la liste fixe, téléchargé une fois, inscrit au registre.
4. **Le délai avant l'effacement d'une conversation supprimée.** Proposition : 30 jours, réglable,
   0 pour le balayage suivant.
5. **Les messages d'une personne effacée dans un groupe.** Proposition : leur texte et leurs pièces
   jointes remplacés par « Message effacé » ; les réponses des collègues IA restent.
6. **L'adresse gardée pour refuser la connexion.** Proposition : gardée dans `revoked_access` tant
   que l'accès reste retiré, et le guide le dit. Autre voie : une empreinte de l'adresse, qui touche à
   l'authentification.
7. **Les collègues IA d'une personne effacée.** Proposition : privés, effacés ; publiés ou d'équipe,
   l'effacement est refusé tant qu'un référent ne les a pas repris (spec 22).
8. **Où porter la mention, par défaut.** Proposition : documents de Docs et fichiers de Fichiers,
   oui ; courriels, non ; Grist, jamais.
9. **Qui est fournisseur au sens du règlement sur l'IA, et le marquage lisible par machine
   s'applique-t-il ?** Sans proposition : à trancher par un juriste avant l'issue 5. Pistes à
   vérifier : l'éditeur d'Escouade, ou l'administration qui la met en service sous son nom ;
   l'exception d'aide à l'édition ; la date du 2 décembre 2026, déjà passée, pour un système mis sur
   le marché avant le 2 août 2026.
10. **Les durées de conservation.** Proposition : une spec à part, après celle-ci, appuyée sur
    l'inventaire et la purge de l'issue 3.
11. **Un collègue IA employé pour une décision sur une personne** (prestation, recrutement).
    Proposition : le guide le déconseille et renvoie à l'annexe III, applicable le 2 décembre 2027 ;
    rien dans le produit ne l'empêche en v1.
12. **Les usagers cités dans les conversations.** Proposition : plus tard. En attendant, le guide
    dit à l'administration qu'Escouade ne sait pas chercher un nom dans tout l'historique.
13. **Palier et étape.** Proposition : palier D, étape pilote administration, avant l'ouverture de
    l'instance d'un premier client, pour toutes les issues. L'issue 3 pourrait passer avant : une
    personne qui supprime une conversation croit l'avoir effacée.

## Terminé quand

1. Le test de l'inventaire échoue quand on ajoute au schéma une table avec une colonne `user_id` sans
   ligne d'inventaire, et quand une ligne nomme une table absente. Testé.
2. Une personne exporte ses données : l'archive contient chaque catégorie exportée de l'inventaire,
   `LISEZMOI.md` et `donnees.json` ; aucun jeton, aucun mot de passe. Testé sur une vraie base, avec
   des données dans chaque catégorie.
3. Dans un groupe de deux personnes, l'export de l'une ne contient ni le texte ni le nom de l'autre.
   Testé.
4. Une autre personne, ou la même sans session, ne télécharge pas l'export ; il est effacé au bout de
   48 heures ; le registre inscrit la demande et le téléchargement, sans contenu. Testé.
5. Une conversation supprimée est effacée après le délai, fils, lignes du groupe et pièces jointes
   compris, par un seul serveur ; le registre le dit. Avant le délai, elle est encore là. Testé.
6. L'effacement d'une personne retire tout ce que l'inventaire marque « effacée », garde le registre
   et l'adresse de `revoked_access`, et ne change rien aux données d'une autre personne. Testé sur une
   vraie base, avec deux personnes, et repris après une panne simulée à chaque étape.
7. L'effacement est refusé tant que la personne a un accès, ou un collègue IA publié sans référent.
   Testé.
8. Les deux volumes de l'ordinateur d'une personne effacée sont retirés. Testé dans le banc Docker du
   superviseur.
9. Un document créé dans Docs et un fichier déposé dans Fichiers portent la mention, la carte la
   montre, et `OPENBOT_MENTION_IA=aucune` la retire. Testé pour chaque connecteur.
10. La fiche du registre et l'analyse d'impact types existent dans `docs/securite/` ; un test échoue
    si une catégorie de l'inventaire manque à la fiche.
11. Les guides des agents, des administrateurs et du RSSI le disent, dans les commits de chaque
    issue ; plus aucune phrase n'y dit qu'une donnée cachée est supprimée.

## Découpage en issues

Toutes dans ce dépôt, lot homologation (proposé). Les noms nouveaux (`server/src/conformite/`,
`person.data_exported`, `channel.purged`, `person.erased`, `OPENBOT_SUPPRESSION_DELAI_JOURS`,
`OPENBOT_MENTION_IA`, « Mes données », les noms des documents) sont des propositions que l'issue
confirme.

**Bancs de mutants.** Un banc cherche des passages, chacun présent une seule fois dans son fichier ;
une ligne recopiée ou déplacée fait échouer le contrôle à sec de la CI
(`server/tests/bancs-mutants-a-sec.test.ts`). L'issue qui touche l'un de ces passages met son banc à
jour dans la même PR (`CLAUDE.md`). Ceux que ces issues peuvent toucher :

- `mutants-compte-oauth.ts` : des passages de `server/src/identity/retire.ts`, de
  `server/src/people/store.ts`, de `server/src/plugins/lasuite-docs.ts` (`accountOf`) et de
  `app/src/components/audit/audit-cells.tsx`, à côté desquels un type nouveau du registre s'ajoute ;
- `mutants-consultation.ts` : un passage de `audit-cells.tsx` ;
- `mutants-chaine.ts` : un passage de `server/src/audit-retention.ts` (`if (chainesDesRuns) {`), si
  la purge de l'issue 3 rejoint ce balayage ;
- `mutants-memoire-service.ts` : des passages de `server/src/memory/store.ts`, si l'effacement y
  touche ;
- `mutants-lasuite.ts` et `mutants-lecture-texte.ts` : des passages de `lasuite-docs.ts`, de
  `lasuite-drive.ts` et de `microsoft-graph.ts`, si la mention y touche.

1. **L'inventaire de ce que l'instance garde sur une personne, tenu par un test** (§1). Le guide du
   RSSI, section « Données personnelles ». Palier D, étape pilote administration. Prérequis :
   aucun. Zone sensible : non, il lit le schéma sans le changer. Bancs : aucun.
2. **Exporter ses données** (§2). La route, la tâche de fond, le fichier en base et sa purge, la
   section « Mes données », le type du registre et ses mots. Le guide des agents. Palier D, étape
   pilote administration. Prérequis : issue 1. Zone sensible : **oui**, une migration
   (`server/drizzle/`) pour le fichier d'export. Bancs : `mutants-compte-oauth.ts`,
   `mutants-consultation.ts`, si l'ajout du type touche leurs passages.
3. **Ce qu'on supprime est effacé** (§3). La purge des conversations supprimées après le délai, et
   les deux guides corrigés. Palier D, étape pilote administration (question 13). Prérequis :
   issue 1. Zone sensible : non, sauf si elle ajoute une migration, par exemple un index sur
   `deleted_at`. Banc : `mutants-chaine.ts`, si la purge rejoint le balayage du registre.
4. **Effacer une personne, et exporter pour elle** (§4). La procédure en étapes, l'écran de
   l'administrateur et son motif, les volumes de l'ordinateur, le type du registre. Les guides des
   administrateurs et du RSSI. Palier D, étape pilote administration. Prérequis : issues 1 à 3, #736,
   #663, et la reprise des collègues IA par leurs référents (spec 22). Zone sensible : **oui**, elle
   touche `supervisor/`, `server/src/identity/` et les données des validations. Bancs :
   `mutants-compte-oauth.ts`, `mutants-memoire-service.ts`.
5. **La mention sur ce qui sort d'Escouade** (§5). Les connecteurs Docs, Fichiers, messagerie et
   Microsoft 365, le réglage, les métadonnées. Le guide des agents et celui du RSSI. Palier D, étape
   pilote administration. Prérequis : la question 9 tranchée pour le marquage lisible par machine ;
   la spec 18 pour les formats bureautiques. Zone sensible : non, tant que la mention est posée dans
   le connecteur, avant la carte, sans toucher `server/src/approvals/`. Bancs : `mutants-lasuite.ts`,
   `mutants-lecture-texte.ts`, `mutants-compte-oauth.ts`, si la mention touche leurs passages.
6. **Le registre des traitements et l'analyse d'impact types, et la page « Avant de s'en servir »**
   (§6). Documents, et le test qui les relie à l'inventaire. Palier D, étape pilote administration.
   Prérequis : issue 1, et le dossier de #551. Zone sensible : non. Bancs : aucun.
