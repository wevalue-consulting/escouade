// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  type BaseEvent,
  EventType,
  type MiddlewareFunction,
} from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { concat, of, tap, throwError } from "rxjs";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import {
  completerUsage,
  nouveauCompteur,
  usageDeLErreur,
  usageDuCompteur,
} from "../src/copilotkit/run-usage";
import { parametersFor } from "../src/granted-tool";

/**
 * Les jetons d'une exécution sont sur son événement de fin, même quand le runtime ne les y met pas
 * (#69) : une exécution en erreur, suspendue pour une validation ou arrêtée garde les jetons de ses
 * premiers pas. Le serveur les lit là (`server/src/consommation/enregistrement.ts`).
 */

const usage = (
  entree: number | undefined,
  sortie: number | undefined,
  cacheRead?: number,
) => ({
  inputTokens: {
    total: entree,
    noCache: entree,
    cacheRead,
    cacheWrite: undefined,
  },
  outputTokens: { total: sortie, text: sortie, reasoning: undefined },
});

type Pas = unknown[];

const chercher = (u: ReturnType<typeof usage>): Pas => [
  { type: "stream-start", warnings: [] },
  { type: "tool-call", toolCallId: "call-1", toolName: "search", input: "{}" },
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage: u,
  },
];

const repondre = (
  u: ReturnType<typeof usage> & { raw?: Record<string, number> },
  texte = "Voici.",
): Pas => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "text" },
  { type: "text-delta", id: "text", delta: texte },
  { type: "text-end", id: "text" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: u },
];

/** Une erreur neuve à chaque fois, comme un fournisseur en rend une par échec. */
const casser = (): Pas => [
  { type: "stream-start", warnings: [] },
  { type: "error", error: new Error("Le fournisseur a coupé le flux.") },
];

