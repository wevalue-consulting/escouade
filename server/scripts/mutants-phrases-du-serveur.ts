// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des phrases qu'Escouade écrit autour du résultat d'une application (#2041) : elles se lisent
 * en français dans une étape dépliée, et le texte d'un tiers qui les recopie n'est jamais réécrit.
 *
 *   bun server/scripts/mutants-phrases-du-serveur.ts       # depuis la racine
 *   bun server/scripts/mutants-phrases-du-serveur.ts 1 4   # seulement ces numéros
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const PHRASES = "app/src/lib/plugins/phrases-du-serveur.ts";
const RECHERCHE = "shared/messagerie-recherche.ts";
const RESULTAT = "app/src/lib/plugins/tool-result.ts";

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
  suites: ["app/tests/phrases-du-serveur-fil.test.tsx"],
});

const MUTANTS: Mutant[] = [
  mutant(
    "les phrases restent en anglais, comme avant",
    RESULTAT,
    "return phrasesDuServeurPourPersonne(name, answer);",
    "return undefined;",
  ),
  mutant(
    "l'interface en anglais les lit en français",
    PHRASES,
    'if (!answer || locale() !== "fr") return;',
    "if (!answer) return;",
  ),
  mutant(
    "un texte sans l'enveloppe du serveur passe pour son erreur",
    PHRASES,
    "const debut = ENVELOPPE.exec(cause);",
    'const debut = ENVELOPPE.exec(cause) ?? ["", "error"];',
  ),
  mutant(
    "un courriel lu qui recopie la phrase est réécrit",
    PHRASES,
    '  if (name !== "mcp__messagerie__search_mail") return;\n',
    "",
  ),
  mutant(
    "le reste de la liste est perdu",
    PHRASES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte cherché dans le code.
    "(lu.dossier)}${lignes}`",
    "(lu.dossier)}`",
  ),
  mutant(
    "la ligne d'un courriel garde ses mots anglais",
    PHRASES,
    '.split("\\n").map(courriel).join("\\n")',
    "",
  ),
  mutant(
    "un objet qui contient les mots anglais est réécrit",
    PHRASES,
    'sujet === "(no subject)" ?',
    'sujet?.includes("(no subject)") ?',
  ),
  mutant(
    "la phrase est cherchée ailleurs qu'à la première ligne",
    PHRASES,
    "lireEnteteDeRecherche(contenu.slice(0, fin))",
    'lireEnteteDeRecherche(contenu.split("\\n").at(1) ?? "")',
  ),
  mutant(
    "le début de la phrase n'est plus vérifié",
    RECHERCHE,
    "      ligne.startsWith(avant) &&\n",
    "",
  ),
  mutant(
    "la fin de la phrase n'est plus vérifiée",
    RECHERCHE,
    "      ligne.startsWith(avant) &&\n      ligne.endsWith(apres)\n",
    "      ligne.startsWith(avant)\n",
  ),
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
