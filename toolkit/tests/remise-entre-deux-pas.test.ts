// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { Message, MiddlewareFunction } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { QUEUED_MESSAGE_NOTICE } from "@openbot/shared/run-notices";
import { tap } from "rxjs";
import { currentApprovalContext } from "../src/continuation";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import type {
  MessageARemettre,
  RemiseEntreDeuxPas,
} from "../src/copilotkit/remise";
import { parametersFor } from "../src/granted-tool";
import { HeadlessToolSuspension } from "../src/headless-tools";
import { executeNativeApprovalTool } from "../src/native-approval";
import { turnMessages } from "../src/run-turn";

/**
 * Escouade (#428, spec 14 §2 et §3) : le message qu'une personne écrit pendant que son collègue IA
 * travaille lui est remis entre deux pas, avec un modèle simulé. La file est une file en mémoire qui
 * tient le contrat du serveur (`server/src/channels/file-d-attente.ts`, tenu par ses propres tests).
 */

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Part = Record<string, unknown>;
type PromptMessage = { role: string; content: unknown };
type Appel = { prompt: PromptMessage[]; toolChoice?: { type: string } };

const chercher = (n: number): Part[] => [
  { type: "stream-start", warnings: [] },
  {
    type: "tool-call",
    toolCallId: `appel-${n}`,
    toolName: "search",
    input: "{}",
  },
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage,
  },
];

const envoyer = (n: number): Part[] => [
  { type: "stream-start", warnings: [] },
  {
    type: "tool-call",
    toolCallId: `envoi-${n}`,
    toolName: "send",
    input: "{}",
  },
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage,
  },
];

const repondre = (texte = "Voici."): Part[] => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "texte" },
  { type: "text-delta", id: "texte", delta: texte },
  { type: "text-end", id: "texte" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
];

/**
 * Un pas qui appelle l'outil de la marque par son nom, comme un document lu pourrait l'y pousser :
 * l'appel seul, ou en flux (`tool-input-start`, `tool-input-delta`, `tool-input-end`, puis l'appel).
 */
const appelerLaMarque = (enFlux: boolean): Part[] => [
  { type: "stream-start", warnings: [] },
  ...(enFlux
    ? [
        {
          type: "tool-input-start",
          id: "call_x",
          toolName: "escouade_message_remis",
        },
        { type: "tool-input-delta", id: "call_x", delta: "{}" },
        { type: "tool-input-end", id: "call_x" },
      ]
    : []),
  {
    type: "tool-call",
    toolCallId: "call_x",
    toolName: "escouade_message_remis",
    input: "{}",
  },
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage,
  },
];

type Pas = Part[] | { refuse: Error } | { casse: Error } | { attend: true };

/**
 * Un modèle qui joue ses pas dans l'ordre, un par appel, et garde chaque prompt reçu. `refuse` : le
 * fournisseur refuse l'appel. `casse` : il l'accepte, puis le flux échoue. `attend` : il l'accepte et
 * ne finit qu'avec l'arrêt de l'exécution.
 */
function modele(pas: Pas[], appels: Appel[], frise: string[] = []) {
  return {
    specificationVersion: "v3" as const,
    provider: "simule",
    modelId: "modele-simule",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Seulement en flux ici.");
    },
    doStream: async (options: {
      prompt: PromptMessage[];
      toolChoice?: { type: string };
      abortSignal?: AbortSignal;
    }) => {
      const joue = pas[appels.length] ?? repondre();
      appels.push({
        prompt: options.prompt,
        ...(options.toolChoice ? { toolChoice: options.toolChoice } : {}),
      });
      frise.push(`appel ${appels.length}`);
      if ("refuse" in joue) throw joue.refuse;
      if ("casse" in joue)
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              controller.enqueue({ type: "error", error: joue.casse });
              controller.close();
            },
          }),
        };
      if ("attend" in joue)
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({ type: "stream-start", warnings: [] });
              options.abortSignal?.addEventListener("abort", () =>
                controller.error(options.abortSignal?.reason),
              );
            },
          }),
        };
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of joue) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

