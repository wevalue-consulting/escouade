# Escouade (nom de code)

Fork souverain d'OpenBot v1.0.3 (MIT, CopilotKit) pour les agents publics.

Avant toute tâche, lire :
- `FORK.md` : objectifs du fork.
- `docs/souverainete/plan-retrait-intelligence.md` : état, inventaire du couplage à CopilotKit Intelligence, lots suivants.

Règles du fork :
- Rien ne doit sortir du déploiement sans autorisation explicite : pas de télémétrie, pas de CDN public, pas d'appel à un service CopilotKit. `server/src/sovereign-defaults.ts` est importé en premier par le serveur ; ne pas le contourner.
- Fournisseurs par défaut : Albert (modèles, dictée) et ProConnect (identité). Profil : `.env.souverain.example`.
- Les nouveaux documents du fork sont en français.
- Chaque changement de comportement vient avec ses tests (`bun test` dans `server/`), et `bunx tsc --noEmit` passe dans `server/` et `app/`.

Prochain lot : lot 2, runner persistant sur Postgres pour que le serveur démarre sans aucune clé CopilotKit.
