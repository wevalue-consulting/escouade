// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des phrases du serveur dites en français (#2069) : un refus, une panne d'application et la
 * raison d'une exécution se lisent en français là où ils s'affichent, et rien d'autre n'est réécrit.
 *
 *   bun server/scripts/mutants-phrases-en-francais.ts       # depuis la racine
 *   bun server/scripts/mutants-phrases-en-francais.ts 1 4   # seulement ces numéros
 */
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: les textes cherchés dans le code.
import { jouerLesMutants, type Mutant } from "./support/mutants";

const MODELES = "app/src/lib/i18n/server-templates.ts";
const MOTS = "app/src/lib/i18n/server-words.ts";
const PHRASES = "app/src/lib/plugins/phrases-du-serveur.ts";
const TACHES = "app/src/components/routines/routines-list.tsx";
const TITRE = "app/src/lib/channels/label.ts";

const mutant = (
  name: string,
  file: string,
  from: string,
  to: string,
): Mutant => ({
  name,
  group: "phrases",
  file,
  from,
  to,
  suites: ["app/tests/phrases-du-serveur-en-francais.test.tsx"],
});

const MUTANTS: Mutant[] = [
  mutant(
    "un refus reste en anglais, comme avant",
    MOTS,
    " ?? modeleDuServeur(lu) ?? text;",
    " ?? text;",
  ),
  mutant(
    "la raison d'un échec de tâche reste en anglais",
    MOTS,
    "providerRefusalForPerson(raison) ?? serverWords(raison)",
    "raison",
  ),
  mutant(
    "l'erreur d'une application reste en anglais",
    PHRASES,
    "modeleDuServeur(erreur) ?? erreur",
    "erreur",
  ),
  mutant(
    "un outil qui ne répond pas le dit en anglais",
    PHRASES,
    "    return modeleDuServeur(answer);\n",
    "    return undefined;\n",
  ),
  mutant(
    "le début d'une phrase suffit",
    MODELES,
    ": `^${motif}$`),",
    ": `^${motif}`),",
  ),
  mutant(
    "une suite connue fait traduire un début inconnu",
    MODELES,
    "    if (trouve && debut)\n",
    "    if (trouve)\n",
  ),
  mutant(
    "une autre application passe pour Docs",
    MODELES,
    '  app: "(Docs|Drive|Microsoft 365|Google Drive|Albert|SearXNG)",\n',
    '  app: "(.+)",\n',
  ),
  mutant(
    "Fichiers s'appelle Drive",
    MODELES,
    'app === "Drive" ? "Fichiers" : app',
    "app",
  ),
  mutant(
    "le détail de l'application est perdu",
    MODELES,
    'detail ? ` Précision donnée : ${detail}` : ""',
    '""',
  ),
  mutant(
    "l'historique d'une tâche reste en anglais",
    TACHES,
    "serverWords(run.error)",
    "run.error",
  ),
  mutant(
    "les premiers mots de la personne sont traduits",
    TITRE,
    "ligne && !channel.opening?.trim() ?",
    "ligne ?",
  ),
  // Le serveur change une phrase sans sa traduction : l'essai de garde doit le voir.
  mutant(
    "garde : une phrase de Fichiers change, celle de Docs reste",
    "server/src/plugins/lasuite-drive.ts",
    '? "Drive did not answer in time."',
    '? "Drive did not answer quickly."',
  ),
  mutant(
    "garde : une phrase de Microsoft 365 s'allonge",
    "server/src/plugins/microsoft-graph.ts",
    '? "Microsoft 365 did not answer in time."',
    '? "Microsoft 365 did not answer in time. Sorry."',
  ),
  mutant(
    "garde : une phrase assemblée change",
    "server/src/plugins/lasuite-docs.ts",
    "in the Docs trash${jour",
    "in the Docs bin${jour",
  ),
  mutant(
    "garde : une phrase de Docs, écrite dans shared, change",
    "shared/lasuite-docs.ts",
    'injoignable: "Docs could not be reached"',
    'injoignable: "Docs is out of reach"',
  ),
  mutant(
    "le détail de l'application est réécrit après « Cause: »",
    MODELES,
    "compiler(modele, PANNE_DU_SERVICE)",
    'compiler(modele, "[^\\\\n]*\\\\S")',
  ),
  mutant(
    "garde : le refus d'un compte change d'ordre",
    "server/src/plugins/plugin-store/context.ts",
    "`${title} isn't set up correctly. Ask an admin to set it up again.`",
    "`Ask an admin to set it up again. ${title} isn't set up correctly.`",
  ),
  mutant(
    "garde : la raison d'une tâche change de ponctuation",
    "server/src/routines/runner.ts",
    '"the routine is paused"',
    '"the routine is paused."',
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