/**
 * Une file en mémoire, au contrat du serveur : `arrivent` dit, pour chaque lecture (la première
 * étant celle du pas 1), les messages arrivés depuis ; `prendre` est conditionnel.
 */
function file(
  arrivent: Record<number, MessageARemettre[]>,
  frise: string[] = [],
  fil = "conversation",
) {
  const etat = new Map<string, "pending" | "read">();
  const ordre: MessageARemettre[] = [];
  let lectures = 0;
  const journal = {
    lectures: () => lectures,
    pris: [] as string[][],
    rendus: [] as string[][],
    remis: 0,
    etat,
  };
  const source: RemiseEntreDeuxPas = {
    aRemettre: async (threadId) => {
      lectures += 1;
      for (const message of arrivent[lectures] ?? []) {
        ordre.push(message);
        etat.set(message.id, "pending");
      }
      frise.push(`lecture ${lectures}`);
      if (threadId !== fil) return [];
      return ordre.filter((message) => etat.get(message.id) === "pending");
    },
    prendre: async (threadId, ids) => {
      frise.push(`pris ${ids.join(",")}`);
      if (threadId !== fil) return [];
      const pris = ids.filter((id) => etat.get(id) === "pending");
      for (const id of pris) etat.set(id, "read");
      journal.pris.push(pris);
      return pris;
    },
    remis: async () => {
      frise.push("remis");
      journal.remis += 1;
    },
    // Lent, comme une écriture en base : la fin d'une exécution interrompue doit l'attendre.
    rendre: async (_threadId, ids) => {
      frise.push(`rendus ${ids.join(",")}`);
      journal.rendus.push([...ids]);
      await new Promise((resolve) => setTimeout(resolve, 40));
      for (const id of ids)
        if (etat.get(id) === "read") etat.set(id, "pending");
    },
  };
  return { source, journal };
}

const outils = (envoi?: () => Promise<string>) => [
  {
    name: "search",
    description: "Chercher.",
    parameters: parametersFor({ type: "object", properties: {} } as never),
    execute: async () => "Un résultat.",
  },
  {
    name: "send",
    description: "Envoyer.",
    parameters: parametersFor({ type: "object", properties: {} } as never),
    execute: async (args: unknown, options: { toolCallId?: string }) =>
      executeNativeApprovalTool(
        "send",
        args,
        options?.toolCallId,
        undefined,
        envoi ?? (async () => "Envoyé."),
      ),
  },
];

function configuration(
  pas: Pas[],
  appels: Appel[],
  maxSteps: number,
  frise?: string[],
  envoi?: () => Promise<string>,
): BuiltInAgentConfiguration {
  return {
    model: modele(pas, appels, frise) as never,
    prompt: "Travaille.",
    maxSteps,
    tools: outils(envoi),
  } as unknown as BuiltInAgentConfiguration;
}

type Issue = {
  messages: Message[];
  fin?: string;
  erreur?: unknown;
};

