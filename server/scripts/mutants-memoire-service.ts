// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la mémoire et du changement de service (#629, spec 17, « Ce qu'on ajoute », 7) : un fait
 * qu'un collègue IA observe porte les services du tour ; il n'est rendu que tant que la personne est
 * de chacun d'eux ; un fait sans services connus n'est pas rendu sur une instance à services ;
 * l'écran de la mémoire dit pourquoi un fait ne sert plus ; `index.ts` branche les services.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-memoire-service.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-memoire-service.ts 1 4   # seulement ces numéros
 *
 * Le mutant 1 est celui que demande l'issue, fait d'abord à la main : la condition de service retirée
 * de `eligibleRows`. L'essai à deux comptes de deux services le tue.
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * Sur le modèle de `mutants-chef-equipe.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const ESSAI = "server/tests/cloisonnement-deux-services.integration.test.ts";
const MAGASIN = "server/tests/memory-store.integration.test.ts";
const GROUPE = "server/tests/group-source.test.ts";
const BRANCHEMENT = "server/tests/memoire-service-branchement.test.ts";
const ECRAN = "app/tests/memory-settings.test.tsx";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([ESSAI, MAGASIN]);

const STORE = "server/src/memory/store.ts";
const GROUP_SOURCE = "server/src/plugins/group-source.ts";
const CALLS = "server/src/plugins/plugin-store/calls.ts";
const INDEX = "server/src/index.ts";
const MEMORIES = "app/src/components/memory/memories.tsx";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "rappel" | "formation" | "services" | "écran";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Le rappel : un fait observé suit les services de son tour.
  {
    name: "la condition de service est retirée de eligibleRows",
    group: "rappel",
    file: STORE,
    from: "          inTurnServices,\n",
    to: "",
    suites: [ESSAI, MAGASIN],
  },
  {
    name: "une personne sans service ne retrouve plus les faits d'un tour sans service",
    group: "rappel",
    file: STORE,
    from: `          : sql\`cardinality(\${turnServices}) = 0\`;`,
    to: "          : sql`false`;",
    suites: [MAGASIN],
  },
  {
    name: "le rappel ne relit pas les services de la personne",
    group: "rappel",
    file: STORE,
    from: "          ? { ...formed, services: await servicesOfTurn(ownerUserId) }",
    to: "          ? { ...formed, services: null }",
    suites: [ESSAI, MAGASIN],
  },
  // La formation : le fait porte les services du tour.
  {
    name: "un fait observé ne porte pas les services du tour",
    group: "formation",
    file: STORE,
    from: "          turnServices: services === null ? null : [...services],",
    to: "          turnServices: null,",
    suites: [ESSAI, MAGASIN],
  },
  // Les services du tour : ceux du groupe dans un groupe, aucun sans services déclarés.
  {
    name: "une instance sans services déclarés donne des services au tour",
    group: "services",
    file: GROUP_SOURCE,
    from: "  if (!options.declaredSourceServices?.length) return null;\n  return sourceMemberships(options, actorId);",
    to: "  return sourceMemberships(options, actorId);",
    suites: [GROUPE],
  },
  {
    name: "le magasin des applications ne donne pas les services du tour",
    group: "services",
    file: CALLS,
    from: "    servicesOfTurn: (actorId: string) => turnServices(options, actorId),",
    to: "    servicesOfTurn: async (_actorId: string) => null,",
    suites: [ESSAI],
  },
  {
    name: "index.ts ne branche pas les services sur la mémoire",
    group: "services",
    file: INDEX,
    from: "  servicesOfTurn: pluginStore.servicesOfTurn,\n",
    to: "",
    suites: [BRANCHEMENT],
  },
  // L'écran : la personne voit pourquoi un fait ne sert plus.
  {
    name: "la liste ne dit pas pourquoi un fait ne sert plus",
    group: "écran",
    file: STORE,
    from: '          row.formedBy === "bot" && current !== null\n            ? withheldFor(turn, current)\n            : null,',
    to: "          null,",
    suites: [ESSAI, MAGASIN],
  },
  {
    name: "un fait sans services connus est dit rendu",
    group: "écran",
    file: STORE,
    from: '  if (turn === null) return "service_unknown";',
    to: "  if (turn === null) return null;",
    suites: [MAGASIN],
  },
  {
    name: "l'écran ne montre pas la mention",
    group: "écran",
    file: MEMORIES,
    from: "        {memory.withheld && (",
    to: "        {false && (",
    suites: [ECRAN],
  },
  {
    name: "l'écran confond les deux mentions",
    group: "écran",
    file: MEMORIES,
    from: '            {memory.withheld === "left_service"',
    to: '            {memory.withheld !== "left_service"',
    suites: [ECRAN],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous les mutants,
 * mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne ; le fichier muté
 * est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
