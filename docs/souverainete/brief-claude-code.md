<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Brief de développement : prochaines tâches

À lire après `CLAUDE.md`, `FORK.md` et `docs/souverainete/plan-retrait-intelligence.md`.

## Mettre l'environnement en route

```bash
bun install
# Postgres 16 avec pgvector, en local ou en conteneur :
docker run -d --name escouade-pg -e POSTGRES_USER=openbot -e POSTGRES_PASSWORD=openbot \
  -e POSTGRES_DB=openbot -p 5432:5432 pgvector/pgvector:pg17
docker exec escouade-pg psql -U openbot -c "CREATE DATABASE openbot_test;"
cd server
DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun scripts/migrate.ts
TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun test tests/postgres-agent-runner.integration.test.ts tests/proconnect.test.ts
```

Les 11 tests doivent passer avant de commencer.

## Tâche 1 : brancher le runner Postgres (fin du lot 2)

But : le serveur démarre et fait tourner une conversation **sans aucune variable `INTELLIGENCE_*` ni clé CopilotKit**.

1. `server/src/config.ts` : rendre la configuration Intelligence facultative. Nouveau mode
   `THREAD_STORE=postgres` (par défaut dans le fork), `intelligence` seulement si les trois variables
   sont fournies.
2. `server/src/copilot.ts` (`createCopilotRuntime`, vers la ligne 3050) : en mode `postgres`,
   construire `CopilotRuntime` sans `intelligence`, avec `runner: await PostgresAgentRunner.create({ database })`
   (`server/src/runtime/postgres-agent-runner.ts`). Le runtime passe alors en SSE.
3. Remplacer, pour ce mode, ce que le reste du serveur demande au client Intelligence :
   - `threadLock` (`@openbot/toolkit/copilotkit/thread-lock`) : verrou local, un run par thread,
     appuyé sur `ɵGLOBAL_STORE` (`isRunning`) ;
   - `runnerConnection` : les tours lancés par le serveur (relais entre Bots, routines, check-ins)
     appellent directement `runner.run(...)` au lieu de passer par la socket du runner distant ;
   - `stopRecorder` : `runner.stop(...)` ;
   - lecture des messages d'un thread : `runner.getThreadMessages(threadId, { ownerId })`.
   Chercher chaque usage avec `grep -rn "intelligenceClient\|runnerConnection\|threadLock\|stopRecorder" server/src`.
4. Mémoire (`server/src/memory/`) : forcer le store local (`personal_memories`), sans client Intelligence.
5. Learning (`server/src/learning/`) : désactivé en mode `postgres`, sans erreur au démarrage.
6. Retirer en mode `postgres` : contrôle d'entitlement, bannière, éléments Intelligence de la checklist.
7. Côté navigateur (`app/src/lib/copilot/`) : plus de connexion WebSocket à la passerelle Intelligence ;
   le client CopilotKit parle au runtime en SSE sur `/api/copilotkit`.

Terminé quand : un test d'intégration démarre le serveur sans variable Intelligence, envoie un message
à un Bot factice, relit la conversation après redémarrage du runner ; `bunx tsc --noEmit` passe dans
`server/` et `app/` ; les tests existants touchés passent.

## Tâche 2 : finir ProConnect

Le code de connexion existe (`server/src/auth/proconnect.ts`, 6 tests). Reste :

1. **Déconnexion** : ProConnect attend une déconnexion côté fournisseur (`end_session_endpoint`
   avec `id_token_hint` et `post_logout_redirect_uri`). Conserver l'id_token à la connexion et
   rediriger vers ProConnect à la déconnexion.
2. **Audit** : écrire `siret` et `idp_id` dans l'événement d'audit de connexion.
3. **Bouton** : remplacer le pictogramme provisoire (`app/src/components/auth/provider-logo.tsx`)
   par le bouton ProConnect officiel, selon la page « Bouton ProConnect » de
   partenaires.proconnect.gouv.fr. Ne pas redessiner la marque.
4. **Essai réel en intégration** : `PROCONNECT_DOMAIN=fca.integ01.dev-agentconnect.fr`, identifiants
   de test fournis par ProConnect, `redirect_uri = <BETTER_AUTH_URL>/api/auth/callback/proconnect`.
   Vérifier le format de la réponse UserInfo (le code accepte JWT signé et JSON).