/** Un modèle qui joue ses pas dans l'ordre, un par appel. */
function scripte(pas: (Pas | Error)[], provider: string) {
  let appel = 0;
  return {
    specificationVersion: "v3" as const,
    provider,
    modelId: "modele-simule",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Seulement en flux ici.");
    },
    doStream: async () => {
      const parts = pas[appel] ?? repondre(usage(0, 0));
      appel += 1;
      if (parts instanceof Error) throw parts;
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
}

function configuration(
  pas: (Pas | Error)[],
  provider = "simule",
): BuiltInAgentConfiguration {
  return {
    model: scripte(pas, provider) as never,
    prompt: "Cherche.",
    maxSteps: 4,
    tools: [
      {
        name: "search",
        description: "Chercher.",
        parameters: parametersFor({ type: "object", properties: {} } as never),
        execute: async () => "Un résultat.",
      },
    ],
  } as BuiltInAgentConfiguration;
}

type Issue = {
  /** L'événement de fin vu au-dehors, s'il y en a un. */
  fin?: BaseEvent & { usage?: unknown };
  /** L'erreur qui a terminé le flux, s'il a échoué. */
  erreur?: unknown;
  /** L'usage que le serveur enregistrera : celui de la fin, ou celui confié à l'erreur. */
  usage?: unknown;
};

/**
 * Ce qu'une exécution laisse au-dehors, relevé par un middleware, là où le serveur le lit
 * (`server/src/consommation/enregistrement.ts`). Une exécution en erreur y a son RUN_ERROR depuis
 * #322, que la validation native ne perd plus ; son usage est aussi sur l'erreur (voir `run-usage.ts`).
 */
async function issue(agent: BuiltInAgentWithSaneHistory): Promise<Issue> {
  agent.threadId = "conversation";
  agent.setMessages([{ id: "q", role: "user", content: "Cherche." }]);
  const vu: Issue = {};
  const releve: MiddlewareFunction = (input, next) =>
    next.run(input).pipe(
      tap({
        next: (event) => {
          if (
            event.type === EventType.RUN_FINISHED ||
            event.type === EventType.RUN_ERROR
          )
            vu.fin = event;
        },
        error: (error: unknown) => {
          vu.erreur = error;
        },
      }),
    );
  agent.use(releve);
  await agent.runAgent({}).catch(() => undefined);
  return { ...vu, usage: vu.fin?.usage ?? usageDeLErreur(vu.erreur) };
}

describe("les jetons d'une exécution", () => {
  test("#1303. Un appel refusé pendant une rédaction garde sa consommation", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(17, 4))]),
      { observe: (run) => run, answerOnly: true, silence: { ms: 5000 } },
    );
    const { fin, usage: compte } = await issue(agent);
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(compte).toEqual([
      expect.objectContaining({ inputTokens: 17, outputTokens: 4 }),
    ]);
  });
  test("une exécution qui finit porte la somme de ses pas", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), repondre(usage(150, 30))]),
      { observe: (run) => run },
    );
    const { fin, usage: compte } = await issue(agent);
    expect(fin?.type).toBe(EventType.RUN_FINISHED);
    expect(compte).toEqual([
      expect.objectContaining({ inputTokens: 250, outputTokens: 50 }),
    ]);
  });

  test("une exécution en erreur garde les jetons des pas déjà faits", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), casser()]),
      { observe: (run) => run },
    );
    const { fin, erreur, usage: compte } = await issue(agent);
    expect(erreur).toBeInstanceOf(Error);
    // #322 : le RUN_ERROR du runtime arrive au-dehors, avec l'usage, avant l'erreur.
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(fin?.usage).toEqual(usageDeLErreur(erreur));
    expect(compte).toEqual([
      expect.objectContaining({
        provider: "simule",
        model: "modele-simule",
        inputTokens: 100,
        outputTokens: 20,
      }),
    ]);
  });

  test("un tour refusé avant tout appel au modèle n'a rien consommé, et le dit", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([repondre(usage(100, 20))]),
      { observe: (run) => run, admitTools: () => "Trop d'outils." },
    );
    const { fin, usage: compte } = await issue(agent);
    expect(fin?.type).toBe(EventType.RUN_ERROR);
    expect(compte).toEqual([
      expect.objectContaining({ inputTokens: 0, outputTokens: 0 }),
    ]);
  });

  test("un modèle qui ne rend aucun usage laisse l'usage inconnu, jamais zéro", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(undefined, undefined)), casser()]),
      { observe: (run) => run },
    );
    const { erreur, usage: compte } = await issue(agent);
    expect(erreur).toBeInstanceOf(Error);
    expect(compte).toBeUndefined();
  });

  test("une coupure avant ouverture du flux ne prouve pas une consommation nulle (#1045)", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([
        new Error("Connexion interrompue avant le premier octet."),
      ]),
      { observe: (run) => run },
    );
    const { erreur, usage: compte } = await issue(agent);
    expect(erreur).toBeInstanceOf(Error);
    expect(compte).toBeUndefined();
    expect(usageDeLErreur(erreur)).toBeUndefined();
  });

  test("un côté absent reste inconnu même après une erreur (#1045)", async () => {
    for (const [entree, sortie] of [
      [15, undefined],
      [undefined, 7],
      [0, undefined],
      [undefined, 0],
    ] as const) {
      const agent = new BuiltInAgentWithSaneHistory(
        configuration([chercher(usage(entree, sortie)), casser()]),
        { observe: (run) => run },
      );
      const { usage: compte, erreur } = await issue(agent);
      expect(erreur).toBeInstanceOf(Error);
      expect(compte).toEqual(usageDeLErreur(erreur));
      expect(compte).toEqual([
        {
          provider: "simule",
          model: "modele-simule",
          ...(entree !== undefined ? { inputTokens: entree } : {}),
          ...(sortie !== undefined ? { outputTokens: sortie } : {}),
        },
      ]);
    }
  });

  test("un usage partiel sur une réponse normale n'invente pas les jetons manquants (#1045)", async () => {
    for (const [entree, sortie] of [
      [15, undefined],
      [undefined, 7],
    ] as const) {
      const agent = new BuiltInAgentWithSaneHistory(
        configuration([repondre(usage(entree, sortie))]),
        { observe: (run) => run },
      );
      const { usage: compte, fin } = await issue(agent);
      expect(fin?.type).toBe(EventType.RUN_FINISHED);
      const ligne = (compte as Record<string, unknown>[])[0]!;
      expect(ligne.inputTokens).toBe(entree);
      expect(ligne.outputTokens).toBe(sortie);
      expect(ligne.totalTokens).toBeUndefined();
    }
  });

  test("deux requêtes dans un pas gardent le cumul sans faux total si la première omet la sortie (#1045)", async () => {
    // L'adaptateur a mis zéro à la place de la sortie absente. La promesse
    // déclenche une seconde requête dans le même pas, cette fois complète.
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [
          repondre(
            { ...usage(40, 0), raw: { prompt_tokens: 40 } },
            "I'll fetch the rest now.",
          ),
          repondre({
            ...usage(60, 5),
            raw: { prompt_tokens: 60, completion_tokens: 5 },
          }),
        ],
        "openai.chat",
      ),
      { observe: (run) => run },
    );
    const { fin } = await issue(agent);
    expect(fin?.type).toBe(EventType.RUN_FINISHED);
    const compte = fin?.usage as Record<string, unknown>[];
    expect(compte).toEqual([
      expect.objectContaining({ inputTokens: 100, outputTokens: 5 }),
    ]);
    expect(compte[0]?.totalTokens).toBeUndefined();
  });

  test("les pas incomplets ne donnent qu'un minimum, le tour suivant repart de zéro (#1045)", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([
        chercher(usage(10, undefined)),
        repondre(usage(20, 2)),
        repondre(usage(0, 3)),
      ]),
      { observe: (run) => run },
    );
    const premiere = (await issue(agent)).usage as Record<string, unknown>[];
    expect(premiere).toEqual([
      expect.objectContaining({ inputTokens: 30, outputTokens: 2 }),
    ]);
    expect(premiere[0]?.totalTokens).toBeUndefined();
    expect((await issue(agent)).usage).toEqual([
      expect.objectContaining({
        inputTokens: 0,
        outputTokens: 3,
        totalTokens: 3,
      }),
    ]);
  });

  test("un total distinct livré par le runtime n'est pas le sous-total calculé (#1045)", () => {
    const compteur = nouveauCompteur();
    Object.assign(compteur, {
      actif: true,
      appels: 1,
      mesures: 1,
      sansSortie: 1,
      entree: 5,
    });
    const evenement = {
      type: EventType.RUN_FINISHED,
      usage: [{ inputTokens: 5, totalTokens: 12 }],
    } as BaseEvent;
    const vus: BaseEvent[] = [];
    completerUsage(of(evenement), compteur).subscribe((e) => vus.push(e));
    expect(vus[0]).toBe(evenement);
  });

  test("chaque exécution compte à partir de rien", async () => {
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(usage(100, 20)), casser(), casser()]),
      { observe: (run) => run },
    );
    expect((await issue(agent)).usage).toEqual([
      expect.objectContaining({ inputTokens: 100, outputTokens: 20 }),
    ]);
    // La deuxième exécution n'a qu'un pas cassé : rien de mesuré, pas les 100 de la première.
    const { erreur, usage: compte } = await issue(agent);
    expect(erreur).toBeInstanceOf(Error);
    expect(compte).toBeUndefined();
  });

  test("l'usage que le runtime a mis sur l'événement est gardé tel quel", async () => {
    const compteur = nouveauCompteur();
    compteur.actif = true;
    compteur.appels = 1;
    compteur.mesures = 1;
    compteur.entree = 999;
    const porte = [{ inputTokens: 1, outputTokens: 2 }];
    const vus: BaseEvent[] = [];
    completerUsage(
      of({
        type: EventType.RUN_FINISHED,
        threadId: "t",
        runId: "r",
        usage: porte,
      } as BaseEvent),
      compteur,
    ).subscribe((event) => vus.push(event));
    expect((vus[0] as { usage?: unknown }).usage).toBe(porte);
  });

  test("l'erreur porte l'usage même après une fin : cette fin a pu se perdre plus loin, le lecteur choisit", () => {
    const compteur = nouveauCompteur();
    compteur.actif = true;
    compteur.appels = 1;
    compteur.mesures = 1;
    compteur.entree = 5;
    compteur.sortie = 1;
    const erreur = new Error("coupé");
    const vus: BaseEvent[] = [];
    completerUsage(
      concat(
        of({ type: EventType.RUN_ERROR, message: "coupé" } as BaseEvent),
        throwError(() => erreur),
      ),
      compteur,
    ).subscribe({ next: (event) => vus.push(event), error: () => undefined });
    expect((vus[0] as { usage?: unknown }).usage).toEqual([
      expect.objectContaining({ inputTokens: 5, outputTokens: 1 }),
    ]);
    expect(usageDeLErreur(erreur)).toEqual([
      expect.objectContaining({ inputTokens: 5, outputTokens: 1 }),
    ]);
  });

  test("la fin relayée d'un sous-agent n'est pas celle de l'exécution : ni complétée, ni comptée comme fin", () => {
    const compteur = nouveauCompteur();
    compteur.actif = true;
    compteur.appels = 1;
    compteur.mesures = 1;
    compteur.entree = 5;
    compteur.sortie = 1;
    const erreur = new Error("coupé");
    const vus: BaseEvent[] = [];
    completerUsage(
      concat(
        of({
          type: EventType.RUN_FINISHED,
          subagentRunId: "sous-agent",
        } as BaseEvent),
        throwError(() => erreur),
      ),
      compteur,
    ).subscribe({ next: (event) => vus.push(event), error: () => undefined });
    expect((vus[0] as { usage?: unknown }).usage).toBeUndefined();
    expect(usageDeLErreur(erreur)).toEqual([
      expect.objectContaining({ inputTokens: 5, outputTokens: 1 }),
    ]);
  });

  test("une erreur réutilisée ne garde pas l'usage d'une exécution précédente", () => {
    const erreur = new Error("coupé");
    const echouer = (mesures: number) => {
      const compteur = nouveauCompteur();
      compteur.actif = true;
      compteur.appels = 1;
      compteur.mesures = mesures;
      compteur.entree = 5;
      compteur.sortie = 1;
      completerUsage(
        throwError(() => erreur),
        compteur,
      ).subscribe({ error: () => undefined });
    };
    echouer(1);
    expect(usageDeLErreur(erreur)).toEqual([
      expect.objectContaining({ inputTokens: 5, outputTokens: 1 }),
    ]);
    // La même erreur, rendue par une exécution qui n'a rien mesuré : plus aucun usage.
    echouer(0);
    expect(usageDeLErreur(erreur)).toBeUndefined();
  });

  test("une erreur conserve le seul détail communiqué puis le compteur repart à vide", async () => {
    const pas = chercher(usage(undefined, undefined, 7));
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([pas, casser(), casser()]),
      { observe: (run) => run },
    );
    const { erreur } = await issue(agent);
    expect(usageDeLErreur(erreur)).toEqual([
      { provider: "simule", model: "modele-simule", cachedInputTokens: 7 },
    ]);
    expect((await issue(agent)).usage).toBeUndefined();
  });

  test("un compteur inactif, faute de modèle enveloppé, n'affirme rien", () => {
    expect(usageDuCompteur(nouveauCompteur())).toBeUndefined();
  });
});
