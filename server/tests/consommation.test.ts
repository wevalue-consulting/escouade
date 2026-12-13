// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { type BaseEvent, EventType } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import {
  BuiltInAgentWithSaneHistory,
  RunBuiltAgent,
} from "@openbot/toolkit/copilotkit/agents";
import {
  completerUsage,
  nouveauCompteur,
} from "@openbot/toolkit/copilotkit/run-usage";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import type { TurnAdmission } from "@openbot/toolkit/ports";
import { concat, Observable, of, throwError } from "rxjs";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import type { HandoffWork } from "../src/agents/handoff-runner";
import { loadConfig } from "../src/config";
import {
  decision,
  desinstallerConsommation,
  installerConsommation,
  poursuitUnTour,
  REFUS_ILLISIBLE,
  REFUS_NON_MESURE,
  refusDeConsommation,
  refusPlafond,
} from "../src/consommation/budget";
import {
  lignesDeLExecution,
  middlewareConsommation,
} from "../src/consommation/enregistrement";
import {
  type ReglesConsommation,
  reglesConsommation,
  SANS_REGLE,
} from "../src/consommation/regles";
import type { LigneConsommation } from "../src/consommation/store";
import type { Database } from "../src/db/client";
import { testEnvironment } from "./support/environment";

/**
 * Le compteur de jetons et le budget par personne (#69), sans base de données. Les deux portes et
 * l'écriture en base sont tenues par `consommation.integration.test.ts`.
 */

const repositoryRoot = resolve(import.meta.dir, "..", "..");
const nombre = (n: number) => new Intl.NumberFormat("fr-FR").format(n);

afterEach(() => desinstallerConsommation());

describe("les règles se lisent dans l'environnement", () => {
  test("sans variable, aucun plafond et l'usage inconnu admis : rien ne change", () => {
    expect(reglesConsommation({})).toEqual(SANS_REGLE);
    expect(loadConfig(testEnvironment()).consommation).toEqual(SANS_REGLE);
  });

  test("un plafond s'écrit en jetons, et zéro veut dire aucun", () => {
    expect(
      reglesConsommation({ BOT_DAILY_TOKEN_BUDGET: "200000" })
        .plafondJournalier,
    ).toBe(200000);
    expect(
      reglesConsommation({ BOT_DAILY_TOKEN_BUDGET: "0" }).plafondJournalier,
    ).toBeNull();
  });

  test("une valeur mal écrite empêche le démarrage au lieu de retomber sur un défaut", () => {
    for (const valeur of ["deux cents", "-1", "1.5", "1e400"])
      expect(() =>
        reglesConsommation({ BOT_DAILY_TOKEN_BUDGET: valeur }),
      ).toThrow(/BOT_DAILY_TOKEN_BUDGET/);
    expect(() => reglesConsommation({ BOT_UNMETERED_TURNS: "non" })).toThrow(
      /BOT_UNMETERED_TURNS/,
    );
  });

  test("refuse active le refus de l'usage inconnu, et rien d'autre ne l'active", () => {
    expect(
      reglesConsommation({ BOT_UNMETERED_TURNS: "refuse" }).usageInconnu,
    ).toBe("refuser");
    expect(
      reglesConsommation({ BOT_UNMETERED_TURNS: "allow" }).usageInconnu,
    ).toBe("autoriser");
  });

  test("la configuration et le guide disent les mêmes défauts que le code", async () => {
    const docs = await Bun.file(
      resolve(repositoryRoot, "docs/configuration.md"),
    ).text();
    const ligne = (nom: string) =>
      docs.split("\n").find((l) => l.startsWith(`| \`${nom}\``)) ?? "";
    expect(ligne("BOT_DAILY_TOKEN_BUDGET")).toContain(
      "Valeur par défaut : aucune",
    );
    expect(ligne("BOT_UNMETERED_TURNS")).toContain(
      "Valeur par défaut : `allow`",
    );
    const guide = await Bun.file(
      resolve(repositoryRoot, "docs/guide/administrateurs.md"),
    ).text();
    expect(guide).toContain("BOT_DAILY_TOKEN_BUDGET=");
    expect(guide).toContain("BOT_UNMETERED_TURNS=refuse");
    expect(guide).toContain("Administration, Fournisseurs");
  });
});

const plafond = (
  n: number | null,
  inconnu: "autoriser" | "refuser" = "autoriser",
): ReglesConsommation => ({
  plafondJournalier: n,
  usageInconnu: inconnu,
});