## Tâche 3 : thème DSFR de l'application (pour les clients de l'État uniquement)

Variable `OPENBOT_THEME=dsfr`, désactivée par défaut. Uniquement pour un déploiement chez une entité
autorisée à utiliser le DSFR ; ne jamais l'activer sur une démo ou un site de l'éditeur. Charger le DSFR
depuis les fichiers du déploiement, jamais depuis un CDN.

Référence visuelle : [`docs/maquettes/`](../maquettes/README.md). Les maquettes fixent la disposition,
les libellés et les avatars ; le thème par défaut est celui des maquettes, le DSFR ne remplace que les
composants, les couleurs et la police (tableau de correspondance dans le README).

## Tâche 4 : messagerie de l'agent

Constat : OpenBot accède aux boîtes mail par des courtiers de connecteurs hébergés aux États-Unis
(Composio, Arcade) et reçoit les mails entrants par Amazon SES (`server/src/responsibilities/email.ts`).
Rien de cela n'est acceptable dans le fork : désactiver ces chemins par défaut.

À construire : un serveur MCP de messagerie, hébergé dans le déploiement, branché sur la messagerie du
ministère.
1. **Protocoles** : IMAP et SMTP d'abord (Zimbra, BlueMind, Exchange sur site), puis Microsoft Graph
   pour Exchange Online quand le client l'utilise.
2. **Outils** : chercher, lire, résumer, préparer un brouillon, classer. **Envoyer** est un outil à
   part, déclaré comme écriture, soumis à la validation de l'agent par une règle par défaut.
3. **Règles par défaut** (CEL) : pas d'envoi sans validation ; pas d'envoi ni de transfert hors des
   domaines de l'organisation ; pièces jointes lues mais jamais envoyées vers un service externe.
4. **Accès** : un accès par agent, stocké dans le coffre du déploiement, jamais montré au modèle.
   Le collègue IA n'utilise la boîte d'un agent que pendant sa session.
5. **Audit** : chaque lecture et chaque envoi tracés (dossier, identifiant du message, destinataires),
   sans le contenu.

Terminé quand : tests avec un serveur IMAP/SMTP de test (par exemple GreenMail en conteneur) couvrant
la lecture, le brouillon, l'envoi refusé sans validation, l'envoi accepté après validation, et le
refus d'un destinataire externe.

## Tâche 5 : interface en français

L'interface d'origine est entièrement en anglais, sans système de traduction. Introduire une couche
d'internationalisation dans `app/src` (français par défaut, anglais conservé), traduire les écrans
utilisés par les agents en priorité (conversation, cartes de validation, activité, connexion), puis
l'administration. Les libellés suivent la skill `openbot-copy` pour le fond. Mettre à jour
`docs/guide/` pour citer les libellés français. Les libellés des écrans maquettés et le glossaire
(« collègue IA », « agent » = la personne) sont dans [`docs/maquettes/README.md`](../maquettes/README.md).

## Tâche 6 : fermer les appels sortants restants

Relevés lors de la traduction de la documentation ; chacun quitte le déploiement sans autorisation :

- **models.dev** : `server/src/model-catalogue.ts` lit `https://models.dev/api.json` au démarrage
  puis toutes les six heures, sauf `OPENBOT_MODEL_CAPABILITIES_URL=off`. Imposer `off` par défaut dans
  `server/src/sovereign-defaults.ts` lorsque la variable n'est pas définie (un miroir interne reste
  possible).
- **Interfaces générées** : le HTML généré peut charger des bibliothèques depuis un CDN public.
  Imposer `OPENBOT_GENERATIVE_UI=false` par défaut, ou servir ces bibliothèques depuis le déploiement.
- **Courtiers et recherche web** : Composio, Arcade, Parallel, Exa, Firecrawl. Les retirer du
  catalogue par défaut, ou exiger une variable d'autorisation explicite.

Terminé quand : un test vérifie chaque valeur par défaut, et le [guide du RSSI](../guide/rssi.md)
liste les flux restants.

## Règles

- Tout ce qui est dans `CLAUDE.md` s'applique, en particulier : rien ne sort du déploiement.
- Un commit par étape, avec ses tests.
- Mettre à jour `docs/souverainete/plan-retrait-intelligence.md` à la fin de chaque tâche.
