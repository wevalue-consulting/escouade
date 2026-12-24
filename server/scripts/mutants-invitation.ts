// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des règles de Microsoft 365 et de Notion : l'invitation est soumise à la personne à chaque
 * fois ; un appel ne part jamais sur le compte d'une autre personne (depuis #601, pour toute
 * application : Google Drive, un serveur ajouté par adresse, une application par courtier) ; aucun
 * envoi de courriel, des fichiers en lecture seule, un annuaire Entra nommé ; la sortie réseau : le
 * jeton ne part que vers Graph ou Notion, à l'hôte du catalogue, et le téléchargement SharePoint ne
 * suit aucun autre hôte ; et un consentement ne se termine que dans le navigateur qui l'a commencé.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-invitation.ts
 *
 * Chaque mutant modifie une ligne de la règle (ou de son branchement, ou de l'entrée du catalogue),
 * lance la suite qui doit la tenir, puis remet le fichier tel qu'il était. Un mutant est tué quand la
 * suite échoue. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit : une
 * règle qu'on peut casser sans qu'un test rougisse n'est pas tenue par ses tests. Sans
 * `TEST_DATABASE_URL`, les mutants du compte d'autrui, que seules les suites d'intégration voient,
 * sont annoncés non mesurés et le script sort en erreur.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLeFichierMute,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  lancerSuite,
  ligneDuJugement,
  mutantsDemandes,
  sansEchec,
  verifierLesTextes,
} from "./support/mutants";

const SERVER = join(import.meta.dir, "..");
const SUITE = "tests/microsoft-365-invitation.test.ts";
const INTEGRATION = "tests/microsoft-365-connection.integration.test.ts";
const DIRECTORY = "tests/microsoft-365-directory.test.ts";

type Mutant = {
  name: string;
  file: string;
  from: string;
  to: string;
  /** La suite qui doit rougir ; par défaut celle de la règle d'invitation. */
  suite?: string;
};

const RULE = "src/approvals/always-ask.ts";
const POLICY = "src/approvals/policy.ts";
const CATALOGUE = "src/plugins/catalogue.ts";
const CALLS = "src/plugins/plugin-store/calls.ts";
const TEAM_BOTS = "src/team-bots/team-bots.ts";
const APP_ACCESS = "src/plugins/plugin-store/app-access.ts";
const GRAPH = "src/plugins/microsoft-graph.ts";
const MODEL = "src/plugins/plugin-store/model.ts";
const GRAPH_SUITE = "tests/microsoft-graph.test.ts";
const CALLBACK = "src/plugins/route-groups/oauth-callback.ts";
const OAUTH = "src/plugins/oauth.ts";
const CALLBACK_SUITE = "tests/plugin-oauth-callback.test.ts";
const STATE_SUITE = "tests/plugin-oauth.test.ts";
// Escouade (#601) : jamais le compte d'un autre, pour toute application.
const TOOLS = "src/plugins/tools.ts";
const TEAM_BOTS_SUITE = "tests/team-bots.integration.test.ts";
const ROUTES_SUITE = "tests/app-access-routes.integration.test.ts";
const SHARED_SUITE = "tests/shared-brokered-store.integration.test.ts";
const DEUX_COMPTES = "tests/cloisonnement-deux-services.integration.test.ts";
/** Les suites qui demandent Postgres : sans `TEST_DATABASE_URL`, leurs mutants ne sont pas mesurés. */
const AVEC_BASE = new Set([
  INTEGRATION,
  TEAM_BOTS_SUITE,
  ROUTES_SUITE,
  SHARED_SUITE,
  DEUX_COMPTES,
]);

