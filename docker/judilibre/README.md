<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Judilibre : un serveur MCP en lecture seule

Ce serveur donne à un collègue IA l'accès à [Judilibre](https://www.courdecassation.fr/acces-rapide-judilibre),
l'API publique des décisions de la justice judiciaire, servie par [PISTE](https://piste.gouv.fr).
Les données sont ouvertes et pseudonymisées, sous Licence Ouverte 2.0.

Un administrateur l'ajoute dans **Administration → Applications** par son adresse. Le serveur
d'Escouade n'a pas à changer. La marche à suivre est dans le guide des administrateurs, section
[Brancher Judilibre](../../docs/guide/administrateurs.md#brancher-judilibre).

## Les outils

| Outil | Ce qu'il fait |
|---|---|
| `rechercher_decisions` | Cherche par mots et par filtres : juridiction, chambre, formation, nature, publication, solution, matière, dates. Rend 10 décisions au plus par appel, et 100 pages au plus. Sans juridiction, Judilibre ne cherche que dans la Cour de cassation, d'après sa spécification publique : le résultat le dit. |
| `lire_decision` | Lit une décision par son identifiant : métadonnées, ECLI, lien officiel, puis le texte intégral par tranches de 18 000 caractères au plus, chacune avec sa reprise. |
| `lister_valeurs` | Donne les clés admises d'un filtre (taxonomie de Judilibre). |

Les trois outils portent `readOnlyHint`. Aucun n'appelle `/export` ni `/scan`, les routes de copie en
masse de Judilibre.

## Les variables

Elles se posent dans `docker/judilibre/.env`, ignoré par git ; le modèle est `.env.example`.

| Variable | Rôle |
|---|---|
| `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET` | L'application PISTE souscrite à Judilibre. Sans elles, le serveur démarre, et chaque outil répond que le connecteur n'est pas configuré. |
| `JUDILIBRE_ENVIRONNEMENT` | `bac-a-sable` (par défaut) ou `production`. |
| `JUDILIBRE_MCP_CLE` | La clé, de 32 caractères au moins, qu'Escouade présente au serveur. Le serveur refuse de démarrer sans elle. |

## Démarrer

```sh
cp docker/judilibre/.env.example docker/judilibre/.env   # puis le remplir
docker compose -f docker/judilibre/compose.yaml up -d --build
```

Le serveur écoute sur `http://localhost:8110/mcp`, sur la boucle locale seulement. Si Escouade tourne
dans sa propre composition, ajoutez `compose.reseau.yaml`. Escouade appelle alors le serveur à
`http://judilibre:8080/mcp` :

```sh
docker compose -f docker/judilibre/compose.yaml -f docker/judilibre/compose.reseau.yaml up -d --build
```

Sans Docker, pour un essai :

```sh
cd docker/judilibre && bun install --frozen-lockfile
set -a && . ./.env && set +a && JUDILIBRE_MCP_PORT=8110 bun src/index.ts
```

## Ce qui sort

Le serveur n'appelle que deux hôtes, ceux de l'environnement choisi :

| Environnement | Jeton OAuth | API |
|---|---|---|
| `bac-a-sable` | `sandbox-oauth.piste.gouv.fr` | `sandbox-api.piste.gouv.fr` |
| `production` | `oauth.piste.gouv.fr` | `api.piste.gouv.fr` |

Les adresses sont écrites dans `src/config.ts`. Toute autre adresse est refusée avant l'envoi, de
même qu'une redirection. Les identifiants PISTE ne partent que vers le point de jeton. Ni eux, ni
le jeton, ni la clé d'accès ne paraissent dans un journal, un message d'erreur ou une réponse
d'outil. Le journal ne note que l'outil appelé, le statut de PISTE et la durée.

## Sources

- La spécification OpenAPI publique de Judilibre (v1.2.5) : dépôt
  [`Cour-de-cassation/judilibre-search`](https://github.com/Cour-de-cassation/judilibre-search),
  `public/JUDILIBRE-public.json`.
- Les adresses de jeton de PISTE : [piste.gouv.fr](https://piste.gouv.fr/en/piste-url-decommissioning).

Le code est écrit pour Escouade à partir de ces sources. Il ne reprend le code d'aucun autre projet.

## Tests

```sh
bun test docker/judilibre        # depuis la racine du dépôt
```

Ils tournent sans réseau, contre un faux PISTE, et la CI les lance avec le reste de la suite.
