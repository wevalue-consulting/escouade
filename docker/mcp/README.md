<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Outils souverains en local : Grist et son serveur MCP

> **Pile d'essai locale, à ne jamais déployer.** Grist s'installe avec
> [`docker/grist/`](../grist/compose.yaml) : images figées, connexion des personnes, sauvegarde,
> gVisor ([`docs/grist.md`](../../docs/grist.md)). Escouade appelle Grist par son application, sans
> serveur MCP ([#88](https://github.com/wevalue-consulting/escouade/issues/88), voir
> [Brancher Grist](../../docs/guide/administrateurs.md#brancher-grist)). Cette pile ne sert plus qu'à
> essayer un serveur MCP interne ajouté par adresse ; elle sera retirée.

Pile de test pour brancher Grist sur Escouade, sans rien d'extérieur une fois les images
téléchargées.

| Service | Adresse | Rôle |
|---|---|---|
| `grist` | http://localhost:8484 | Grist, édition libre, un seul utilisateur (`agent@escouade.local`), interface en français |
| `grist-mcp` | http://localhost:8101/mcp | [grist-mcp-server](https://github.com/gwhthompson/grist-mcp-server) (Apache-2.0, 11 outils) passé de stdio en HTTP par [supergateway](https://github.com/supercorp-ai/supergateway) (MIT) |

Le serveur MCP intégré à Grist (`GRIST_MCP_ENABLED`) n'existe que dans l'édition complète, qui
demande une clé d'activation ; d'où le serveur communautaire, qui n'a besoin que d'une clé d'API.

## Démarrer

```sh
cd docker/mcp
docker compose up -d grist
```

Créer la clé d'API : ouvrir http://localhost:8484, menu du profil > **Paramètres du profil** >
**Clé d'API** > **Créer**, puis l'écrire dans `docker/mcp/.env` (ignoré par git) :

```sh
GRIST_API_KEY=...
```

Puis :

```sh
docker compose up -d grist-mcp
```

## Brancher sur Escouade

1. Dans le `.env` d'Escouade : `MCP_ALLOWED_HOSTS=localhost:8101`. Sans cette ligne, Escouade
   refuse un serveur MCP en http ou sur un nom interne. Redémarrer le serveur.
2. **Administration > Applications > Ajouter par adresse** : nom `grist-mcp`, titre `Grist (MCP)`,
   adresse `http://localhost:8101/mcp`. Les 11 outils apparaissent. Le nom `grist` est celui de
   l'application Grist d'Escouade : un ajout par adresse sous ce nom est refusé.
3. Sur la page du collègue IA (par exemple **Subventions**), accorder les outils Grist voulus.

Les lectures se font sans validation. Une écriture (`grist_manage_records`) s'arrête sur une
carte de validation : l'agent autorise une fois, pour la conversation, toujours, ou refuse.

## Ce qui a été vérifié

Avec `qwen3:8b` en local (Ollama) : Subventions lit le document « Suivi subventions 2026 » en quatre
appels d'outils et répond en français ; une demande d'ajout s'arrête bien sur la validation. Un
modèle de cette taille remplit mal les paramètres d'écriture (nom du document au lieu de son
identifiant, colonnes devinées) : pour un usage réel, prendre un modèle plus grand (Albert).

## En production

Grist et le serveur MCP tournent sur le réseau interne de l'administration, derrière son
fournisseur d'identité. `MCP_ALLOWED_HOSTS` nomme l'hôte du serveur MCP (par exemple
`grist-mcp.ministere.local`). La clé d'API Grist reste côté serveur MCP, jamais dans Escouade.
