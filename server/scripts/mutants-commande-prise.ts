// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la création d'une compétence sous une commande déjà prise (#1909) : elle est refusée, la
 * même phrase pour tous, et le texte de la compétence qui existe reste. Les écrans de création envoient
 * `create`, et la carte d'un collègue IA aussi tant qu'elle n'a pas annoncé « La remplacer ».
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-commande-prise.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-commande-prise.ts 1 3   # seulement ces numéros
 *
 * Le banc commun est dans `support/mutants.ts`.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const ESSAI = "server/tests/competence-commande-prise.integration.test.ts";
const ECRAN_ADMIN = "app/tests/admin-skills-pages.test.tsx";
const CARTE = "app/tests/authoring-tool-cards.test.tsx";

const MAGASIN = "server/src/plugins/plugin-store/skills.ts";
const ROUTE = "server/src/plugins/route-groups/skills.ts";

const MUTANTS: Mutant[] = [
  {
    name: "une création réécrit la compétence qui porte déjà la commande",
    group: "serveur",
    file: MAGASIN,
    from: "        ? inserting.onConflictDoNothing()\n",
    to: "        ? upserting()\n",
    suites: [ESSAI],
  },
  {
    name: "la route perd l'intention de créer",
    group: "serveur",
    file: ROUTE,
    from: "    const create = body.create === true;\n",
    to: "    const create = false;\n",
    suites: [ESSAI],
  },
  {
    name: "le refus dit à une personne que la compétence est à quelqu'un d'autre",
    group: "serveur",
    file: ROUTE,
    from: "    const refusal = create ? null : await skillRefusal(context, body.slug);\n",
    to: "    const refusal = await skillRefusal(context, body.slug);\n",
    suites: [ESSAI],
  },
  {
    name: "l'écran d'administration crée sans le dire",
    group: "écrans",
    file: "app/src/components/manage/new-skill-page.tsx",
    from: "            create: true,\n",
    to: "",
    suites: [ECRAN_ADMIN],
  },
  {
    name: "l'écran d'une personne crée sans le dire",
    group: "écrans",
    file: "app/src/components/skills/new-skill.tsx",
    from: "{ ...values, create: true }",
    to: "values",
    suites: [ECRAN_ADMIN],
  },
  {
    name: "la carte d'un collègue IA remplace sans l'avoir annoncé",
    group: "écrans",
    file: "app/src/lib/copilot/skill-tools.tsx",
    from: "          ...(existing ? {} : { create: true }),\n",
    to: "",
    suites: [CARTE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([ESSAI]) });
