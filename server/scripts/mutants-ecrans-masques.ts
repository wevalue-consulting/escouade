// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des écrans masqués (#182, spec 09, « Ce qu'on ajoute », §2) : chaque écran d'une fonction
 * d'OpenBot qu'Escouade ne retient pas n'apparaît que quand le serveur dit sa fonction configurée.
 * Suite de #71, dont les mutants sont dans `mutants-menage-v1.ts`.
 *
 *   bun server/scripts/mutants-ecrans-masques.ts         # depuis la racine
 *   bun server/scripts/mutants-ecrans-masques.ts 3 12    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue : une
 * erreur d'import ou un plantage ne compte pas, ce n'est pas une suite qui voit la différence. Le
 * script sort en erreur si une suite échoue sans mutant, si un texte à muter n'apparaît pas une fois
 * exactement, si un fichier n'est pas rendu tel quel, ou si un mutant survit. Aucune de ces suites
 * n'a besoin de base de données.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH, et
 * depuis la racine, dont `bunfig.toml` charge les préchargements du serveur et de l'app.
 *
 * Sur le modèle de `mutants-menage-v1.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

// Les suites.
const CHECKLIST = "server/tests/setup-checklist.test.ts";
const CATALOGUE = "server/tests/model-catalogue.test.ts";
const SCREENS = "app/tests/ecrans-non-retenus.test.tsx";
const BROKERS = "app/tests/arcade-admin-plugins.test.tsx";
const ROUTING = "app/tests/update-routing-settings.test.tsx";
const ROUTING_CONFIGURED = "app/tests/update-routing-configured.test.tsx";
const PROVIDERS = "app/tests/admin-providers.test.tsx";
const SKINS = "app/tests/skins.test.ts";
const SKINS_ACCOUNT = "app/tests/skins-account.test.tsx";
const PERSONAL = "app/tests/personal-settings.test.tsx";

// Les fichiers mutés.
const SETUP_ROWS = "server/src/setup/checklist.ts";
const PLUGINS_LIST = "app/src/components/manage/plugins-list-page.tsx";
const VOCABULARY = "app/src/lib/plugins/provider-vocabulary.ts";
const DELIVERY = "app/src/lib/delivery.ts";
const BOT_ROWS = "app/src/components/bot-profile/settings-rows.tsx";
const REACH_ROUTE = "app/src/routes/_authed/_app/bots.$agentId.reach.tsx";
const UPDATE_ROUTING = "app/src/components/settings/update-routing.tsx";
const PERMISSIONS =
  "app/src/components/admin/controls/capabilities-section.tsx";
const MODEL_SOURCE = "server/src/model-catalogue.ts";
const MODEL_SECTIONS = "app/src/components/admin/controls/model-sections.tsx";
const SKIN_STORE = "app/src/skins/store.ts";
const PERSONAL_ROUTE = "app/src/routes/_authed/settings/_personal.tsx";

type Group =
  | "Configuration"
  | "Plugins"
  | "Vous joindre"
  | "Où vont les nouvelles"
  | "Permissions"
  | "Modèle"
  | "Habillages"
  | "Édition personnelle";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  /** La ligne de la table de l'issue que la condition tient. */
  group: Group;
  file: string;
  from: string;
  to: string;
  /** Les suites dont au moins un test doit échouer. */
  suites: string[];
};

const MUTANTS: Mutant[] = [
  // Paramètres > Configuration : la liste construite d'après les clés.
  {
    name: "« More apps » est construite sans courtier configuré",
    group: "Configuration",
    file: SETUP_ROWS,
    from: "...(facts.apps.configured",
    to: "...(true",
    suites: [CHECKLIST],
  },
  {
    name: "« More apps » disparaît quand le courtier est configuré",
    group: "Configuration",
    file: SETUP_ROWS,
    from: "...(facts.apps.configured",
    to: "...(!facts.apps.configured",
    suites: [CHECKLIST],
  },
  {
    name: "« Slack and Teams » est construite sans OpenTag",
    group: "Configuration",
    file: SETUP_ROWS,
    from: "...(facts.chat && !personal",
    to: "...(!personal",
    suites: [CHECKLIST],
  },
  {
    name: "« Slack and Teams » disparaît quand OpenTag est configuré",
    group: "Configuration",
    file: SETUP_ROWS,
    from: "...(facts.chat && !personal",
    to: "...(!facts.chat && !personal",
    suites: [CHECKLIST],
  },
  {
    name: "l'édition personnelle retrouve « Slack and Teams »",
    group: "Configuration",
    file: SETUP_ROWS,
    from: "...(facts.chat && !personal",
    to: "...(facts.chat",
    suites: [CHECKLIST],
  },
  // Administration > Plugins : `composioConfigured`.
  {
    name: "« Plus d'applications » est affichée sans courtier configuré",
    group: "Plugins",
    file: PLUGINS_LIST,
    from: "{plugins.data?.composioConfigured ? (",
    to: "{true ? (",
    suites: [SCREENS],
  },
  {
    name: "« Plus d'applications » disparaît quand le courtier est configuré",
    group: "Plugins",
    file: PLUGINS_LIST,
    from: "{plugins.data?.composioConfigured ? (",
    to: "{!plugins.data?.composioConfigured ? (",
    suites: [SCREENS],
  },
  {
    name: "les routes des répertoires répondent sans courtier configuré",
    group: "Plugins",
    file: VOCABULARY,
    from: '  if (!page.composioConfigured) return "redirect";\n',
    to: "",
    suites: [BROKERS],
  },
  // Fiche d'un collègue IA, « Vous joindre » : `available` de chaque canal.
  {
    name: "« Vous joindre » est affichée sans canal",
    group: "Vous joindre",
    file: BOT_ROWS,
    from: "? botReachable(reach.data.available)",
    to: "? true",
    suites: [SCREENS],
  },
  {
    name: "« Vous joindre » disparaît avec un canal configuré",
    group: "Vous joindre",
    file: BOT_ROWS,
    from: "? botReachable(reach.data.available)",
    to: "? false",
    suites: [SCREENS],
  },
  {
    name: "« Vous joindre » disparaît quand le serveur ne dit pas ses canaux",
    group: "Vous joindre",
    file: BOT_ROWS,
    from: "    : reach.isError;\n",
    to: "    : false;\n",
    suites: [SCREENS],
  },
  {
    name: "les SMS seuls ne rouvrent plus « Vous joindre »",
    group: "Vous joindre",
    file: DELIVERY,
    from: "return available.slack || available.teams || available.sms;",
    to: "return available.slack || available.teams;",
    suites: [SCREENS],
  },
  {
    name: "la page « Vous joindre » s'ouvre sans canal",
    group: "Vous joindre",
    file: REACH_ROUTE,
    from: "if (reach && !botReachable(reach.available)) {",
    to: "if (false) {",
    suites: [SCREENS],
  },
  {
    name: "la page « Vous joindre » ramène à la fiche quand le serveur ne répond pas",
    group: "Vous joindre",
    file: REACH_ROUTE,
    from: "if (reach && !botReachable(reach.available)) {",
    to: "if (!reach || !botReachable(reach.available)) {",
    suites: [SCREENS],
  },
  {
    name: "la page « Vous joindre » ramène à la fiche avec un canal configuré",
    group: "Vous joindre",
    file: REACH_ROUTE,
    from: "if (reach && !botReachable(reach.available)) {",
    to: "if (reach && botReachable(reach.available)) {",
    suites: [SCREENS],
  },
  // Paramètres > Notifications, « Où vont les nouvelles » : `available` de chaque canal.
  {
    name: "« Où vont les nouvelles » est affichée sans canal",
    group: "Où vont les nouvelles",
    file: UPDATE_ROUTING,
    from: "if (reach.isPending || shown.length === 0) return null;",
    to: "if (reach.isPending) return null;",
    suites: [ROUTING],
  },
  {
    name: "« Où vont les nouvelles » disparaît avec un canal configuré",
    group: "Où vont les nouvelles",
    file: UPDATE_ROUTING,
    from: "if (reach.isPending || shown.length === 0) return null;",
    to: "if (reach.isPending || shown.length !== 0) return null;",
    suites: [ROUTING, ROUTING_CONFIGURED],
  },
  {
    name: "« Où vont les nouvelles » se dessine avant que le serveur ait dit ses canaux",
    group: "Où vont les nouvelles",
    file: UPDATE_ROUTING,
    from: "if (reach.isPending || shown.length === 0) return null;",
    to: "if (shown.length === 0) return null;",
    suites: [ROUTING],
  },
  {
    name: "« Où vont les nouvelles » disparaît quand le serveur ne dit pas ses canaux",
    group: "Où vont les nouvelles",
    file: UPDATE_ROUTING,
    from: "reach.data ? reach.data.available[transport] : true;",
    to: "reach.data ? reach.data.available[transport] : false;",
    suites: [ROUTING],
  },
  // Administration > Permissions : le signal « pas de bureau » de #71, et `available`.
  {
    name: "« Local computer access » est affichée hors de l'application de bureau",
    group: "Permissions",
    file: PERMISSIONS,
    from: "return desktopShell() !== null;",
    to: "return true;",
    suites: [SCREENS],
  },
  {
    name: "« Local computer access » disparaît dans l'application de bureau",
    group: "Permissions",
    file: PERMISSIONS,
    from: "return desktopShell() !== null;",
    to: "return desktopShell() === null;",
    suites: [SCREENS],
  },
  {
    name: "« Add Bots to Slack and Teams » est affichée sans Slack ni Teams",
    group: "Permissions",
    file: PERMISSIONS,
    from: "? chatAvailable(reach.data.available)",
    to: "? true",
    suites: [SCREENS],
  },
  {
    name: "« Add Bots to Slack and Teams » disparaît avec Slack et Teams configurés",
    group: "Permissions",
    file: PERMISSIONS,
    from: "? chatAvailable(reach.data.available)",
    to: "? false",
    suites: [SCREENS],
  },
  {
    name: "« Add Bots to Slack and Teams » disparaît quand le serveur ne dit pas ses canaux",
    group: "Permissions",
    file: PERMISSIONS,
    from: ": reach.isError;",
    to: ": false;",
    suites: [SCREENS],
  },
  {
    name: "Teams seul ne rouvre plus « Add Bots to Slack and Teams »",
    group: "Permissions",
    file: DELIVERY,
    from: "return available.slack || available.teams;\n",
    to: "return available.slack;\n",
    suites: [SCREENS],
  },
  {
    name: "les exceptions par rôle et par groupe montrent les permissions masquées",
    group: "Permissions",
    file: PERMISSIONS,
    from: "capabilities={capabilities}",
    to: "capabilities={data.capabilities}",
    suites: [SCREENS],
  },
  {
    name: "une exception gardée pour une permission masquée est comptée",
    group: "Permissions",
    file: PERMISSIONS,
    from: "const overrideCount = capabilities.reduce(",
    to: "const overrideCount = data.capabilities.reduce(",
    suites: [SCREENS],
  },
  // Administration > Modèle : la source que le serveur annonce.
  {
    name: "le serveur annonce un abonnement sans plan",
    group: "Modèle",
    file: MODEL_SOURCE,
    from: 'if (model.plan)\n    return model.plan.provider === "claude" ? "claude" : "chatgpt";',
    to: 'return model.plan?.provider === "claude" ? "claude" : "chatgpt";',
    suites: [CATALOGUE],
  },
  {
    name: "l'app nomme un abonnement quelle que soit la source annoncée",
    group: "Modèle",
    file: MODEL_SECTIONS,
    from: "const name = SOURCE_NAMES[source] ?? source;",
    to: "const name = SOURCE_NAMES.chatgpt;",
    suites: [PROVIDERS],
  },
  // Paramètres > Apparence : les habillages, sans condition.
  {
    name: "un habillage gardé sur le compte ou dans ce navigateur se lit tel quel",
    group: "Habillages",
    file: SKIN_STORE,
    from: "const OFFERED_SKINS: readonly SkinId[] = [DEFAULT_SKIN];",
    to: 'const OFFERED_SKINS: readonly SkinId[] = [DEFAULT_SKIN, "openduet", "opendots", "openmuse"];',
    suites: [SKINS, SKINS_ACCOUNT],
  },
  // Les écrans de l'édition personnelle : `edition`.
  {
    name: "les écrans de l'édition personnelle s'ouvrent dans l'édition équipe",
    group: "Édition personnelle",
    file: PERSONAL_ROUTE,
    from: 'if (capabilities?.edition !== "personal") {',
    to: "if (false) {",
    suites: [PERSONAL],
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

const only = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const chosen = MUTANTS.map((mutant, index) => ({
  ...mutant,
  n: index + 1,
})).filter((mutant) => only.length === 0 || only.includes(mutant.n));

// Chaque texte à muter, une fois exactement, avant de lancer quoi que ce soit.
for (const mutant of chosen) {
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
for (const suite of new Set(chosen.flatMap((mutant) => mutant.suites))) {
  const run = runSuites([suite]);
  if (!run.ok) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { n: number; name: string; group: string; killed: boolean }[] =
  [];
for (const mutant of chosen) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path);
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(
      path,
      original.toString("utf8").replace(mutant.from, () => mutant.to),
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

const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués.`,
);
process.exit(survivors.length === 0 ? 0 : 1);
