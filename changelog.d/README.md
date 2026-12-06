<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Entrées du journal des versions

Une PR n'écrit pas dans `CHANGELOG.md` : elle écrit son entrée dans `changelog.d/<issue>.md`, où
`<issue>` est le numéro de l'issue qu'elle ferme (par exemple `changelog.d/216.md`). Deux PR n'écrivent
plus le même fichier, et la fusion de l'une ne force plus le rebase de l'autre (#216).

Le fichier contient l'entrée telle qu'elle ira dans la section « Escouade » de `CHANGELOG.md` :

- un seul point de liste, qui commence par `- ` et cite l'issue, `(#216)` ;
- la suite indentée de deux espaces, sans ligne vide ni espace en fin de ligne ;
- l'en-tête de licence en commentaire HTML est permis : il ne va pas au journal.

Vérifier ses entrées : `bun scripts/changelog.ts --verifier`, depuis la racine du dépôt. La suite de
tests le lance aussi : un fichier mal formé, ou une ligne écrite à la main dans la section
« Escouade » de `CHANGELOG.md`, la fait échouer.

Avant un tag, la session de pilotage lance `bun scripts/changelog.ts` : le script ajoute les entrées
à la fin de la section, par numéro d'issue, puis retire leurs fichiers. Il refuse tout, sans rien
changer, si un fichier est mal formé. Une correction voulue d'une entrée déjà publiée, faite à la
main dans `CHANGELOG.md`, s'accepte avec `bun scripts/changelog.ts --sceller`. Cette commande est
réservée à la session qui prépare un tag : une PR dont la suite échoue sur l'empreinte déplace son
entrée dans `changelog.d/<issue>.md`, elle ne rescelle pas la section.
