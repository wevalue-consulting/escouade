<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Maquettes de l'interface cible

Référence visuelle et textuelle de l'application Escouade : les cinq écrans montrés sur le site
escouade.wevalue.consulting, sur un exemple fictif (une préfecture, l'agente Camille Martin, trois
collègues IA). Ce dossier sert aux tâches 3 (thème DSFR) et 5 (interface en français) du
[brief](../souverainete/brief-claude-code.md).

Depuis l'issue #38, les couleurs, la police et les coins de l'application sont ceux du site
escouade-site, et non plus ceux des captures de ce dossier. Les maquettes restent la référence de la
disposition, des libellés, des avatars et des états.

| Fichier | Contenu |
|---|---|
| `ecrans/<écran>-clair.png`, `ecrans/<écran>-sombre.png` | Capture de chaque écran, thèmes clair et sombre |
| `maquettes.html` | Les cinq écrans en HTML et CSS, avec les avatars des collègues IA ; s'ouvre sans réseau. `?theme=dark` pour le sombre |
| `polices/` | Archivo et Source Sans 3, les polices des maquettes, avec leurs licences (SIL OFL 1.1). L'application utilise DM Sans, comme le site (`app/src/assets/fonts/dm-sans.woff2`, licence `app/public/fonts/OFL-DMSans.txt`, livrée avec l'app) |

## Les cinq écrans

| Écran | Capture | Écran de l'application |
|---|---|---|
| Connexion | `ecrans/connexion-clair.png` | `app/src/routes/sign-in` |
| Confier une tâche | `ecrans/tache-clair.png` | conversation avec un collègue IA (`_authed/_app`), écran du collègue IA, activité |
| Valider une action | `ecrans/validation-clair.png` | carte de validation dans la conversation, `approvals.tsx` |
| Règles d'action | `ecrans/regles-clair.png` | administration, règles d'action (CEL) |
| Registre d'audit | `ecrans/registre-clair.png` | administration, registre et export |

## Deux thèmes, une même structure

Le DSFR est réservé aux sites et applications de l'État (ministères, administrations centrales,
préfectures). Il ne peut pas être le thème par défaut : une collectivité, un opérateur ou une démo de
WeValue n'y ont pas droit. D'où deux thèmes :

1. **Thème Escouade, par défaut** : celui du site escouade-site. Police DM Sans (texte et titres),
   le fichier du site servi par le déploiement (`app/src/assets/fonts/dm-sans.woff2`), jamais depuis
   Google Fonts ni un CDN. Couleurs ci-dessous, aucune de la Marque État.
