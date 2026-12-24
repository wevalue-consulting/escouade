// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des phrases du serveur dites en français (#2069) : un refus, une panne d'application et la
 * raison d'une exécution se lisent en français là où ils s'affichent, et rien d'autre n'est réécrit.
 *
 *   bun server/scripts/mutants-phrases-en-francais.ts       # depuis la racine
 *   bun server/scripts/mutants-phrases-en-francais.ts 1 4   # seulement ces numéros
 */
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
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte cherché dans le code.
    ": `^${motif}$`),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte mis à sa place.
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
    '  app: "(Docs|Drive|Microsoft 365)",\n',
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
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte cherché dans le code.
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
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