describe("le serveur branche le compteur et le budget au démarrage", () => {
  /*
   * `index.ts` ne se lance pas dans un test : il démarre tout le serveur. Ce qu'il doit faire pour
   * #69 est donc lu dans sa source : installer les règles lues dans l'environnement, et donner au
   * résolveur des collègues IA le middleware qui écrit chaque exécution en base.
   */
  test("index.ts installe les règles de la configuration et pose l'écriture en base", async () => {
    const source = await Bun.file(
      resolve(repositoryRoot, "server/src/index.ts"),
    ).text();
    expect(source).toContain(
      "installerConsommation({ database, regles: config.consommation });",
    );
    const resolveur = source.slice(
      source.indexOf("createActorAgentResolver({"),
    );
    expect(resolveur).toMatch(
      /^createActorAgentResolver\(\{[\s\S]*?consommation: \(personneId, agentId\) =>\s*middlewareConsommation\(\s*\(lignes\) => enregistrerExecution\(database, lignes\),\s*personneId,\s*agentId,/,
    );
  });
});

describe("la décision", () => {
  test("sous le plafond, le tour passe", () => {
    expect(
      decision({ regles: plafond(1000), consommes: 999, mesure: true }),
    ).toBeNull();
  });

  test("le plafond atteint refuse le tour suivant, par une phrase qui nomme le plafond", () => {
    const refus = decision({
      regles: plafond(200000),
      consommes: 200000,
      mesure: true,
    });
    expect(refus).toBe(refusPlafond(200000, 200000));
    expect(refus).toContain(
      `${nombre(200000)} jetons sur 24 heures glissantes`,
    );
    expect(refus).toContain("ce tour n'a pas été lancé");
  });

  test("sans plafond, aucune consommation ne refuse", () => {
    expect(
      decision({ regles: plafond(null), consommes: 10 ** 12, mesure: true }),
    ).toBeNull();
  });

  test("un collègue IA non mesuré passe par défaut, et compte zéro", () => {
    expect(
      decision({ regles: plafond(1000), consommes: 0, mesure: false }),
    ).toBeNull();
  });

  test("le réglage refuser arrête d'avance un collègue IA non mesuré", () => {
    expect(
      decision({
        regles: plafond(null, "refuser"),
        consommes: 0,
        mesure: false,
      }),
    ).toBe(REFUS_NON_MESURE);
    expect(
      decision({
        regles: plafond(null, "refuser"),
        consommes: 0,
        mesure: true,
      }),
    ).toBeNull();
  });
});

describe("ce qui poursuit un tour déjà admis", () => {
  test("une reprise d'interruption ou le résultat d'un outil poursuit le tour", () => {
    expect(poursuitUnTour({ resume: [{ interruptId: "i" }] })).toBe(true);
    expect(
      poursuitUnTour({
        messages: [
          { id: "1", role: "user", content: "Cherche." },
          { id: "2", role: "tool", toolCallId: "c", content: "ok" },
        ],
      }),
    ).toBe(true);
  });

  test("un message de la personne commence un tour", () => {
    expect(
      poursuitUnTour({
        messages: [
          { id: "2", role: "tool", toolCallId: "c", content: "ok" },
          { id: "3", role: "user", content: "Et ensuite ?" },
        ],
      }),
    ).toBe(false);
    expect(poursuitUnTour({ resume: [] })).toBe(false);
    expect(poursuitUnTour({})).toBe(false);
  });
});

/** Une base qui échoue dès qu'on la touche : prouve qu'une requête a été faite, ou non. */
function baseQuiCasse(touchee: { fois: number }): Database {
  return new Proxy(
    {},
    {
      get() {
        touchee.fois += 1;
        throw new Error("postgres://secret@base indisponible");
      },
    },
  ) as Database;
}

describe("la fonction commune aux deux portes", () => {
  test("sans installation, tout tour passe", async () => {
    expect(
      await refusDeConsommation({ personneId: "p", agentId: "b" }),
    ).toBeNull();
  });

  test("sans plafond ni refus de l'inconnu, aucune requête n'est faite", async () => {
    const touchee = { fois: 0 };
    installerConsommation({
      database: baseQuiCasse(touchee),
      regles: SANS_REGLE,
    });
    expect(
      await refusDeConsommation({ personneId: "p", agentId: "b" }),
    ).toBeNull();
    expect(touchee.fois).toBe(0);
  });

  test("un budget qu'on ne peut pas lire refuse le tour, sans dire pourquoi la base a échoué", async () => {
    const touchee = { fois: 0 };
    installerConsommation({
      database: baseQuiCasse(touchee),
      regles: plafond(1000),
    });
    const erreurs: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      erreurs.push(args.map(String).join(" "));
    };
    try {
      expect(await refusDeConsommation({ personneId: "p", agentId: "b" })).toBe(
        REFUS_ILLISIBLE,
      );
    } finally {
      console.error = original;
    }
    expect(touchee.fois).toBeGreaterThan(0);
    expect(erreurs.join("\n")).not.toContain("secret");
  });

  test("un tour qui en poursuit un autre n'est pas contrôlé", async () => {
    const touchee = { fois: 0 };
    installerConsommation({
      database: baseQuiCasse(touchee),
      regles: plafond(1, "refuser"),
    });
    expect(
      await refusDeConsommation({
        personneId: "p",
        agentId: "b",
        enCours: true,
      }),
    ).toBeNull();
    expect(touchee.fois).toBe(0);
  });
});

describe("les lignes d'une exécution", () => {
  const base = {
    userId: "p",
    agentId: "b",
    threadId: "t",
    runId: "r",
  };

  test("une ligne par modèle mesuré", () => {
    expect(
      lignesDeLExecution(base, [
        { provider: "albert", model: "m", inputTokens: 10, outputTokens: 2 },
      ]),
    ).toEqual([
      {
        ...base,
        mesure: "mesure",
        fournisseur: "albert",
        modele: "m",
        mesurePartielle: false,
        jetonsEntree: 10,
        jetonsSortie: 2,
      },
    ]);
  });

  test("sans usage, une seule ligne inconnue, sans jetons plutôt qu'à zéro", () => {
    for (const usage of [[], [{ provider: "albert", model: "m" }]])
      expect(lignesDeLExecution(base, usage)).toEqual([
        {
          ...base,
          mesure: "inconnu",
          fournisseur: null,
          modele: null,
          jetonsEntree: null,
          jetonsSortie: null,
        },
      ]);
  });

  test("un compte plus grand qu'une colonne integer est ramené au maximum plutôt que de faire échouer l'écriture", () => {
    expect(
      lignesDeLExecution(base, [
        { inputTokens: 5_000_000_000, outputTokens: 3 },
      ]).map((ligne) => [ligne.jetonsEntree, ligne.jetonsSortie]),
    ).toEqual([[2_147_483_647, 3]]);
  });
});

/** Un modèle simulé qui répond en un pas et rend son usage. */
function modeleQuiCompte() {
  return {
    specificationVersion: "v3" as const,
    provider: "simule",
    modelId: "modele-simule",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Seulement en flux ici.");
    },
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "text" },
            { type: "text-delta", id: "text", delta: "Fait." },
            { type: "text-end", id: "text" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: {
                  total: 1200,
                  noCache: 1200,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: { total: 80, text: 80, reasoning: undefined },
              },
            },
          ])
            controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  };
}