async function lancer(
  agent: BuiltInAgentWithSaneHistory,
  options: {
    fil?: string;
    pendant?: (agent: BuiltInAgentWithSaneHistory) => void;
    /** Les messages déjà dans la conversation, après la question. */
    historique?: Message[];
  } = {},
): Promise<Issue> {
  agent.threadId = options.fil ?? "conversation";
  agent.setMessages([
    { id: "q", role: "user", content: "Lis le fichier." },
    ...(options.historique ?? []),
  ]);
  const vu: Issue = { messages: [] };
  const releve: MiddlewareFunction = (input, next) =>
    next.run(input).pipe(
      tap({
        next: (event) => {
          if (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR")
            vu.fin = event.type;
        },
        error: (error: unknown) => {
          vu.erreur = error;
        },
      }),
    );
  agent.use(releve);
  const run = agent.runAgent({}).catch((error: unknown) => {
    vu.erreur ??= error;
  });
  options.pendant?.(agent);
  await run;
  vu.messages = agent.messages;
  return vu;
}

/** Les messages de la personne d'un prompt, tels qu'ils y sont écrits. */
function motsDeLaPersonne(prompt: PromptMessage[]): string[] {
  return prompt
    .filter((message) => message.role === "user")
    .map((message) =>
      Array.isArray(message.content)
        ? message.content
            .map((part: { text?: string }) => part.text ?? "")
            .join("")
        : String(message.content),
    );
}

const MARS: MessageARemettre = {
  id: "m-mars",
  text: "Non, le fichier de mars.",
};

describe("le prompt", () => {
  test("un message envoyé pendant le pas 1 est dans le prompt du pas 2 et des suivants, après les résultats d'outils, précédé de la ligne de contexte", async () => {
    const appels: Appel[] = [];
    const { source } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    const { fin } = await lancer(agent);
    expect(fin).toBe("RUN_FINISHED");
    expect(appels).toHaveLength(3);

    // Pas 1 : rien à remettre.
    expect(motsDeLaPersonne(appels[0]?.prompt ?? [])).toEqual([
      "Lis le fichier.",
    ]);
    // Pas 2 : à la fin, juste après le résultat de l'appel du pas 1.
    const deux = appels[1]?.prompt ?? [];
    expect(deux.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
    expect(motsDeLaPersonne(deux).at(-1)).toBe(
      `${QUEUED_MESSAGE_NOTICE}\n\n${MARS.text}`,
    );
    // Pas 3 : à la même place, et pas une seconde fois.
    const trois = appels[2]?.prompt ?? [];
    expect(trois.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
      "assistant",
      "tool",
    ]);
    expect(motsDeLaPersonne(trois)).toEqual([
      "Lis le fichier.",
      `${QUEUED_MESSAGE_NOTICE}\n\n${MARS.text}`,
    ]);
  });

  test("plusieurs messages arrivés ensemble forment un seul message de la personne, dans l'ordre", async () => {
    const appels: Appel[] = [];
    const avril = { id: "m-avril", text: "Et celui d'avril." };
    const { source, journal } = file({ 2: [MARS, avril] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent);
    expect(motsDeLaPersonne(appels[1]?.prompt ?? []).at(-1)).toBe(
      `${QUEUED_MESSAGE_NOTICE}\n\n${MARS.text}\n\n${avril.text}`,
    );
    expect(journal.pris).toEqual([["m-mars", "m-avril"]]);
  });

  test("sans file, le prompt ne change pas", async () => {
    const appels: Appel[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run },
    );
    await lancer(agent);
    expect(motsDeLaPersonne(appels[1]?.prompt ?? [])).toEqual([
      "Lis le fichier.",
    ]);
  });
});

describe("l'historique", () => {
  test("le message entre dans la conversation à sa place, sous l'identifiant de la file : après le résultat d'outil, avant ce que dit le pas qui le lit", async () => {
    const appels: Appel[] = [];
    const { source } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [chercher(1), chercher(2), repondre("Mars, donc.")],
        appels,
        8,
      ),
      { observe: (run) => run, remise: source },
    );
    const { messages } = await lancer(agent);
    const resultat = messages.findIndex(
      (message) => message.role === "tool" && message.toolCallId === "appel-1",
    );
    const remis = messages.findIndex((message) => message.id === MARS.id);
    const suivant = messages.findIndex(
      (message) =>
        message.role === "assistant" &&
        message.toolCalls?.some((call) => call.id === "appel-2"),
    );
    expect(resultat).toBeGreaterThan(0);
    expect(remis).toBe(resultat + 1);
    expect(suivant).toBeGreaterThan(remis);
    expect(messages[remis]).toEqual({
      id: MARS.id,
      role: "user",
      content: MARS.text,
    });
    // Le message est une fois dans la conversation, sans la ligne de contexte, et aucun faux appel
    // d'outil n'y entre.
    expect(messages.filter((message) => message.id === MARS.id)).toHaveLength(
      1,
    );
    expect(JSON.stringify(messages)).not.toContain(QUEUED_MESSAGE_NOTICE);
    expect(JSON.stringify(messages)).not.toContain("escouade_message_remis");
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Mars, donc.",
    });
  });
});

