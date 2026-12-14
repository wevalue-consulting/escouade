// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #997 : une pression de touches qui échoue ne laisse rien d'enfoncé sur l'ordinateur des
 * collègues IA, et toutes ses pressions passent par une seule fonction.
 *
 * - la fonction (`agent-computer/src/pression-touche.ts`) : la vérification des noms avant toute
 *   pression, les options passées à l'élément, le relâchement après un échec, son ordre, ce qu'il
 *   relâche, sa borne, et la coupe de la touche, celle de `shared/touches.ts` depuis #1019 ;
 * - chaque chemin qui presse une touche (`agent-computer/src/index.ts`, `sign-in.ts`) : la touche
 *   du collègue IA sans ref, par ref et sur l'élément au focus, celle d'une frappe envoyée, celle de la
 *   personne qui a pris la main, et l'envoi d'une connexion.
 *
 *   bun server/scripts/mutants-touches-relachees.ts         # depuis la racine
 *   bun server/scripts/mutants-touches-relachees.ts 3 7     # seulement ces numéros
 *
 * Chaque mutant modifie un passage, lance la suite, puis remet le fichier octet pour octet. Un mutant
 * est tué quand au moins un test de la suite échoue. Sans base de données ni navigateur : la suite
 * simule le clavier. La preuve dans Chromium, par Playwright seul
 * (`agent-computer/tests/touches-relachees-navigateur.test.ts`) et par le vrai processus de
 * l'ordinateur (`agent-computer/tests/touches-relachees-computer.test.ts`), tourne au job
 * « navigateur réel » de la CI.
 */
import { jouerLesMutants } from "./support/mutants";

const SUITE = "agent-computer/tests/pression-touche.test.ts";
const PRESSION = "agent-computer/src/pression-touche.ts";
// Escouade (#1019) : la coupe de la touche, que la pression prend à la porte des validations.
const TOUCHES = "shared/touches.ts";
const INDEX = "agent-computer/src/index.ts";
const SIGN_IN = "agent-computer/src/sign-in.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  file: string;
  from: string;
  to: string;
};