describe("chaque exécution enregistre ses jetons", () => {
  test("un collègue IA intégré sur un modèle simulé qui rend un usage", async () => {
    const ecrites: LigneConsommation[][] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      {
        model: modeleQuiCompte() as never,
        prompt: "Réponds.",
      } as BuiltInAgentConfiguration,
      { observe: (run) => run },
    );
    agent.use(
      middlewareConsommation(
        async (lignes) => {
          ecrites.push(lignes);
        },
        "personne-1",
        "collegue-1",
      ),
    );
    agent.threadId = "conversation-1";
    agent.setMessages([{ id: "q", role: "user", content: "Fais-le." }]);
    await agent.runAgent({ runId: "execution-1" });
    expect(ecrites).toEqual([
      [
        {
          userId: "personne-1",
          agentId: "collegue-1",
          threadId: "conversation-1",
          runId: "execution-1",
          mesure: "mesure",
          fournisseur: "simule",
          modele: "modele-simule",
          mesurePartielle: false,
          jetonsEntree: 1200,
          jetonsSortie: 80,
        },
      ],
    ]);
  });

  test("une exécution qui échoue enregistre les jetons des pas déjà faits", async () => {
    // Un premier pas qui appelle un outil et rend son usage, puis un fournisseur qui coupe le flux.
    let appel = 0;
    const modele = {
      specificationVersion: "v3" as const,
      provider: "simule",
      modelId: "modele-simule",
      supportedUrls: {},
      doGenerate: async () => {
        throw new Error("Seulement en flux ici.");
      },
      doStream: async () => {
        appel += 1;
        const parts =
          appel === 1
            ? [
                { type: "stream-start", warnings: [] },
                {
                  type: "tool-call",
                  toolCallId: "appel-1",
                  toolName: "chercher",
                  input: "{}",
                },
                {
                  type: "finish",
                  finishReason: { unified: "tool-calls", raw: "tool_calls" },
                  usage: {
                    inputTokens: {
                      total: 300,
                      noCache: 300,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 30, text: 30, reasoning: undefined },
                  },
                },
              ]
            : [
                { type: "stream-start", warnings: [] },
                { type: "error", error: new Error("Le fournisseur a coupé.") },
              ];
        return {
          stream: new ReadableStream({
            start(controller) {
              for (const part of parts) controller.enqueue(part);
              controller.close();
            },
          }),
        };
      },
    };
    const ecrites: LigneConsommation[][] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      {
        model: modele as never,
        prompt: "Cherche.",
        maxSteps: 4,
        tools: [
          {
            name: "chercher",
            description: "Chercher.",
            parameters: parametersFor({
              type: "object",
              properties: {},
            } as never),
            execute: async () => "Un résultat.",
          },
        ],
      } as BuiltInAgentConfiguration,
      { observe: (run) => run },
    );
    agent.use(
      middlewareConsommation(
        async (lignes) => {
          ecrites.push(lignes);
        },
        "personne-1",
        "collegue-1",
      ),
    );
    agent.threadId = "conversation-1";
    agent.setMessages([{ id: "q", role: "user", content: "Cherche." }]);
    const original = console.error;
    console.error = () => undefined;
    try {
      await agent.runAgent({ runId: "execution-1" }).catch(() => undefined);
    } finally {
      console.error = original;
    }
    expect(appel).toBe(2);
    expect(ecrites.flat()).toEqual([
      {
        userId: "personne-1",
        agentId: "collegue-1",
        threadId: "conversation-1",
        runId: "execution-1",
        mesure: "mesure",
        fournisseur: "simule",
        modele: "modele-simule",
        mesurePartielle: true,
        jetonsEntree: 300,
        jetonsSortie: 30,
      },
    ]);
  });

  // #1186 : le modèle termine son pas, puis l'outil attend le spécialiste.
  // Stop coupe le flux dans RunBuiltAgent. Un détachement coupe en aval.
  test.each(["arrêt", "détachement"])(
    "%s pendant la consultation, sans fin ni erreur transmise",
    async (mode) => {
      const outil = Promise.withResolvers<void>();
      const finLue = Promise.withResolvers<void>();
      const relacher = Promise.withResolvers<void>();
      let appels = 0;
      const modele = {
        ...modeleQuiCompte(),
        doStream: async () => {
          appels++;
          const parts = [
            { type: "stream-start", warnings: [] },
            {
              type: "tool-call",
              toolCallId: "appel",
              toolName: "consulter",
              input: "{}",
            },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: "tool_calls" },
              usage: {
                inputTokens: {
                  total: 100,
                  noCache: 77,
                  cacheRead: 20,
                  cacheWrite: 3,
                },
                outputTokens: { total: 10, text: 6, reasoning: 4 },
              },
            },
          ];
          return {
            stream: new ReadableStream(
              {
                pull(controller) {
                  const part = parts.shift();
                  if (part) controller.enqueue(part);
                  else {
                    controller.close();
                    finLue.resolve();
                  }
                },
              },
              { highWaterMark: 0 },
            ),
          };
        },
      };
      const agent = new BuiltInAgentWithSaneHistory(
        {
          model: modele as never,
          prompt: "Consulte.",
          maxSteps: 4,
          tools: [
            {
              name: "consulter",
              description: "Consulter.",
              parameters: parametersFor({
                type: "object",
                properties: {},
              } as never),
              execute: async () => {
                outil.resolve();
                await relacher.promise;
                return "Trop tard.";
              },
            },
          ],
        } as BuiltInAgentConfiguration,
        { observe: (run) => run },
      );
      const ecrites: LigneConsommation[][] = [];
      const demandeur = new RunBuiltAgent(
        { agentId: "chef", description: "Chef" },
        agent,
        async () => agent.clone(),
      );
      demandeur.use(
        middlewareConsommation(
          async (lignes) => {
            ecrites.push(lignes);
          },
          "p",
          "chef",
        ),
      );
      const clone = demandeur.clone();
      clone.setMessages([{ id: "q", role: "user", content: "Texte privé." }]);
      clone.threadId = "fil";
      const debut = Promise.withResolvers<void>();
      const tour = clone.runAgent(
        { runId: "tour" },
        {
          onRunStartedEvent: () => debut.resolve(),
        },
      );
      try {
        await Promise.all([outil.promise, finLue.promise]);
        if (mode === "arrêt") {
          await debut.promise;
          clone.abortRun();
        } else await clone.detachActiveRun();
        await tour;
      } finally {
        relacher.resolve();
      }
      expect(appels).toBe(1);
      expect(ecrites).toEqual([
        [
          {
            userId: "p",
            agentId: "chef",
            threadId: "fil",
            runId: "tour",
            mesure: "mesure",
            fournisseur: "simule",
            modele: "modele-simule",
            jetonsEntree: 100,
            jetonsSortie: 10,
            jetonsCacheLu: 20,
            jetonsCacheEcrit: 3,
            jetonsRaisonnement: 4,
            mesurePartielle: true,
          },
        ],
      ]);
    },
  );

  test("l'usage confié à l'erreur est lu si la fin s'est perdue, et jamais compté deux fois", async () => {
    /** Une exécution du toolkit qui a compté 70/7 et échoue, sa fin vue ici ou perdue en chemin. */
    async function echec(
      finVueIci: boolean,
      sansSortie = false,
      debutPerdu = false,
      sansMesure = false,
    ) {
      const compteur = nouveauCompteur();
      compteur.actif = true;
      compteur.appels = 1;
      compteur.mesures = sansMesure ? 0 : 1;
      compteur.entree = sansMesure ? 0 : 70;
      compteur.sortie = sansMesure || sansSortie ? 0 : 7;
      compteur.sansSortie = sansSortie ? 1 : 0;
      const evenements = [
        ...(debutPerdu ? [] : [{ type: EventType.RUN_STARTED } as BaseEvent]),
        ...(finVueIci
          ? [{ type: EventType.RUN_ERROR, message: "coupé" } as BaseEvent]
          : []),
      ];
      const ecrites: LigneConsommation[][] = [];
      const middleware = middlewareConsommation(
        async (lignes) => {
          ecrites.push(lignes);
        },
        "p",
        "b",
      );
      await new Promise<void>((done) =>
        middleware(
          {
            threadId: "t",
            runId: "r",
            messages: [],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
          {
            run: () =>
              completerUsage(
                concat(
                  of(...evenements),
                  throwError(() => new Error("coupé")),
                ),
                compteur,
              ),
          } as never,
        ).subscribe({ complete: done, error: () => done() }),
      );
      return ecrites
        .flat()
        .map((l) => [l.mesure, l.jetonsEntree, l.jetonsSortie]);
    }
    expect(await echec(false)).toEqual([["mesure", 70, 7]]);
    expect(await echec(true)).toEqual([["mesure", 70, 7]]);
    // #1045 : la part inconnue reste NULL, la part connue compte une seule fois.
    expect(await echec(false, true)).toEqual([["mesure", 70, null]]);
    expect(await echec(true, true)).toEqual([["mesure", 70, null]]);
    // L'erreur peut devancer tous les événements, y compris le début.
    expect(await echec(false, true, true)).toEqual([["mesure", 70, null]]);
    // #1045 : la requête est partie, mais aucun compteur n'est revenu.
    expect(await echec(false, false, true, true)).toEqual([
      ["inconnu", null, null],
    ]);
  });

  /** Passe ces événements par le middleware, comme le ferait un agent. */
  async function parLeMiddleware(evenements: BaseEvent[]) {
    const ecrites: LigneConsommation[][] = [];
    const middleware = middlewareConsommation(
      async (lignes) => {
        ecrites.push(lignes);
      },
      "p",
      "b",
    );
    await new Promise<void>((done) =>
      middleware(
        {
          threadId: "t",
          runId: "r",
          messages: [],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        },
        { run: () => of(...evenements) } as never,
      ).subscribe({ complete: done, error: () => done() }),
    );
    return ecrites;
  }

  test("deux notifications de fin ne doublent aucune ligne du relevé", async () => {
    const fin = {
      type: EventType.RUN_FINISHED,
      usage: [
        { inputTokens: 10, outputTokens: 1 },
        { inputTokens: 20, outputTokens: 2 },
      ],
    } as BaseEvent;
    const lignes = await parLeMiddleware([
      { type: EventType.RUN_STARTED } as BaseEvent,
      fin,
      { ...fin },
    ]);
    expect(lignes.flat().map((l) => l.jetonsEntree)).toEqual([10, 20]);
  });

  test("l'usage relayé d'un sous-agent n'est pas compté deux fois", async () => {
    const ecrites = await parLeMiddleware([
      { type: EventType.RUN_STARTED } as BaseEvent,
      {
        type: EventType.RUN_FINISHED,
        subagentRunId: "sous-agent",
        usage: [{ inputTokens: 500, outputTokens: 50 }],
      } as BaseEvent,
      {
        type: EventType.RUN_FINISHED,
        usage: [{ inputTokens: 10, outputTokens: 1 }],
      } as BaseEvent,
    ]);
    expect(ecrites.flat().map((l) => [l.jetonsEntree, l.jetonsSortie])).toEqual(
      [[10, 1]],
    );
  });

  test("une exécution sans usage est enregistrée inconnue ; une exécution jamais démarrée, pas du tout", async () => {
    expect(
      (
        await parLeMiddleware([
          { type: EventType.RUN_STARTED } as BaseEvent,
          { type: EventType.RUN_FINISHED } as BaseEvent,
        ])
      )
        .flat()
        .map((l) => l.mesure),
    ).toEqual(["inconnu"]);
    expect(await parLeMiddleware([])).toEqual([]);
  });

  test("une écriture qui échoue ne fait pas échouer le tour", async () => {
    const middleware = middlewareConsommation(
      async () => {
        throw new Error("base indisponible");
      },
      "p",
      "b",
    );
    const original = console.error;
    console.error = () => undefined;
    try {
      const vus: BaseEvent[] = [];
      await new Promise<void>((done, echec) =>
        middleware(
          {
            threadId: "t",
            runId: "r",
            messages: [],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
          {
            run: () =>
              of(
                { type: EventType.RUN_STARTED } as BaseEvent,
                { type: EventType.RUN_FINISHED } as BaseEvent,
              ),
          } as never,
        ).subscribe({
          next: (event) => vus.push(event),
          complete: done,
          error: echec,
        }),
      );
      expect(vus).toHaveLength(2);
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      console.error = original;
    }
  });
});