2. **Thème DSFR**, activé par `OPENBOT_THEME=dsfr` pour un service de l'État (#3) : les couleurs et
   les jetons du DSFR 1.15.4, écrits sur les jetons de l'application (`app/src/themes/dsfr.css`),
   servis par le déploiement, jamais par un CDN. Police Arial, la police de repli du DSFR, ou Marianne
   quand le service de l'État la dépose lui-même : ni Marianne ni le bloc-marque ne sont livrés (voir
   le [guide de l'administrateur](../guide/administrateurs.md#thème-dsfr-services-de-létat)).

Les maquettes fixent ce qui ne change pas d'un thème à l'autre : la disposition des écrans, l'ordre
des informations, les libellés, les avatars et les états. Le thème DSFR garde les composants de
l'application et leur donne les couleurs du DSFR ; le tableau de correspondance indique les
composants du DSFR dont ils prennent la place, pour le jour où le paquet serait embarqué.

### Couleurs du thème Escouade

Les jetons du site (`escouade-site/public/index.html`), posés sur ceux de shadcn dans
`app/src/theme.css`. Le test `app/tests/design-tokens.test.ts` les fige et vérifie le contraste AA
de chaque paire.

| Rôle | Jeton du site | Clair | Sombre |
|---|---|---|---|
| Fond | `--bg` | `#ffffff` | `#0a1b27` |
| Carte, menu | `--card` | `#ffffff` | `#122a3b` |
| Texte | `--ink` | `#0e2c3f` | `#e6edf3` |
| Texte secondaire | `--soft` | `#4d5d77` | `#a9b8c8` |
| Fond gris (barre latérale, boutons secondaires) | `--surface` | `#f4f6f8` | `#0e2433` |
| Fond violet pâle (ligne survolée) | `--accent-bg` | `#efedff` | `#1d2652` |
| Violet (texte, liens, focus) | `--accent` | `#5a45f5` | `#aa9fff` |
| Bouton principal | `--btn` | `#6450fb`, survol `#4f3ae8` | `#6b58ff`, survol `#4f3ae8` |
| Vert (autorisé, validé) | `--ok-ink` | `#05704f` | `#5ff0bd` |
| Fond vert (pastille « prêt », ligne ajoutée, case cochée) | `--ok-bg` | `#dcfbef` | `#0e3a2e` |
| Avertissement (à surveiller, sauté, pas fait) : texte, fond | `--wait-ink`, `--wait-bg` | `#a33a08`, fond `#ffece3` | `#ffb08e`, fond `#41210f` |
| Orange (validation requise : filets et pastilles) | `--orange`, `--wait-bg` | `#fb5f24`, fond `#ffece3` | `#fb5f24`, fond `#41210f` |
| Refusé, destructif (texte) | `--wait-ink` | `#a33a08` | `#ffb08e` |
| Filet | `--line` | `#dfe4ea` | `#28465f` |
| Bord des champs, interrupteur éteint, curseur de défilement | aucun (plus foncé que `--line`) | `#7d8ca0` | `#6a8aa5` |
| Bandeau | `--night` | `#0e2c3f` | `#0e2c3f` |

Deux écarts au site :

- le bouton principal passe à `#6b58ff` en sombre, pour se détacher à 3:1 d'une carte sombre
  (`#6450fb` y fait 2,87:1) en gardant le blanc à 4,5:1 ;
- le bord des champs (`--input`) ne reprend pas le filet du site, qui ne fait que 1,28:1 sur blanc.
  Il est à 3:1 au moins sur chaque surface où un champ est posé : 3,16:1 sur le gris de la barre
  latérale en clair, 4,08:1 sur une carte sombre (WCAG 2.2, critère 1.4.11).

L'orange n'est jamais une couleur de texte (3,1:1 sur blanc).

Les états prennent ces jetons, jamais une teinte de Tailwind (`text-amber-600` et ses pareils, qui
échappaient aux contrastes vérifiés ; #65) : `--success` et `--success-surface` pour ce qui a réussi,
`--warning` et `--warning-surface` pour ce qui est à surveiller, `--destructive` pour un refus ou un
échec, `--decision` pour la pastille de ce qui attend une personne, `--link` pour ce qu'un collègue IA
est en train de faire. `design-tokens.test.ts` refuse toute teinte de la palette dans l'app. Le site
n'a que deux encres d'état : un avertissement prend la même que le refus, et le mot qui l'accompagne
dit la différence. Aucun état ne se dit par la couleur seule (WCAG 2.2, 1.4.1) : un mot ou une
icône le porte aussi. Le thème DSFR donne à chaque jeton son pendant : `--success`, `--warning` et
`--destructive` pour les couleurs « success », « warning » et « error », leurs fonds pour les
« background-contrast » correspondants ; l'avertissement et le refus y ont chacun leur couleur.
`app/tests/theme-dsfr.test.ts` fige ces valeurs, sans aucune retouche des couleurs du DSFR (§14 de
ses modalités). `design-tokens.test.ts` vérifie les mêmes paires de contraste que pour le thème
Escouade, et liste une à une celles qui restent sous l'AA dans nos composants (le bouton destructif
sur sa teinte, l'indication d'un champ en sombre) : elles se corrigent dans les composants.

Suivant les guides Modern Web Guidance de Chrome, les barres de défilement gardent la largeur du
navigateur et un curseur à 3:1. En couleurs forcées (contraste élevé de Windows), la ligne choisie de
la barre latérale prend un contour aux couleurs du système, et le bandeau un filet.

Coins arrondis (`--radius` 0,875 rem ; boutons en pilule, comme ceux du site), ombre du site
sur les menus et les fenêtres, filets de 1 px. Le logo et le favicon sont ceux du site : un carré
bleu nuit, un point menthe, deux points violets.

### Correspondance avec le DSFR

| Élément des maquettes | Composant DSFR |
|---|---|
| Bandeau bleu « Escouade » et nom de l'agent | En-tête (`fr-header`) |
| Bouton « S'identifier avec ProConnect » | Bouton ProConnect officiel (fourni par ProConnect), dans les deux thèmes |
| Barre latérale (collègues IA, récents, administration) | Menu latéral (`fr-sidemenu`) |
| Tableaux (suivi, registre) | Tableau (`fr-table`) |
| Carte de validation à bord rouge | Mise en avant (`fr-callout`) ou alerte (`fr-alert`) avec groupe de boutons (`fr-btns-group`) |
| « Autoriser une fois » / autres choix / « Refuser » | Bouton principal, boutons secondaires, bouton tertiaire |
| « Appliquée » / « Essai » | Badge (`fr-badge--success`, `fr-badge--warning`) |
| « AUTORISÉ » / « REFUSÉ » / « VALIDÉ PAR L'AGENT » | Badge (`fr-badge--success`, `fr-badge--error`, `fr-badge--info`) |
| Filtres du registre | Tags (`fr-tag`) ; « Exporter en CSV » en bouton principal |
| Activité (« Lu · fichier », taille) | Liste simple, texte secondaire pour la taille |

Les avatars des collègues IA n'ont pas d'équivalent dans le DSFR : les garder dans les deux thèmes
(SVG dans `maquettes.html`, fonction `avatar()`).

## Libellés français

À reprendre tels quels dans la traduction (tâche 5). Dans Escouade, « agent » désigne toujours la
personne, l'agent public ; l'IA est un « collègue IA ». Ne jamais traduire « Bot », ni « agent » au sens
de l'IA dans l'interface d'origine, par « agent ».

| Interface d'origine | Escouade |
|---|---|
| Bot, Coworker | collègue IA, collègues IA |
| Sign in | Se connecter ; bouton « S'identifier avec ProConnect » |
| Approval, approvals | validation, validations |
| Approve once / for this conversation / always | Autoriser une fois / Pour cette conversation / Toujours ici |
| Deny | Refuser |
| Boundary rules, action rules | Règles d'action |
| Enforced / dry run | Appliquée / Essai |
| Audit log | Registre (titre complet : Registre d'audit) |
| Allowed / denied / approved by user | AUTORISÉ / REFUSÉ / VALIDÉ PAR L'AGENT |
| Export CSV | Exporter en CSV |
| People / Models | Personnes / Modèles |
| Recent | Récents |
| Routines | Tâches programmées |
| Read · file / Modified · file | Lu · fichier / Modifié · fichier |
| Admin | Administration |

Ton : phrases courtes, vouvoiement, pas d'anglicisme quand un mot français existe. Les noms des
briques restent tels quels : Albert, ProConnect, Docs, Grist, Fichiers, Tchap.
