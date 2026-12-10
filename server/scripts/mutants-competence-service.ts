// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la compétence d'une personne au tour d'une autre (#775, suite de #631) : sur une
 * instance à services, la compétence qu'une personne a écrite n'est donnée qu'aux tours de chacun de
 * ses services, relus à chaque appel (ceux du groupe dans un groupe) ; l'autrice reçoit toujours la
 * sienne, une compétence de l'instance va à tous ; une lecture qui casse retient la compétence. Le
 * menu `/` (`GET /api/plugins/for/:agentId`) lit le même tri, et le routage de l'accueil
 * (`POST /api/route`) aussi (#922). Sans services, rien ne change.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-competence-service.ts       # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-competence-service.ts 1 3   # seulement ces numéros
 *
 * Le mutant 1 est celui que demande l'issue, fait d'abord à la main : le filtre retiré du magasin.
 * L'essai à deux comptes de deux services le tue : A, des finances, reçoit alors les consignes de la
 * compétence de B, des ressources humaines, par le collègue IA de B rendu public.
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * Sur le modèle de `mutants-registre-services.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const ESSAI = "server/tests/cloisonnement-deux-services.integration.test.ts";
const REGLE_TESTS = "server/tests/competence-service.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([ESSAI]);

const MAGASIN = "server/src/plugins/plugin-store/grants.ts";
const REGLE = "server/src/plugins/competence-service.ts";
const OUTILS = "server/src/plugins/tools.ts";
const APP = "server/src/app.ts";
const ROUTAGE = "server/src/apprentissage/livraison.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "tour" | "règle" | "lecture" | "branchement";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Le tour : le magasin ne rend pas la compétence d'autrui hors de ses services.
  {
    name: "le filtre retiré du magasin : le tour de A reçoit la compétence de B",
    group: "tour",
    file: MAGASIN,
    from: "      const skillRows = posees.filter((row) => !retenues.has(row.slug));\n",
    to: "      const skillRows = posees;\n",
    suites: [ESSAI],
  },
  {
    name: "le tour lit les compétences du collègue IA sans dire pour qui",
    group: "branchement",
    file: OUTILS,
    from: "  const granted = await options.store.listForAgent(\n    options.botId,\n    options.actorId,\n  );\n",
    to: "  const granted = await options.store.listForAgent(options.botId);\n",
    suites: [ESSAI],
  },
  {
    name: "sans services déclarés, la compétence d'autrui est retenue quand même",
    group: "tour",
    file: REGLE,
    from: "  if (!annuaire.declaredSourceServices?.length) return retenues;\n",
    to: "",
    suites: [ESSAI, REGLE_TESTS],
  },
  {
    name: "une compétence de l'instance est retenue",
    group: "tour",
    file: REGLE,
    from: "      competence.ownerUserId !== null && competence.ownerUserId !== lecteur,\n",
    to: "      competence.ownerUserId !== lecteur,\n",
    suites: [ESSAI, REGLE_TESTS],
  },
  {
    name: "l'autrice ne reçoit plus la sienne hors de ses services",
    group: "tour",
    file: REGLE,
    from: "      competence.ownerUserId !== null && competence.ownerUserId !== lecteur,\n",
    to: "      competence.ownerUserId !== null,\n",
    suites: [REGLE_TESTS],
  },
  // La règle : chacun des services de l'autrice, et au moins un.
  {
    name: "une autrice d'aucun service donne sa compétence à tous",
    group: "règle",
    file: REGLE,
    from: "    servicesDeLAutrice.length > 0 &&\n",
    to: "",
    suites: [REGLE_TESTS],
  },
  {
    name: "un service commun suffit, au lieu de chacun des services de l'autrice",
    group: "règle",
    file: REGLE,
    from: "    servicesDeLAutrice.every((service) => servicesDuTour.includes(service))",
    to: "    servicesDeLAutrice.some((service) => servicesDuTour.includes(service))",
    suites: [REGLE_TESTS],
  },
  // La lecture des services : ceux du tour, ceux de l'autrice, et une lecture qui casse.
  {
    name: "dans un groupe, tous les services de la personne comptent au lieu de celui du groupe",
    group: "lecture",
    file: REGLE,
    from: "  const duTour = await turnServices(annuaire, lecteur).catch(() => []);\n",
    to: "  const duTour = await (\n    annuaire.sourceServicesOf?.(lecteur) ?? Promise.resolve([])\n  ).catch(() => []);\n",
    suites: [REGLE_TESTS],
  },
  {
    name: "les services de l'autrice sont lus comme ceux de qui lit",
    group: "lecture",
    file: REGLE,
    from: "        annuaire.sourceServicesOf?.(autrice) ?? Promise.resolve([])\n",
    to: "        annuaire.sourceServicesOf?.(lecteur) ?? Promise.resolve([])\n",
    suites: [ESSAI, REGLE_TESTS],
  },
  {
    name: "les services du tour illisibles (groupe en lecture seule) ouvrent tous les services",
    group: "lecture",
    file: REGLE,
    from: "  const duTour = await turnServices(annuaire, lecteur).catch(() => []);\n",
    to: "  const duTour = await turnServices(annuaire, lecteur).catch(\n    () => annuaire.declaredSourceServices ?? [],\n  );\n",
    suites: [REGLE_TESTS],
  },
  {
    name: "les services de l'autrice illisibles valent ceux du tour",
    group: "lecture",
    file: REGLE,
    from: "      ).catch(() => []);\n      parAutrice.set(autrice, services);\n",
    to: "      ).catch(() => duTour ?? []);\n      parAutrice.set(autrice, services);\n",
    suites: [REGLE_TESTS],
  },
  /*
   * #922 : le fil de groupe, dans le magasin lui-même. `sourceThreadId` est lu par un import
   * dynamique, que le mutant porte : un seul texte change, et le module se charge.
   */
  {
    name: "dans un fil de groupe, le magasin saute le filtre : le tour de groupe reçoit la compétence de B",
    group: "tour",
    file: MAGASIN,
    from: '        typeof reader === "string"\n          ? await competencesRetenuesAuTour(',
    to: '        typeof reader === "string" &&\n        !(await import("../group-source")).sourceThreadId()\n          ? await competencesRetenuesAuTour(',
    suites: [ESSAI],
  },
  // #922 : le routage de l'accueil lit les commandes pour la personne qui écrit.
  {
    name: "le routage de l'accueil lit les compétences du collègue IA sans dire pour qui",
    group: "branchement",
    file: APP,
    from: "                    (await pluginStore.listForAgent(agentId, qui)).skills.map(\n",
    to: "                    (await pluginStore.listForAgent(agentId)).skills.map(\n",
    suites: [ESSAI],
  },
  {
    name: "le routage de l'accueil ne passe pas la personne à la lecture des commandes tenues",
    group: "branchement",
    file: ROUTAGE,
    from: "    ...(await tenues(agentId, personneId)),\n",
    to: "    ...(await tenues(agentId)),\n",
    suites: [ESSAI],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous les mutants,
 * mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne ; le fichier muté
 * est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
