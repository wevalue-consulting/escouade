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
autorisée à utiliser le DSFR ; ne jamais l'activer sur une démo ou un site de WeValue. Charger le DSFR
depuis les fichiers du déploiement, jamais depuis un CDN.

## Règles

- Tout ce qui est dans `CLAUDE.md` s'applique, en particulier : rien ne sort du déploiement.
- Un commit par étape, avec ses tests.
- Mettre à jour `docs/souverainete/plan-retrait-intelligence.md` à la fin de chaque tâche.
