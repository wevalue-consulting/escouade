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
- depuis le 2 août 2026, dire au public qu'un texte publié pour l'informer sur des questions
  d'intérêt public a été produit par une IA, sauf relecture humaine sous responsabilité éditoriale
  (règlement sur l'IA, article 50) ;
- depuis le 2 février 2025, prendre des mesures pour soutenir la maîtrise de l'IA de ses agents,
  sans qu'un niveau individuel soit exigé (article 4).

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
  ouverts, sans rien de ce qu'Escouade attribue à une autre personne : ni sa ligne, ni son nom, ni sa
  pièce jointe (§2 dit la limite).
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
| Groupes : les lignes du groupe, et un fil par personne et par collègue IA, qui recopie à chaque tour les 40 dernières lignes du groupe, celles des autres membres comprises | `group_messages` (`server/src/db/schema/group.ts:37`), `group_bot_threads` (`group.ts:14-34`), `groupTurnMessage` (`server/src/channels/group.ts:653-689`) | Idem |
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
| Connexion : comptes du fournisseur d'identité, rôles, retrait | `accounts` (`core.ts:115-155` : jeton d'identité, jetons, mot de passe), `user_roles` (`core.ts:171`), `revoked_access` (`core.ts:256`), `verifications` (`core.ts:162`) | Rien |
| Annuaire | `scim_users`, `scim_subjects`, `scim_identity_tombstones`, `scim_group_members` et les autres tables du module SCIM (`server/src/db/schema/scim.ts`) | Rien : l'annuaire les écrit |
| Autres tables qui la nomment | `identity_link_challenges` (`identity.ts:75`), `sign_in_requests` (`passwords.ts:113`), `recorder_connections` (`server/src/db/schema/recorder.ts:40`), `team_bot_publications` et `team_bot_consents` (`team-bots.ts:23`, `:87`), `shared_use_requests` (`server/src/db/schema/shared-use.ts:92`), `composio_connections`, `brokered_*` et `pending_authorizations` (`plugins.ts:380-728`) | Selon la table |