describe("un appel du modèle à l'outil de la marque", () => {
  for (const enFlux of [false, true])
    test(`appelé par son nom pendant une remise${enFlux ? ", en flux" : ""}, il est traité comme tout outil inconnu : l'exécution finit, et le message remis reste à sa place`, async () => {
      const appels: Appel[] = [];
      const { source, journal } = file({ 2: [MARS] });
      const agent = new BuiltInAgentWithSaneHistory(
        configuration(
          // Le pas 2 porte la marque et appelle l'outil de la marque.
          [chercher(1), appelerLaMarque(enFlux), repondre("Mars, donc.")],
          appels,
          8,
        ),
        { observe: (run) => run, remise: source },
      );
      const { messages, fin, erreur } = await lancer(agent);
      expect(erreur).toBeUndefined();
      expect(fin).toBe("RUN_FINISHED");
      expect(appels).toHaveLength(3);
      expect(journal.pris).toEqual([["m-mars"]]);

      // Le message remis, une fois, à sa place : après le résultat du pas 1, avant l'appel du pas 2.
      const resultat = messages.findIndex(
        (message) =>
          message.role === "tool" && message.toolCallId === "appel-1",
      );
      const remis = messages.findIndex((message) => message.id === MARS.id);
      expect(remis).toBe(resultat + 1);
      expect(messages.filter((message) => message.id === MARS.id)).toHaveLength(
        1,
      );

      // L'appel du modèle reste un appel, avec son résultat : une erreur d'outil ordinaire.
      const appel = messages.findIndex(
        (message) =>
          message.role === "assistant" &&
          message.toolCalls?.some(
            (call) =>
              call.id === "call_x" &&
              call.function.name === "escouade_message_remis",
          ),
      );
      expect(appel).toBeGreaterThan(remis);
      const reponse = messages.find(
        (message) => message.role === "tool" && message.toolCallId === "call_x",
      );
      expect(reponse).toBeDefined();
      expect(messages.at(-1)).toMatchObject({
        role: "assistant",
        content: "Mars, donc.",
      });
    });

  test("appelé par son nom sans rien à remettre, il est traité comme tout outil inconnu", async () => {
    const appels: Appel[] = [];
    const { source } = file({});
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([appelerLaMarque(true), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    const { fin, erreur } = await lancer(agent);
    expect(erreur).toBeUndefined();
    expect(fin).toBe("RUN_FINISHED");
    expect(appels).toHaveLength(2);
  });
});

describe("les bornes", () => {
  test("il ne compte pas comme un pas : le dernier pas reste le même, sans outils, et aucun pas n'est ajouté", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), chercher(3)], appels, 4),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent);
    expect(journal.pris).toEqual([["m-mars"]]);
    // Quatre appels, comme sans le message ; le quatrième est le dernier pas, sans outils.
    expect(appels).toHaveLength(4);
    expect(appels.map((appel) => appel.toolChoice?.type)).toEqual([
      "auto",
      "auto",
      "auto",
      "none",
    ]);
  });

  test("rien n'est remis dans les deux derniers pas : le message attend, en file", async () => {
    const appels: Appel[] = [];
    // Arrivé pendant le pas 2, lu au plus tôt avant le pas 3 : l'un des deux derniers sur quatre.
    const { source, journal } = file({ 3: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), chercher(3)], appels, 4),
      { observe: (run) => run, remise: source },
    );
    const { messages } = await lancer(agent);
    // Lu avant les pas 1 et 2 seulement.
    expect(journal.lectures()).toBe(2);
    expect(journal.pris).toEqual([]);
    for (const appel of appels)
      expect(JSON.stringify(appel.prompt)).not.toContain(QUEUED_MESSAGE_NOTICE);
    expect(messages.some((message) => message.id === MARS.id)).toBe(false);
    expect(appels).toHaveLength(4);
  });

  test("le message présent dès le départ est remis au premier pas, jamais deux fois", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 1: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    const { messages } = await lancer(agent);
    expect(journal.pris).toEqual([["m-mars"]]);
    expect(motsDeLaPersonne(appels[0]?.prompt ?? [])).toEqual([
      "Lis le fichier.",
      `${QUEUED_MESSAGE_NOTICE}\n\n${MARS.text}`,
    ]);
    expect(motsDeLaPersonne(appels[1]?.prompt ?? [])).toHaveLength(2);
    expect(messages.map((message) => message.id).slice(0, 2)).toEqual([
      "q",
      MARS.id,
    ]);
  });
});

