<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Licence

Escouade est un logiciel libre distribué sous **licence publique de l'Union européenne (EUPL)
v1.2**. Le texte de référence est dans [LICENSE](LICENSE) ; toutes les versions linguistiques
approuvées par la Commission européenne, dont la version française, ont la même valeur.

## Ce que cela permet

Chacun peut utiliser Escouade, l'étudier, le modifier et le redistribuer, gratuitement, pour tout
usage.

## Ce que cela impose

En cas de distribution ou de communication au public, y compris sous forme de service
en ligne, les [articles 3 et 5 de l’EUPL](LICENSE) précisent notamment les obligations suivantes.

- Fournir le code source ou indiquer où il est librement accessible.
- Conserver les mentions et la licence, et signaler les modifications avec leur date.
- Respecter la clause de réciprocité de l’EUPL. La clause de compatibilité de l’article 5
  concerne le cas particulier d’une œuvre dérivée qui combine Escouade avec une autre œuvre
  sous une licence compatible de l’annexe. Cette clause permet alors de distribuer ou de
  communiquer cette œuvre dérivée sous les conditions de cette licence compatible.

Voir le [texte officiel en français](https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX%3A32017D0863).

## Pourquoi l'EUPL

- **Réciprocité** : les améliorations apportées par d'autres reviennent à tous.
- **Administration** : l'EUPL fait partie des licences que les administrations françaises peuvent
  utiliser pour leurs propres codes sources (article D. 323-2-1 du code des relations entre le
  public et l'administration).
- **Droit européen** : licence rédigée par la Commission européenne, disponible dans toutes les
  langues de l'Union.

## Code d'origine

Escouade est un fork d'[OpenBot](https://github.com/CopilotKit/OpenBot) v1.0.3, publié par
CopilotKit sous licence MIT. La licence MIT autorise cette redistribution sous EUPL, à condition de
conserver sa mention : elle figure dans [LICENSES/MIT-OpenBot.txt](LICENSES/MIT-OpenBot.txt). Les
paquets `@copilotkit/*` utilisés comme dépendances restent sous leur propre licence MIT.

La pile de test de La Suite (`docker/lasuite/`) reprend des fichiers de
[Docs](https://github.com/suitenumerique/docs) v6.1.1 (DINUM, licence MIT) : `compose.yaml` et
`docs/docs.conf.template` en sont tirés. Leur mention figure dans
[LICENSES/MIT-LaSuite-Docs.txt](LICENSES/MIT-LaSuite-Docs.txt). Elle reprend aussi des fichiers de
[Fichiers (Drive)](https://github.com/suitenumerique/drive) v1.1.1 (DINUM, licence MIT) : les
services Fichiers de `compose.yaml` et `drive/drive.conf` en sont tirés. Ces fichiers et la licence de
Drive sont inchangés en v1.2.0, la version que la pile démarre. Leur mention figure dans
[LICENSES/MIT-LaSuite-Drive.txt](LICENSES/MIT-LaSuite-Drive.txt).

Les fichiers écrits pour Escouade portent l'en-tête `SPDX-License-Identifier: EUPL-1.2`. Le
[manifeste racine](package.json) indique `EUPL-1.2 AND MIT` pour tenir compte de l’origine
du code. Le [serveur Judilibre](docker/judilibre/package.json) indique `EUPL-1.2`.

## Marque

La licence ne donne aucun droit sur le nom « Escouade » ni sur le nom et les logos de WeValue
Consulting (article 5 de l'EUPL).

Escouade, Copyright (c) 2026 WeValue Consulting. Voir aussi [NOTICE](NOTICE).
