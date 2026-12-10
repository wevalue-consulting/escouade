// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#496) : la décision « une personne seule ou plusieurs » du serveur, pour l'image
 * tout-en-un.
 *
 * `docker/s6/scripts/separate-workspaces.sh` la lit avant de démarrer l'ordinateur, pour savoir s'il
 * sépare les dossiers des collègues IA. Elle n'est pas réécrite ici : c'est `modeUnePersonne`
 * (`src/config.ts`), la règle que le serveur suit pour `config.singleUser`. L'environnement est lu
 * comme le serveur le lit : depuis le même dossier, par le même bun, et après `sovereign-defaults.ts`,
 * importé en premier comme dans `src/index.ts`.
 *
 * Écrit `une-personne` ou `plusieurs-personnes` sur la sortie standard, et rien d'autre. Quand le
 * serveur refuserait de démarrer pour son identité, la commande lève et sort en erreur sans rien
 * écrire sur la sortie standard : le script sépare alors les dossiers.
 */
import "../src/sovereign-defaults";
import { modeUnePersonne } from "../src/config";

console.log(
  modeUnePersonne(process.env) ? "une-personne" : "plusieurs-personnes",
);
