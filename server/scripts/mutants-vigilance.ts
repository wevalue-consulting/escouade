// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des validations réglées par le déploiement (#132) : « Vigilance renforcée » par défaut
 * (OPENBOT_ASK_BEFORE_CHANGES_DEFAULT), lue aux deux lectures et jamais écrite, et la carte fermée
 * d'une règle d'équipe qui demande, ou d'une règle d'équipe « Agir si c'est déjà autorisé » (#158),
 * d'une règle personnelle qui bat les réponses durables, ou de règles personnelles désactivées (#169),
 * gardée dans la carte d'une tâche, que la messagerie ne laisse autoriser qu'en entier (#171), et la
 * carte fermée d'un partage d'information privée (#174), refusé avant la carte quand elle ne le
 * montrerait pas en entier (#217).
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-vigilance.ts         # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-vigilance.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un texte, lance les suites qui doivent le tenir, puis remet le fichier octet
 * pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une erreur d'import ou
 * un plantage ne compte pas. Le script sort en erreur si une suite échoue sans mutant, si un texte à
 * muter n'apparaît pas une fois exactement, si un fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans `TEST_DATABASE_URL`, les mutants que seule une suite d'intégration voit sont annoncés
 * non mesurés, et le script sort en erreur.
 *
 * La ligne de `server/src/index.ts` qui passe la variable au magasin des validations n'est tenue que
 * par la lecture de son texte (`vigilance-defaut.test.ts`), car aucun test ne démarre le serveur :
 * le mutant n° 7 la remplace par `false` (#84).
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH.
 *
 * Sur le modèle de `mutants-chef-equipe.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

const CONFIG_SUITE = "server/tests/vigilance-defaut.test.ts";
const DEFAULT_SUITE = "server/tests/vigilance-defaut.integration.test.ts";
const CARD_SUITE = "server/tests/regle-equipe-fermee.test.ts";
const REFUSAL_SUITE = "server/tests/regle-equipe-fermee.integration.test.ts";
const TASK_SUITE = "server/tests/tasks.integration.test.ts";
const WHAT_IF_SUITE = "server/tests/what-if.integration.test.ts";
const SLACK_SUITE = "server/tests/delivery-routes.test.ts";
const SHARE_SUITE = "server/tests/partage-prive-ferme.integration.test.ts";
const SHARE_UNIT_SUITE = "server/tests/proactive.test.ts";
const TASK_APPS_SUITE = "server/tests/tasks-connected-apps.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([
  DEFAULT_SUITE,
  REFUSAL_SUITE,
  TASK_SUITE,
  WHAT_IF_SUITE,
  SHARE_SUITE,
  TASK_APPS_SUITE,
]);

const CONFIG = "server/src/config.ts";
const STORE = "server/src/approvals/store.ts";
const POLICY = "server/src/approvals/policy.ts";
const SERVICE = "server/src/approvals/service.ts";
const STANDING = "shared/standing-rule.ts";
const INDEX = "server/src/index.ts";
const SHARE = "server/src/proactive/private-share.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  group: "variable" | "lecture" | "carte" | "refus";
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // La variable, lue dans config.ts.
  {
    name: "1 n'active plus la vigilance",
    group: "variable",
    file: CONFIG,
    from: '  if (value === "true" || value === "1") return true;',
    to: '  if (value === "true") return true;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "0 ne la désactive plus",
    group: "variable",
    file: CONFIG,
    from: '  if (value === undefined || value === "false" || value === "0") return false;',
    to: '  if (value === undefined || value === "false") return false;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "absente, elle active la vigilance",
    group: "variable",
    file: CONFIG,
    from: '  if (value === undefined || value === "false" || value === "0") return false;',
    to: '  if (value === undefined) return true;\n  if (value === "false" || value === "0") return false;',
    suites: [CONFIG_SUITE],
  },
  {
    name: "une valeur inconnue démarre, désactivée",
    group: "variable",
    file: CONFIG,
    from: "  throw new Error(\n    `La valeur “",
    to: "  return false;\n  throw new Error(\n    `La valeur “",
    suites: [CONFIG_SUITE],
  },
  {
    name: "le refus ne dit plus les valeurs admises",
    group: "variable",
    file: CONFIG,
    from: "les valeurs admises sont true, 1, false et 0.`",
    to: "les valeurs admises sont true et false.`",
    suites: [CONFIG_SUITE],
  },
  {
    name: "la configuration ignore la variable",
    group: "variable",
    file: CONFIG,
    from: "    askBeforeChangesDefault: askBeforeChangesDefault(environment),",
    to: "    askBeforeChangesDefault: false,",
    suites: [CONFIG_SUITE],
  },
  // #84 : le branchement d'index.ts, que seul le texte de la source montre.
  {
    name: "le serveur ne passe plus la variable aux validations",
    group: "variable",
    file: INDEX,
    from: "  askBeforeChangesDefault: config.askBeforeChangesDefault,",
    to: "  askBeforeChangesDefault: false,",
    suites: [CONFIG_SUITE],
  },
  // Les deux lectures du magasin, dans les deux éditions, sans jamais écrire.
  {
    name: "le magasin ignore l'option du déploiement",
    group: "lecture",
    file: STORE,
    from: "  const askBeforeChanges = options.askBeforeChangesDefault === true;",
    to: "  const askBeforeChanges = false;",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "l'interrupteur et la file des demandes ignorent la variable",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: "      if (!row) return false;",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la décision ignore la variable",
    group: "lecture",
    file: STORE,
    from: "    policy: createPolicyStore(database, askBeforeChanges),",
    to: "    policy: createPolicyStore(database, false),",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la lecture de la décision ignore la variable",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: "      : defaultPreferences(false);",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "l'interrupteur de l'édition personnelle reste désactivé",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: '      if (!row)\n        return currentEdition() === "personal"\n          ? false\n          : defaultPreferences(askBeforeChanges).enabled;',
    suites: [DEFAULT_SUITE],
  },
  {
    name: "la décision de l'édition personnelle ne demande pas",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: '      : defaultPreferences(currentEdition() !== "personal" && askBeforeChanges);',
    suites: [DEFAULT_SUITE],
  },
  {
    name: "lire l'interrupteur écrit la ligne de la personne",
    group: "lecture",
    file: STORE,
    from: "      if (!row) return defaultPreferences(askBeforeChanges).enabled;",
    to: "      if (!row) {\n        await database\n          .insert(approvalPreferences)\n          .values({ ownerUserId: owner, enabled: askBeforeChanges })\n          .onConflictDoNothing();\n        return askBeforeChanges;\n      }",
    suites: [DEFAULT_SUITE],
  },
  {
    name: "lire la décision écrit la ligne de la personne",
    group: "lecture",
    file: STORE,
    from: "      : defaultPreferences(askBeforeChanges);",
    to: "      : await database\n          .insert(approvalPreferences)\n          .values({ ownerUserId: owner, ...defaultPreferences(askBeforeChanges) })\n          .onConflictDoNothing()\n          .then(() => defaultPreferences(askBeforeChanges));",
    suites: [DEFAULT_SUITE],
  },
  // La carte d'une règle d'équipe qui demande.
  {
    name: "une règle d'équipe qui demande ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: "    teamRuleAsking(input.candidate, input.team) ??\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "toute carte se ferme, même sans règle d'équipe",
    group: "carte",
    file: POLICY,
    from: "  return beaten ? { ...outcome, closed: true } : outcome;",
    to: "  return { ...outcome, closed: true };",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe qui autorise ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "ask" && ruleMatches(rule, candidate, "team_rule"),',
    to: '      ruleMatches(rule, candidate, "team_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "ask" && ruleMatches(rule, candidate, "team_rule"),',
    to: '      rule.behaviour === "ask",',
    suites: [CARD_SUITE],
  },
  {
    name: "une action laissée à la personne se dit fermée",
    group: "carte",
    file: POLICY,
    from: '  if (outcome.behaviour !== "ask" || outcome.closed) return outcome;',
    to: "  if (outcome.closed) return outcome;",
    suites: [CARD_SUITE],
  },
  // La carte d'une règle d'équipe « Agir si c'est déjà autorisé » (#158).
  {
    name: "une règle d'équipe « Agir si c'est déjà autorisé » ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: "    teamRulePreApproving(input.candidate, input.team, outcome.kind) ??\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "elle ferme aussi la carte d'un genre d'action, où « Toujours ici » prend effet",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: '      ruleMatches(rule, candidate, "team_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "elle ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: "      reachesKind(rule, kind),",
    suites: [CARD_SUITE],
  },
  {
    name: "elle se lit comme une règle personnelle, qui n'atteint pas l'action d'un compte nommé",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "team_rule") &&\n      reachesKind(rule, kind),',
    to: "      ruleMatches(rule, candidate) &&\n      reachesKind(rule, kind),",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle d'équipe qui autorise sans condition ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      rule.behaviour === "pre_approved" &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  // La carte d'une règle personnelle, ou de règles personnelles désactivées (#169).
  {
    name: "une règle personnelle qui bat les réponses durables ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: " ??\n    personalRuleBeating(input.candidate, input.personal, outcome.kind);",
    to: ";",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "règles personnelles désactivées, la carte reste ordinaire",
    group: "carte",
    file: POLICY,
    from: "  if (!input.customRulesEnabled) return { ...outcome, closed: true };\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "une règle personnelle « Agir si c'est déjà autorisé » ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: '      rule.behaviour === "ask" &&\n',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle qui demande ouvre une carte ordinaire",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: '      rule.behaviour === "pre_approved" &&\n',
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "règles personnelles désactivées, seule la carte d'une catégorie se ferme",
    group: "carte",
    file: POLICY,
    from: "  if (!input.customRulesEnabled) return { ...outcome, closed: true };",
    to: "  if (!input.customRulesEnabled && outcome.kind) return { ...outcome, closed: true };",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "une règle personnelle ferme la carte d'une action qu'elle ne vise pas",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle ferme la carte de tout outil et de tout collègue IA",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: '      ruleMatches({ ...rule, botId: "*", toolRef: "*", effect: "*", scope: "*" }, candidate, "personal_rule") &&\n',
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle qui autorise ferme aussi la carte",
    group: "carte",
    file: POLICY,
    from: '      (rule.behaviour === "ask" || rule.behaviour === "pre_approved") &&\n',
    to: "",
    suites: [CARD_SUITE],
  },
  {
    name: "une règle personnelle « Agir si c'est déjà autorisé » ferme la carte d'une catégorie",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n      reachesKind(rule, kind),',
    to: '      ruleMatches(rule, candidate, "personal_rule"),',
    suites: [CARD_SUITE],
  },
  {
    name: "sans compte, elle ferme la carte d'un compte nommé",
    group: "carte",
    file: POLICY,
    from: '      ruleMatches(rule, candidate, "personal_rule") &&\n',
    to: '      ruleMatches(rule, candidate, "team_rule") &&\n',
    suites: [CARD_SUITE],
  },
  // Ce que le serveur refuse, et ce qu'il montre au navigateur.
  {
    name: "le serveur accepte une réponse durable sur une carte fermée",
    group: "refus",
    file: STANDING,
    from: "    policy?.closed !== true &&\n",
    to: "",
    suites: [CARD_SUITE, REFUSAL_SUITE],
  },
  {
    name: "le navigateur ne sait pas que la carte est fermée",
    group: "refus",
    file: SERVICE,
    from: "              ...(action.policy.closed ? { closed: true } : {}),",
    to: "",
    suites: [REFUSAL_SUITE],
  },
  {
    name: "la carte d'une tâche oublie qu'elle est fermée, et Slack l'autorise coupée",
    group: "refus",
    file: SERVICE,
    from: "              ...(evaluated?.closed ? { closed: true } : {}),\n",
    to: "",
    suites: [TASK_SUITE],
  },
  {
    name: "« What would happen if… » offre les trois réponses sur une carte fermée",
    group: "refus",
    file: "server/src/what-if-check.ts",
    from: "        outcome.closed\n",
    to: "        false\n",
    suites: [WHAT_IF_SUITE],
  },
  // La carte d'un partage d'information privée (#174).
  {
    name: "la carte d'un partage privé n'est plus fermée, et offre « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: '  kind: "sharing",\n  closed: true,\n',
    to: '  kind: "sharing",\n',
    suites: [SLACK_SUITE, SHARE_SUITE],
  },
  {
    name: "le partage privé ouvre sa demande sans dire qu'elle est fermée",
    group: "refus",
    file: SHARE,
    from: "      policy: PRIVATE_SHARE_POLICY,\n",
    to: "",
    suites: [SLACK_SUITE, SHARE_SUITE],
  },
  {
    name: "l'aperçu du partage privé est coupé d'avance, et Slack l'autorise comme entier",
    group: "refus",
    file: SHARE,
    from: "preview: approvalPreview(input.content),",
    to: "preview: approvalPreview(input.content.slice(0, 280)),",
    suites: [SLACK_SUITE],
  },
  {
    // Escouade (#217) : ce mutant changeait l'aperçu enregistré (`preview: input.content`). Depuis
    // que le texte qui contient un secret est refusé avant la carte, plus aucun secret n'y arrive, et
    // l'ancien mutant ne changeait plus rien : il vise maintenant le refus qui garde ce secret.
    name: "un partage privé qui contient un secret ouvre sa carte au lieu d'être refusé avant elle",
    group: "refus",
    file: SHARE,
    from: '  if (approvalPreview(content) !== content) return "masked";\n',
    to: "",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une règle plus stricte, même seule à viser ce partage, le laisse passer",
    group: "refus",
    file: SHARE,
    from: '      )?.rule.behaviour === "allow"\n',
    to: "      ) !== undefined\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "le partage privé lit les règles personnelles que l'administrateur a désactivées",
    group: "refus",
    file: SHARE,
    from: "      (settings?.customRulesEnabled ?? true)\n",
    to: "      true\n",
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "une règle d'équipe qui demande ne bat plus l'ancien « Toujours ici » d'un partage privé",
    group: "refus",
    file: SHARE,
    from: "        team,\n        personal,\n      )?.rule",
    to: "        [],\n        personal,\n      )?.rule",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une règle personnelle plus large qui demande ne bat plus l'ancien « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: "        personal,\n      )?.rule",
    to: "        personal.filter((rule) => rule.scope === scope),\n      )?.rule",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "une seconde ligne exacte qui demande ne bat plus l'ancien « Toujours ici »",
    group: "refus",
    file: SHARE,
    from: "        personal,\n      )?.rule",
    to: '        personal.filter((rule) => rule.scope !== scope || rule.behaviour === "allow"),\n      )?.rule',
    suites: [SHARE_UNIT_SUITE],
  },
  // Le refus, avant la carte, d'un partage qu'elle ne montrerait pas en entier (#217).
  {
    name: "un partage privé plus long que la carte l'ouvre au lieu d'être refusé avant elle",
    group: "refus",
    file: SHARE,
    from: "    const notShown = privateShareNotShownWhole(input.content);\n",
    to: "    const notShown =\n      input.content.length > APPROVAL_PREVIEW_CHARS\n        ? null\n        : privateShareNotShownWhole(input.content);\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "un partage privé trop long est refusé pour un secret qu'il n'a pas : la raison est fausse",
    group: "refus",
    file: SHARE,
    from: '  if (content.length > APPROVAL_PREVIEW_CHARS) return "cut";\n',
    to: "",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "un partage court et sans secret, juste à la longueur de la carte, est refusé",
    group: "refus",
    file: SHARE,
    from: '  if (content.length > APPROVAL_PREVIEW_CHARS) return "cut";\n',
    to: '  if (content.length >= APPROVAL_PREVIEW_CHARS) return "cut";\n',
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "le refus avant la carte d'un partage privé n'est pas consigné au registre",
    group: "refus",
    file: SHARE,
    from: "      await deps.approvals.policy?.recordDecision({\n",
    to: "      if (false) await deps.approvals.policy?.recordDecision({\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  {
    name: "le registre garde le texte d'un partage privé refusé avant la carte",
    group: "refus",
    file: SHARE,
    from: "          reason: PRIVATE_SHARE_NOT_SHOWN_REASONS[notShown],\n",
    to: "          reason: PRIVATE_SHARE_NOT_SHOWN_REASONS[notShown] + input.content,\n",
    suites: [SHARE_UNIT_SUITE, SHARE_SUITE],
  },
  // Revue de la PR 227 : l'ordre du refus face à la carte d'une tâche et à une règle « Agir sans demander ».
  {
    name: "dans une tâche, un partage coupé ou masqué passe à la carte de la tâche au lieu d'être refusé",
    group: "refus",
    file: SHARE,
    from: "    const notShown = privateShareNotShownWhole(input.content);\n",
    to: "    const notShown = input.gatedNext\n      ? null\n      : privateShareNotShownWhole(input.content);\n",
    suites: [SHARE_UNIT_SUITE, TASK_APPS_SUITE],
  },
  {
    name: "une règle « Agir sans demander » ne laisse plus passer un partage que la carte couperait ou masquerait",
    group: "refus",
    file: SHARE,
    from: '      return { status: "allowed", reason: "You always allow this." };\n',
    to: '      return privateShareNotShownWhole(input.content)\n        ? { status: "denied", message: "Refused." }\n        : { status: "allowed", reason: "You always allow this." };\n',
    suites: [SHARE_UNIT_SUITE],
  },
  {
    name: "le registre d'une application connectée prend ce refus pour un refus de la personne",
    group: "refus",
    file: "server/src/plugins/plugin-store/calls.ts",
    from: '                    ? "private_share_not_shown_whole"\n',
    to: '                    ? "private_share_denied"\n',
    suites: [TASK_APPS_SUITE],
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
