# Licence

Escouade est un logiciel libre distribué sous **licence publique de l'Union européenne (EUPL)
v1.2**. Le texte de référence est dans [LICENSE](LICENSE) ; toutes les versions linguistiques
approuvées par la Commission européenne, dont la version française, ont la même valeur.

## Ce que cela permet

Chacun peut utiliser Escouade, l'étudier, le modifier et le redistribuer, gratuitement, pour tout
usage.

## Ce que cela impose

Qui distribue Escouade, ou le met à disposition d'autres personnes, y compris sous forme de service
en ligne, doit :

- le faire sous la même licence (EUPL), ou sous une licence compatible de son annexe (GPL, AGPL,
  MPL, CeCILL, notamment) ;
- fournir le code source de ses modifications, ou indiquer où il est librement accessible ;
- conserver les mentions de copyright et de licence, et signaler ses modifications.

Une version modifiée d'Escouade ne peut donc pas être refermée.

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

Le thème DSFR (`app/src/themes/dsfr.css`) reprend les couleurs du
[Système de Design de l'État](https://github.com/GouvernementFR/dsfr) v1.15.4, publiées par le
Service d'Information du Gouvernement sous Licence Ouverte 2.0 (Etalab), qui demande d'en citer la
source et la date de mise à jour (12 octobre 2026, publication de la v1.15.4) : la mention figure
dans [NOTICE](NOTICE). Son usage reste encadré par les modalités d'utilisation du DSFR, qui le
réservent aux services de l'État, sur un nom de domaine en `.gouv.fr`. La police Marianne et le
bloc-marque de l'État n'en font pas partie et ne sont pas distribués avec Escouade.

Les fichiers écrits pour Escouade portent l'en-tête `SPDX-License-Identifier: EUPL-1.2`. Les
paquets du dépôt sont déclarés `EUPL-1.2 AND MIT`.

## Marque

La licence ne donne aucun droit sur le nom « Escouade » ni sur le nom et les logos de WeValue
Consulting (article 5 de l'EUPL).

Escouade, Copyright (c) 2026 WeValue Consulting. Voir aussi [NOTICE](NOTICE).