describe("« lu »", () => {
  test("il passe à « lu » avant l'appel et la personne le voit quand le fournisseur l'a accepté", async () => {
    const appels: Appel[] = [];
    const frise: string[] = [];
    const { source, journal } = file({ 2: [MARS] }, frise);
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8, frise),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent);
    expect(frise).toEqual([
      "lecture 1",
      "appel 1",
      "lecture 2",
      "pris m-mars",
      "appel 2",
      "remis",
    ]);
    expect(journal.etat.get(MARS.id)).toBe("read");
    expect(journal.rendus).toEqual([]);
  });

  test("un appel que le fournisseur refuse ne le lit pas : il revient en file, le même pas est refait sans lui, et le tour continue sans rien remettre", async () => {
    const appels: Appel[] = [];
    const frise: string[] = [];
    const { source, journal } = file({ 2: [MARS] }, frise);
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [
          chercher(1),
          { refuse: new Error("Le fournisseur refuse.") },
          chercher(2),
          repondre(),
        ],
        appels,
        8,
        frise,
      ),
      { observe: (run) => run, remise: source },
    );
    const { messages, fin, erreur } = await lancer(agent);
    expect(erreur).toBeUndefined();
    expect(fin).toBe("RUN_FINISHED");
    // Le pas 2, refusé avec le message, refait aussitôt sans lui ; le pas 3 ne relit plus la file.
    expect(frise).toEqual([
      "lecture 1",
      "appel 1",
      "lecture 2",
      "pris m-mars",
      "appel 2",
      "rendus m-mars",
      "appel 3",
      "appel 4",
    ]);
    expect(appels[2]?.prompt).toEqual(
      appels[1]?.prompt.slice(0, -1) as PromptMessage[],
    );
    for (const appel of appels.slice(2))
      expect(JSON.stringify(appel.prompt)).not.toContain(QUEUED_MESSAGE_NOTICE);
    // En file, pour la fin du tour ; pas annoncé ; pas dans la conversation.
    expect(journal.rendus).toEqual([["m-mars"]]);
    expect(journal.etat.get(MARS.id)).toBe("pending");
    expect(messages.some((message) => message.id === MARS.id)).toBe(false);
  });

  test("si le fournisseur refuse aussi le pas sans le message, l'exécution échoue, et le message reste en file", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [
          chercher(1),
          { refuse: new Error("Le fournisseur refuse.") },
          { refuse: new Error("Le fournisseur refuse encore.") },
        ],
        appels,
        8,
      ),
      { observe: (run) => run, remise: source },
    );
    const { fin } = await lancer(agent);
    expect(fin).toBe("RUN_ERROR");
    expect(appels).toHaveLength(3);
    expect(journal.rendus).toEqual([["m-mars"]]);
    expect(journal.etat.get(MARS.id)).toBe("pending");
  });
});

