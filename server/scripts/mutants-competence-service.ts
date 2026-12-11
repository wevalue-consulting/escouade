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
 * Depuis #630, les mutants 15 à 29 tiennent la compétence partagée à un service : elle ne va qu'aux
 * tours de ce service, la page des applications ne la montre qu'à ses membres (à l'administrateur,
 * sans ses consignes), l'accord et la validation du partage ne la posent que sur un collègue IA qui
 * sert ce service, et la validation exige un service déclaré, ou « commune ».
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
const PAGE = "server/src/plugins/plugin-store/skills.ts";
const ACCORD = "server/src/plugins/route-groups/grants.ts";
const PARTAGE = "server/src/apprentissage/store.ts";
const ROUTES_PARTAGE = "server/src/apprentissage/routes.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "tour" | "règle" | "lecture" | "branchement" | "service";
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
  /*
   * #630 : une compétence partagée à un service. Le tour, la page des applications, l'accord et la
   * validation du partage.
   */
  {
    name: "le tour ne regarde pas les compétences d'un service quand aucune n'est d'autrui",
    group: "service",
    file: REGLE,
    from: "  if (dAutrui.length === 0 && dUnService.length === 0) return retenues;\n",
    to: "  if (dAutrui.length === 0) return retenues;\n",
    suites: [ESSAI, REGLE_TESTS],
  },
  {
    name: "une compétence d'un service retiré de la déclaration va encore à ses anciens membres",
    group: "service",
    file: REGLE,
    from: "      !annuaire.declaredSourceServices.includes(service) ||\n",
    to: "",
    suites: [REGLE_TESTS],
  },
  {
    name: "n'importe quel service couvre une compétence d'un service",
    group: "service",
    file: REGLE,
    from: "  return services.includes(serviceDeLaCompetence);\n",
    to: "  return services.length > 0;\n",
    suites: [ESSAI, REGLE_TESTS],
  },
  {
    name: "la page des applications montre la compétence d'un service hors de ce service",
    group: "service",
    file: PAGE,
    from: "        : lues.filter((row) => !horsDuService(row));\n",
    to: "        : lues;\n",
    suites: [ESSAI],
  },
  {
    name: "un administrateur d'un autre service lit les consignes d'une compétence d'un service",
    group: "service",
    file: PAGE,
    from: "          (consignesRetenues(row.ownerUserId, actor.id, servicesEnabled) ||\n            horsDuService(row));\n",
    to: "          consignesRetenues(row.ownerUserId, actor.id, servicesEnabled);\n",
    suites: [ESSAI],
  },
  {
    name: "les services de qui lit, illisibles, ouvrent la page des applications à tous les services",
    group: "service",
    file: PAGE,
    from: "            ).catch(() => [])\n          : [];\n",
    to: "            ).catch(() => [...(context.options.declaredSourceServices ?? [])])\n          : [];\n",
    suites: [ESSAI],
  },
  {
    name: "un collègue IA sert un service sans qu'aucune personne de ce service puisse le joindre",
    group: "service",
    file: REGLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "                sql`${service} = any(${membre.groups})`,\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "le collègue IA privé d'une personne ne sert pas son service",
    group: "service",
    file: REGLE,
    from: "                  eq(agentProfiles.ownerUserId, membre.id),\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "un collègue IA publié à un groupe ne sert pas ce service",
    group: "service",
    file: REGLE,
    from: "                  teamBotAccess(membre.id, agentProfiles.agentId),\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "l'accord pose la compétence d'un service sur un collègue IA qui ne le sert pas",
    group: "service",
    file: ACCORD,
    from: "      if (horsService)\n        return context.json(\n",
    to: "      if (horsService && false)\n        return context.json(\n",
    suites: [ESSAI],
  },
  {
    name: "la validation accorde la compétence d'un service à un collègue IA qui ne le sert pas",
    group: "service",
    file: PARTAGE,
    from: "        if (service !== null) {\n",
    to: "        if (false) {\n",
    suites: [ESSAI],
  },
  {
    name: "la validation sans service rend la compétence commune",
    group: "service",
    file: PARTAGE,
    from: '    if (choix === undefined)\n      throw refusCode(400, personError("apprentissage.service_required"));\n',
    to: "    if (choix === undefined) return null;\n",
    suites: [ESSAI],
  },
  {
    name: "la validation accepte un service qui n'est pas déclaré",
    group: "service",
    file: PARTAGE,
    from: "    if (!services.includes(choix))\n",
    to: "    if (false)\n",
    suites: [ESSAI],
  },
  {
    name: "la validation n'écrit pas le service de la compétence",
    group: "service",
    file: PARTAGE,
    from: "                serviceName: service,\n",
    to: "",
    suites: [ESSAI],
  },
  {
    name: "la route de validation ne lit pas le service choisi",
    group: "service",
    file: ROUTES_PARTAGE,
    from: "  service: z.string().min(1).max(200).nullable().optional(),\n",
    to: "",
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
