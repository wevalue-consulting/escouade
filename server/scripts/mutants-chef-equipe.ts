// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du chef d'équipe (#81) : l'origine des droits `bot` d'un collègue IA (« Vient du paquet »),
 * et l'avertissement de #151. Le banc garde son nom (spec 16, question 15). Escouade (spec 16) : le
 * marqueur a quitté l'écran (#563), puis le serveur et le paquet (#564) ; ses mutants sont partis.
 * Restent ceux de l'origine des droits `bot`, dont la lecture a quitté `team-lead.ts` pour
 * `droits-du-paquet.ts`.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-chef-equipe.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-chef-equipe.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH.
 *
 * Escouade (#1346) : le paquet par défaut ne livre plus Chef d'équipe. Deux mutants de plus tiennent
 * qu'un collègue sorti du paquet n'est ni mis de côté ni supprimé au redéploiement
 * (`tenant-package-equipe-sync.test.ts`, « un collègue qui sort du paquet »).
 *
 * Sur le modèle de `mutants-identite.ts`.
 */
import { jouerLesMutants } from "./support/mutants";

const RULES = "server/tests/chef-equipe-marqueur.test.ts";
const SYNC = "server/tests/chef-equipe-marqueur-sync.test.ts";
const SCREEN = "app/tests/chef-equipe-ecran.test.tsx";
const PACKAGE_SYNC = "server/tests/tenant-package-equipe-sync.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([SYNC, PACKAGE_SYNC]);

const TENANT_PACKAGE = "server/src/tenant-package.ts";

const DROITS_DU_PAQUET = "server/src/agents/droits-du-paquet.ts";
const ROUTES = "server/src/agents/routes.ts";
const PANEL = "app/src/components/agents/handoff-panel.tsx";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "paquet" | "sortie du paquet" | "écran";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // D'où viennent les droits `bot` d'un collègue.
  {
    name: "les droits d'un administrateur se disent venus du paquet",
    group: "paquet",
    file: DROITS_DU_PAQUET,
    from: "            eq(pluginGrants.grantedBy, PACKAGE_GRANT),\n",
    to: "",
    suites: [SYNC],
  },
  {
    name: "un droit de compétence du paquet se dit droit `bot`",
    group: "paquet",
    file: DROITS_DU_PAQUET,
    from: "            eq(pluginGrants.kind, HANDOFF_GRANT),\n",
    to: "",
    suites: [SYNC],
  },
  {
    name: "la page ne sait plus quels droits viennent du paquet",
    group: "paquet",
    file: ROUTES,
    from: "          fromPackage: handoff?.team\n            ? await handoff.team.packageBotGrants(agentId)\n            : [],",
    to: "          fromPackage: [],",
    suites: [RULES],
  },
  {
    name: "`createApp` ne dit pas quels droits viennent du paquet",
    group: "paquet",
    file: "server/src/app.ts",
    from: "                packageBotGrants: (agentId) =>\n                  pluginStore.packageBotGrants(agentId),\n",
    to: "                packageBotGrants: async () => [],\n",
    suites: [SYNC],
  },
  /*
   * Un collègue que le paquet ne déclare plus (#1346) : sa ligne, sa fiche et ses sujets restent.
   * Seul un collègue distant laissé sans adresse est mis de côté (`omittedAgentIds`).
   */
  {
    name: "un collègue sorti du paquet est mis de côté au redéploiement",
    group: "sortie du paquet",
    file: TENANT_PACKAGE,
    from: "    if (omittedAgentIds.length > 0) {\n      const now = new Date();\n      await transaction\n        .update(agentProfiles)\n        .set({ deletedAt: now, updatedAt: now })\n        .where(\n          and(\n            isNull(agentProfiles.ownerUserId),\n            isNull(agentProfiles.deletedAt),\n            inArray(\n              agentProfiles.agentId,\n              transaction\n                .select({ id: agentTable.id })\n                .from(agentTable)\n                .where(\n                  and(\n                    eq(agentTable.packageId, deploymentPackage.id),\n                    inArray(agentTable.id, omittedAgentIds),\n",
    to: "    if (true) {\n      const now = new Date();\n      await transaction\n        .update(agentProfiles)\n        .set({ deletedAt: now, updatedAt: now })\n        .where(\n          and(\n            isNull(agentProfiles.ownerUserId),\n            isNull(agentProfiles.deletedAt),\n            inArray(\n              agentProfiles.agentId,\n              transaction\n                .select({ id: agentTable.id })\n                .from(agentTable)\n                .where(\n                  and(\n                    eq(agentTable.packageId, deploymentPackage.id),\n                    notInArray(agentTable.id, agents.map(({ id }) => id)),\n",
    suites: [PACKAGE_SYNC],
  },
  {
    name: "un collègue sorti du paquet est supprimé au redéploiement, avec ses droits et sa fiche",
    group: "sortie du paquet",
    file: TENANT_PACKAGE,
    from: "    for (const agent of agents) {\n      const updatedAt = new Date();\n      /*\n",
    to: "    await transaction\n      .delete(agentTable)\n      .where(\n        and(\n          eq(agentTable.packageId, deploymentPackage.id),\n          notInArray(agentTable.id, agents.map(({ id }) => id)),\n        ),\n      );\n    for (const agent of agents) {\n      const updatedAt = new Date();\n      /*\n",
    suites: [PACKAGE_SYNC],
  },
  /*
   * Ce que la page montre. Escouade (spec 16, #563) : le marqueur n'est plus à l'écran, ses mutants
   * sont partis ; restent ceux de l'origine des droits `bot` (« Vient du paquet ») et ceux de
   * l'avertissement de #151, qui vaut pour tout collègue qui a une application et un droit `bot`.
   */
  {
    name: "« Vient du paquet » s'affiche en anglais",
    group: "écran",
    file: PANEL,
    from: '      {t("Vient du paquet", "From the package")}',
    to: '      {t("From the package", "From the package")}',
    suites: [SCREEN],
  },
  {
    name: "un droit du paquet a un interrupteur",
    group: "écran",
    file: PANEL,
    from: "                  {fromPackage.has(candidate.id) &&",
    to: "                  {false &&",
    suites: [SCREEN],
  },
  {
    name: "un collègue qui a des applications et un droit `bot` n'est pas averti",
    group: "écran",
    file: PANEL,
    from: "  const hasAppsAndAsks = asksOthers && (plugins.data?.tools.length ?? 0) > 0;",
    to: "  const hasAppsAndAsks = false;",
    suites: [SCREEN],
  },
  {
    name: "un collègue qui a un droit `bot` sans application est averti",
    group: "écran",
    file: PANEL,
    from: "  const hasAppsAndAsks = asksOthers && (plugins.data?.tools.length ?? 0) > 0;",
    to: "  const hasAppsAndAsks = asksOthers;",
    suites: [SCREEN],
  },
  {
    name: "les applications de tout collègue sont lues, qu'il ait un droit `bot` ou non",
    group: "écran",
    file: PANEL,
    from: "    enabled: asksOthers,",
    to: "    enabled: true,",
    suites: [SCREEN],
  },
];

/**
 * Escouade (#364) : le passage entier par le banc commun (`support/mutants.ts`). Les textes de tous
 * les mutants, mesurés ou non, sont vérifiés avant la première suite ; chaque suite a une borne, et
 * une suite qui la dépasse est arrêtée avec son groupe de processus, le mutant comptant comme tué
 * (« délai ») ; le fichier muté est rendu même sur un signal. `BANC_A_SEC=1` ne fait que le contrôle
 * des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
