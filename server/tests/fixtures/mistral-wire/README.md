<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Réponses de Mistral en direct (`/v1/chat/completions`)

Ces fichiers rejouent ce que l'API de Mistral (`https://api.eu.mistral.ai/v1`) renvoie à un client
compatible OpenAI, pour l'issue #52.

**Une seule ligne est enregistrée** : le deuxième chunk de `large-raisonnement-texte.sse`, recopié tel
quel du log de production du 2026-12-04 (image v0.2.0), identifiant tronqué (`f8f9…`) et champ de
remplissage `"p"` compris. Tout le reste est **reconstitué**, pas enregistré : aucune clé autre que
celle de production n'était disponible, et elle ne sert pas aux essais. Sources :

- la documentation du raisonnement (`docs.mistral.ai`, « reasoning ») : `content` en tableau de blocs
  `thinking` pendant le raisonnement, un chunk de transition qui ferme le raisonnement et ouvre le
  texte, puis la réponse en chaîne ; `mistral-large-4-0` raisonne toujours (`reasoning_effort` vaut
  `high` par défaut) ; dernier chunk avec `finish_reason` et `usage`, puis `data: [DONE]` ;
- le SDK Python officiel (`mistralai/client-python`, modèles générés `thinkchunk.py`,
  `deltamessage.py`, `toolcall.py`, `usageinfo.py`) : `ToolCall.index` facultatif (0 par défaut),
  `arguments` en chaîne ou en objet, `type` facultatif, `usage.prompt_audio_seconds` ;
- le fournisseur Mistral de l'AI SDK (`vercel/ai`, `packages/mistral`), qui traite les appels d'outil
  en flux sans `index` garanti et des fournisseurs qui réutilisent le même `index`.

| Fichier | Ce qu'il rejoue |
|---|---|
| `large-raisonnement-texte.sse` | raisonnement, transition, réponse en chaîne, `usage` final |
| `large-raisonnement-outil.sse` | raisonnement, puis appel d'outil dans le même chunk qu'un bloc `thinking` |
| `large-outils-paralleles.sse` | deux appels d'outil sur le même `index`, l'un avec `arguments` en objet |
| `texte-seul-blocs.sse` | réponse en blocs `text` seulement, sans raisonnement, tableau vide à la fin |
| `small-texte.sse` | `mistral-small-2603` sans raisonnement : `content` en chaîne, rien à changer |
| `small-texte-puis-outil.sse` | `mistral-small-2603` : texte en chaîne, puis un appel d'outil avec son `index` |
| `large-raisonnement-texte.json` | réponse hors flux : raisonnement puis texte |
| `large-raisonnement-outil.json` | réponse hors flux : raisonnement puis appel d'outil, sans `type`, `arguments` en objet |
| `glm-raisonnement-outil.sse` | `zai-glm-5-4` (#109) : raisonnement en trois chunks, sans clé `p`, une clé `index` dans `delta`, puis un appel d'outil dont les `arguments` arrivent en trois morceaux, les suivants ne portant que `index` ; `usage` avec `reasoning_tokens` |

`glm-raisonnement-outil.sse` est reconstitué d'après les formes relevées le 2026-12-04 et notées dans
l'issue #109 (clés et structure des morceaux, sans leur texte) : le texte est inventé.

Un fait observé en production le 2026-12-04 borne ces reconstitutions : `mistral-small-2603` appelle
ses outils à travers le client de l'AI SDK sans normalisation. Ses appels d'outil en flux portent donc
un `index`, comme ceux des fichiers ci-dessus ; les cas sans `index` ou sur un `index` réutilisé
restent des précautions tirées du SDK de Mistral.

Le jour où une clé d'essai existe, remplacer ces fichiers par des réponses enregistrées, comme
`fixtures/openai-wire/`.
