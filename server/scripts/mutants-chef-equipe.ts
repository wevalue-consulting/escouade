// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du chef d'équipe à l'écran (#81) : qui peut être marqué, ce que l'écran peut retirer, la
 * trace au registre, et ce que la page d'un collègue IA en montre.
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
 * Sur le modèle de `mutants-identite.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

const RULES = "server/tests/chef-equipe-marqueur.test.ts";
const SYNC = "server/tests/chef-equipe-marqueur-sync.test.ts";
const SCREEN = "app/tests/chef-equipe-ecran.test.tsx";
/** La page d'un collègue, qui dit à la section des droits s'il a été créé dans l'interface (#151). */
const BOT_ACCESS = "app/tests/bot-access-apps.test.tsx";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([SYNC]);

const TEAM_LEAD = "server/src/agents/team-lead.ts";
const ROUTES = "server/src/agents/routes.ts";
const PANEL = "app/src/components/agents/handoff-panel.tsx";
const PACKAGE_SYNC = "server/src/tenant-package.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "marqueur" | "écriture" | "registre" | "écran";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Qui est chef d'équipe.
  {
    name: "un collègue distant compte comme chef d'équipe",
    group: "marqueur",
    file: TEAM_LEAD,
    from: '  const markable = type === "built_in";',
    to: "  const markable = true;",
    suites: [RULES, SYNC],
  },
  {
    name: "un collègue intégré sans marqueur compte comme chef d'équipe",
    group: "marqueur",
    file: TEAM_LEAD,
    from: "  if (!markable || stored?.teamLead !== true) {",
    to: "  if (!markable) {",
    suites: [RULES],
  },
  {
    name: "un marqueur au crédit d'un administrateur, que le paquet déclare aussi, se dit venu du paquet",
    group: "marqueur",
    file: TEAM_LEAD,
    from: "    fromPackage: stored.teamLeadFromPackage === true,",
    to: '    fromPackage: typeof stored.teamLeadFromPackage === "boolean",',
    suites: [RULES, SYNC],
  },
  {
    name: "une configuration en chaîne JSON n'est plus lue",
    group: "marqueur",
    file: TEAM_LEAD,
    from: '  if (typeof value === "string") {',
    to: '  if (typeof value === "number") {',
    suites: [RULES, SYNC],
  },
  {
    name: "un collègue supprimé se lit et s'écrit encore",
    group: "marqueur",
    file: TEAM_LEAD,
    from: "      .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))",
    to: "      .where(eq(agents.id, agentId))",
    suites: [SYNC],
  },
  {
    name: "un collègue sorti du paquet garde « Vient du paquet » quand le crédit était à un administrateur",
    group: "marqueur",
    file: PACKAGE_SYNC,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "            sql`${storedAgentConfiguration} -> 'teamLeadFromPackage' = 'false'::jsonb`,",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "            sql`${storedAgentConfiguration} -> 'teamLeadFromPackage' = 'true'::jsonb`,",
    suites: [SYNC],
  },
  {
    name: "un collègue sorti du paquet perd le marqueur qu'un administrateur lui avait posé",
    group: "marqueur",
    file: PACKAGE_SYNC,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: "          configuration: sql`${storedAgentConfiguration} - 'teamLeadFromPackage'`,",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "          configuration: sql`${storedAgentConfiguration} - 'teamLead' - 'teamLeadFromPackage'`,",
    suites: [SYNC],
  },
  // #151 : les collègues d'un autre paquet ne sont pas ceux qu'un paquet a retirés.
  {
    name: "un paquet retire le marqueur de chef d'équipe des collègues d'un autre paquet (#80)",
    group: "marqueur",
    file: PACKAGE_SYNC,
    from: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      "          configuration: sql`${storedAgentConfiguration} - 'teamLead' - 'teamLeadFromPackage'`,",
      "          updatedAt: new Date(),",
      "        })",
      "        .where(",
      "          and(",
      "            eq(agentTable.packageId, deploymentPackage.id),",
      "",
    ].join("\n"),
    to: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      "          configuration: sql`${storedAgentConfiguration} - 'teamLead' - 'teamLeadFromPackage'`,",
      "          updatedAt: new Date(),",
      "        })",
      "        .where(",
      "          and(",
      "            undefined,",
      "",
    ].join("\n"),
    suites: [SYNC],
  },
  {
    name: "un paquet retire la mention du paquet aux collègues d'un autre paquet (#81)",
    group: "marqueur",
    file: PACKAGE_SYNC,
    from: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      "          configuration: sql`${storedAgentConfiguration} - 'teamLeadFromPackage'`,",
      "          updatedAt: new Date(),",
      "        })",
      "        .where(",
      "          and(",
      "            eq(agentTable.packageId, deploymentPackage.id),",
      "",
    ].join("\n"),
    to: [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      "          configuration: sql`${storedAgentConfiguration} - 'teamLeadFromPackage'`,",
      "          updatedAt: new Date(),",
      "        })",
      "        .where(",
      "          and(",
      "            undefined,",
      "",
    ].join("\n"),
    suites: [SYNC],
  },
  // Ce que l'écran peut écrire.
  {
    // #151 : sans le verrou, l'écriture repose une configuration lue avant la synchronisation.
    name: "l'écriture du marqueur ne prend pas la ligne et écrase une synchronisation en cours",
    group: "écriture",
    file: TEAM_LEAD,
    from: '          .where(eq(agents.id, agentId))\n          .for("update");\n',
    to: "          .where(eq(agents.id, agentId));\n",
    suites: [SYNC],
  },
  {
    name: "un collègue distant peut être marqué",
    group: "écriture",
    file: TEAM_LEAD,
    from: '  if (!current.markable) return { refused: "remote" };\n',
    to: "",
    suites: [RULES, SYNC],
  },
  {
    name: "un marqueur que le paquet déclare se retire à l'écran",
    group: "écriture",
    file: TEAM_LEAD,
    from: '  if (!on && current.fromPackage) return { refused: "from_package" };\n',
    to: "",
    suites: [RULES, SYNC],
  },
  {
    name: "un geste qui ne change rien réécrit la configuration",
    group: "écriture",
    file: TEAM_LEAD,
    from: "  if (current.on === on) return { unchanged: true };\n",
    to: "",
    suites: [RULES],
  },
  {
    name: "l'écran écrit aussi teamLeadFromPackage",
    group: "écriture",
    file: TEAM_LEAD,
    from: "  if (on) next.teamLead = true;",
    to: "  if (on) Object.assign(next, { teamLead: true, teamLeadFromPackage: false });",
    suites: [RULES, SYNC],
  },
  {
    name: "un geste qui ne change rien se dit changé",
    group: "écriture",
    file: TEAM_LEAD,
    from: "            changed: false,",
    to: "            changed: true,",
    suites: [SYNC],
  },
  {
    name: "les droits d'un administrateur se disent venus du paquet",
    group: "écriture",
    file: TEAM_LEAD,
    from: "            eq(pluginGrants.grantedBy, PACKAGE_GRANT),\n",
    to: "",
    suites: [SYNC],
  },
  {
    name: "un droit de compétence du paquet se dit droit `bot`",
    group: "écriture",
    file: TEAM_LEAD,
    from: "            eq(pluginGrants.kind, HANDOFF_GRANT),\n",
    to: "",
    suites: [SYNC],
  },
  {
    name: "une personne qui n'est pas administratrice marque un chef d'équipe",
    group: "écriture",
    file: ROUTES,
    from: "    const denied = requireAdmin(context);\n    if (denied) return denied;\n    const body",
    to: "    const body",
    suites: [RULES],
  },
  {
    name: "le rôle est vérifié après une lecture du collègue",
    group: "écriture",
    file: ROUTES,
    from: "    const denied = requireAdmin(context);\n    if (denied) return denied;\n    const body",
    to: "    await store.get(context.var.actor, agentId);\n    const denied = requireAdmin(context);\n    if (denied) return denied;\n    const body",
    suites: [RULES],
  },
  {
    name: "un refus devient une erreur sans motif",
    group: "écriture",
    file: ROUTES,
    from: "      if (error instanceof TeamLeadRefusedError)",
    to: "      if (error instanceof RangeError)",
    suites: [RULES],
  },
  {
    name: "la page ne sait plus quels droits viennent du paquet",
    group: "écriture",
    file: ROUTES,
    from: "          fromPackage: handoff?.team\n            ? await handoff.team.packageBotGrants(agentId)\n            : [],",
    to: "          fromPackage: [],",
    suites: [RULES],
  },
  {
    name: "`createApp` ne donne pas le marqueur à la page d'un collègue",
    group: "écriture",
    file: "server/src/app.ts",
    from: "                teamLeadOf: (agentId) => pluginStore.teamLeadOf(agentId),\n",
    to: "                teamLeadOf: async () => undefined,\n",
    suites: [SYNC],
  },
  {
    name: "`createApp` ne branche pas l'écriture du marqueur",
    group: "écriture",
    file: "server/src/app.ts",
    from: "                setTeamLead: (agentId, on) =>\n                  pluginStore.setTeamLead(agentId, on),\n",
    to: "                setTeamLead: async () => undefined,\n",
    suites: [SYNC],
  },
  {
    name: "`createApp` ne dit pas quels droits viennent du paquet",
    group: "écriture",
    file: "server/src/app.ts",
    from: "                packageBotGrants: (agentId) =>\n                  pluginStore.packageBotGrants(agentId),\n",
    to: "                packageBotGrants: async () => [],\n",
    suites: [SYNC],
  },
  // La trace au registre.
  {
    name: "un marquage n'est pas inscrit au registre",
    group: "registre",
    file: ROUTES,
    from: "      if (write.changed)\n        await record(",
    to: "      if (false)\n        await record(",
    suites: [RULES, SYNC],
  },
  {
    name: "un geste qui ne change rien est inscrit au registre",
    group: "registre",
    file: ROUTES,
    from: "      if (write.changed)\n        await record(",
    to: "      if (write)\n        await record(",
    suites: [RULES, SYNC],
  },
  {
    name: "un retrait est inscrit comme un marquage",
    group: "registre",
    file: ROUTES,
    from: '          body.teamLead ? "bot.team_lead_marked" : "bot.team_lead_unmarked",',
    to: '          "bot.team_lead_marked",',
    suites: [RULES, SYNC],
  },
  // Ce que la page montre.
  {
    name: "la section d'un chef d'équipe garde l'ancien titre",
    group: "écran",
    file: PANEL,
    from: '          ? t("Son équipe", "Its team")',
    to: '          ? t("Collègues IA qu\'il peut solliciter", "Its team")',
    suites: [SCREEN],
  },
  {
    name: "« Son équipe » s'affiche en anglais",
    group: "écran",
    file: PANEL,
    from: '          ? t("Son équipe", "Its team")',
    to: '          ? t("Its team", "Its team")',
    suites: [SCREEN],
  },
  {
    name: "« Vient du paquet » s'affiche en anglais",
    group: "écran",
    file: PANEL,
    from: '      {t("Vient du paquet", "From the package")}',
    to: '      {t("From the package", "From the package")}',
    suites: [SCREEN],
  },
  {
    name: "un marqueur du paquet a un interrupteur",
    group: "écran",
    file: PANEL,
    from: "            {teamLead.fromPackage ? (",
    to: "            {false ? (",
    suites: [SCREEN],
  },
  {
    name: "un marqueur au crédit d'un administrateur, que le paquet déclare aussi, perd son interrupteur",
    group: "écran",
    file: PANEL,
    from: "            {teamLead.fromPackage ? (",
    to: "            {teamLead.fromPackage || teamLead.alsoByAdmin ? (",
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
    name: "un collègue distant a un interrupteur de marqueur",
    group: "écran",
    file: PANEL,
    from: "        {teamLead.markable ? (",
    to: "        {true ? (",
    suites: [SCREEN],
  },
  {
    name: "une personne qui n'est pas administratrice peut basculer le marqueur",
    group: "écran",
    file: PANEL,
    from: "                disabled={!canGrant || pending}",
    to: "                disabled={pending}",
    suites: [SCREEN],
  },
  {
    name: "l'interrupteur du marqueur n'a plus de nom",
    group: "écran",
    file: PANEL,
    from: "                aria-labelledby={titleId}\n",
    to: "",
    suites: [SCREEN],
  },
  {
    name: "l'interrupteur du marqueur n'est plus décrit",
    group: "écran",
    file: PANEL,
    from: "                aria-describedby={descriptionId}\n",
    to: "",
    suites: [SCREEN],
  },
  {
    name: "sous l'ancien titre, l'écran ne dit plus qu'un droit ne suffit pas à consulter",
    group: "écran",
    file: PANEL,
    from: " Seul un chef d'équipe peut aussi les consulter et reprendre leurs réponses dans la sienne.",
    to: "",
    suites: [SCREEN],
  },
  {
    name: "un marqueur au crédit d'un administrateur ne le dit pas",
    group: "écran",
    file: PANEL,
    from: "      : teamLead.alsoByAdmin\n",
    to: "      : false\n",
    suites: [SCREEN],
  },
  {
    name: "une réponse d'avant #81 casse la page",
    group: "écran",
    file: PANEL,
    from: "  const teamLead = handoff.data.teamLead ?? NOT_TEAM_LEAD;",
    to: "  const teamLead = handoff.data.teamLead as TeamLead;",
    suites: [SCREEN],
  },
  {
    name: "un collègue créé dans l'interface, « Intégré » sur sa page, est dit distant",
    group: "écran",
    file: PANEL,
    from: "    ? managedBot\n      ? t(",
    to: "    ? false\n      ? t(",
    suites: [SCREEN],
  },
  // #151 : l'avertissement d'un chef d'équipe qui a des applications (spec 01, §3).
  {
    name: "un chef d'équipe qui a des applications n'est pas averti",
    group: "écran",
    file: PANEL,
    from: "  const leadHasApps = lead && (plugins.data?.tools.length ?? 0) > 0;",
    to: "  const leadHasApps = false;",
    suites: [SCREEN],
  },
  {
    name: "un chef d'équipe sans application est averti",
    group: "écran",
    file: PANEL,
    from: "  const leadHasApps = lead && (plugins.data?.tools.length ?? 0) > 0;",
    to: "  const leadHasApps = lead;",
    suites: [SCREEN],
  },
  {
    name: "les applications de tout collègue sont lues, chef d'équipe ou non",
    group: "écran",
    file: PANEL,
    from: "    enabled: handoff.data?.teamLead?.on === true,",
    to: "    enabled: true,",
    suites: [SCREEN],
  },
  {
    name: "après un refus, la section garde l'interrupteur d'un état périmé",
    group: "écran",
    file: "app/src/lib/agents/mutations.ts",
    from: "    onSettled: () => invalidateAgents(queryClient),",
    to: "    onSuccess: () => invalidateAgents(queryClient),",
    suites: [SCREEN],
  },
  {
    name: "retirer le marqueur envoie un marquage",
    group: "écran",
    file: "app/src/lib/agents/mutations.ts",
    from: "        body: { teamLead: variables.teamLead },",
    to: "        body: { teamLead: true },",
    suites: [SCREEN],
  },
  {
    name: "le refus d'un collègue qui tourne derrière une adresse d'agent reste en anglais",
    group: "écran",
    file: "app/src/lib/i18n/server-words.ts",
    from: '    "This Bot can\'t be a team lead: it runs behind an agent address, its own or the one this deployment gives Bots created in the app, so its instructions and tools are not run here.",\n',
    to: '    "A Bot that runs elsewhere can\'t be a team lead.",\n',
    suites: [SCREEN],
  },
  {
    name: "le refus d'un marqueur au nom du paquet reste en anglais",
    group: "écran",
    file: "app/src/lib/i18n/server-words.ts",
    from: '    "The deployment package makes this Bot a team lead, so it would be one again at the next restart. Remove team_lead from it in the package instead.",\n',
    to: '    "The deployment package makes this Bot a team lead.",\n',
    suites: [SCREEN],
  },
  {
    name: "la page d'un collègue ne dit pas à la section qu'il a été créé dans l'interface",
    group: "écran",
    file: "app/src/components/bot-profile/access.tsx",
    from: "        <HandoffPanel agentId={agent.id} managedBot={agent.builtIn} />",
    to: "        <HandoffPanel agentId={agent.id} managedBot={false} />",
    suites: [BOT_ACCESS],
  },
  {
    name: "la page d'un collègue dit tout collègue non marquable créé dans l'interface",
    group: "écran",
    file: "app/src/components/bot-profile/access.tsx",
    from: "        <HandoffPanel agentId={agent.id} managedBot={agent.builtIn} />",
    to: "        <HandoffPanel agentId={agent.id} managedBot={true} />",
    suites: [BOT_ACCESS],
  },
];

const RUN_TIMEOUT_MS = 10 * 60 * 1000;

/** Lance les suites ; `failedTests` compte les tests en échec, `ok` dit si la commande a réussi. */
function runSuites(suites: string[]): { ok: boolean; failedTests: number } {
  const run = spawnSync(process.execPath, ["test", ...suites], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const failed = output.match(/^\s*(\d+) fail$/m);
  return {
    ok: run.status === 0,
    failedTests: failed ? Number(failed[1]) : 0,
  };
}

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const only = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const chosen = MUTANTS.map((mutant, index) => ({
  ...mutant,
  n: index + 1,
})).filter((mutant) => only.length === 0 || only.includes(mutant.n));
/*
 * Sans base, un mutant se mesure sur ses suites sans base, s'il en a ; ceux qui n'ont qu'une suite
 * d'intégration sont annoncés non mesurés.
 */
const measured = chosen
  .map((mutant) => ({
    ...mutant,
    suites: database
      ? mutant.suites
      : mutant.suites.filter((suite) => !NEEDS_DATABASE.has(suite)),
  }))
  .filter((mutant) => mutant.suites.length > 0);

// Chaque texte à muter, une fois exactement, avant de lancer quoi que ce soit.
for (const mutant of measured) {
  const text = readFileSync(join(ROOT, mutant.file), "utf8");
  const count = text.split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.n}. ${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
}

// Les suites passent sans mutant : un mutant « tué » par une suite déjà rouge ne prouve rien.
for (const suite of new Set(measured.flatMap((mutant) => mutant.suites))) {
  const run = runSuites([suite]);
  if (!run.ok) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { n: number; name: string; group: string; killed: boolean }[] =
  [];
for (const mutant of measured) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path);
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(
      path,
      original.toString("utf8").replace(mutant.from, mutant.to),
    );
    const run = runSuites(mutant.suites);
    const killed = run.failedTests > 0;
    results.push({
      n: mutant.n,
      name: mutant.name,
      group: mutant.group,
      killed,
    });
    // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
    console.log(
      `${killed ? "tué    " : "SURVIT "} ${String(mutant.n).padStart(2)}. [${mutant.group}] ${mutant.name}`,
    );
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
  if (!readFileSync(path).equals(original)) {
    console.error(`${mutant.file} n'a pas été rendu tel quel.`);
    process.exit(1);
  }
}

const unmeasured = chosen.filter(
  (mutant) => !measured.some((kept) => kept.n === mutant.n),
);
for (const mutant of unmeasured) {
  console.log(
    `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
  );
}
const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués${unmeasured.length ? `, ${unmeasured.length} non mesurés` : ""}.`,
);
process.exit(survivors.length === 0 && unmeasured.length === 0 ? 0 : 1);