Ce tableau est un relevé, pas l'inventaire : c'est l'issue 1 qui le rend complet et le fait tenir par
un test (§1 de « Ce qu'on ajoute »).

**Beaucoup de colonnes nomment une personne sans clé étrangère vers `users`.** Les relevés faits à
la main sur le dernier instantané du schéma (`server/drizzle/meta/0103_snapshot.json`) en ont
oublié à chaque fois : cette spec n'en donne pas le nombre, c'est le test de l'issue 1 qui en fait la
liste (§1 de « Ce qu'on ajoute »). Quelques exemples, de quatre sortes :

- **un identifiant** : `local_threads.owner_id`, `audit_events.actor_user_id` et `initiator_id`,
  `action_records.actor_user_id`, `consommation_jetons.user_id`, `model_usage.user_id`,
  `identity_links.user_id`, `pending_authorizations.user_id`, `shared_use_requests.requested_by`,
  `skills.installed_by`, `plugin_grants.granted_by`, `app_access_requests.resolved_by` ;
- **l'adresse en clair** : `components.updated_by` et `component_exclusions.withheld_by` (« An
  email », `server/src/db/schema/components.ts:50`, `:72`), `component_functions.granted_by`
  (`server/src/components/routes.ts:474`), `capability_settings.updated_by`
  (`server/src/admin/routes.ts:244-247`), `mcp_servers.added_by`
  (`server/src/plugins/route-groups/servers.ts:236`), `revoked_access.email` ;
- **du JSON** : `shared_use_requests.proposed_members`, la charge de `audit_events` et celle de
  `work_items`, les identifiants `mcp_user_token` de `credentials` (`core.ts:54-61`) ;
- **l'identité chez un fournisseur** : les `vendor_user_id` de `brokered_*` et de
  `pending_authorizations`.

Certaines le sont exprès : les fils (« le propriétaire serveur n'est pas une personne »,
`threads.ts:36-38`), le registre (`core.ts:458-463`, en ajout seul), les liens d'identité
(`server/src/identity/retire.ts:34-36`, pour qu'un compte extérieur reste refusé) et la
consommation (« Pas de clé étrangère vers `users`, comme `model_usage` »,
`server/src/db/schema/consommation.ts:28`). Une suppression de la personne par cascade n'atteindrait
aucune de ces lignes. À l'inverse, une colonne au nom trompeur ne nomme pas toujours une personne :
`work_items.claimed_by` nomme un réplica.

### 2. Ce que « Supprimer » efface

- **Une conversation est cachée, pas effacée.** La ligne, l'historique et le fil restent ; chaque
  lecture filtre sur `deleted_at` (`core.ts:354-359`). La route pose la date
  (`server/src/channels/routes.ts:981-1015`), puis seuls les fils des sous-agents et des
  consultations sont effacés (`server/src/channels/subthreads.ts:492-529`). Les pièces jointes
  restent, filtrées à la lecture (`server/src/channels/attachments.ts:243-261`), comme les messages
  en attente (`server/src/channels/file-d-attente.ts:369`). Aucune purge de ces lignes n'a été
  trouvée dans `server/src`. Les analyses de l'apprentissage restent aussi : elles ne suivent que
  la ligne du fil, par cascade (`server/src/db/schema/apprentissage.ts:57-58`), et le fil de la
  conversation n'est pas effacé. Les guides des administrateurs et du RSSI disent le contraire
  (`docs/guide/administrateurs.md:3430`, `docs/guide/rssi.md:2962`). Ce point vient de la lecture du
  code, pas d'un essai.
- **Le guide ne le dit pas.** Il dit que la conversation « disparaît de votre liste »
  (`docs/guide/agents.md:1072-1088`), ce qui est vrai. Le guide du RSSI dit les messages en attente
  « supprimés avec elle » (`docs/guide/rssi.md:1088-1089`), ce que le code ne fait pas : la ligne
  reste, cachée par le filtre. Ce point n'a pas été vérifié par un essai. Ces écarts des guides,
  analyses de l'apprentissage comprises, ont leur issue,
  [#770](https://github.com/wevalue-consulting/escouade/issues/770) : elle rend les guides exacts
  d'ici à l'effacement réel de l'issue 3.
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
- **L'annuaire, par SCIM,** met l'adresse dans `revoked_access`, puis retire les identifiants des
  connecteurs et arrête les ordinateurs (`server/src/auth/scim.ts:83-120`,
  `server/src/admin/controls.ts:728-747`). Il ne met pas les tâches programmées en pause : le
  lanceur relit le retrait avant chaque passage et le saute (`docs/guide/administrateurs.md:1330-1336`).
  Un rétablissement par l'annuaire ne lève qu'un retrait posé par l'annuaire, jamais celui d'un
  administrateur (`scim.ts:124-134`). Les liens d'identité passent à « à reconnecter » et restent
  (`server/src/identity/retire.ts:30-38`).
- **Rien n'efface.** Conversations, mémoire, fichiers et volumes restent ; l'arrêt d'un ordinateur
  garde son stockage (`supervisor/src/docker.ts:700-701`). Les tours qui agissaient encore au nom
  d'une personne retirée sont l'objet de [#663](https://github.com/wevalue-consulting/escouade/issues/663).
- **Le seul code qui retire une ligne de `users`** retire une personne que la connexion en cours
  vient de créer, sans compte (`server/src/auth/account-issuer.ts:143-177`). Une suppression ordinaire
  emporterait, par cascade, ce que la personne a fait pour d'autres : ses compétences, même partagées
  (`plugins.ts:904-906`), les attributions de collègues IA d'équipe qu'elle a posées
  (`server/src/db/schema/team-bots.ts:74-76`, [#736](https://github.com/wevalue-consulting/escouade/issues/736)),
  et la publication des collègues IA qu'elle a publiés (`team-bots.ts:28-30`), que la spec 22
  (PR 729) fait réécrire quand un référent reprend le collègue IA. Elle laisserait ses collègues IA
  sans propriétaire (`coworker.ts:36-38`).
- **Le retrait se lit par l'adresse.** Le code reconnaît une personne retirée en cherchant l'adresse
  de sa ligne `users` dans `revoked_access` : à l'ouverture d'une session pour un compte qui existe
  (`server/src/auth/index.ts:840-845`, `:888-900`), dans la liste des personnes, que lit la garde
  des tâches et des décisions (`people/store.ts:239-246`, `server/src/people/ecart.ts:41-43`), à
  « Rétablir » (`people/store.ts:378-389`), dans les droits
  (`server/src/admin/capability-translate.ts:445-452`) et dans les accords des mots de passe
  (`server/src/passwords/grants.ts:280-292`). À la création d'un compte, c'est l'adresse donnée par
  le fournisseur qui est cherchée (`auth/index.ts:796`). Better Auth, lui, retrouve le compte d'une
  personne qui revient par l'émetteur et l'identité que donne ProConnect, dans `accounts`
  (`server/src/auth/account-issuer.ts:8-16`), et la configuration de ProConnect ne réécrit pas la
  ligne `users` à la connexion.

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
document Docs, le dépôt d'un fichier dans Fichiers, l'écriture dans Grist et l'envoi d'un courriel.
La liste vit dans l'entrée du catalogue de chaque connecteur (`alwaysAsk`,
`server/src/plugins/catalogue.ts:1049`, `:1108`, `:1165`, `:1210`, `:1264`), que lit
`server/src/approvals/always-ask.ts`. Un brouillon n'y est pas soumis. `upload_file` ne dépose que
du texte, un fichier `.md`, `.txt` ou `.csv` (`lasuite-drive.ts:205-206`). Un connecteur sait déjà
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

Lus le 8 décembre 2026, sans compte :

- le RGPD sur le site de la CNIL, dont le chapitre 3 pour les droits des personnes
  (<https://www.cnil.fr/fr/reglement-europeen-protection-donnees/chapitre3>) ;
- le règlement sur l'IA dans sa version consolidée publiée par la Commission européenne, qui intègre
  les modifications de l'omnibus numérique sur l'IA, sur l'AI Act Service Desk
  (<https://ai-act-service-desk.ec.europa.eu/en/ai-act/article-50> pour l'article 50) ;
- la référence de l'omnibus dans le rectificatif du Conseil `ST 13206/26` du 22 septembre 2026
  (<https://data.consilium.europa.eu/doc/document/ST-13206-2026-INIT/en/pdf>) : règlement (UE)
  2026/1744 du Parlement européen et du Conseil du 8 juillet 2026, Journal officiel L 2026/1744 du
  24 juillet 2026. Ce rectificatif ne corrige que la version allemande d'un article sans rapport
  avec cette spec.

EUR-Lex refuse les lecteurs automatiques : aucun texte n'y a été lu.

RGPD (règlement (UE) 2016/679) :

- **Article 12, paragraphe 3** : réponse dans un mois, prolongeable de deux. Une demande faite par
  voie électronique reçoit sa réponse par voie électronique lorsque cela est possible, sauf si la
  personne demande autre chose.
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
  par machine. L'obligation ne s'applique pas, entre autres, dans deux cas distincts : quand le
  système exerce une fonction d'assistance pour la mise en forme standard, **ou** quand il ne
  modifie pas de manière substantielle les données fournies par le déployeur, ni leur sens.
  L'article 111, paragraphe 4, ajouté par l'omnibus, donne jusqu'au **2 décembre 2026** aux
  systèmes mis sur le marché avant le 2 août 2026.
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
- la **colonne** qui nomme la personne, et comment : par son identifiant, par son adresse en clair,
  dans du JSON, ou par son identité chez un fournisseur ;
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

**La liste vient du test, pas d'un relevé à la main.** Une clé étrangère ne suffit pas à reconnaître
une colonne qui nomme une personne, et un relevé à la main en oublie (« Ce qui existe déjà », 1). Le
test retient toute colonne qui remplit l'une de ces conditions :

- elle a une clé étrangère vers `users.id` ;
- son nom désigne une personne : il finit par `_by`, `_email` ou `user_id`, ou il vaut `email`,
  `owner_id`, `initiator_id` ou `*_members` ;
- son contenu en désigne une : une adresse ou un identifiant de personne dans du JSON
  (`shared_use_requests.proposed_members`, la charge de `audit_events` et de `work_items`), une
  identité chez un fournisseur (`vendor_user_id`), un identifiant `mcp_user_token` de
  `credentials`. Ces colonnes-là sont nommées une à une dans le test, qui ne peut pas lire un
  contenu : une revue complète la liste quand une table de ce genre s'ajoute.

Chaque colonne retenue a sa ligne dans l'inventaire, ou figure dans une liste des colonnes qui ne
nomment pas une personne, avec sa raison : `work_items.claimed_by` nomme un réplica. Le test échoue
sinon. Il retient de même les colonnes qui nomment un fil (`thread_id`), sans clé étrangère pour la
plupart : la purge et l'effacement retrouvent les fils par elles.

### 2. Exporter ses données (issue 2)

**Qui.** La personne, pour elle-même, depuis ses paramètres, dans une section « Mes données » (nom
proposé, à passer au glossaire). L'export par un administrateur pour une personne qui n'a plus
d'accès est au §4.

**Ce qu'il contient.** Tout ce que l'inventaire marque « exportée », pour elle :

- son compte : adresse, nom, groupes, préférences, consignes personnelles ;
- ses conversations avec un collègue IA, sujet par sujet ;
- un groupe, **depuis ses lignes (`group_messages`) seules** : ses messages et les réponses à ses
  messages. **Une ligne d'un autre membre est remplacée par un repère fixe** (« Message d'un autre
  membre »), sans son nom ni son texte (RGPD, article 15, paragraphe 4 ; spec 17, G2 ; question 1).
  **Ses fils de groupe ne sont jamais exportés**, ni les fils des sous-agents et des consultations
  lancés depuis un tour de groupe : chaque tour y recopie les 40 dernières lignes du groupe, celles
  des autres membres comprises (`server/src/channels/group.ts:653-689`). L'inventaire les marque
  « non exportée », avec cette raison ;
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

**Ce que l'export ne retire pas.** Il retire ce qu'Escouade attribue à une autre personne : sa
ligne, son nom, sa pièce jointe. Il ne réécrit aucun texte. Ses propres messages, et la réponse d'un
collègue IA à ses messages, écrite avec tout le groupe sous les yeux, peuvent nommer ou citer un
autre membre. Une conversation avec un collègue IA peut aussi citer un courriel ou un document qui
nomme quelqu'un. `LISEZMOI.md` et le guide le disent. Si l'article 15, paragraphe 4, demande
davantage dans un cas donné, c'est à l'administration de le dire, sur l'avis de son délégué à la
protection des données ; l'outil ne tranche pas (question 1).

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

L'effacement se fait dans cet ordre :

1. **Les fils, d'abord retirés de la mémoire du runner, puis de la base**, comme le fait déjà la
   purge des fils de sous-agents (`discardOwned`, `server/src/channels/subthreads.ts:414-415`) : un
   fil encore en mémoire serait sinon réécrit. Ils n'ont pas de clé étrangère vers la conversation et
   sont visés à part : le fil de la conversation dans `local_threads`, et ceux des collègues IA d'un
   groupe, que `group_bot_threads.thread_id` nomme sans clé étrangère (`group.ts:24`). Leurs
   `local_thread_runs` et leurs analyses de l'apprentissage suivent par cascade (`threads.ts:62-64`,
   `apprentissage.ts:57-58`).
2. **Ce qui nomme ces fils sans clé étrangère et garde le texte de la conversation.** Les demandes
   de validation de ces fils : leur action, avec ses arguments (le texte d'un courriel ou d'un
   document), et le résultat de l'outil sont dans du JSON (`approval_requests`,
   `server/src/db/schema/approvals.ts:90-106`, `server/src/approvals/types.ts:228-235`). Les accords
   de conversation qui nomment ces fils (`approval_conversation_grants.thread_id`, `approvals.ts:224`)
   partent avec elles. Les propositions d'apprentissage encore en attente qui viennent de la
   conversation : la cascade ne fait que les détacher (`set null`) et garde leur titre, leur résumé et
   leurs consignes (`apprentissage.ts:105-110`). Une proposition décidée suit sa règle d'aujourd'hui,
   son texte effacé au bout de 30 jours, et une compétence apprise reste à la personne.
3. **La ligne de la conversation**, et avec elle, par cascade : ses membres, ses pièces jointes, ses
   messages en attente, ses appels vocaux, les lignes du groupe (`group_messages` et
   `group_bot_threads`, `group.ts:20-22`, `:41-43`), sa tâche confiée (`bot_tasks`, une par
   conversation, `tasks.ts:39-41`) et ses lignes de remise (`delivery.ts:19-29`).

La consommation garde l'identifiant du fil (`consommation_jetons.thread_id`, `model_usage.thread_id`),
qui ne nomme plus rien : c'est un relevé de coût, sans texte.

**Plusieurs réplicas.** `forgetThreads` ne vide que la mémoire du serveur qui balaie
(`server/src/runtime/postgres-agent-runner.ts:590-596`). Un autre réplica peut garder le fil en
mémoire, mais n'écrit un fil qu'à la fin d'un tour (`threads.ts:31-33`). L'issue vérifie qu'aucun
tour ne part dans une conversation supprimée, chaque lecture filtrant sur `deleted_at`
(`core.ts:354-359`), et le délai couvre un sous-agent encore au travail. Un test à deux réplicas le
tient.

Les tâches programmées, les objectifs et les points de suivi gardent un `channel_id` sans clé
étrangère (`coworker.ts:121`, `responsibilities.ts:47`, `proactive.ts:49`), pour qu'une conversation
disparue ne les cache pas. Les tâches programmées lisent déjà une conversation absente comme une
conversation supprimée (`server/src/routines/store.ts:914-918`, `:985`). L'issue vérifie que les
objectifs et les points de suivi font de même, et un test le tient.

Un seul serveur balaie, sous un verrou consultatif, comme la purge du registre
(`server/src/audit-retention.ts`). Le registre garde la suppression (`channel.deleted`) et inscrit
l'effacement (`channel.purged`, nom proposé), avec les nombres effacés.

Les guides disent ce qui est vrai : `docs/guide/agents.md` (« Supprimer une conversation ») et la
ligne des messages en attente de `docs/guide/rssi.md:1088-1089`, que #770 aura rendus exacts pour
ce qui reste avant la purge.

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

- ses conversations dont elle est le seul membre, effacées comme au §3, fils compris ;
- **ses fils hors d'une conversation** : celui de chaque passage d'un point de suivi, où passe le
  courrier lu (`proactive_runs.thread_id`, `server/src/db/schema/proactive.ts:35-37`, `:191`), ceux
  de ses objectifs (`responsibilities.thread_id`) et des sous-agents lancés en son nom, et les autres
  que l'inventaire nomme. Ils sont retrouvés par les colonnes qui les nomment, car
  `local_threads.owner_id` n'est pas toujours elle (le propriétaire serveur, `threads.ts:36-38`), et
  effacés comme au §3, mémoire du runner d'abord ;
- **dans un groupe avec d'autres** : ses fils de groupe, un par collègue IA (`group_bot_threads` à
  son nom), effacés comme au §3 ; le texte de ses messages et ses pièces jointes, remplacés par
  « Message effacé ». Les réponses des collègues IA restent : elles appartiennent au groupe
  (question 5) ;
- sa mémoire, son apprentissage, ses compétences personnelles et apprises, ses tâches, ses
  validations (leurs arguments et leurs résultats compris) et ses règles, ses préférences, ses
  consignes et ses canaux de remise ;
- ses demandes en cours (`pending_authorizations`, `identity_link_challenges`, les
  `shared_use_requests` qu'elle a faites), visées une à une : elles n'ont pas de clé étrangère vers
  `users` (« Ce qui existe déjà », 1) ;
- **son adresse, là où une colonne la garde en clair** au lieu de son identifiant :
  `components.updated_by`, `component_exclusions.withheld_by`, `component_functions.granted_by`,
  `capability_settings.updated_by`, `mcp_servers.added_by`, et les autres que le test de
  l'inventaire trouve. Elle y est remplacée par l'adresse inerte. Les colonnes qui gardent son
  identifiant le gardent : il ne nomme plus que la ligne effacée ;
- ses fiches de l'annuaire : `scim_users`, `scim_subjects`, `scim_group_members` et sa fiche de
  `scim_identity_tombstones`. Le module SCIM 1.7.1 garde cette dernière, avec le profil, quand
  l'annuaire supprime une personne. Si l'annuaire la recrée sous le même identifiant externe, le
  module la rattache à l'ancienne ligne et y réécrit l'adresse et le nom (`resolveUser`, action
  `link`, puis `updateManagedBetterAuthUser`, dans `@better-auth/scim`). Sans elle, une recréation
  passe par la création d'un compte, que l'adresse réelle doit faire refuser : le critère 12 le
  vérifie ;
- ses identifiants : révoqués chez le fournisseur par le chemin du retrait, puis retirés du coffre ;
- ses mots de passe des sites et leurs accords ;
- les deux volumes de son ordinateur, profil et espace de travail, et ceux des ordinateurs dédiés de
  ses collègues IA « Isolés » privés, effacés avec eux (question 7 ;
  `docs/guide/administrateurs.md:3135-3137`) ;
- **ses comptes de connexion** : ses lignes de `accounts` (`core.ts:115-155`), qui gardent le jeton
  d'identité donné par ProConnect, avec son nom et son adresse, les jetons et un éventuel mot de
  passe ; ses rôles (`user_roles`) ; ses lignes de `verifications` ;
- son compte : nom, image et préférences vidés ; l'adresse de la ligne remplacée par une adresse
  inerte, en minuscules, propre à la ligne, sous le domaine réservé `invalid`. Les minuscules
  comptent : la liste des personnes joint `revoked_access.email` à `lower(users.email)`
  (`people/store.ts:244-247`), les droits les comparent telles quelles (`capability-translate.ts:449`).
  La ligne reste, pour que le registre et les tables qui la nomment ne déclenchent aucune cascade.

**Une personne effacée reste refusée.** Le retrait se lit par l'adresse de la ligne `users` (« Ce
qui existe déjà », 3). Remplacer cette adresse, seule, ferait d'une personne effacée une personne qui
n'est plus retirée : l'écran la montrerait « non retirée », et la garde des tâches et des décisions
la laisserait passer. Si ses lignes de `accounts` restaient, elle reviendrait par ProConnect sur sa
ligne `users`, avec une adresse que `revoked_access` ne connaît pas, et sa session s'ouvrirait.
D'où trois gestes, dans la même transaction que le changement d'adresse :

- **ses lignes de `accounts` sont retirées.** Better Auth ne retrouve plus son compte et passe par
  la création d'un compte, que l'adresse réelle, gardée dans `revoked_access`, fait refuser
  (`auth/index.ts:796`) ;
- **l'adresse inerte est inscrite elle aussi dans `revoked_access`**, au nom de l'administrateur qui
  efface. Toutes les lectures du retrait voient la ligne retirée, sans être changées. L'annuaire ne
  lève pas ce retrait, qui n'est pas le sien (`scim.ts:124-134`). L'adresse réelle y est réinscrite
  au même nom, pour la même raison ;
- **une marque est posée sur la ligne** (`users.erased_at`, nom proposé, une migration). L'écran des
  personnes montre « Effacée » au lieu de « Retirée », et « Rétablir » est refusé sur une personne
  effacée (`people/store.ts:378-389`).

**Ce qui reste, avec sa raison** :

- **le registre**, en ajout seul et protégé (#549), jusqu'à `AUDIT_RETENTION_DAYS` : c'est la preuve
  de ce qui a été fait, et son effacement par personne contredirait sa garantie ;
- **son adresse réelle et l'adresse inerte dans `revoked_access`**, tant que l'accès reste retiré :
  sans elles, une nouvelle connexion ouvrirait un compte neuf, ou rouvrirait l'ancien (question 6) ;
- **ses liens d'identité**, marqués « à reconnecter », pour la même raison (`retire.ts:34-36`) ;
- **les actions de l'ordinateur** (`action_records`), jusqu'à leurs 90 jours : elles ont leur
  interrupteur et leur conservation à elles (`server/src/db/schema/admin.ts:110-116`), et servent de
  preuve comme le registre ;
- **sa consommation** (`consommation_jetons`, `model_usage`) : un relevé de coût survit à la fiche
  (`consommation.ts:28`), et l'administration en tire ses totaux. Elle ne nomme plus que la ligne
  effacée, par son identifiant ;
- **ses messages cités dans les fils de groupe des autres membres** : chaque tour d'un autre membre
  a recopié les dernières lignes du groupe dans son fil (`channels/group.ts:653-689`). Ces fils sont
  les conversations des autres membres ; les réécrire changerait ce que leurs collègues IA ont lu.
  L'écran le dit (question 5) ;
- **ses collègues IA publiés ou d'équipe** : l'effacement est refusé tant qu'un référent ne les a pas
  repris (spec 22, [PR 729](https://github.com/wevalue-consulting/escouade/pull/729)). Ses
  collègues IA privés sont effacés (question 7) ;
- **les attributions qu'elle a posées** pour un collègue IA d'équipe : elles restent, ce qu'il faut
  corriger avant (#736).

La procédure se reprend après une panne sans rien refaire de travers, comme le retrait des liens
d'identité (`retire.ts`). Elle garde en base l'étape atteinte, avec la marque : la même migration.
Le registre inscrit `person.erased` (nom proposé), avec le motif et le nombre d'éléments par
catégorie.

**Exporter pour une personne sans accès.** L'administrateur lance l'export du §2 pour une personne
dont l'accès est retiré, avec un motif de la même liste. Il le télécharge une fois, pour le lui
remettre. Le registre le dit. Le guide lui demande de transmettre le fichier sans le lire (question
3).

### 5. La mention (issues 5a et 5b)

**Ce qui peut la porter** : ce qu'un collègue IA écrit hors d'Escouade, par un outil du tableau du
§5 de « Ce qui existe déjà », quand l'exploitant l'ouvre :

- un document créé dans Docs : un dernier paragraphe ;
- un fichier `.md` ou `.txt` déposé dans Fichiers : une dernière ligne. `upload_file` ne dépose
  aujourd'hui que ces deux textes et le `.csv` ;
- un document rendu par la spec 18 ([PR 733](https://github.com/wevalue-consulting/escouade/pull/733)) :
  son pied de page, dans le modèle de document ;
- un courriel, un brouillon ou le corps d'une invitation (`create_event`) : seulement quand
  l'exploitant l'ouvre aussi aux courriels ;
- un `.csv` déposé dans Fichiers, et Grist : jamais, car une ligne de plus gâterait le tableau.

**Coupée par défaut, comme dans la spec 18.** La spec 18 (PR 733, question 8) propose une mention
visible coupée par défaut dans les documents qu'elle rend, que l'exploitant active dans le modèle de
document : l'agent relit et signe ce qu'il reprend. Cette spec s'y aligne (question 8). **Un seul
réglage de l'exploitant**, `OPENBOT_MENTION_IA` (nom proposé), vaut `aucune` (défaut), `documents`
ou `documents-et-courriels`, et décide pour Docs, Fichiers et les documents rendus par la spec 18 :
un `.docx` rendu puis déposé dans Fichiers suit le même réglage, sans mention en double. Le guide du
RSSI dit quand l'ouvrir : quand des textes rédigés avec un collègue IA sont publiés pour informer le
public sur des questions d'intérêt public sans relecture sous la responsabilité éditoriale d'une
personne (article 50, paragraphe 4). Un courriel part à un collègue, et la mention n'y servirait
pas l'article 50 : d'où le troisième niveau.

**Le texte** est fixe, en français, avec le nom du produit tel que l'instance le règle
(`productName()`, spec 10) : « Rédigé avec l'aide d'un collègue IA (<nom du produit>). » La personne
peut l'enlever ensuite dans Docs ou dans le fichier : relire et publier reste sa responsabilité
éditoriale, et l'article 50, paragraphe 4, en tient compte. Le guide le dit.

**Le serveur la pose, pas le modèle.** Le connecteur l'ajoute aux arguments de l'appel avant la carte
de validation, comme il prépare déjà le nom d'un fichier (`lasuite-drive.ts:711-720`) : la carte la
montre, et la personne valide ce qui part vraiment. Un brouillon, qui n'a pas de carte, la porte dans
sa boîte, où la personne le relit avant de l'envoyer. Une consigne au modèle se perdrait.

**Ce que la mention ne couvre pas.** Ce qu'un collègue IA tape dans un site par le navigateur de son
ordinateur, et ce qu'il écrit par une application MCP que l'administrateur a ajoutée : le serveur ne
voit pas partir un document, seulement des gestes ou un appel qu'il ne sait pas lire. Or le chemin
le plus direct vers le site d'une collectivité peut être son outil de publication, dans le
navigateur. Le guide des agents et la table des risques le disent : relire avant de publier reste la
règle.

**La mention visible et le marquage lisible par machine sont deux issues.** La mention visible
(issue 5a) sert l'article 50, paragraphe 4, qui vise le déployeur : elle n'attend pas la question 9.

**Le marquage lisible par machine** (article 50, paragraphe 2, issue 5b) : une propriété dans les
métadonnées des fichiers qui en ont, **toujours**, comme la spec 18 le propose pour les documents
qu'elle rend ; elle ne change pas le texte et ne gêne personne. Un en-tête dans les courriels quand
la mention y est ouverte. Rien d'invisible dans le texte : un caractère que l'écran ne montre pas est
justement ce que le serveur retire de ce que lit un modèle (#381). Si l'article 50, paragraphe 2,
demande davantage, et qui le doit, est la question 9 : l'issue 5b l'attend pour ce qui va au-delà de
la propriété.

Les specs 21 (prévenir par courriel et dans Tchap,
[PR 731](https://github.com/wevalue-consulting/escouade/pull/731)) et 22 (collègue IA de service,
[PR 729](https://github.com/wevalue-consulting/escouade/pull/729)) écrivent à des personnes qui ne savent pas toujours qu'elles lisent un collègue IA : la mention de
l'article 50, paragraphe 1, est à leur charge.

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
  qu'elle a fait pour d'autres (#736, ses compétences partagées, ses publications) et laissent ses
  collègues IA sans propriétaire. Les lignes sans clé étrangère vers `users` (« Ce qui existe
  déjà », 1) resteraient. Et son adresse, ôtée de `users`, ne serait plus reconnue comme retirée.
- **Remplacer l'adresse sans toucher à `accounts`.** La personne effacée reviendrait par ProConnect
  sur sa ligne, que plus rien ne reconnaîtrait comme retirée (§4).
- **Effacer tout de suite à « Supprimer ».** Un membre d'un groupe supprime la conversation pour tous
  (`docs/guide/agents.md:1137-1138`). Le RSSI n'aurait plus rien à lire après un incident.
- **Laisser le modèle écrire la mention**, par une consigne. Il l'oublie ou la change, et la carte
  ne montrerait pas ce que le serveur ajoute ensuite.
- **Un filigrane invisible dans le texte.** Fragile, et contraire à la règle des caractères
  invisibles (#381).
- **Une mention sur chaque courriel par défaut.** Un courriel interne n'est pas « publié pour
  informer le public », et la mention gênerait sans servir l'article 50.
- **Une mention visible allumée par défaut sur Docs et Fichiers**, comme le proposait la première
  version de cette spec. Elle contredirait la spec 18 (PR 733, question 8) pour le même geste, et la
  personne l'enlèverait presque toujours après sa relecture, qui lève déjà l'obligation de
  l'article 50, paragraphe 4. Elle reste la voie à prendre si l'administration publie sans relecture :
  le réglage l'ouvre.
- **Exporter ses fils de groupe.** Chaque tour y recopie les lignes des autres membres.
- **Réécrire les fils de groupe des autres membres** pour en retirer les messages d'une personne
  effacée. Ce sont leurs conversations, et un fil réécrit ne dirait plus ce que leur collègue IA a
  lu.
- **Laisser l'administrateur lire les conversations d'une personne** pour répondre à une demande
  d'accès. L'export du §2 le fait sans écran de lecture, et le §4 le limite à une personne sans accès.

## Risques et mesures

| Risque | Mesure |
|---|---|
| L'export livre la ligne d'une autre personne | Le groupe exporté depuis ses lignes seules, jamais depuis les fils de groupe ; le repère fixe ; les autres personnes du registre réduites à leur rôle ; un test à deux personnes dans un groupe, l'autre écrivant avant le tour |
| L'export livre un texte qui cite une autre personne | Il ne réécrit aucun texte : `LISEZMOI.md` et le guide le disent ; l'administration décide d'un cas particulier (question 1) |
| Un fichier d'export volé | Téléchargé par la personne seule, depuis sa session ; effacé au bout de 48 heures ; registre |
| Une table nouvelle échappe à l'export ou à l'effacement | Le test de l'inventaire (§1) |
| L'effacement d'une personne emporte des données d'autres | Jamais de suppression de `users` ; #736 et la reprise des collègues IA publiés avant ; un test à deux personnes, l'une effacée, l'autre intacte |
| L'effacement s'arrête au milieu | Une procédure en étapes, qui se reprend, son étape gardée en base ; le registre dit ce qui a été fait |
| Une personne effacée revient par ProConnect | Ses lignes de `accounts` retirées ; l'adresse réelle et l'adresse inerte dans `revoked_access` ; la marque sur la ligne ; un test de retour par ProConnect |
| La purge efface un fil qu'un tour réécrit | Le fil retiré de la mémoire du runner avant la base, comme `discardOwned` ; aucun tour dans une conversation supprimée ; un test à deux réplicas |
| L'adresse réelle d'une personne effacée reste dans une colonne qui la garde en clair | Le test de l'inventaire trouve ces colonnes ; l'effacement y met l'adresse inerte ; un test sur un administrateur effacé |
| La purge efface ce qu'un incident demande | Le délai de 30 jours ; le registre garde la suppression et l'effacement |
| La mention se perd ou ment | Posée par le serveur avant la carte ; un test par connecteur ; aucune mention dans Grist ni dans un `.csv` |
| Un texte part par un chemin que la mention ne couvre pas | Le navigateur de l'ordinateur et les applications MCP ajoutées ne la portent pas : le guide le dit, et la relecture avant publication reste la règle |
| Une lecture du texte de loi fausse | La spec ne tranche pas ; les questions 9 et 11 vont au juriste et au délégué à la protection des données |
| Un gros historique fait un export trop lourd | Tâche de fond, un export par jour ; une taille au-delà de laquelle l'export se coupe en plusieurs fichiers, dite dans `LISEZMOI.md` |

## Questions ouvertes

1. **Les autres membres d'un groupe dans l'export.** Proposition : le groupe exporté depuis ses
   lignes seules, jamais depuis les fils de groupe ; les lignes des autres membres remplacées par un
   repère fixe, sans nom ni texte ; les réponses des collègues IA à leurs messages, retirées aussi.
   Aucun texte n'est réécrit : ses propres messages et les réponses à ses messages peuvent nommer
   ou citer un autre membre, et l'archive le dit. Un cas où l'article 15, paragraphe 4, demanderait
   davantage se tranche par l'administration, sur l'avis de son délégué.
2. **Ce qui est supprimé mais pas encore effacé.** Proposition : exporté, dans un dossier à part,
   avec sa date d'effacement. C'est une donnée que l'instance garde encore.
3. **L'export par un administrateur.** Proposition : seulement pour une personne dont l'accès est
   retiré, avec un motif de la liste fixe, téléchargé une fois, inscrit au registre.
4. **Le délai avant l'effacement d'une conversation supprimée.** Proposition : 30 jours, réglable,
   0 pour le balayage suivant.
5. **Les messages d'une personne effacée dans un groupe.** Proposition : leur texte et leurs pièces
   jointes remplacés par « Message effacé », et ses propres fils de groupe effacés ; les réponses des
   collègues IA restent. Les copies de ses messages dans les fils de groupe des autres membres
   restent aussi, nommées à l'écran : ce sont leurs conversations. Autre voie : les y remplacer par
   « Message effacé », au prix de fils qui ne disent plus ce que leur collègue IA a lu.
6. **L'adresse gardée pour refuser la connexion.** Proposition : l'adresse réelle et l'adresse
   inerte gardées dans `revoked_access` tant que l'accès reste retiré, et le guide le dit. Une
   personne réadmise plus tard reçoit un compte neuf et vide ; le geste qui lève le refus d'une
   adresse qui n'a plus de ligne `users` n'existe pas encore et s'ajoute dans l'issue 4. Autre
   voie : une empreinte de l'adresse, qui change toutes les lectures du retrait.
7. **Les collègues IA d'une personne effacée.** Proposition : privés, effacés ; publiés ou d'équipe,
   l'effacement est refusé tant qu'un référent ne les a pas repris (spec 22, PR 729).
8. **La mention visible, par défaut.** Proposition, alignée sur la spec 18
   ([PR 733](https://github.com/wevalue-consulting/escouade/pull/733), question 8) : coupée par
   défaut ; un seul réglage de l'exploitant l'ouvre pour Docs, les `.md` et `.txt` de Fichiers et
   le pied de page des documents rendus par la spec 18, puis, au niveau suivant, pour les courriels
   et les invitations ; jamais sur Grist ni un `.csv` ; la propriété dans les métadonnées toujours,
   là où le format en a. Autre voie : allumée par défaut sur Docs et Fichiers, comme le proposait la
   première version de cette spec ; la spec 18 changerait alors son défaut, pour que les deux
   restent d'accord.
9. **Qui est fournisseur au sens du règlement sur l'IA, et le marquage lisible par machine
   s'applique-t-il ?** Sans proposition : à trancher par un juriste avant l'issue 5b. Pistes à
   vérifier : l'éditeur d'Escouade, ou l'administration qui la met en service sous son nom ; les
   deux exceptions de l'article 50, paragraphe 2, la mise en forme standard et l'absence de
   modification substantielle de ce que le déployeur a fourni ; la date du 2 décembre 2026, déjà
   passée, pour un système mis sur le marché avant le 2 août 2026.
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

1. Le test de l'inventaire échoue quand on ajoute au schéma, sans ligne d'inventaire, une colonne
   `user_id` sans clé étrangère, une colonne `*_by` qui garde une adresse, ou une colonne qui a une
   clé étrangère vers `users` ; il échoue aussi quand une ligne nomme une table absente. Testé.
2. Une personne exporte ses données : l'archive contient chaque catégorie exportée de l'inventaire,
   `LISEZMOI.md` et `donnees.json` ; aucun jeton, aucun mot de passe. Testé sur une vraie base, avec
   des données dans chaque catégorie.
3. Dans un groupe de deux personnes, l'autre membre écrit avant le tour de la première : l'export de
   la première ne contient ni le texte ni le nom de l'autre, et aucun de ses fils de groupe.
   `LISEZMOI.md` dit qu'un texte de la personne peut citer un autre membre. Testé.
4. Une autre personne, ou la même sans session, ne télécharge pas l'export ; il est effacé au bout de
   48 heures ; le registre inscrit la demande et le téléchargement, sans contenu. Testé.
5. Une conversation supprimée est effacée après le délai, par un seul serveur : fils des collègues IA
   du groupe, analyses de l'apprentissage, demandes de validation et accords de conversation de ses
   fils, propositions d'apprentissage en attente, lignes du groupe, tâche confiée et pièces jointes
   compris ; ses fils sont retirés de la mémoire du runner avant la base, et un second réplica ne les
   réécrit pas ; le registre le dit. Avant le délai, elle est encore là. Une tâche programmée, un
   objectif ou un point de suivi qui la visait la montre supprimée. Testé.
6. L'effacement d'une personne retire tout ce que l'inventaire marque « effacée » : ses lignes de
   `accounts`, ses fils de groupe, ses fils de points de suivi et d'objectifs, ses fiches SCIM, pierre
   tombale comprise. Il garde le registre, les actions de l'ordinateur, la consommation et les deux
   adresses de `revoked_access`, et ne change rien aux données d'une autre personne. Sur un
   administrateur effacé, aucune colonne ne garde plus son adresse réelle, hors de `revoked_access` et
   du registre.
   L'écran nomme ce qui reste, dont ses messages cités dans les fils de groupe des autres membres.
   Testé sur une vraie base, avec deux personnes, et repris après une panne simulée à chaque étape.
7. L'effacement est refusé tant que la personne a un accès, ou un collègue IA publié sans référent.
   Testé.
8. Les deux volumes de l'ordinateur d'une personne effacée sont retirés, et ceux des ordinateurs
   dédiés de ses collègues IA privés. Testé dans le banc Docker du superviseur.
9. Par défaut, rien ne porte la mention visible. Avec `OPENBOT_MENTION_IA=documents`, un document
   créé dans Docs et un fichier `.md` ou `.txt` déposé dans Fichiers la portent, la carte la montre,
   et un `.csv` ne la porte pas ; avec `documents-et-courriels`, un courriel, un brouillon et une
   invitation la portent aussi. Testé pour chaque connecteur.
10. La fiche du registre et l'analyse d'impact types existent dans `docs/securite/` ; un test échoue
    si une catégorie de l'inventaire manque à la fiche.
11. Les guides des agents, des administrateurs et du RSSI le disent, dans les commits de chaque
    issue ; plus aucune phrase n'y dit qu'une donnée cachée est supprimée.
12. Une personne effacée qui revient par ProConnect est refusée, sans qu'aucun compte s'ouvre ; la
    liste des personnes, la garde des tâches et des décisions, les droits et les accords des mots de
    passe la voient retirée ; l'écran la montre « Effacée » ; « Rétablir » est refusé. Une
    recréation par l'annuaire sous le même identifiant externe ne remet ni son adresse ni son nom sur
    la ligne effacée. Testé sur une vraie base.
13. Un administrateur exporte les données d'une personne seulement quand son accès est retiré, avec
    un motif de la liste fixe ; il télécharge le fichier une fois, pas deux ; le registre inscrit la
    demande, le motif et le téléchargement, sans contenu. Testé.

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
  `server/src/people/store.ts`, de `server/src/plugins/lasuite-docs.ts` (`accountOf`), de
  `app/src/components/audit/audit-cells.tsx` et de `shared/audit-filters.ts`
  (`"credential.revoked:revocation_failed"`), à côté desquels un type nouveau du registre s'ajoute,
  et de `server/src/app.ts`, à côté de la route qui retire une personne
  (`person: await peopleStore.find(userId),`), là où s'ajoute la route d'effacement. Il cherche
  aussi deux passages de l'écran des personnes, que l'écran de l'effacement touchera :
  `{setAccess.data?.notRecorded ? (` dans `app/src/routes/_authed/admin/people.tsx` et
  `return body as PersonAccessChange;` dans `app/src/lib/people/mutations.ts` ;
- `mutants-elision.ts` : ``Services ${de(person.email)}`` dans le même `people.tsx` ;
- `mutants-jetons.ts` : des passages de `server/src/consommation/store.ts`, dont la somme des
  jetons, que l'export lira ;
- `mutants-consultation.ts` : un passage de `audit-cells.tsx` ;
- `mutants-chaine.ts` : un passage de `server/src/audit-retention.ts` (`if (chainesDesRuns) {`), si
  la purge de l'issue 3 rejoint ce balayage ;
- `mutants-file-d-attente.ts` : des passages de `server/src/channels/routes.ts`, de
  `server/src/channels/file-d-attente.ts` et de `server/scripts/cull-staged-attachments.ts`
  (`jsonb_build_array(${attachments.id}::text))`), si la purge rejoint ce ménage ;
- `mutants-retrait-intelligence.ts` : des passages de `server/src/runtime/postgres-agent-runner.ts`,
  si la purge des fils passe par le runner ;
- `mutants-memoire-service.ts` : des passages de `server/src/memory/store.ts`, si l'effacement y
  touche ;
- `mutants-apprentissage.ts` : une quarantaine de passages de `server/src/apprentissage/store.ts`,
  dont les lectures par personne (`eq(skills.ownerUserId, userId)`) et `.delete(pluginGrants)`, que
  l'export et l'effacement étendront ;
- `mutants-lasuite.ts` : des passages de `lasuite-docs.ts`, dont ceux de `create_document`
  (`for (const key of CREATE_KEYS) if (key in args) shown[key] = args[key];`,
  `{ body: { title }, write: true },`), que la mention touchera presque sûrement, de `lasuite.ts`,
  de `server/src/plugins/catalogue.ts` et de `server/src/approvals/always-ask.ts` ;
- `mutants-lecture-texte.ts` : des passages de `lasuite-drive.ts` et de `microsoft-graph.ts`, si la
  mention y touche ;
- `mutants-invitation.ts` : le chemin du brouillon de réponse dans `microsoft-graph.ts`
  (`` "/createReply`," ``) et des passages de `always-ask.ts`, si la mention sur un brouillon
  Microsoft 365, ouverte par `documents-et-courriels`, y touche.

1. **L'inventaire de ce que l'instance garde sur une personne, tenu par un test** (§1). Le guide du
   RSSI, section « Données personnelles ». Palier D, étape pilote administration. Prérequis :
   aucun. Zone sensible : non, il lit le schéma sans le changer. Bancs : aucun.
2. **Exporter ses données** (§2). La route, la tâche de fond, le fichier en base et sa purge, la
   section « Mes données », le type du registre et ses mots. Le guide des agents. Palier D, étape
   pilote administration. Prérequis : issue 1. Zone sensible : **oui**, une migration
   (`server/drizzle/`) pour le fichier d'export. Bancs, selon les passages touchés :
   `mutants-compte-oauth.ts` et `mutants-consultation.ts` pour le type du registre ;
   `mutants-apprentissage.ts`, `mutants-memoire-service.ts` et `mutants-jetons.ts` pour la lecture de
   l'apprentissage, de la mémoire et de la consommation.
3. **Ce qu'on supprime est effacé** (§3). La purge des conversations supprimées après le délai, fils
   retirés d'abord de la mémoire du runner, ce qui nomme ces fils, et les deux guides corrigés.
   Palier D, étape pilote administration (question 13). Prérequis : issue 1. Zone sensible : non,
   sauf si elle ajoute une migration, par exemple un index sur `deleted_at`. Bancs, selon les
   passages touchés : `mutants-chaine.ts`, si la purge rejoint le balayage du registre ;
   `mutants-file-d-attente.ts`, si elle rejoint le ménage des pièces jointes ;
   `mutants-retrait-intelligence.ts`, si elle passe par le runner ; `mutants-compte-oauth.ts` et
   `mutants-consultation.ts` pour son type du registre (`channel.purged`) ;
   `mutants-apprentissage.ts`, si elle touche les propositions par leurs passages.
4. **Effacer une personne, et exporter pour elle** (§4). La procédure en étapes et son état, les
   lignes de `accounts`, l'adresse inerte dans `revoked_access` et dans les colonnes qui gardent
   l'adresse en clair, la marque de la ligne effacée, les fiches SCIM, l'écran de l'administrateur et
   son motif, les volumes des ordinateurs, le type du registre. Les guides des administrateurs et du
   RSSI. Palier D, étape pilote administration. Prérequis : issues 1 à 3, #736, #663, la reprise des
   collègues IA par leurs référents (spec 22, PR 729). Zone sensible : **oui**, elle touche
   `server/src/auth/` (les comptes de connexion, la ligne d'une personne effacée face à SCIM),
   `server/drizzle/` (la marque et l'état de la procédure), `supervisor/`, `server/src/identity/` et
   les données des validations. Bancs, selon les passages touchés : `mutants-compte-oauth.ts` (dont
   l'écran des personnes), `mutants-elision.ts`, `mutants-memoire-service.ts`,
   `mutants-apprentissage.ts`, `mutants-jetons.ts`, et ceux de l'issue 3, puisqu'elle efface les
   conversations de la même façon.
5. **La mention sur ce qui sort d'Escouade** (§5), en deux issues, pour que la mention visible
   n'attende pas la question 9 :
   - **5a, la mention visible.** Les connecteurs Docs, Fichiers, messagerie et Microsoft 365, et le
     réglage, partagé avec la spec 18 (PR 733). Le guide des agents et celui du RSSI. Palier D,
     étape pilote administration. Prérequis : la question 8 ; elle sert l'article 50, paragraphe 4,
     qui vise le déployeur, et n'attend pas la question 9. Zone
     sensible : non, tant que la mention est posée dans le connecteur, avant la carte, sans toucher
     `server/src/approvals/`. Bancs : `mutants-lasuite.ts`, `mutants-lecture-texte.ts`,
     `mutants-invitation.ts`, `mutants-compte-oauth.ts`, si la mention touche leurs passages ;
   - **5b, le marquage lisible par machine.** La propriété dans les métadonnées des formats qui en
     ont, toujours, et l'en-tête des courriels. Palier D, étape pilote administration. Prérequis :
     issue 5a, la spec 18 (PR 733) pour les formats bureautiques, et la question 9 pour ce qui va
     au-delà de la propriété. Zone sensible : non. Bancs : ceux de l'issue 5a, si le marquage touche
     leurs passages.
6. **Le registre des traitements et l'analyse d'impact types, et la page « Avant de s'en servir »**
   (§6). Documents, et le test qui les relie à l'inventaire. Palier D, étape pilote administration.
   Prérequis : issue 1, et le dossier de #551. Zone sensible : non. Bancs : aucun.
