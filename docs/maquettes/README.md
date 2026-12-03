<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Maquettes de l'interface cible

Référence visuelle et textuelle de l'application Escouade : les cinq écrans montrés sur le site
escouade.wevalue.consulting, sur un exemple fictif (une préfecture, l'agente Camille Martin, trois
collègues IA). Ce dossier sert aux tâches 3 (thème DSFR) et 5 (interface en français) du
[brief](../souverainete/brief-claude-code.md).

| Fichier | Contenu |
|---|---|
| `ecrans/<écran>-clair.png`, `ecrans/<écran>-sombre.png` | Capture de chaque écran, thèmes clair et sombre |
| `maquettes.html` | Les cinq écrans en HTML et CSS, avec les avatars des collègues IA ; s'ouvre sans réseau. `?theme=dark` pour le sombre |
| `polices/` | Archivo et Source Sans 3 (licence SIL OFL 1.1), utilisées par le thème Escouade |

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

1. **Thème Escouade, par défaut** : celui des maquettes. Polices Archivo (titres) et Source Sans 3
   (texte), servies depuis le déploiement (`@fontsource-variable/archivo`, `@fontsource/source-sans-3`),
   jamais depuis Google Fonts. Couleurs ci-dessous.
2. **Thème DSFR**, activé par `OPENBOT_THEME=dsfr` pour un client de l'État (tâche 3) : composants,
   couleurs et police Marianne du paquet `@gouvfr/dsfr`, servis depuis le déploiement, jamais depuis un
   CDN.

Les maquettes fixent ce qui ne change pas d'un thème à l'autre : la disposition des écrans, l'ordre
des informations, les libellés, les avatars et les états. Avec le thème DSFR, les composants du DSFR
priment sur le dessin des maquettes ; le tableau de correspondance indique lesquels prendre.

### Couleurs du thème Escouade

| Rôle | Clair | Sombre |
|---|---|---|
| Fond | `#ffffff` | `#10101c` |
| Texte | `#141428` | `#ececf6` |
| Texte secondaire | `#3d3d55` | `#c4c4d8` |
| Bleu (aplats, bouton principal, bandeau) | `#000091` | `#000091` |
| Bleu (texte, liens) | `#000091` | `#9a9aff` |
| Survol du bouton principal | `#1212ff` | `#1212ff` |
| Rouge (validation requise, refus) | `#e1000f`, texte `#ce0500` | `#e1000f`, texte `#ff7b7b` |
| Vert (autorisé, règle appliquée) | `#18753c` | `#3fc27a` |
| Filet | `#dcdce6` | `#2e2e44` |
| Fond gris (barre latérale, en-têtes de tableau) | `#f6f6f6` | `#16161f` |

Angles droits partout, pas d'ombre sauf sur la fenêtre principale, filets de 1 px. Le rouge est
réservé à ce qui attend une décision ou a été refusé.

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
