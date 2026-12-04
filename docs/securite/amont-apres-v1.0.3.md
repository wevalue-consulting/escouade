<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Veille de l'amont OpenBot après v1.0.3

Ce qui a été publié dans https://github.com/CopilotKit/OpenBot depuis le tag `v1.0.3`
(13 novembre 2026), et ce qu'Escouade doit en reprendre. Lu le 2026-12-04, jusqu'au commit
`ab684e5` de `main` (4 décembre 2026, 07:32 UTC) et au tag `v1.2.11`.

Les constats de sécurité cités sont dans [constats-amont-v1.0.3.md](constats-amont-v1.0.3.md).

## Ce qu'il faut savoir avant tout

**Le serveur n'est plus dans le dépôt public.** Le commit `f71b0f4` (« Run the server from the
published OpenBot images », #1530, 13 novembre 2026) retire du dépôt `server/`, `agent-computer/`,
`supervisor/` et `worker/`. Ils sont livrés en images (`ghcr.io/copilotkit/openbot`), dont le
code n'est pas publié. Ce commit est entré à partir de `v1.1.0-rc.1`.
https://github.com/CopilotKit/OpenBot/commit/f71b0f4bb6223bc1c7aa0026ad0e3bd5ef9233b0 (lu le 2026-12-04).
`docs/souverainete/plan-retrait-intelligence.md` le note déjà.

Conséquence : une faille corrigée côté serveur après v1.0.3 ne se récupère pas par `git cherry-pick`.
On lit la note de version, on vérifie le fork, et on réécrit le correctif. Seuls `app/`, `shared/`,
`docker-compose.yml`, `scripts/`, `docs/` et les agents d'exemple restent récupérables tels quels,
et l'app du fork a beaucoup divergé (interface en français, élagage #14 et #21).

Volume : 1 093 commits entre `v1.0.3` et `v1.2.11`, dont 48 seulement touchent encore le serveur, tous
d'avant le 13 novembre.

## Versions publiées

| Version | Date | Sécurité dans la note de version |
|---|---|---|
| v1.1.0 | 2026-11-17 | Aucune section Security |
| v1.1.1 | 2026-11-19 | Aucune section Security |
| v1.1.2 | 2026-11-20 | Aucune section Security |
| v1.1.3 | 2026-11-21 | Aucune section Security |
| v1.2.0 | 2026-11-25 | Aucune section Security |
| v1.2.1 | 2026-11-26 | Aucune section Security |
| v1.2.2 | 2026-11-27 | Aucune section Security |
| v1.2.3 | 2026-11-29 | Oui : collègue IA externe partagé, phrases de passe, jeton du poste |
| v1.2.4 | 2026-12-01 | Oui : secrets retirés de tout le registre d'audit |
| v1.2.5 | 2026-12-01 | Oui : Trusted Types dans l'app web |
| v1.2.6 et v1.2.7 | 2026-12-01 | Aucune section Security |
| v1.2.8 | 2026-12-02 | Oui : jetons Compose, superviseur isolé, connexion liée au navigateur, domaines autorisés |
| v1.2.9 à v1.2.11 | 2026-12-03 | Aucune section Security |

Source : dates des tags (`git log -1 --format=%ci <tag>`) et sections « Security » de
https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md (lu le 2026-12-04).

## Correctifs de sécurité