const MUTANTS: Mutant[] = [
  // Avant la pression.
  {
    name: "vérification des noms retirée : Control+NomInconnu enfonce Control avant d'échouer",
    file: PRESSION,
    from: "  if (inconnue !== undefined) throw new ToucheInconnueError(touche, inconnue);\n",
    to: "",
  },
  {
    // Texte remis sur le code de #1019 : la coupe est celle de `shared/touches.ts`, plus une copie.
    name: "coupe : « Shift++ » ne se coupe plus comme Playwright la coupe",
    file: TOUCHES,
    from: '    if (char === "+" && building) {\n',
    to: '    if (char === "+") {\n',
  },
  {
    name: "noms : ControlOrMeta n'est plus une touche de modification",
    file: PRESSION,
    from: '  "ControlOrMeta",\n  "Meta",\n',
    to: '  "Meta",\n',
  },
  // Après un échec.
  {
    name: "relâchement oublié : une pression qui échoue laisse Control enfoncée",
    file: PRESSION,
    from: "    await relacher(clavier, parties, relachementMs);\n    throw erreur;\n",
    to: "    throw erreur;\n",
  },
  {
    name: "relâchement dans le mauvais ordre : Control avant Maj",
    file: PRESSION,
    from: "  for (const partie of [...parties].reverse()) {\n",
    to: "  for (const partie of [...parties]) {\n",
  },
  {
    name: "relâchement arrêté à la touche principale : rien n'est relâché",
    file: PRESSION,
    from: "    if (!TOUCHES_DE_MODIFICATION.has(partie)) continue;\n",
    to: "    if (!TOUCHES_DE_MODIFICATION.has(partie)) break;\n",
  },
  {
    name: "relâchement de toutes les parties : un keyup d'Entrée part vers la page",
    file: PRESSION,
    from: "    if (!TOUCHES_DE_MODIFICATION.has(partie)) continue;\n",
    to: "",
  },
  {
    name: "un relâchement qui échoue masque l'erreur de la pression et arrête les suivants",
    file: PRESSION,
    from: "    await borne(clavier.up(partie), relachementMs).catch(() => undefined);\n",
    to: "    await borne(clavier.up(partie), relachementMs);\n",
  },
  // Revue de la PR 1007 : la borne de chaque relâchement.
  {
    name: "relâchement sans borne : une page occupée retient la route, Arrêter et la prise en main",
    file: PRESSION,
    from: "    await borne(clavier.up(partie), relachementMs).catch(() => undefined);\n",
    to: "    await clavier.up(partie).catch(() => undefined);\n",
  },
  {
    name: "relâchement à la borne par défaut, quelle que soit celle demandée",
    file: PRESSION,
    from: "    await relacher(clavier, parties, relachementMs);\n",
    to: "    await relacher(clavier, parties, RELACHEMENT_MS);\n",
  },
  {
    name: "la borne ne laisse plus partir le relâchement suivant : elle attend la page sans fin",
    file: PRESSION,
    from: "        minuterie = setTimeout(resolve, ms);\n",
    to: "        minuterie = setTimeout(() => undefined, ms);\n",
  },
  // Revue de la PR 1007 : les options de la pression.
  {
    name: "les options ne vont plus à l'élément : ni son délai, ni Arrêter",
    file: PRESSION,
    from: "    if (sur) await sur.press(touche, options);\n",
    to: "    if (sur) await sur.press(touche);\n",
  },
  {
    name: "la touche ne presse plus l'élément jugé : elle part là où est le focus",
    file: PRESSION,
    from: "    if (sur) await sur.press(touche, options);\n    else await clavier.press(touche);\n",
    to: "    await clavier.press(touche);\n",
  },
  // Chaque chemin par la fonction.
  {
    name: "touche sans ref : pressée par Playwright directement",
    file: INDEX,
    from: "        await presserTouche(\n          target.keyboard,\n          await keyForOpenList(target, body.key),\n        );\n",
    to: "        await target.keyboard.press(await keyForOpenList(target, body.key));\n",
  },
  {
    name: "touche par ref : pressée par Playwright directement",
    file: INDEX,
    from: "        await presserTouche(\n          target.keyboard,\n          await keyForOpenList(target, body.key, element),\n          element,\n          acting,\n        );\n        return {\n",
    to: "        await element.press(\n          await keyForOpenList(target, body.key, element),\n          acting,\n        );\n        return {\n",
  },
  {
    name: "touche sur l'élément au focus : pressée par Playwright directement",
    file: INDEX,
    from: "          throw new StaleSnapshotError(FOCUS_MOVED);\n        await presserTouche(\n          target.keyboard,\n          await keyForOpenList(target, body.key, element),\n          element,\n          acting,\n        );\n",
    to: "          throw new StaleSnapshotError(FOCUS_MOVED);\n        await element.press(\n          await keyForOpenList(target, body.key, element),\n          acting,\n        );\n",
  },
  {
    name: "Entrée d'une frappe envoyée : pressée par Playwright directement",
    file: INDEX,
    from: '      await presserTouche(\n        target.keyboard,\n        await keyForOpenList(target, "Enter", field),\n        field,\n        acting,\n      );\n',
    to: '      await field.press(await keyForOpenList(target, "Enter", field), acting);\n',
  },
  {
    name: "touche de la personne qui a la main : pressée par Playwright directement",
    file: INDEX,
    from: "    await presserTouche(target.keyboard, body.key);\n",
    to: "    await target.keyboard.press(body.key);\n",
  },
  {
    name: "Entrée d'une connexion : pressée par Playwright directement",
    file: SIGN_IN,
    from: '    await presserTouche(page.keyboard, "Enter", field, {\n      timeout: STEP_TIMEOUT_MS,\n    });\n',
    to: '    await field.press("Enter", { timeout: STEP_TIMEOUT_MS });\n',
  },
  // Escouade (#1019), à la fin pour que les numéros d'avant restent les mêmes.
  {
    name: "coupe : la pression coupe la touche autrement que la porte des validations",
    file: PRESSION,
    from: "  const parties = keyParts(touche);\n",
    to: '  const parties = touche.split("+");\n',
  },
];

/**
 * Par le banc commun (`support/mutants.ts`) : les textes de tous les mutants vérifiés avant la
 * première suite, une borne par suite, le fichier muté rendu même sur un signal. `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(
  MUTANTS.map((mutant) => ({
    ...mutant,
    group: "touches relâchées",
    suites: [SUITE],
  })),
  { needsDatabase: new Set() },
);