describe("déjà dans la conversation", () => {
  test("un message rendu à la file mais déjà dans la conversation n'est pas remis une seconde fois, ni ceux qui le suivent : ils attendent la fin du tour", async () => {
    const appels: Appel[] = [];
    const avril = { id: "m-avril", text: "Et celui d'avril." };
    // Rendu par une exécution arrêtée : en file, et déjà dans l'historique sous son identifiant.
    const { source, journal } = file({ 1: [MARS], 2: [avril] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    const { messages, fin } = await lancer(agent, {
      historique: [{ id: MARS.id, role: "user", content: MARS.text }],
    });
    expect(fin).toBe("RUN_FINISHED");
    expect(journal.pris).toEqual([]);
    for (const appel of appels)
      expect(JSON.stringify(appel.prompt)).not.toContain(QUEUED_MESSAGE_NOTICE);
    expect(messages.filter((message) => message.id === MARS.id)).toEqual([
      { id: MARS.id, role: "user", content: MARS.text },
    ]);
    expect(messages.some((message) => message.id === avril.id)).toBe(false);
    expect(journal.etat.get(MARS.id)).toBe("pending");
    expect(journal.etat.get(avril.id)).toBe("pending");
  });

  test("un message en file qui n'est pas dans la conversation est remis, même quand d'autres y sont déjà", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent, {
      historique: [{ id: "m-fevrier", role: "user", content: "Février." }],
    });
    expect(journal.pris).toEqual([["m-mars"]]);
  });
});

describe("rien de perdu", () => {
  test("lu dans une exécution en erreur, il revient en file avant la fin de l'exécution", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [chercher(1), chercher(2), { casse: new Error("Coupé.") }],
        appels,
        8,
      ),
      { observe: (run) => run, remise: source },
    );
    const { fin } = await lancer(agent);
    expect(fin).toBe("RUN_ERROR");
    // Rendu une fois, et en file quand l'exécution rend la main.
    expect(journal.rendus).toEqual([["m-mars"]]);
    expect(journal.etat.get(MARS.id)).toBe("pending");
  });

  test("lu dans une exécution arrêtée (Stop, échéance), il revient en file", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), { attend: true }], appels, 8),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent, {
      pendant: (lance) => {
        const arreter = setInterval(() => {
          if (appels.length < 3) return;
          clearInterval(arreter);
          lance.abortRun();
        }, 5);
      },
    });
    expect(journal.rendus.flat()).toEqual(["m-mars"]);
    expect(journal.etat.get(MARS.id)).toBe("pending");
  });

  test("une exécution qui finit garde le message lu : il est dans la conversation", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    await lancer(agent);
    expect(journal.rendus).toEqual([]);
    expect(journal.etat.get(MARS.id)).toBe("read");
  });
});