const MUTANTS: Mutant[] = [
  {
    name: "la règle ne s'applique jamais",
    file: RULE,
    from: "if (!entry?.alwaysAsk?.includes(tool)) return undefined;",
    to: "if (true) return undefined;",
  },
  {
    name: "la règle autorise au lieu de demander",
    file: RULE,
    from: 'behaviour: "ask",',
    to: 'behaviour: "allow",',
  },
  {
    name: "la règle n'est plus fermée aux réponses permanentes",
    file: RULE,
    from: "closed: true,",
    to: "",
  },
  {
    name: "la règle prend la source « default », que « Toujours autoriser » retire",
    file: RULE,
    from: 'source: "safety",',
    to: 'source: "default",',
  },
  {
    name: "la règle ne dit plus que c'est un envoi",
    file: RULE,
    from: 'kind: "sending",',
    to: "",
  },
  {
    name: "la règle ignore le connecteur et prend celui de Microsoft 365 pour tous",
    file: RULE,
    from: "catalogueEntry(candidate.toolRef.slice(0, slash))",
    to: 'catalogueEntry("microsoft-365")',
  },
  {
    name: "la règle s'applique à tous les outils du connecteur (brouillon compris)",
    file: RULE,
    from: "const tool = candidate.toolRef.slice(slash + 1);",
    to: 'const tool = "create_event";',
  },
  {
    name: "le catalogue ne nomme plus l'invitation",
    file: CATALOGUE,
    from: 'alwaysAsk: Object.freeze(["create_event"]),',
    to: "alwaysAsk: Object.freeze([]),",
  },
  {
    name: "decideAction ne consulte plus la règle",
    file: POLICY,
    from: "  if (always) {",
    to: "  if (false) {",
  },
  {
    // Escouade (#1006, revue de la PR 988) : il survivait, car par défaut la catégorie fermée des
    // envois décide avant la règle. Tué par « malgré un administrateur qui a ouvert les envois et une
    // autorisation enregistrée ».
    name: "une règle qui autorise passe avant la règle",
    file: POLICY,
    from: "  if (always) {",
    to: "  if (always && !matched) {",
  },
  {
    name: "un outil déclaré en lecture échappe à la règle",
    file: POLICY,
    // Texte remis sur le code de #978, qui soumettait aussi une touche illisible, puis sur celui de
    // #1006, qui la décide plus haut (`unreadableKeySetting`).
    from: "const always = alwaysAsks(candidate);",
    to: 'const always = candidate.effect === "read" ? undefined : alwaysAsks(candidate);',
  },
  {
    name: "la règle ne vaut qu'avec des invités",
    file: RULE,
    from: "if (!entry?.alwaysAsk?.includes(tool)) return undefined;",
    to: 'if (!entry?.alwaysAsk?.includes(tool) || !JSON.stringify(candidate).includes("attendees")) return undefined;',
  },
  // Le compte d'autrui.
  {
    name: "callTool laisse passer un appel qui nomme le compte d'un autre",
    file: CALLS,
    from: "input.credentialActorId !== input.actorId",
    to: "false",
    suite: INTEGRATION,
  },
  {
    name: "callTool ne refuse plus le compte d'un autre que pour un connecteur réservé (#601)",
    file: CALLS,
    from: `      if (
        input.credentialActorId !== undefined &&
        input.credentialActorId !== input.actorId
      ) {`,
    to: `      if (
        entry?.askerAccountOnly &&
        input.credentialActorId !== undefined &&
        input.credentialActorId !== input.actorId
      ) {`,
    suite: SHARED_SUITE,
  },
  {
    name: "le Bot d'équipe reprend le compte de son propriétaire (#601)",
    file: TEAM_BOTS,
    from: `        const consent = await consentFor(actorId, botId, ref);
        if (consent.needed && consent.given === "missing")`,
    to: `        const owner = (await publication(botId))?.ownerUserId;
        if (owner && owner !== actorId && (await connectedServers(owner)).has(ref.split("/")[0] ?? ""))
          return owner;
        const consent = await consentFor(actorId, botId, ref);
        if (consent.needed && consent.given === "missing")`,
    suite: TEAM_BOTS_SUITE,
  },
  {
    name: "le Bot d'équipe reprend le compte de son propriétaire, hors connecteur réservé (#601)",
    file: TEAM_BOTS,
    from: `        const consent = await consentFor(actorId, botId, ref);
        if (consent.needed && consent.given === "missing")`,
    to: `        const owner = (await publication(botId))?.ownerUserId;
        const serverId = ref.split("/")[0] ?? "";
        if (
          owner &&
          owner !== actorId &&
          !(await import("../plugins/catalogue")).catalogueEntry(serverId)?.askerAccountOnly &&
          (await connectedServers(owner)).has(serverId)
        )
          return owner;
        const consent = await consentFor(actorId, botId, ref);
        if (consent.needed && consent.given === "missing")`,
    suite: TEAM_BOTS_SUITE,
  },
  {
    name: "un point de suivi du Bot d'équipe ne voit plus le compte de la personne",
    file: TEAM_BOTS,
    from: `        const serverId = ref.split("/")[0] ?? "";
        const [consent] = await database`,
    to: `        const serverId = ref.split("/")[0] ?? "";
        if ((await connectedServers(owner)).has(serverId)) return false;
        const [consent] = await database`,
    suite: TEAM_BOTS_SUITE,
  },
  {
    name: "la fiche du connecteur annonce le compte du propriétaire (#601)",
    file: APP_ACCESS,
    from: "        const personal = personalIn(connections, app);",
    to: `        const personal =
          (owner
            ? personalIn(await connectionFacts(apps, owner), app)
            : undefined) ?? personalIn(connections, app);`,
    suite: ROUTES_SUITE,
  },
  {
    name: "l'accord « Autoriser une fois » est dépensé dès la lecture du compte, avant les portes (#601)",
    file: TEAM_BOTS,
    from: `          throw consentRefusal(actorId, botId, consent.serverId);
        return actorId;`,
    to: `          throw consentRefusal(actorId, botId, consent.serverId);
        if (consent.needed && consent.given === "once")
          await database
            .delete(teamBotConsents)
            .where(
              and(
                eq(teamBotConsents.userId, actorId),
                eq(teamBotConsents.agentId, botId),
                eq(teamBotConsents.serverId, consent.serverId),
              ),
            );
        return actorId;`,
    suite: DEUX_COMPTES,
  },
  {
    name: "l'accord « Autoriser une fois » n'est jamais dépensé (#601)",
    file: CALLS,
    from: "      await input.beforeVendorCall?.();\n",
    to: "",
    suite: DEUX_COMPTES,
  },
  {
    name: "les outils du tour redemandent le compte à leur construction (#601)",
    file: TOOLS,
    from: `  let choices: Awaited<ReturnType<PluginStore["accountChoicesForServers"]>>;`,
    to: `  for (const tool of granted.tools) await credentialActorFor?.(tool.ref);
  let choices: Awaited<ReturnType<PluginStore["accountChoicesForServers"]>>;`,
    suite: DEUX_COMPTES,
  },
  {
    name: "Microsoft 365 n'est plus réservé au compte de la personne",
    file: CATALOGUE,
    from: `shownWholeWhen: Object.freeze({ create_event: "attendees" }),
    askerAccountOnly: true,`,
    to: 'shownWholeWhen: Object.freeze({ create_event: "attendees" }),',
    // Escouade (#601) : le drapeau ne décide plus du compte d'un appel, qui n'est jamais celui d'un
    // autre pour aucune application. Il tient l'hôte de Graph fermé à l'ajout par adresse.
    suite: DIRECTORY,
  },
  {
    name: "Notion n'est plus réservé au compte de la personne",
    file: CATALOGUE,
    from: `    // Escouade : l'espace Notion de la personne qui demande, jamais celui d'un autre.
    askerAccountOnly: true,`,
    to: "",
    suite: DIRECTORY,
  },
  {
    name: "seul www.googleapis.com est fermé à l'ajout par adresse, pas le reste de googleapis.com (#601)",
    file: CATALOGUE,
    from: '    refusedDomain: "googleapis.com",\n',
    to: "",
    suite: DIRECTORY,
  },
  {
    name: "Google Drive n'est plus réservé au compte de la personne (#601)",
    file: CATALOGUE,
    from: `     * \`www.googleapis.com\`.
     */
    askerAccountOnly: true,`,
    to: `     * \`www.googleapis.com\`.
     */`,
    suite: DIRECTORY,
  },
  // Les exigences : aucun envoi, fichiers en lecture seule, annuaire nommé.
  {
    name: "le brouillon de réponse est envoyé (`/reply` au lieu de `/createReply`)",
    file: GRAPH,
    from: "/createReply`,",
    to: "/reply`,",
    suite: GRAPH_SUITE,
  },
  {
    name: "OneDrive et SharePoint passent en écriture (Files.ReadWrite.All)",
    file: CATALOGUE,
    from: '"Files.Read.All",',
    to: '"Files.ReadWrite.All",',
    suite: DIRECTORY,
  },
  {
    name: "l'annuaire `common` (ou toute valeur) est accepté",
    file: CATALOGUE,
    from: "if (DIRECTORY_GUID.test(value) || DIRECTORY_DOMAIN.test(value)) {",
    to: "if (value) {",
    suite: DIRECTORY,
  },
  {
    name: "un annuaire invalide est remplacé en silence par celui de la connexion",
    file: CATALOGUE,
    from: '    if (name === "MICROSOFT_365_TENANT_ID") return null;\n',
    to: "",
    suite: DIRECTORY,
  },
  // La sortie réseau : un jeton envoyé à un autre hôte que Graph ou Notion.
  {
    name: "le téléchargement SharePoint part avec le jeton",
    file: GRAPH,
    from: `        response = await fetch(target, {
          redirect: "manual",`,
    to: `        response = await fetch(target, {
          headers: { authorization: \`Bearer \${connection.token}\` },
          redirect: "manual",`,
    suite: GRAPH_SUITE,
  },
  {
    name: "les requêtes Graph suivent elles-mêmes les redirections",
    file: GRAPH,
    from: '\n      redirect: "manual",',
    to: '\n      redirect: "follow",',
    suite: GRAPH_SUITE,
  },
  {
    name: "une ligne modifiée en base garde son adresse (le jeton part vers elle)",
    file: MODEL,
    from: "if (!entry || (entry.host === null && entry.configuredBy === undefined))",
    to: "if (true)",
    suite: DIRECTORY,
  },
  {
    name: "l'adresse de l'appelant passe avant celle du catalogue",
    file: CATALOGUE,
    from: ": (entry.host ?? instanceHost ?? null);",
    to: ": (instanceHost ?? entry.host ?? null);",
    suite: DIRECTORY,
  },
  // La sortie réseau : un hôte hors liste accepté.
  {
    name: "un hôte qui commence comme celui du catalogue est admis",
    file: CATALOGUE,
    from: "if (entry.host !== null) return entry.host === host;",
    to: "if (entry.host !== null) return host.startsWith(entry.host);",
    suite: DIRECTORY,
  },
  {
    name: "le téléchargement suit un hôte hors de SharePoint",
    file: GRAPH,
    from: "      if (!downloadHostAllowed(target, connection.url)) {",
    to: "      if (false) {",
    suite: GRAPH_SUITE,
  },
  {
    name: "la liste de téléchargement admet tout hôte qui finit par « sharepoint.com »",
    file: GRAPH,
    from: "host.endsWith(DOWNLOAD_HOST_SUFFIX) &&",
    to: 'host.endsWith("sharepoint.com") &&',
    suite: GRAPH_SUITE,
  },
  {
    name: "un serveur ajouté par URL prend l'hôte de Graph ou de Notion",
    file: CATALOGUE,
    from: "const personal = askerAccountOnlyEntryAt(host, environment);",
    to: "const personal = null;",
    suite: DIRECTORY,
  },
  {
    name: "MCP_ALLOWED_HOSTS ouvre l'hôte de Graph ou de Notion à un serveur ajouté par URL",
    file: CATALOGUE,
    from: "const personal = askerAccountOnlyEntryAt(host, environment);",
    to: "const personal = listed ? null : askerAccountOnlyEntryAt(host, environment);",
    suite: DIRECTORY,
  },
  // Le compte d'autrui par le retour OAuth : le parcours finit dans le navigateur qui l'a commencé.
  {
    name: "le retour OAuth ne vérifie plus le cookie du navigateur",
    file: CALLBACK,
    from: "!bindingMatches(presented, state.binding)",
    to: "false",
    suite: CALLBACK_SUITE,
  },
  {
    name: "n'importe quel cookie présenté passe pour celui de l'état",
    file: OAUTH,
    from: "return a.length === b.length && timingSafeEqual(a, b);",
    to: "return true;",
    suite: CALLBACK_SUITE,
  },
  {
    name: "un état sans lien au navigateur est lu",
    file: OAUTH,
    from: `      typeof payload.binding !== "string" ||
      !payload.binding ||
`,
    to: "",
    suite: STATE_SUITE,
  },
  // #104 : une invitation que la carte d'Escouade couperait est refusée avant elle.
  {
    name: "une invitation de plus de vingt invités arrive sur une carte qui la coupe",
    file: CATALOGUE,
    from: '    shownWholeWhen: Object.freeze({ create_event: "attendees" }),',
    to: "",
  },
  {
    name: "une liste vide d'invités fait refuser un long événement privé",
    file: RULE,
    from: "    (Array.isArray(value) && value.length === 0)",
    to: "    false",
  },
];

