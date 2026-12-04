<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 05 · Grist et La Suite numérique

Statut : validée (Yacine, 4 décembre 2026). Étape : v1 pour Grist sur l'instance WeValue, pilote administration pour le
reste. Lot : briques publiques.

## Pourquoi

C'est ce qui distingue Escouade : des collègues IA qui travaillent dans les outils de l'État, pas dans
ceux d'un éditeur américain.

## Où on en est

- **Grist** marche en local : `docker/mcp/` lance Grist et un serveur MCP communautaire, et un
  collègue lit sans validation et écrit après validation. Testé avec un petit modèle local.
- **Grist sur app.escouade.wevalue.consulting** ne marche pas encore : la pile `docker/mcp/` ne
  tourne que sur un poste. Rien n'est déployé à côté de l'instance, donc il n'y a rien à brancher
  dans Administration > Applications.
- **Docs** : pas commencé. Son API externe exige que Docs tourne en serveur de ressources OIDC
  (`OIDC_RESOURCE_SERVER_ENABLED`, `OIDC_OP_URL`, liste `EXTERNAL_API`), avec un jeton Bearer, d'où un
  fournisseur d'identité à monter.

## Ce qu'on veut

### 1. Grist sur l'instance WeValue (v1)

- Grist et son serveur MCP déployés à côté de l'instance, sur le réseau interne, avec le
  `docker-compose` de l'instance (dépôt privé `escouade-wevalue`, pas ce dépôt).
- `MCP_ALLOWED_HOSTS` nomme l'hôte du serveur MCP ; l'application Grist est ajoutée une fois par
  l'administrateur, ou par le package de l'instance.
- Une clé d'API Grist par personne plutôt qu'une clé partagée, pour que le registre de Grist dise qui
  a écrit. À vérifier avec le serveur MCP retenu ; à défaut, une clé de service et le registre
  d'Escouade fait foi.
- Le guide administrateurs explique la manipulation pas à pas, avec captures.

### 2. Docs (pilote)

- Pile locale dans `docker/mcp/` : Docs, Keycloak comme fournisseur d'identité de test, et un serveur
  MCP Docs. Deux candidats : `nic01asFr/docs-mcp-server` (31 outils, édition du contenu via Yjs) et
  `lasuite-docs-mcp` (API externe officielle). Choisir sur trois critères : licence, passage par l'API
  officielle, écriture du contenu d'un document.
- En production, le fournisseur d'identité est ProConnect, ou celui de l'administration, et le jeton
  est celui de la personne : un collègue IA ne voit que les documents de l'agent qui l'utilise.
- Lire sans validation ; créer, modifier, partager après validation ; jamais supprimer.

### 3. Ensuite

Fichiers, Tchap, Visio (comptes rendus), dans cet ordre, une spec chacun.

## Terminé quand

- Grist : sur l'instance WeValue, le collègue « Suivi des subventions » lit et met à jour un
  document, l'écriture passe par une carte de validation, guide à jour.
- Docs : en local, un collègue crée un document après validation et le retrouve ; la pile démarre
  avec une commande et un fichier `.env`.