describe("les validations", () => {
  test("la validation garde la référence de la pièce et le modèle la relit à la reprise (#1280)", async () => {
    const consigne = { type: "text", text: "Relis le compte rendu." } as const;
    const demande: Message = {
      id: "q",
      role: "user",
      content: [
        consigne,
        {
          type: "document",
          source: { type: "url", value: "/api/attachments/seance" },
          metadata: { attachmentId: "seance", filename: "seance.vtt" },
        },
      ],
    };
    const appels: Appel[] = [];
    let snapshot: ReturnType<typeof currentApprovalContext>;
    const config = configuration(
      [envoyer(1), repondre()],
      appels,
      8,
      undefined,
      async () => {
        snapshot = currentApprovalContext();
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
        });
      },
    );
    let lectures = 0;
    const agent = () =>
      new BuiltInAgentWithSaneHistory(config, {
        observe: (run) => run,
        inline: async (messages) => ({
          messages: messages.map((message): Message => {
            if (message.id !== demande.id || message.role !== "user")
              return message;
            expect(message).toEqual(demande);
            lectures += 1;
            return {
              ...message,
              content: [
                consigne,
                { type: "text", text: `WEBVTT lecture ${lectures}` },
              ],
            };
          }),
        }),
      });
    const debut = agent();
    debut.threadId = "conversation";
    debut.setMessages([demande]);
    await debut.runAgent({});
    expect(motsDeLaPersonne(appels[0]?.prompt ?? [])).toEqual([
      "Relis le compte rendu.WEBVTT lecture 1",
    ]);
    if (!snapshot) throw new Error("Validation absente");
    expect(snapshot.messages.filter((m) => m.role === "user")).toEqual([
      demande,
    ]);

    const { messages, persistedInputMessages } = turnMessages({
      seeded: debut.messages,
      historicIds: new Set(debut.messages.map((m) => m.id)),
      turn: demande,
      continuation: {
        snapshot,
        messageId: "recu",
        result: { content: "Envoyé." },
      },
    });
    expect(persistedInputMessages.map((m) => m.id)).toEqual(["recu"]);
    const suite = agent();
    suite.threadId = debut.threadId;
    suite.setMessages(messages);
    await suite.runAgent({});
    expect(motsDeLaPersonne(appels[1]?.prompt ?? [])).toEqual([
      "Relis le compte rendu.WEBVTT lecture 2",
    ]);
    expect(suite.messages.filter((m) => m.role === "user")).toEqual([demande]);
  });

  test("après un « j'accepte », une carte reste non décidée : l'action redemandée repasse par la porte, et l'exécution s'arrête sur la carte", async () => {
    const appels: Appel[] = [];
    const accepte = { id: "m-accepte", text: "j'accepte" };
    const { source, journal } = file({ 2: [accepte] });
    let porte = 0;
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [chercher(1), envoyer(2), repondre("Envoyé.")],
        appels,
        8,
        undefined,
        async () => {
          porte += 1;
          throw new HeadlessToolSuspension("En attente de la personne.", {
            kind: "approval",
            requestId: "carte",
          } as never);
        },
      ),
      { observe: (run) => run, remise: source },
    );
    const { messages, fin } = await lancer(agent);
    // Le message a bien été lu, avant le pas qui demande l'envoi.
    expect(motsDeLaPersonne(appels[1]?.prompt ?? []).at(-1)).toContain(
      "j'accepte",
    );
    // L'envoi est passé par la porte, qui a ouvert la carte au lieu d'envoyer : rien ne l'a décidée.
    expect(porte).toBe(1);
    expect(fin).toBe("RUN_FINISHED");
    expect(appels).toHaveLength(2);
    expect(
      messages.some(
        (message) =>
          message.role === "tool" && message.toolCallId === "envoi-2",
      ),
    ).toBe(false);
    // Une exécution suspendue sur une carte a eu lieu : le message reste lu, à sa place.
    expect(journal.rendus).toEqual([]);
    expect(messages.some((message) => message.id === accepte.id)).toBe(true);
  });
});

describe("le fil", () => {
  test("une exécution dans un autre fil (un sous-agent) ne reçoit rien : le message attend le collègue IA de la conversation", async () => {
    const appels: Appel[] = [];
    const { source, journal } = file({ 2: [MARS] });
    const sousAgent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], appels, 8),
      { observe: (run) => run, remise: source },
    );
    const { messages } = await lancer(sousAgent, { fil: "sous-agent:appel-1" });
    expect(journal.pris).toEqual([]);
    expect(messages.some((message) => message.id === MARS.id)).toBe(false);
    expect(journal.etat.get(MARS.id)).toBe("pending");

    // Le collègue IA de la conversation, à son pas suivant, le reçoit.
    const conversation = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), repondre()], [], 8),
      { observe: (run) => run, remise: source },
    );
    const suite = await lancer(conversation);
    expect(suite.messages.some((message) => message.id === MARS.id)).toBe(true);
  });
});