/**
 * Le Bun qui lance ce script, pas le premier `bun` du PATH, qui peut être une autre version. Escouade
 * (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade (#517) :
 * jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le mutant
 * INVALIDE, ni tué ni survivant.
 */
async function runSuite(suite: string): Promise<Jugement> {
  const run = await lancerSuite(["test", suite], { cwd: SERVER });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(SERVER, mutant.file),
    edits: [[mutant.from, mutant.to]],
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = CHOISIS.filter(
  (mutant) => database || !AVEC_BASE.has(mutant.suite ?? SUITE),
);
for (const suite of new Set(measured.map((mutant) => mutant.suite ?? SUITE))) {
  if (!sansEchec(await runSuite(suite))) {
    console.error(`${suite} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of measured) {
  const path = join(SERVER, mutant.file);
  const original = readFileSync(path, "utf8");
  // Une copie de travail aux fins de ligne CRLF (Windows, `core.autocrlf`) : les mêmes dans le texte.
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const from = mutant.from.replace(/\n/g, eol);
  const to = mutant.to.replace(/\n/g, eol);
  const count = original.split(from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
  const jugement = await avecLeFichierMute(
    path,
    original,
    original.replace(from, () => to),
    () => runSuite(mutant.suite ?? SUITE),
  );
  results.push({ name: `${mutant.n}. ${mutant.name}`, jugement });
}

for (const { name, jugement } of results) {
  console.log(ligneDuJugement(jugement, name));
}
const unmeasured = CHOISIS.filter((mutant) => !measured.includes(mutant));
for (const mutant of unmeasured) {
  console.log(
    `NON MESURÉ ${mutant.n}. ${mutant.name} (TEST_DATABASE_URL absent)`,
  );
}
process.exit(
  bilanDesMutants(
    results.map((result) => result.jugement.verdict),
    unmeasured.length,
  ),
);
