// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la chaîne d'une demande (spec 01, la trace ; #83, #155, #208).
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-chaine.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-chaine.ts 1 4     # seulement ces numéros
 *
 * Les mutants joués à la main pendant les revues, qui s'écrivent comme un remplacement de texte :
 * - T1 à T8 : revue de la PR 136, rejoués par le pilotage sur la PR 166 ;
 * - N1 à N7 : retour du pilotage sur la PR 166 (`12584c3`) ;
 * - M1 à M9 : revue d'agent de la PR 166 (`e1feea7`) ;
 * - P1 à P4 : PR 246 (#208), les câblages qui n'avaient pas de test.
 * Un mutant trouvé deux fois porte ses deux noms (« M4 = P1d ») et ne tourne qu'une fois. N4 visait
 * le `setWhere` de `garder`, parti avec `onConflictDoNothing` : il mute ce qui l'a remplacé.
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script dit quelles suites l'ont tué. Il sort en erreur si une suite
 * échoue sans mutant, si un texte à muter n'apparaît pas une fois exactement, si un fichier n'est
 * pas rendu tel quel, ou si un mutant survit. Sans `TEST_DATABASE_URL`, les mutants que seule une
 * suite d'intégration voit sont annoncés non mesurés, et le script sort en erreur.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH.
 *
 * Sur le modèle de `mutants-vigilance.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

const PORTE_SUITE = "server/tests/chaine.test.ts";
const ORDINATEUR_SUITE = "server/tests/chaine-ordinateur.integration.test.ts";
const CHAINE_SUITE = "server/tests/chaine.integration.test.ts";
const DISTANT_SUITE = "server/tests/chaine-distant.test.ts";
const RETENTION_SUITE = "server/tests/audit-retention.integration.test.ts";
const VALIDATION_APP_SUITE = "app/tests/approval-tools.test.tsx";
const MAIN_PRISE_APP_SUITE = "app/tests/chaine-main-prise.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([
  ORDINATEUR_SUITE,
  CHAINE_SUITE,
  RETENTION_SUITE,
]);

const GATE = "server/src/admin/gate.ts";
const RUNS = "server/src/agents/chaine-des-runs.ts";
const SERVICE = "server/src/approvals/service.ts";
const STORE = "server/src/approvals/store.ts";
const ROUTES = "server/src/approvals/routes.ts";
const WAITS = "server/src/approvals/decision-waits.ts";
const HANDOFF = "server/src/agents/handoff.ts";
const COMPUTER_ROUTES = "server/src/computer/routes.ts";
const RETENTION = "server/src/audit-retention.ts";
const APP = "server/src/app.ts";
const COPILOT = "server/src/copilot.ts";
const APPROVAL_TOOLS = "app/src/lib/copilot/approval-tools.tsx";
const APPROVAL_CONTEXT = "app/src/lib/copilot/approval-context.ts";
const APP_HANDOFF = "app/src/lib/computers/handoff.ts";
const HANDOFF_RESUME = "app/src/lib/copilot/handoff-resume.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte, précédé de son nom de revue. */
  name: string;
  group: "porte" | "runs" | "validation" | "registre" | "navigateur";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // La porte du navigateur (`admin/gate.ts`) : la chaîne posée, gardée, reprise.
  {
    name: "N1 la porte ne garde plus la chaîne d'un run admis",
    group: "porte",
    file: GATE,
    from: "  if (run && context.res.status < 400) await garderLaChaineDuRun(run);\n",
    to: "  if (false) await garderLaChaineDuRun(run);\n",
    suites: [PORTE_SUITE, ORDINATEUR_SUITE],
  },
  {
    name: "M4 = P1d la porte garde la chaîne d'un run que le runtime refuse",
    group: "porte",
    file: GATE,
    from: "  if (run && context.res.status < 400) await garderLaChaineDuRun(run);\n",
    to: "  if (run) await garderLaChaineDuRun(run);\n",
    suites: [PORTE_SUITE, ORDINATEUR_SUITE],
  },
  {
    name: "M2 un message de la personne reprend la chaîne au lieu d'en ouvrir une",
    group: "porte",
    file: GATE,
    from: '  return dernier !== undefined && dernier.role !== "user";\n',
    to: "  return dernier !== undefined;\n",
    suites: [PORTE_SUITE, ORDINATEUR_SUITE],
  },
  {
    name: "M9 = P1e une relance après un outil ne reprend jamais la chaîne",
    group: "porte",
    file: GATE,
    from: "    continueLaDemande(requete)\n  )\n",
    to: "    false\n  )\n",
    suites: [PORTE_SUITE, ORDINATEUR_SUITE],
  },
  {
    name: "P1a sans contrôles, la porte ne garde plus la chaîne du run",
    group: "porte",
    file: GATE,
    from: "        await next();\n        await garderLeRun(context, aGarder);\n",
    to: "        await next();\n",
    suites: [PORTE_SUITE],
  },
  {
    name: "P1b sans contrôles, la porte garde la chaîne avant que le runtime ait répondu",
    group: "porte",
    file: GATE,
    from: "        await next();\n        await garderLeRun(context, aGarder);\n",
    to: "        await garderLeRun(context, aGarder);\n        await next();\n",
    suites: [PORTE_SUITE],
  },
  {
    name: "P1c sans contrôles, la porte ne lit plus la personne (ni reprise, ni chaîne gardée)",
    group: "porte",
    file: GATE,
    from: "await poserLaChaine(context, personneId, run.agentId);\n",
    to: "await poserLaChaine(context, undefined, run.agentId);\n",
    suites: [PORTE_SUITE],
  },
  {
    name: "P4a sans contrôles, une reconnexion garde une chaîne comme un run",
    group: "porte",
    file: GATE,
    from: '      if (run?.action === "run") {\n        let personneId',
    to: '      if (run?.action === "run" || run?.action === "connect") {\n        let personneId',
    suites: [PORTE_SUITE],
  },
  {
    name: "P4b avec contrôles, une reconnexion garde une chaîne comme un run",
    group: "porte",
    file: GATE,
    from: '    if (run?.action === "run")\n      aGarder = await poserLaChaine(',
    to: '    if (run?.action === "run" || run?.action === "connect")\n      aGarder = await poserLaChaine(',
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "T6 avec contrôles, une suggestion garde la chaîne que le navigateur envoie",
    group: "porte",
    file: GATE,
    from: '    else if (run?.action === "suggest") await retirerLaChaine(context);\n',
    to: "",
    suites: [CHAINE_SUITE],
  },
  {
    name: "N6 un modèle refusé (model.refused) s'écrit hors de la chaîne du run",
    group: "porte",
    file: GATE,
    from: "  const dansLaChaineDuRun = chaine ? { chaine } : {};\n",
    to: "  const dansLaChaineDuRun = {};\n",
    suites: [ORDINATEUR_SUITE],
  },

  // Les chaînes gardées par run (`agents/chaine-des-runs.ts`) et leur balayage.
  {
    name: "N3 lire rend la chaîne du run d'une autre personne",
    group: "runs",
    file: RUNS,
    from: "        payload.actorId !== personneId ||\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "M6 lire rend la chaîne d'un run d'un autre collègue IA",
    group: "runs",
    file: RUNS,
    from: "        payload.agentId !== agentId ||\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "M1 une relance reprend la dernière chaîne d'une autre conversation",
    group: "runs",
    file: RUNS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "            sql`${workItems.payload}->>'threadId' = ${threadId}`,\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "M3 une relance reprend la dernière chaîne d'une autre personne",
    group: "runs",
    file: RUNS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "            sql`${workItems.payload}->>'actorId' = ${personneId}`,\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "N4 un run renvoyé, ou celui d'une autre personne sous la même clé, remplace la ligne",
    group: "runs",
    file: RUNS,
    from: "        .onConflictDoNothing();\n",
    to: "        .onConflictDoUpdate({\n          target: [workItems.kind, workItems.key],\n          set: {\n            payload: { actorId: personneId, threadId, runId, agentId, chaine },\n            finishedAt: new Date(),\n          },\n        });\n",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "M8 = N5 le balayage horaire ne retire plus les vieilles chaînes de run",
    group: "runs",
    file: RETENTION,
    from: "    if (chainesDesRuns) {\n",
    to: "    if (false) {\n",
    suites: [ORDINATEUR_SUITE],
  },

  // Les validations : la route de l'ordinateur, la carte, le registre.
  {
    name: "M7 = T5 frontendAction garde la chaîne que le navigateur envoie",
    group: "validation",
    file: SERVICE,
    from: "      snapshot.forwardedProps = sansChaine(snapshot.forwardedProps);\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "N7 frontendAction ne pose plus la chaîne du run sur l'action",
    group: "validation",
    file: SERVICE,
    from: "      if (chaine)\n        snapshot.forwardedProps = propsAvecChaine(",
    to: "      if (false)\n        snapshot.forwardedProps = propsAvecChaine(",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "M5 = P2c frontendAction ignore le run que l'app nomme",
    group: "validation",
    file: SERVICE,
    from: "        runId: runNomme ?? snapshot.runId,\n",
    to: "        runId: snapshot.runId,\n",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "P2d sans en-tête, frontendAction ne lit plus le run de la continuation",
    group: "validation",
    file: SERVICE,
    from: "        runId: runNomme ?? snapshot.runId,\n",
    to: '        runId: runNomme ?? "",\n',
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "P2a la route /api/approvals/computer ne passe plus l'en-tête du run",
    group: "validation",
    file: ROUTES,
    from: "          runNommeDe(context.req.header(RUN_HEADER)),\n",
    to: "",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "P2b la route /api/approvals/computer ne décode plus l'en-tête du run",
    group: "validation",
    file: ROUTES,
    from: "          runNommeDe(context.req.header(RUN_HEADER)),\n",
    to: "          context.req.header(RUN_HEADER),\n",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "T1 la carte de décision ne garde plus la chaîne du tour",
    group: "validation",
    file: WAITS,
    from: "            ...(chaine ? { chaine } : {}),\n          })\n          .catch(",
    to: "          })\n          .catch(",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "T7 l'action refusée par la personne s'écrit hors de la chaîne",
    group: "registre",
    file: STORE,
    from: "              ...request.action.declined.payload,\n              ...chaineDe(request.action),\n",
    to: "              ...request.action.declined.payload,\n",
    suites: [CHAINE_SUITE],
  },
  {
    name: "T8 le retrait d'une validation (approval.withdrawn) s'écrit hors de la chaîne",
    group: "registre",
    file: STORE,
    from: "            reason,\n            ...chaineDe(request.action),\n",
    to: "            reason,\n",
    suites: [CHAINE_SUITE],
  },
  {
    name: "T2 un relais (message_bot) perd la chaîne de la demande",
    group: "registre",
    file: HANDOFF,
    from: "      const chaine = from.chaine ?? chaineCourante();\n",
    to: "      const chaine: string | undefined = undefined;\n",
    suites: [ORDINATEUR_SUITE],
  },
  {
    name: "T3 /api/agent-tools/call écrit hors de la chaîne signée",
    group: "registre",
    file: APP,
    from: "      return avecChaine(verdict.run.chaine, async () => {\n",
    to: "      return avecChaine(undefined, async () => {\n",
    suites: [DISTANT_SUITE],
  },
  {
    name: "T4 l'assertion d'un collègue distant est signée sans la chaîne",
    group: "registre",
    file: COPILOT,
    from: "            chaineDesProps(input.forwardedProps),\n",
    to: "            undefined,\n",
    suites: [DISTANT_SUITE],
  },
  {
    name: "N2 une action envoyée tout droit au poste s'écrit hors de la chaîne",
    group: "registre",
    file: COMPUTER_ROUTES,
    from: "    await avecChaine(chaine, () => next());\n",
    to: "    await avecChaine(undefined, () => next());\n",
    suites: [ORDINATEUR_SUITE],
  },

  // L'app : le run qu'elle nomme au serveur.
  {
    name: "P2e l'app ne nomme plus le run à la route des validations",
    group: "navigateur",
    file: APPROVAL_TOOLS,
    from: "          ...enTetesDuRun(runEnCours(context.agent)),\n",
    to: "",
    suites: [VALIDATION_APP_SUITE],
  },
  {
    name: "P2f l'app nomme le run annoncé par RUN_STARTED au lieu du run envoyé",
    group: "navigateur",
    file: APPROVAL_CONTEXT,
    from: "  const envoye = agent ? envoyes.get(agent) : undefined;\n",
    to: "  const envoye = agent ? inputs.get(agent as never) : undefined;\n",
    suites: [VALIDATION_APP_SUITE],
  },
  {
    name: "P3 l'instantané pris après la main rendue ne nomme pas le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "          signal,\n          runDuCollegue,\n        );\n        if (!snapshot.ok)",
    to: "          signal,\n          undefined,\n        );\n        if (!snapshot.ok)",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 un nouveau défi après la main rendue perd le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "            pollMs,\n            runDuCollegue,\n",
    to: "            pollMs,\n            undefined,\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une demande d'aide rejouée attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "      runDuCollegue,\n    );\n  const asked = await callComputer(",
    to: "      undefined,\n    );\n  const asked = await callComputer(",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une demande d'aide ne nomme pas le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "{ reason, ...(toolCallId ? { toolCallId } : {}) } },\n    signal,\n    runDuCollegue,\n",
    to: "{ reason, ...(toolCallId ? { toolCallId } : {}) } },\n    signal,\n    undefined,\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une demande d'aide attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "  return awaitHandoff(botId, request.id, signal, undefined, runDuCollegue);\n",
    to: "  return awaitHandoff(botId, request.id, signal, undefined, undefined);\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une navigation rejouée attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: '      runDuCollegue,\n    );\n  const result = await callComputer(\n    botId,\n    "/navigate",',
    to: '      undefined,\n    );\n  const result = await callComputer(\n    botId,\n    "/navigate",',
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une navigation ne nomme pas le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "        ...(toolCallId && conversation ? { conversation } : {}),\n      },\n    },\n    signal,\n    runDuCollegue,\n",
    to: "        ...(toolCallId && conversation ? { conversation } : {}),\n      },\n    },\n    signal,\n    undefined,\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 un défi à l'ouverture d'une page attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "    runDuCollegue,\n  );\n  // Only the resumed snapshot",
    to: "    undefined,\n  );\n  // Only the resumed snapshot",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une lecture rejouée attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "      runDuCollegue,\n    );\n  const result = await callComputer(\n    botId,\n    path,",
    to: "      undefined,\n    );\n  const result = await callComputer(\n    botId,\n    path,",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 une lecture ne nomme pas le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: '    path === "/snapshot" ? { method: "POST" } : undefined,\n    signal,\n    runDuCollegue,\n',
    to: '    path === "/snapshot" ? { method: "POST" } : undefined,\n    signal,\n    undefined,\n',
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 un défi à la lecture d'une page attend la main sans le run",
    group: "navigateur",
    file: APP_HANDOFF,
    from: "    runDuCollegue,\n  );\n  return { ...resumed, challenge, challengeResolved: resumed.ok };\n",
    to: "    undefined,\n  );\n  return { ...resumed, challenge, challengeResolved: resumed.ok };\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
  {
    name: "P3 « Reprendre la tâche » ne nomme pas le run de la page",
    group: "navigateur",
    file: HANDOFF_RESUME,
    from: "    runEnCours(agent),\n",
    to: "    undefined,\n",
    suites: [MAIN_PRISE_APP_SUITE],
  },
];

const RUN_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Lance les suites ; `failedTests` compte les tests en échec, `ok` dit si la commande a réussi, et
 * `failedSuites` nomme les suites où un test a échoué (bun écrit le nom du fichier avant ses tests).
 */
function runSuites(suites: string[]): {
  ok: boolean;
  failedTests: number;
  failedSuites: string[];
} {
  const run = spawnSync(process.execPath, ["test", ...suites], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const failed = output.match(/^\s*(\d+) fail$/m);
  const failedSuites = new Set<string>();
  let current: string | undefined;
  for (const line of output.split("\n")) {
    const header = suites.find((suite) => line.trim() === `${suite}:`);
    if (header) current = header;
    else if (line.startsWith("(fail)") && current) failedSuites.add(current);
  }
  return {
    ok: run.status === 0,
    failedTests: failed ? Number(failed[1]) : 0,
    failedSuites: [...failedSuites],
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
    const par = run.failedSuites.length
      ? ` (${run.failedTests} en échec : ${run.failedSuites.map((suite) => suite.split("/").at(-1)).join(", ")})`
      : "";
    console.log(
      `${killed ? "tué    " : "SURVIT "} ${String(mutant.n).padStart(2)}. [${mutant.group}] ${mutant.name}${killed ? par : ""}`,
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
