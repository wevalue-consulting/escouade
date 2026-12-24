// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du compteur de jetons et du budget par personne (#69) : le refus à la porte HTTP, le
 * refus sans navigateur, l'enregistrement de l'usage, la règle de l'usage inconnu, et ce qui les
 * tient (le tour en cours non coupé, les 24 heures glissantes, l'échec fermé, le complément d'usage
 * du toolkit, la phrase transmise au navigateur, l'écran d'administration).
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-jetons.ts
 *
 * Chaque mutant modifie un ou plusieurs passages d'un fichier, lance la suite qui doit le tenir, puis
 * remet le fichier tel qu'il était, quoi qu'il arrive (`finally`). Un mutant est tué quand la suite
 * échoue. Le script sort en erreur si une suite échoue sans mutant, ou si un mutant survit.
 *
 * Sans `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non
 * mesurés et le script sort en erreur.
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

const ROOT = join(import.meta.dir, "..", "..");

type Where = "server" | "app" | ".";

type Mutant = {
  name: string;
  /** Chemin depuis la racine du dépôt. */
  file: string;
  /** Les passages remplacés, chacun présent une seule fois dans le fichier. */
  edits: readonly (readonly [from: string, to: string])[];
  /** La suite qui doit rougir, et où la lancer. */
  suite: string;
  where?: Where;
};

const GATE = "server/src/admin/gate.ts";
const ADMISSION = "server/src/agents/turn-admission.ts";
const ROUTINES = "server/src/routines/runner.ts";
const RESOLVER = "server/src/agents/agent-resolver.ts";
const RUN_TURN = "toolkit/src/run-turn.ts";
const AGENTS = "toolkit/src/copilotkit/agents.ts";
const RUN_USAGE = "toolkit/src/copilotkit/run-usage.ts";
const BUDGET = "server/src/consommation/budget.ts";
const REGLES = "server/src/consommation/regles.ts";
const STORE = "server/src/consommation/store.ts";
const ENREGISTREMENT = "server/src/consommation/enregistrement.ts";
const ROUTES = "server/src/consommation/routes.ts";
const INDEX = "server/src/index.ts";
const STOPPED = "app/src/lib/copilot/stopped-turn.ts";
const HANDOFF = "server/src/agents/handoff-delivery.ts";
const ROUTER = "server/src/delivery/router.ts";
const GROUP = "server/src/channels/group.ts";
const SUBAGENT = "server/src/agents/subagent.ts";

const UNIT = "tests/consommation.test.ts";
const INTEGRATION = "tests/consommation.integration.test.ts";
const FOURNISSEUR = "tests/consommation-fournisseur.test.ts";
const ROUTER_TEST = "tests/delivery-router.test.ts";
const RESOLVER_TEST = "tests/agent-resolver.test.ts";
const ROUTINES_TEST = "tests/routine-runner.test.ts";
const TOOLKIT = "toolkit/tests/run-usage.test.ts";
const APP = "tests/stopped-turn.test.ts";
const GROUP_TEST = "tests/group-conversations.integration.test.ts";
const CONSULTATION_TEST = "tests/consultation.test.ts";
const INTEGRATION_SUITES = new Set([INTEGRATION, GROUP_TEST]);

const one = (from: string, to: string) => [[from, to]] as const;

const MUTANTS: Mutant[] = [
  // --- Le refus à la porte HTTP (tours lancés depuis le navigateur).
  {
    name: "porte HTTP : le budget n'est plus demandé",
    file: GATE,
    edits: one(
      '        if (run?.action === "run") {\n',
      "        if (false) {\n",
    ),
    suite: INTEGRATION,
  },
  {
    name: "porte HTTP : un tour refusé passe quand même",
    file: GATE,
    edits: one(
      "          if (overBudget) {\n            refused =",
      "          if (false) {\n            refused =",
    ),
    suite: INTEGRATION,
  },
  {
    name: "porte HTTP : le tour en cours est coupé",
    file: GATE,
    edits: one(
      "enCours: poursuitUnTour(await body(context)),",
      "enCours: false,",
    ),
    suite: INTEGRATION,
  },
  {
    name: "porte HTTP : un résultat d'outil ne poursuit plus le tour",
    file: BUDGET,
    edits: one('(dernier as { role?: unknown }).role === "tool"', "false"),
    suite: UNIT,
  },
  // --- Le refus sans navigateur (tâches programmées, relais, groupes, messageries).
  {
    name: "sans navigateur : le budget n'est plus demandé",
    file: ADMISSION,
    edits: one(
      "  if (overBudget) throw new TourRefuseParLeBudget(overBudget);",
      "  if (false) throw new TourRefuseParLeBudget(overBudget);",
    ),
    suite: INTEGRATION,
  },
  {
    name: "sans navigateur : une tâche au plafond compte en échec et finit coupée",
    file: ROUTINES,
    edits: one(
      "        if (error instanceof TourRefuseParLeBudget) {",
      "        if (false) {",
    ),
    suite: ROUTINES_TEST,
  },
  {
    name: "sans navigateur : une reprise ou un sous-agent est coupé (coureur)",
    file: RUN_TURN,
    edits: one(
      "continuation !== undefined || hostTurn.continuing === true;",
      "false;",
    ),
    suite: INTEGRATION,
  },
  {
    name: "sans navigateur : une reprise est coupée (admission)",
    file: ADMISSION,
    edits: one("    enCours: continuing === true,", "    enCours: false,"),
    suite: INTEGRATION,
  },
  // --- La décision, commune aux deux portes.
  {
    name: "décision : le plafond atteint ne refuse pas, seul le dépassement",
    file: BUDGET,
    edits: one("consommes >= plafond", "consommes > plafond"),
    suite: UNIT,
  },
  {
    name: "décision : la fenêtre passe à 48 heures",
    file: BUDGET,
    edits: one(
      "export const FENETRE_MS = 24 * 60 * 60 * 1000;",
      "export const FENETRE_MS = 48 * 60 * 60 * 1000;",
    ),
    suite: INTEGRATION,
  },
  {
    name: "décision : un budget illisible laisse passer",
    file: BUDGET,
    edits: one("    return REFUS_ILLISIBLE;\n", "    return null;\n"),
    suite: UNIT,
  },
  {
    name: "décision : un tour en cours est contrôlé quand même",
    file: BUDGET,
    edits: one(
      "if (!installe || entree.enCours) return null;",
      "if (!installe) return null;",
    ),
    suite: UNIT,
  },
  {
    name: "règles : zéro devient un plafond de zéro jeton",
    file: REGLES,
    edits: one(
      "plafondJournalier = valeur === 0 ? null : valeur;",
      "plafondJournalier = valeur;",
    ),
    suite: UNIT,
  },
  {
    name: "règles : un plafond mal écrit est accepté",
    file: REGLES,
    edits: one(
      "if (!Number.isSafeInteger(valeur) || valeur < 0)",
      "if (false)",
    ),
    suite: UNIT,
  },
  // --- La règle de l'usage inconnu.
  {
    name: "usage inconnu : le réglage refuser n'arrête plus rien",
    file: BUDGET,
    edits: one(
      'if (!mesure && regles.usageInconnu === "refuser") return REFUS_NON_MESURE;',
      "if (false) return REFUS_NON_MESURE;",
    ),
    suite: UNIT,
  },
  {
    name: "usage inconnu : un collègue IA distant passe pour mesuré",
    file: STORE,
    edits: one('return ligne?.type === "built_in";', "return true;"),
    suite: INTEGRATION,
  },
  {
    name: "usage inconnu : le refus est actif par défaut",
    file: REGLES,
    edits: one(
      'usageInconnu: inconnu === "refuse" ? "refuser" : "autoriser",',
      'usageInconnu: inconnu === "allow" ? "autoriser" : "refuser",',
    ),
    suite: UNIT,
  },
  {
    name: "usage inconnu : enregistré à zéro jeton au lieu de vide",
    file: ENREGISTREMENT,
    edits: one(
      "      modele: null,\n      jetonsEntree: null,\n      jetonsSortie: null,",
      "      modele: null,\n      jetonsEntree: 0,\n      jetonsSortie: 0,",
    ),
    suite: UNIT,
  },
  {
    name: "usage inconnu : le toolkit affirme zéro quand le modèle n'a rien rendu",
    file: RUN_USAGE,
    edits: one(
      "  if (compteur.appels > 0 && compteur.mesures === 0) return undefined;\n",
      "",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "usage inconnu : un fournisseur qui ne rend pas l'usage compte zéro jeton",
    file: RUN_USAGE,
    edits: one(
      "  if (entree === undefined && sortie === undefined && !detail) return;\n",
      // Depuis #1045, effacer le seul retour laisse aussi les deux côtés vides.
      "  if (entree === undefined && sortie === undefined) { compteur.mesures += 1; return; }\n",
    ),
    suite: FOURNISSEUR,
  },
  {
    name: "usage partiel : le compteur de secours affirme zéro jeton de sortie (#1045)",
    file: RUN_USAGE,
    edits: one(
      "compteur.sansSortie < compteur.mesures",
      "compteur.sansSortie <= compteur.mesures",
    ),
    suite: UNIT,
  },
  {
    name: "usage partiel : le sous-total du runtime passe pour le total (#1045)",
    file: RUN_USAGE,
    edits: one("        incomplet(compteur) &&", "        false &&"),
    suite: TOOLKIT,
    where: ".",
  },
  // --- L'enregistrement de l'usage.
  {
    name: "enregistrement : l'usage de l'événement de fin n'est pas lu",
    file: ENREGISTREMENT,
    edits: one(
      "            const porte = usageDe(event);",
      "            const porte: TokenUsage[] = [];",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : une fin vue ici et l'erreur qui suit comptent deux fois le même usage",
    file: ENREGISTREMENT,
    edits: one("          if (finMesuree) return;\n", ""),
    suite: UNIT,
  },
  {
    name: "enregistrement : une exécution qui a consommé mais perdu son RUN_STARTED n'est pas enregistrée",
    file: ENREGISTREMENT,
    edits: one(
      "          demarree = true;\n          usage.push(...porte);",
      "          usage.push(...porte);",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : l'usage confié à l'erreur d'une exécution en échec n'est pas lu",
    file: ENREGISTREMENT,
    edits: one(
      "          const porte = usageDeLErreur(error);",
      "          const porte = usageDeLErreur(undefined);",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : rien n'est écrit",
    file: ENREGISTREMENT,
    edits: one(
      "void enregistrer(lignes).catch(",
      "void Promise.resolve(lignes).catch(",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : rien n'est écrit en base, de bout en bout",
    file: ENREGISTREMENT,
    edits: one(
      "void enregistrer(lignes).catch(",
      "void Promise.resolve(lignes).catch(",
    ),
    suite: INTEGRATION,
  },
  {
    name: "enregistrement : l'usage relayé d'un sous-agent est compté deux fois",
    file: ENREGISTREMENT,
    edits: one(
      "        if (relaye(event)) return;",
      "        if (false) return;",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : une exécution jamais démarrée est enregistrée",
    file: ENREGISTREMENT,
    edits: one("        if (!demarree) return;", "        if (false) return;"),
    suite: UNIT,
  },
  {
    name: "enregistrement : le résolveur ne pose plus le compteur",
    file: RESOLVER,
    edits: one(
      "          agent.use(deps.consommation(actor.id, agentId));",
      "          void agent;",
    ),
    suite: RESOLVER_TEST,
  },
  {
    name: "enregistrement : le serveur ne pose plus l'écriture en base",
    file: INDEX,
    edits: one(
      "      (lignes) => enregistrerExecution(database, lignes),",
      "      async () => undefined,",
    ),
    suite: UNIT,
  },
  {
    name: "enregistrement : le serveur n'installe plus le budget",
    file: INDEX,
    edits: one(
      "installerConsommation({ database, regles: config.consommation });",
      "void installerConsommation;",
    ),
    suite: UNIT,
  },
  {
    name: "toolkit : l'événement de fin n'est plus complété",
    file: RUN_USAGE,
    edits: one(
      "      return usage ? ({ ...event, usage } as BaseEvent) : event;",
      "      return event;",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "toolkit : l'usage du runtime est écrasé par le compteur",
    file: RUN_USAGE,
    edits: one(
      "      if (Array.isArray(porte) && porte.length > 0) return event;\n",
      "",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "toolkit : une exécution reprend le compte de la précédente",
    file: AGENTS,
    edits: one("    remettreAZero(this.jetons);\n", ""),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "une coupure avant le début du flux efface la tentative (#1045)",
    file: ENREGISTREMENT,
    edits: one("if (tentativeSansMesure(error)) demarree = true;", ""),
    suite: UNIT,
  },
  {
    name: "OpenAI Chat : le zéro de remplacement passe pour une mesure (#1045)",
    file: RUN_USAGE,
    edits: one(
      "const entree = brut.prompt_tokens != null;",
      "if (brut) return usage;\n  const entree = brut.prompt_tokens != null;",
    ),
    suite: FOURNISSEUR,
  },
  {
    name: "toolkit : le compteur ne voit plus les fins de pas",
    file: RUN_USAGE,
    edits: one(
      "            ajouter(compteur, usage);",
      "            void ajouter;",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "toolkit : une exécution en erreur perd les jetons de ses premiers pas",
    file: RUN_USAGE,
    edits: one(
      "        usageDesErreurs.set(error, usage ?? null);",
      "        usageDesErreurs.set(error, null);",
    ),
    suite: UNIT,
  },
  {
    name: "toolkit : une erreur réutilisée garde l'usage d'une exécution précédente",
    file: RUN_USAGE,
    edits: one(
      "        usageDesErreurs.set(error, usage ?? null);",
      "        if (usage) usageDesErreurs.set(error, usage);",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  {
    name: "toolkit : la fin relayée d'un sous-agent passe pour la fin de l'exécution",
    file: RUN_USAGE,
    edits: one(
      "      event.type === EventType.RUN_ERROR) &&\n    !relaye(event)",
      "      event.type === EventType.RUN_ERROR)",
    ),
    suite: TOOLKIT,
    where: ".",
  },
  // --- Les relais, les messageries, les comptes énormes (revue d'agent de la PR #120).
  {
    name: "relais : la réponse qui revient vers la personne est coupée par le budget",
    file: HANDOFF,
    edits: one("        ...(work.answerIn ? { continuing: true } : {}),\n", ""),
    suite: UNIT,
  },
  {
    name: "messagerie : la personne au plafond lit un échec anonyme",
    file: ROUTER,
    edits: one(
      "        error instanceof DeliveryRefusedError ||\n        // Escouade (#69) : la phrase du budget de jetons, qui nomme le plafond.\n        error instanceof TourRefuseParLeBudget",
      "        error instanceof DeliveryRefusedError",
    ),
    suite: ROUTER_TEST,
  },
  {
    name: "comptes énormes : la somme déborde et la base devient illisible",
    file: STORE,
    // Le texte du gabarit SQL tel qu'il est écrit dans le fichier, `${` compris.
    edits: one(
      `0)::bigint + coalesce(${"$"}{consommationJetons.jetonsSortie}, 0)::bigint), 0)`,
      `0) + coalesce(${"$"}{consommationJetons.jetonsSortie}, 0)), 0)`,
    ),
    suite: INTEGRATION,
  },
  {
    name: "comptes énormes : un compte trop grand fait échouer l'écriture",
    file: ENREGISTREMENT,
    edits: one(
      "    ? Math.min(Math.round(valeur), ENTIER_MAX)",
      "    ? Math.round(valeur)",
    ),
    suite: UNIT,
  },
  // --- Ce que lisent la personne refusée et l'administrateur.
  {
    name: "navigateur : la personne lit le JSON brut au lieu de la phrase",
    file: STOPPED,
    edits: one(
      "  const refused = serverRefusal(reported, said);\n  if (refused) return refused;\n",
      "",
    ),
    suite: APP,
    where: "app",
  },
  {
    name: "écran : la consommation s'ouvre à une personne qui n'est pas administrateur",
    file: ROUTES,
    edits: one("    if (denied) return denied;\n", ""),
    suite: INTEGRATION,
  },
  // --- Escouade (#562, spec 16) : le tour de groupe adressé par un collègue IA passe le budget.
  {
    name: "groupe : le tour de B lancé par @B passe sans budget, lu comme la suite d'un tour (coureur)",
    file: RUN_TURN,
    edits: one(
      "continuation !== undefined || hostTurn.continuing === true;",
      'continuation !== undefined || hostTurn.continuing === true || hostTurn.telemetry?.trigger === "subagent";',
    ),
    suite: INTEGRATION,
  },
  {
    name: "groupe : le tour adressé par un collègue IA se dit la suite d'un tour admis",
    file: GROUP,
    edits: one(
      '        telemetry: {\n          trigger: turn.fromAgentId ? "subagent" : "human",',
      '        ...(turn.fromAgentId ? { continuing: true as const } : {}),\n        telemetry: {\n          trigger: turn.fromAgentId ? "subagent" : "human",',
    ),
    suite: GROUP_TEST,
  },
  {
    name: "consultation : un sous-agent ou une consultation est coupé par le budget",
    file: SUBAGENT,
    edits: one("              continuing: true,\n", ""),
    suite: CONSULTATION_TEST,
  },
];

/**
 * Escouade (#354) : par le lanceur commun, avec sa borne ; un délai dépassé ne passe pas. Escouade
 * (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus rend le
 * mutant INVALIDE, ni tué ni survivant.
 */
async function runSuite(suite: string, where: Where): Promise<Jugement> {
  const run = await lancerSuite(["test", suite], { cwd: join(ROOT, where) });
  return jugerLeLancement(run);
}

// Escouade (#354) : chaque texte de chaque mutant, mesuré ou non, avant la première suite.
verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: join(ROOT, mutant.file),
    edits: mutant.edits,
  })),
);

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

const database = Boolean(process.env.TEST_DATABASE_URL?.trim());
const measured = CHOISIS.filter(
  (mutant) => database || !INTEGRATION_SUITES.has(mutant.suite),
);
const runs = new Map<string, Mutant>();
for (const mutant of measured)
  runs.set(`${mutant.where ?? "server"} ${mutant.suite}`, mutant);
for (const [run, { suite, where }] of runs) {
  if (!sansEchec(await runSuite(suite, where ?? "server"))) {
    console.error(`${run} échoue sans mutant : rien à mesurer.`);
    process.exit(1);
  }
}

const results: { name: string; jugement: Jugement }[] = [];
for (const mutant of measured) {
  const path = join(ROOT, mutant.file);
  const original = readFileSync(path, "utf8");
  let mutated = original;
  for (const [from, to] of mutant.edits) {
    const count = mutated.split(from).length - 1;
    if (count !== 1) {
      console.error(
        `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
      );
      process.exit(1);
    }
    mutated = mutated.replace(from, () => to);
  }
  const jugement = await avecLeFichierMute(path, original, mutated, () =>
    runSuite(mutant.suite, mutant.where ?? "server"),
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
