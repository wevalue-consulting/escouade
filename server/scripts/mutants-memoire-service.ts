// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la mémoire et du changement de service (#629, spec 17, « Ce qu'on ajoute », 7) : un fait
 * qu'un collègue IA observe porte les services du tour ; il n'est rendu que tant que la personne est
 * de chacun d'eux ; un fait sans services connus n'est pas rendu sur une instance à services ;
 * l'écran de la mémoire dit pourquoi un fait ne sert plus ; `index.ts` branche les services.
 *
 * Et le rappel par sens (#8, revue de la PR 860) : des textes différents refusés seuls de suite
 * font une panne ; un passage n'essaie qu'un nombre borné de textes un à un ; la pause s'allonge ;
 * un lot qui fait toujours tomber le fournisseur ne bloque pas le rattrapage ; une mémoire oubliée
 * perd son vecteur. Puis (revue de fa7dc18) : une panne du calcul ne coupe pas les recherches, qui
 * ont leur propre pause, courte, ouverte par une panne générale seulement ; une redirection n'est
 * pas suivie, essayé avec le vrai `fetch` et deux serveurs locaux.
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
const SENS = "server/tests/memoire-rappel-par-sens.integration.test.ts";
const SENS_UNITAIRE = "server/tests/memoire-rappel-par-sens.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([ESSAI, MAGASIN, SENS]);

const STORE = "server/src/memory/store.ts";
const GROUP_SOURCE = "server/src/plugins/group-source.ts";
const CALLS = "server/src/plugins/plugin-store/calls.ts";
const INDEX = "server/src/index.ts";
const MEMORIES = "app/src/components/memory/memories.tsx";
const RAPPEL_PAR_SENS = "server/src/memory/rappel-par-sens.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "rappel" | "formation" | "services" | "écran" | "sens";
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
    from: "        ? { ...formed, services: await servicesOfTurn(ownerUserId) }",
    to: "        ? { ...formed, services: null }",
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
    from: '        {memory.withheld && (\n          <ItemDescription className="line-clamp-none" id={withheldNote}>',
    to: '        {false && (\n          <ItemDescription className="line-clamp-none" id={withheldNote}>',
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
  {
    name: "l'interrupteur d'un fait qui ne sert plus n'est pas relié à sa raison (#758)",
    group: "écran",
    file: MEMORIES,
    from: "          aria-describedby={\n            memory.withheld ?",
    to: "          aria-describedby={\n            false ?",
    suites: [ECRAN],
  },
  {
    name: "la personne ne peut plus éteindre un fait qui ne sert plus (#758)",
    group: "écran",
    file: MEMORIES,
    from: "          disabled={save.isPending}\n          onCheckedChange={(enabled) => update({ enabled })}",
    to: "          disabled={save.isPending || Boolean(memory.withheld)}\n          onCheckedChange={(enabled) => update({ enabled })}",
    suites: [ECRAN],
  },
  // Le rappel par sens : un fournisseur qui refuse tout ne reçoit qu'une poignée d'appels.
  {
    name: "des textes différents refusés seuls de suite ne font jamais une panne",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "    if (refusDeSuite < REFUS_AVANT_PANNE) return resultat;",
    to: "    return resultat;",
    suites: [SENS],
  },
  {
    name: "un passage essaie un à un chaque texte d'un lot refusé, sans limite",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "      if (budget.essaisSeuls <= 0)",
    to: "      if (budget.essaisSeuls < -1_000_000)",
    suites: [SENS],
  },
  {
    name: "la pause ne s'allonge pas d'une panne à la suivante",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "    pannesDeSuite += 1;",
    to: "    pannesDeSuite = 1;",
    suites: [SENS],
  },
  {
    name: "un lot qui fait tomber le fournisseur n'est pas coupé en deux",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "          if (lignes.length > 1) taille = Math.ceil(lignes.length / 2);",
    to: "          if (lignes.length > 1) taille = lignes.length;",
    suites: [SENS],
  },
  {
    name: "un texte seul qui fait tomber le fournisseur n'est jamais sauté",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "          else curseur = derniere.id;",
    to: "          else taille = 1;",
    suites: [SENS],
  },
  {
    name: "oubliée, une mémoire garde le vecteur de son texte",
    group: "sens",
    file: STORE,
    from: "          // Oubliée, une mémoire ne garde pas non plus le vecteur de son texte.\n          ...withoutVector,\n",
    to: "",
    suites: [SENS],
  },
  // Les recherches ont leur propre pause : une panne du calcul ne les coupe pas.
  {
    name: "la pause du rattrapage coupe aussi les recherches",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "      if (maintenant() < pauseRecherchesJusqua) return null;",
    to: "      if (maintenant() < Math.max(pauseRecherchesJusqua, pauseLotsJusqua))\n        return null;",
    suites: [SENS],
  },
  {
    name: "une recherche qui tombe sur une panne générale n'ouvre pas de pause",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "    if (pause) pauseRecherchesJusqua = instant + PAUSE_RECHERCHE_MS;",
    to: "",
    suites: [SENS_UNITAIRE, SENS],
  },
  {
    name: "toute erreur d'une recherche ouvre la pause des recherches",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: "    const pause = resultat.generale === true;",
    to: "    const pause = true;",
    suites: [SENS_UNITAIRE],
  },
  {
    name: "une redirection du fournisseur est suivie",
    group: "sens",
    file: RAPPEL_PAR_SENS,
    from: '          redirect: "manual",',
    to: '          redirect: "follow",',
    suites: [SENS_UNITAIRE],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous les mutants,
 * mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne ; le fichier muté
 * est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