describe("un relais qui revient vers la personne", () => {
  test("la réponse et l'avis d'échec achèvent un tour admis, le budget ne les coupe pas ; un pas vers l'avant est contrôlé", async () => {
    const admissions: Parameters<TurnAdmission>[0][] = [];
    const livraison = createHandoffDelivery({
      ecart: async () => null,
      admission: async (entree) => {
        admissions.push(entree);
        return new AbortController().signal;
      },
      agentFor: async () => {
        const agent = {
          threadId: "",
          messages: [] as unknown[],
          setMessages(messages: unknown[]) {
            agent.messages = messages;
          },
        };
        return agent as never;
      },
      history: async () => [],
      newRunId: () => "execution-2",
      mintThreadId: () => "brouillon",
      lock: {
        acquire: async () => ({ runId: "execution-plateforme" }),
        renew: async () => {},
        release: async () => {},
      },
      runner: {
        run: () =>
          new Observable<BaseEvent>((abonne) => {
            abonne.next({ type: EventType.RUN_FINISHED } as BaseEvent);
            abonne.complete();
          }),
      },
    });
    const pas: HandoffWork = {
      fromBotId: "assistant",
      toBotId: "chercheur",
      actorId: "personne-1",
      threadId: "conversation-1",
      runId: "execution-1",
      depth: 1,
      task: "trouver la fenêtre de la panne",
    };
    // Vers l'avant : le tour d'un autre collègue IA commence, le budget le contrôle.
    await livraison.deliver({
      work: pas,
      message: "m",
      shown: "s",
      assertion: "s",
    });
    // Retour : la réponse déjà payée, dite sans modèle.
    await livraison.deliver({
      work: {
        ...pas,
        fromBotId: "chercheur",
        toBotId: "assistant",
        answerIn: "conversation-1",
        answer: "Entre 2 h et 3 h.",
      },
      message: "m",
      assertion: "s",
    });
    // Retour : l'avis que le collègue IA interrogé n'a pas répondu.
    await livraison.deliver({
      work: {
        ...pas,
        fromBotId: "chercheur",
        toBotId: "assistant",
        answerIn: "conversation-1",
      },
      message: "m",
      assertion: "s",
    });
    expect(admissions.map((entree) => entree.continuing === true)).toEqual([
      false,
      true,
      true,
    ]);
  });
});