| Correctif amont | Lien | Décision | Pourquoi |
|---|---|---|---|
| Collègue IA sur le serveur d'un membre : partage à tous réservé aux administrateurs (v1.2.3) | [CHANGELOG 1.2.3](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À reprendre** (réécrire) | Constat 1, Haute. Déjà l'issue #42, qui va plus loin (adresse externe réservée aux administrateurs). |
| Le shell d'un collègue IA ne lit plus le jeton du poste (v1.2.3) | [CHANGELOG 1.2.3](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À reprendre** (réécrire) | Constat 5. Le terminal est coupé par politique, mais c'est la seule barrière. |
| Phrases de passe masquées dans l'enregistrement, l'export et le registre ; adresse MCP avec `?passphrase=` refusée (v1.2.3) | [CHANGELOG 1.2.3](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À reprendre** (réécrire) | Le registre d'audit est une pièce du dossier d'homologation (#12). Partie MCP : le fork ne refuse pas `passphrase` (absent de `CREDENTIAL_WORDS`, `server/src/plugins/catalogue.ts` ligne 967, vérifié le 2026-12-04). |
| Secrets retirés de toute valeur du registre, pas seulement des champs nommés comme tels (v1.2.4) | [CHANGELOG 1.2.4](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À reprendre** (réécrire) | Un jeton dans un argument d'outil ou une sortie de commande finit en clair dans le registre exporté. Comparer avec la purge du fork (`server/src/audit.ts`) : À vérifier. |
| Trusted Types dans l'app web (v1.2.5) | [`app/src/lib/trusted-types.ts`](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/app/src/lib/trusted-types.ts), entré par le commit [`33379e0`](https://github.com/CopilotKit/OpenBot/commit/33379e072c49e1ed84b3badda11449be1578c30b) | **À reprendre** (adapter) | Code public. Limite l'effet d'une injection de script dans l'app. Le commit d'origine embarque aussi les « Artifacts », à ne pas reprendre : ne prendre que la politique et l'en-tête. |
| Jetons Compose sans valeur par défaut, superviseur sur un réseau avec le serveur seul (v1.2.8) | [`2917f71`](https://github.com/CopilotKit/OpenBot/commit/2917f71737b2ccaaa4186a4c1ea3278f002f4d6d) | **À reprendre** (récupérable) | Constat 4. Fichiers publics : `docker-compose.yml`, `scripts/start.sh`, `.env.example`. Retirer la partie Desktop. |
| Domaines de messagerie autorisés appliqués à toute entrée, clés d'API et jetons d'app compris (v1.2.8) | [CHANGELOG 1.2.8](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À vérifier**, puis reprendre si besoin | Avec un seul annuaire Entra ou ProConnect, le risque est faible ; à contrôler pour les clés d'API créées avant un changement de domaine. |
| Connexion OpenBot Cloud liée au navigateur qui l'a commencée (v1.2.8) | [CHANGELOG 1.2.8](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | À ignorer | Concerne OpenBot Cloud, absent du fork. Le même défaut sur les connecteurs (constat 2) est déjà corrigé par #27. |
| Jeton d'installation hors des adresses ouvertes par Desktop et le Recorder (v1.2.8) | [`3417abe`](https://github.com/CopilotKit/OpenBot/commit/3417abe63), [`84cf14b`](https://github.com/CopilotKit/OpenBot/commit/84cf14b0e) | À ignorer | `desktop/` est retiré du fork (#21). |
| SSO obligatoire : déconnexion de Desktop et de la ligne de commande aussi (v1.2.8) | [CHANGELOG 1.2.8](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | À ignorer | Pas de Desktop ni de ligne de commande dans le fork. |
| Le harnais Claude Agent SDK n'écrit plus de secret dans son journal (v1.2.8) | [`9c009033`](https://github.com/CopilotKit/OpenBot/commit/9c009033c) | À ignorer | Harnais retiré du fork (#21). |
| Édition personnelle : seules les requêtes portant le jeton d'installation (v1.1.2) | [`9c2a1f1`](https://github.com/CopilotKit/OpenBot/commit/9c2a1f14f) | À ignorer | Pas d'édition personnelle dans un déploiement à plusieurs. |

## Changements qui affaiblissent la sécurité : à ne pas reprendre

| Changement amont | Lien | Décision | Pourquoi |
|---|---|---|---|
| Ajout d'un serveur MCP par adresse ouvert à tous les membres, avec découverte OAuth (v1.1.0) | [`7edbacc`](https://github.com/CopilotKit/OpenBot/commit/7edbacc0e) | À ignorer | Ouvre la surface du constat 8 à tous. L'amont l'a refermé aux administrateurs en v1.2.1 ([`645a5a6`](https://github.com/CopilotKit/OpenBot/commit/645a5a694e2423b9c6e81ea274e4ff465f32200c)). |
| Applications « ouvertes par défaut », un clic donne toutes les actions (v1.2.1) | [`47d6223`](https://github.com/CopilotKit/OpenBot/commit/47d6223ce) | À ignorer | Contraire au principe du fork : rien ne s'ouvre sans décision d'un administrateur. |
| Toutes les catégories d'actions sensibles ouvrables par chacun (« Allow for this conversation » pour l'envoi, le paiement) | [`d3b3ae8`](https://github.com/CopilotKit/OpenBot/commit/d3b3ae83f) | À vérifier | Le fork en a déjà le modèle (`docs/approvals.md`). Régler l'envoi, le partage et la publication sur « Demander à chaque fois » dans le paquet de l'exploitant, comme le recommande déjà ce document. |

## Fonctions utiles

Comparées aux besoins de la v1 (`docs/v1.md`) : connecteurs Microsoft 365 et Notion, lecture des
PDF, SearXNG, messages en français, Teams plus tard.

| Fonction amont | Lien | Décision | Pourquoi |
|---|---|---|---|
| Registre d'audit complet : mémoire, tâches, clés d'API, sessions, refus réseau du poste, commandes du terminal (v1.2.10) | [CHANGELOG 1.2.10](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | **À reprendre** (réécrire) | Sert l'homologation (#12) et le constat 3 (savoir ce qu'un run a lu avant d'agir). |
| Fichier HTML joint lu comme texte (v1.2.11) | [`e9726ab`](https://github.com/CopilotKit/OpenBot/commit/e9726ab17) | À ignorer | La v1 se limite aux PDF (#40). |
| Onglet inactif sans interrogation régulière du serveur (v1.2.8) | [CHANGELOG 1.2.8](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | À ignorer pour la v1 | Gain de charge, mais repose sur des événements serveur absents du fork. |
| Organisations multiples, équipes, invitations (v1.1.2 et suivantes) | [`a28e96c`](https://github.com/CopilotKit/OpenBot/commit/a28e96ccd) | À ignorer | Une instance par client. |
| Mode intégré, jetons d'app, socket d'artefacts (v1.2.8) | [`b2b4eff`](https://github.com/CopilotKit/OpenBot/commit/b2b4eff6a) | À ignorer | Hors périmètre v1. |
| Remplissage 1Password (Desktop) | [`f421d35`](https://github.com/CopilotKit/OpenBot/commit/f421d3523) | À ignorer | Desktop seulement ; le gestionnaire de mots de passe du serveur est gardé. |
| Ordinateur Windows (expérimental, v1.2.3) | [CHANGELOG 1.2.3](https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md) | À ignorer | Hors périmètre, et nouvelle surface d'attaque. |

Aucun commit publié après v1.0.3 n'apporte la lecture des PDF, SearXNG, un connecteur Teams ou une
traduction française : recherche dans les sujets des 1 093 commits (`pdf`, `searx`, `teams`,
`microsoft`, `french`, `locale`, `i18n`), le 2026-12-04. Les mentions de « Teams » visent les équipes
d'une organisation, pas Microsoft Teams.

## Suivre l'amont

- Lire la section « Security » de chaque nouvelle note de version : c'est la seule trace publique
  d'un correctif serveur.
- Ne pas monter `backend-images.env` : il ferait tourner les images fermées de l'amont.
- Refaire cette veille à chaque version mineure de l'amont.
