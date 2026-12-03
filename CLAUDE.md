# Escouade (nom de code)

Fork souverain d'OpenBot v1.0.3 (MIT, CopilotKit) pour les agents publics.

Avant toute tâche, lire :
- `docs/souverainete/brief-claude-code.md` : les prochaines tâches, dans l'ordre.
- `FORK.md` : objectifs du fork.
- `docs/souverainete/plan-retrait-intelligence.md` : état, inventaire du couplage à CopilotKit Intelligence, lots suivants.

Règles du fork :
- Rien ne doit sortir du déploiement sans autorisation explicite : pas de télémétrie, pas de CDN public, pas d'appel à un service CopilotKit. `server/src/sovereign-defaults.ts` est importé en premier par le serveur ; ne pas le contourner.
- Fournisseurs par défaut : Albert (modèles, dictée) et ProConnect (identité). Profil : `.env.souverain.example`.
- Les nouveaux documents du fork sont en français.
- Licence : EUPL v1.2 pour Escouade (`LICENSE`, `LICENCE.md`). Un fichier écrit pour le fork commence par `SPDX-License-Identifier: EUPL-1.2` et `Copyright (c) 2026 WeValue Consulting`. Ne jamais retirer `LICENSES/MIT-OpenBot.txt` ni les mentions d'origine.
- Chaque fonction livrée met à jour sa page du guide (`docs/guide/`) dans le même commit.
- Chaque changement de comportement vient avec ses tests (`bun test` dans `server/`), et `bunx tsc --noEmit` passe dans `server/` et `app/`.

Lot 2 terminé : conversations dans Postgres (`THREAD_STORE=postgres`, défaut). Interface en français (`t(fr, en)` de `app/src/lib/i18n`, glossaire `docs/souverainete/glossaire-interface.md`), thème des maquettes (`docs/maquettes/`). Prochaines tâches : voir le brief et le plan.

Tests d'intégration : `TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun test` dans `server/`, base migrée avec `DATABASE_URL=... bun scripts/migrate.ts` (pgvector requis).
