# Fork souverain : état et plan de retrait de CopilotKit Intelligence

Base : OpenBot v1.0.3 (13 novembre 2026), dernière version publiée avec le code complet du serveur
sous licence MIT. À partir de la v1.1.0 (17 novembre), le dépôt amont ne contient plus le serveur :
il est livré en image binaire.

## Ce qui est ouvert, ce qui ne l'est pas

| Brique | Licence | Statut dans le fork |
|---|---|---|
| Serveur (passerelle, politiques CEL, audit, identité) | MIT (v1.0.3), redistribué sous EUPL v1.2 | Dans le dépôt, maintenu par nous |
| Interfaces web, desktop, mobile, extension | MIT | Dans le dépôt |
| Paquets npm `@copilotkit/*` (runtime, core, react, channels, learning) | MIT | Dépendances, inchangées |
| Service CopilotKit Intelligence (threads, mémoire, learning, passerelle temps réel) | Propriétaire, licence séparée | À retirer |
| Télémétrie CopilotKit (Segment / PostHog) | n/a | Coupée dans le code |

## Fait (lot 1)

- **Télémétrie coupée sans option** : `server/src/sovereign-defaults.ts`, importé en premier par le
  serveur, force `COPILOTKIT_TELEMETRY_DISABLED`, `DO_NOT_TRACK` et l'export produit à zéro.
  `productExportEnabled` renvoie toujours `false`.
- **ProConnect** : fournisseur d'identité de premier rang (`server/src/auth/proconnect.ts`).
  Découverte OIDC sous `/api/v2`, PKCE, id_token vérifié (signature, émetteur, audience, nonce),
  UserInfo en JWT signé vérifié contre le JWKS, `acr_values` optionnel, claims `siret`, `idp_id`,
  `uid` conservés. Bouton en tête de l'écran de connexion. 6 tests.
- **Albert** : profil `.env.souverain.example` (Albert en endpoint compatible OpenAI, API Chat
  Completions forcée, dictée Albert, autres fournisseurs vides, UI générative coupée).
  `scripts/albert-models.sh` liste les modèles du compte.

## Fait (lot 2, première partie)

- **Conversations durables en base** : `server/src/runtime/postgres-agent-runner.ts`. Le runner local
  du runtime CopilotKit (`InMemoryAgentRunner`, MIT) écrit chaque run terminé dans `local_threads` et
  `local_thread_runs` (migration `0089_local_threads`) et relit tout au démarrage. Propriété des
  threads respectée après relecture ; une base indisponible est signalée sans couper la conversation.
  5 tests d'intégration sur Postgres.
- **Reste du lot 2** : brancher ce runner dans `copilot.ts` (runtime en mode SSE, sans client
  Intelligence), puis remplacer ce que les tours lancés par le serveur demandent à Intelligence :
  verrou de thread (`threadLock`), connexion au runner (`runnerConnection`), enregistrement des arrêts
  (`stopRecorder`), lecture des messages d'un thread. Côté navigateur, retirer la socket vers la
  passerelle Intelligence.

## Inventaire du couplage à Intelligence (serveur v1.0.3)

76 fichiers sur 409 citent Intelligence. Cinq fonctions en dépendent :

| Fonction | Où | Remplacement prévu |
|---|---|---|
| Threads durables et exécution des runs | `copilot.ts` (runtime en mode Intelligence, `IntelligenceAgentRunner`, passerelle WebSocket), `channels/*`, `intelligence-gateway-proxy.ts` | Runtime en mode SSE avec un runner persistant sur Postgres, dérivé de `InMemoryAgentRunner` (MIT, ~730 lignes) qui implémente déjà les points de terminaison locaux de threads |
| Mémoire personnelle | `memory/store.ts`, `memory/intelligence.ts` | Le store a déjà une table locale (`personal_memories`) : la rendre seule source, rappel par pgvector et embeddings Albert |
| Automatic Learning | `learning/*` | Désactivé dans un premier temps ; réécriture éventuelle plus tard |
| Contrôle de licence et d'entitlement | `intelligence-entitlement-check.ts`, `intelligence-startup.ts`, `setup/checklist.ts`, `self-host-banner.ts` | Supprimés |
| Desktop (Intelligence locale via la CLI CopilotKit) | `desktop/` | Hors périmètre : la cible est un serveur Kubernetes en hébergement qualifié |

## Lots suivants

1. **Runner persistant** : `PostgresAgentRunner` (événements AG-UI journalisés, rechargés au
   démarrage, propriétaire du thread vérifié), runtime basculé en SSE, front adapté (plus de socket
   vers la passerelle).
2. **Mémoire locale seule** : retirer le client Intelligence de `memory/`, rappel vectoriel.
3. **Nettoyage** : entitlement, bannière, checklist, learning désactivé, variables
   `INTELLIGENCE_*` retirées, démarrage sans aucune clé CopilotKit.
4. **Briques publiques** : Tchap (canal de discussion), La Suite (Docs, Grist, Fichiers) via MCP,
   messagerie de l'agent (IMAP/SMTP, Exchange) par un serveur MCP hébergé dans le déploiement,
   recherche documentaire par les collections Albert.
5. **Homologation** : bouton ProConnect officiel, journal d'audit exportable, durcissement réseau
   (egress fermé par défaut), dossier de sécurité.

## Points à vérifier

- Identifiants des modèles Albert du compte (function calling requis pour les Bots).
- Format exact de la réponse UserInfo en intégration ProConnect (le code accepte JWT et JSON).
- Déclaration du Fournisseur de Services ProConnect (DataPass pour la production).
