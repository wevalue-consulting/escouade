// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { BaseEvent, Message, MiddlewareFunction } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { REACT_TO_MESSAGE_TOOL } from "@openbot/shared/reactions";
import {
  QUEUED_MESSAGE_NOTICE,
  QUEUED_MESSAGE_NOTICE_WITH_REACTION,
} from "@openbot/shared/run-notices";
import { concat, concatMap, of, takeWhile, tap } from "rxjs";
import {
  type ApprovalContinuation,
  currentApprovalContext,
} from "../src/continuation";
import { BuiltInAgentWithSaneHistory } from "../src/copilotkit/agents";
import {
  avecLaReaction,
  nouvellesReactions,
  outilDeReaction,
  type ReactionsDuCollegue,
} from "../src/copilotkit/reactions";
import {
  type MessageARemettre,
  nouvelleRemise,
  type RemiseEntreDeuxPas,
} from "../src/copilotkit/remise";
import { parametersFor } from "../src/granted-tool";
import { HeadlessToolSuspension } from "../src/headless-tools";
import { executeNativeApprovalTool } from "../src/native-approval";
import { turnMessages } from "../src/run-turn";

/**
 * Escouade (#429, spec 14 §4) : la réaction d'un collègue IA intégré sur un message de la personne,
 * par l'outil `react_to_message`, avec un modèle simulé. Le serveur qui la garde est joué ici ; ce
 * qu'il garde (une par collègue IA et par message) est prouvé par
 * `server/tests/reactions.integration.test.ts`.
 *
 * Les critères « Issue 5 » de la spec : l'outil pose une réaction de la liste sur le dernier message
 * remis, ou sur celui qui a lancé le tour, et refuse le reste ; aucune carte ne la demande.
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
type Appel = { prompt: PromptMessage[]; outils: string[] };

const appelsOutils = (
  n: number,
  appels: { nom: string; input?: unknown }[],
): Part[] => [
  { type: "stream-start", warnings: [] },
  ...appels.map((appel, index) => ({
    type: "tool-call",
    toolCallId: `appel-${n}-${index}`,
    toolName: appel.nom,
    input: JSON.stringify(appel.input ?? {}),
  })),
  {
    type: "finish",
    finishReason: { unified: "tool-calls", raw: "tool_calls" },
    usage,
  },
];

const chercher = (n: number) => appelsOutils(n, [{ nom: "search" }]);

/** Le pas qui réagit, en même temps qu'il cherche, comme la ligne de contexte le demande. */
const reagirEtChercher = (n: number, reaction: unknown) =>
  appelsOutils(n, [
    { nom: REACT_TO_MESSAGE_TOOL, input: { reaction } },
    { nom: "search" },
  ]);

const repondre = (texte = "Voici."): Part[] => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "texte" },
  { type: "text-delta", id: "texte", delta: texte },
  { type: "text-end", id: "texte" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
];

/** Un modèle qui joue ses pas dans l'ordre, et garde chaque prompt et les outils qu'il a reçus. */
function modele(pas: Part[][], appels: Appel[]) {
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
      tools?: { name: string }[];
    }) => {
      const joue = pas[appels.length] ?? repondre();
      appels.push({
        prompt: options.prompt,
        outils: (options.tools ?? []).map((tool) => tool.name),
      });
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
 * `search` lit ; `send` passe par la porte des validations, comme tout outil qu'une validation peut
 * retenir (`executeNativeApprovalTool`) : `envoi` y joue la passerelle.
 */
function configuration(
  pas: Part[][],
  appels: Appel[],
  tools = true,
  envoi: () => Promise<string> = async () => "Envoyé.",
) {
  return {
    model: modele(pas, appels) as never,
    prompt: "Travaille.",
    maxSteps: 8,
    tools: tools
      ? [
          {
            name: "search",
            description: "Chercher.",
            parameters: parametersFor({
              type: "object",
              properties: {},
            } as never),
            execute: async () => "Un résultat.",
          },
          {
            name: "send",
            description: "Envoyer.",
            parameters: parametersFor({
              type: "object",
              properties: {},
            } as never),
            execute: async (args: unknown, options: { toolCallId?: string }) =>
              executeNativeApprovalTool(
                "send",
                args,
                options?.toolCallId,
                undefined,
                envoi,
              ),
          },
        ]
      : [],
  } as unknown as BuiltInAgentConfiguration;
}

/** Une file qui remet `arrivent[n]` à la lecture n (la première étant celle du pas 1). */
function file(
  arrivent: Record<number, MessageARemettre[]>,
): RemiseEntreDeuxPas {
  const etat = new Map<string, "pending" | "read">();
  const ordre: MessageARemettre[] = [];
  let lectures = 0;
  return {
    aRemettre: async () => {
      lectures += 1;
      for (const message of arrivent[lectures] ?? []) {
        ordre.push(message);
        etat.set(message.id, "pending");
      }
      return ordre.filter((message) => etat.get(message.id) === "pending");
    },
    prendre: async (_threadId, ids) => {
      const pris = ids.filter((id) => etat.get(id) === "pending");
      for (const id of pris) etat.set(id, "read");
      return pris;
    },
    remis: async () => {},
    rendre: async () => {},
  };
}

type Posee = { threadId: string; messageId: string; reaction: string };

/** Le serveur, joué : il garde ce qu'on lui pose, ou dit que le fil n'est pas une conversation. */
function serveur(
  options: { surLeLanceur?: boolean; horsConversation?: boolean } = {},
) {
  const posees: Posee[] = [];
  const reactions: ReactionsDuCollegue = {
    surLeLanceur: options.surLeLanceur ?? true,
    poser: async (cible) => {
      if (options.horsConversation) return "hors-conversation";
      posees.push({ ...cible });
      return "posee";
    },
  };
  return { reactions, posees };
}

type Issue = {
  messages: Message[];
  events: BaseEvent[];
  erreur?: unknown;
};

const QUESTION: Message = { id: "q", role: "user", content: "Lis le fichier." };

async function lancer(
  agent: BuiltInAgentWithSaneHistory,
  historique: Message[] = [QUESTION],
): Promise<Issue> {
  agent.threadId = "conversation";
  agent.setMessages(historique);
  const vu: Issue = { messages: [], events: [] };
  const releve: MiddlewareFunction = (input, next) =>
    next.run(input).pipe(
      tap({
        next: (event) => {
          vu.events.push(event);
        },
        error: (error: unknown) => {
          vu.erreur = error;
        },
      }),
    );
  agent.use(releve);
  await agent.runAgent({}).catch((error: unknown) => {
    vu.erreur ??= error;
  });
  vu.messages = agent.messages;
  return vu;
}

/** Le résultat d'un appel d'outil, dans la conversation : le texte que l'outil a rendu. */
function resultat(messages: Message[], toolCallId: string): string {
  const found = messages.find(
    (message) => message.role === "tool" && message.toolCallId === toolCallId,
  );
  const content = typeof found?.content === "string" ? found.content : "";
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "string" ? parsed : content;
  } catch {
    return content;
  }
}

const MARS: MessageARemettre = {
  id: "m-mars",
  text: "Non, le fichier de mars.",
};

describe("l'outil vise le bon message", () => {
  test("sur le dernier message remis entre deux pas : une réaction de la liste, dans le fil de l'exécution", async () => {
    const appels: Appel[] = [];
    const { reactions, posees } = serveur();
    const avril = { id: "m-avril", text: "Et celui d'avril." };
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [chercher(1), reagirEtChercher(2, "ok"), repondre("Mars, donc.")],
        appels,
      ),
      { observe: (run) => run, remise: file({ 2: [MARS, avril] }), reactions },
    );
    const { messages, erreur } = await lancer(agent);
    expect(erreur).toBeUndefined();
    expect(posees).toEqual([
      { threadId: "conversation", messageId: "m-avril", reaction: "ok" },
    ]);
    expect(resultat(messages, "appel-2-0")).toBe(
      "Reaction added to the person's message. Go on with your work.",
    );
    // Appelé avec l'action suivante, il ne coûte aucun pas : le pas 3 répond.
    expect(appels).toHaveLength(3);
  });

  test("à défaut de message remis, sur celui qui a lancé le tour", async () => {
    const { reactions, posees } = serveur();
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([reagirEtChercher(1, "on_it"), repondre()], []),
      { observe: (run) => run, remise: file({}), reactions },
    );
    await lancer(agent);
    expect(posees).toEqual([
      { threadId: "conversation", messageId: "q", reaction: "on_it" },
    ]);
  });

  test("dans une exécution qui suit, le message remis par la précédente, dernier de la personne dans la conversation", async () => {
    const { reactions, posees } = serveur();
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([reagirEtChercher(1, "done"), repondre()], []),
      { observe: (run) => run, remise: file({}), reactions },
    );
    await lancer(agent, [
      QUESTION,
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: { name: "search", arguments: "{}" },
          },
        ],
      },
      { id: "t1", role: "tool", toolCallId: "c1", content: "Un résultat." },
      { id: "m-mars", role: "user", content: "Non, le fichier de mars." },
      { id: "a2", role: "assistant", content: "Mars, donc." },
    ]);
    expect(posees.map((posee) => posee.messageId)).toEqual(["m-mars"]);
  });

  test("dans un tour qui n'est pas celui de la personne (tâche programmée, relais), seulement sur un message remis", async () => {
    const sansMessage = serveur({ surLeLanceur: false });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([reagirEtChercher(1, "ok"), repondre()], []),
      {
        observe: (run) => run,
        remise: file({}),
        reactions: sansMessage.reactions,
      },
    );
    const { messages } = await lancer(agent);
    expect(sansMessage.posees).toEqual([]);
    expect(resultat(messages, "appel-1-0")).toStartWith("Refused.");

    const avecMessage = serveur({ surLeLanceur: false });
    const suivant = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), reagirEtChercher(2, "ok"), repondre()], []),
      {
        observe: (run) => run,
        remise: file({ 2: [MARS] }),
        reactions: avecMessage.reactions,
      },
    );
    await lancer(suivant);
    expect(avecMessage.posees.map((posee) => posee.messageId)).toEqual([
      "m-mars",
    ]);
  });
});

describe("l'outil refuse le reste", () => {
  test.each([
    ["👀, que pose Escouade seule", "read"],
    ["l'émoji de « Lu »", "👀"],
    ["un émoji libre", "❤️"],
    ["un mot hors de la liste", "love"],
  ])(
    "%s : rien n'est posé, et le modèle lit une erreur",
    async (_nom, reaction) => {
      const { reactions, posees } = serveur();
      const agent = new BuiltInAgentWithSaneHistory(
        configuration([reagirEtChercher(1, reaction), repondre()], []),
        { observe: (run) => run, remise: file({}), reactions },
      );
      const { messages, erreur } = await lancer(agent);
      expect(erreur).toBeUndefined();
      expect(posees).toEqual([]);
      expect(resultat(messages, "appel-1-0")).not.toContain("Reaction added");
    },
  );

  test("appelé sans passer par le schéma, l'outil refuse encore ce qui n'est pas de la liste", async () => {
    const { reactions, posees } = serveur();
    const outil = outilDeReaction(
      reactions,
      { threadId: "conversation", lanceur: "q" },
      nouvelleRemise(),
    );
    for (const args of [{ reaction: "read" }, { reaction: "👀" }, {}, null])
      expect(await outil.execute(args)).toStartWith("Refused.");
    expect(posees).toEqual([]);
    expect(await outil.execute({ reaction: "thanks" })).toStartWith(
      "Reaction added",
    );
    expect(posees).toEqual([
      { threadId: "conversation", messageId: "q", reaction: "thanks" },
    ]);
  });

  test("hors d'une conversation de la personne avec ce collègue IA seul, rien n'est posé et le modèle le lit", async () => {
    const { reactions } = serveur({ horsConversation: true });
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([reagirEtChercher(1, "ok"), repondre()], []),
      { observe: (run) => run, remise: file({}), reactions },
    );
    const { messages } = await lancer(agent);
    expect(resultat(messages, "appel-1-0")).toStartWith("Refused.");
  });
});

describe("aucune carte", () => {
  test("la réaction posée, l'exécution continue et finit sans attendre de validation", async () => {
    const { reactions, posees } = serveur();
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [chercher(1), reagirEtChercher(2, "thanks"), repondre("Fini.")],
        [],
      ),
      { observe: (run) => run, remise: file({ 2: [MARS] }), reactions },
    );
    const { events, messages, erreur } = await lancer(agent);
    expect(erreur).toBeUndefined();
    expect(posees).toHaveLength(1);
    // Ni carte, ni attente, ni interruption : l'exécution finit sur sa réponse.
    expect(
      events.some(
        (event) =>
          event.type === "CUSTOM" &&
          (event as { name?: string }).name === "openbot.headless.waiting",
      ),
    ).toBe(false);
    const fin = events.at(-1) as BaseEvent & {
      outcome?: { type?: string };
    };
    expect(fin.type).toBe("RUN_FINISHED");
    expect(fin.outcome?.type).not.toBe("interrupt");
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Fini.",
    });
  });
});

describe("à côté d'une action qui demande une validation", () => {
  /**
   * Les deux appels d'un pas, la réaction et une action à valider. `attendre` : ce que
   * la porte de l'action attend avant d'ouvrir sa carte. La vraie passe par la base d'abord
   * (`server/src/approvals/service.ts`), et les appels d'un même pas partent ensemble.
   */
  async function aCoteDeLaCarte(
    ordre: "avant" | "après",
    attendre?: "début" | "arguments" | "réaction" | "entrelacés" | "annulation",
  ) {
    const appels: Appel[] = [];
    const { reactions, posees } = serveur();
    const attente = Promise.withResolvers<void>();
    const porteEntree = Promise.withResolvers<void>();
    let runId: unknown;
    const poser = reactions.poser;
    reactions.poser = async (cible) => {
      const resultat = await poser(cible);
      if (attendre === "réaction") attente.resolve();
      return resultat;
    };
    let porte = 0;
    const reaction = {
      nom: REACT_TO_MESSAGE_TOOL,
      input: { reaction: "ok" },
    };
    const envoi = { nom: "send" };
    const agent = new BuiltInAgentWithSaneHistory(
      configuration(
        [
          chercher(1),
          appelsOutils(
            2,
            ordre === "avant" ? [reaction, envoi] : [envoi, reaction],
          ),
          repondre("Envoyé."),
        ],
        appels,
        true,
        async () => {
          porte += 1;
          porteEntree.resolve();
          if (attendre) await attente.promise;
          throw new HeadlessToolSuspension("En attente de la personne.", {
            kind: "approval",
            requestId: "carte",
          } as never);
        },
      ),
      {
        // Le repère traverse la même file AG-UI que les morceaux de la réaction. À sa
        // lecture, le morceau choisi a été traité et la fin est encore dans la file.
        observe: (run) =>
          run.pipe(
            concatMap((event) => {
              if (event.type === "RUN_STARTED") runId = event.runId;
              if (event.toolCallId !== "appel-2-1") return of(event);
              if (attendre === "annulation" && event.type === "TOOL_CALL_ARGS")
                // L'action a déjà atteint la porte quand la source annonce l'arrêt.
                return concat(
                  of(event),
                  porteEntree.promise.then(
                    () =>
                      ({
                        type: "RUN_FINISHED",
                        threadId: "conversation",
                        runId,
                        outcome: { type: "cancelled" },
                      }) as BaseEvent,
                  ),
                );
              const repere = {
                type: "CUSTOM",
                name: "repère",
                value: true,
              } as BaseEvent;
              if (attendre === "début" && event.type === "TOOL_CALL_START")
                return of(event, repere);
              if (event.type !== "TOOL_CALL_ARGS") return of(event);
              if (attendre === "arguments") return of(event, repere);
              if (attendre !== "entrelacés") return of(event);
              // Deux appels partiels encadrent un appel complet du même pas.
              const debut = (toolCallId: string) =>
                ({
                  type: "TOOL_CALL_START",
                  toolCallId,
                  toolCallName: "computer_click",
                }) as BaseEvent;
              return of(
                event,
                debut("partiel"),
                { ...event, toolCallId: "partiel", delta: '{"x":' },
                debut("complet"),
                { ...event, toolCallId: "complet", delta: '{"x":1}' },
                { type: "TOOL_CALL_END", toolCallId: "complet" } as BaseEvent,
                repere,
              );
            }),
            takeWhile((event) => event.type !== "RUN_FINISHED", true),
          ),
        remise: file({ 2: [{ id: "m-ok", text: "Oui, envoie-le." }] }),
        reactions,
      },
    );
    agent.use((input, next) =>
      next.run(input).pipe(
        tap((event) => {
          if (event.type === "CUSTOM" && event.name === "repère")
            attente.resolve();
        }),
      ),
    );
    const { messages, events, erreur } = await lancer(agent);
    attente.resolve();
    const reponse = (id: string) =>
      messages.some(
        (message) => message.role === "tool" && message.toolCallId === id,
      );
    return {
      erreur,
      messages,
      porte,
      appels,
      events,
      posees,
      envoiRepondu: reponse(`appel-2-${ordre === "avant" ? 1 : 0}`),
      reactionRepondue: reponse(`appel-2-${ordre === "avant" ? 0 : 1}`),
    };
  }

  /**
   * Ce qui tient quel que soit l'ordre et le temps que met la porte : l'action est passée une fois
   * par la porte, qui a ouvert la carte au lieu d'envoyer, l'action n'a pas de résultat, aucun pas
   * de plus n'est demandé au modèle, et l'exécution s'arrête sur la carte.
   */
  function laCarteDecide(issue: Awaited<ReturnType<typeof aCoteDeLaCarte>>) {
    expect(issue.erreur).toBeUndefined();
    expect(issue.porte).toBe(1);
    expect(issue.envoiRepondu).toBe(false);
    expect(issue.appels).toHaveLength(2);
    expect(
      issue.events.filter(
        (event) =>
          String(event.type) === "CUSTOM" &&
          (event as { name?: string }).name === "openbot.headless.waiting",
      ),
    ).toHaveLength(1);
    expect(
      issue.events.filter((event) => event.type === "RUN_FINISHED"),
    ).toHaveLength(1);
    expect(issue.events.at(-1)).toMatchObject({
      type: "RUN_FINISHED",
      outcome: { type: "interrupt", interrupts: [{ id: "carte" }] },
    });
  }

  for (const ordre of ["avant", "après"] as const)
    test(`appelée ${ordre} l'action, la porte ouvrant sa carte sans attendre : la réaction ne décide pas la carte, et n'est posée que si la carte n'est pas encore ouverte`, async () => {
      const issue = await aCoteDeLaCarte(ordre);
      laCarteDecide(issue);
      // La porte de ce test ouvre sa carte sans rien attendre. Avant l'action, la réaction est posée :
      // la carte n'est pas encore ouverte. Après, elle ne l'est pas : un appel qui arrive une fois la
      // carte ouverte ne pose rien (`executeNativeApprovalTool`).
      expect(issue.posees).toEqual(
        ordre === "avant"
          ? [{ threadId: "conversation", messageId: "m-ok", reaction: "ok" }]
          : [],
      );
      expect(issue.reactionRepondue).toBe(false);
    });

  for (const ordre of ["avant", "après"] as const)
    test(`appelée ${ordre} l'action, la réaction est posée avant l'ouverture de la carte`, async () => {
      const issue = await aCoteDeLaCarte(ordre, "réaction");
      laCarteDecide(issue);
      expect(issue.posees).toHaveLength(1);
    });

  test("l’annulation pendant les arguments ne valide rien et ne crée pas de carte", async () => {
    const issue = await aCoteDeLaCarte("après", "annulation");
    expect(issue.erreur).toBeUndefined();
    expect(issue.porte).toBe(1);
    expect(issue.appels).toHaveLength(2);
    expect(issue.envoiRepondu).toBe(false);
    expect(issue.posees).toEqual([]);
    expect(
      issue.events.some(
        (event) =>
          event.name === "openbot.headless.waiting" ||
          event.toolCallId === "appel-2-1",
      ),
    ).toBe(false);
    expect(issue.events.at(-1)).toMatchObject({
      type: "RUN_FINISHED",
      outcome: { type: "cancelled" },
    });
  });

  // Escouade (#2100) : la réaction est déjà lancée quand l'action passe la porte. La carte attend la
  // fin de son annonce : l'appel reste entier dans la conversation, où la reprise lui répond
  // (`notRunBeside`), au lieu d'en disparaître. Un appel qui ne finit jamais ses arguments, lui, n'y
  // entre pas (#1128).
  for (const etape of ["début", "arguments", "entrelacés"] as const)
    test(`l'action passe la porte pendant l'annonce de la réaction (${etape}) : l'appel reste, entier`, async () => {
      const issue = await aCoteDeLaCarte("après", etape);
      laCarteDecide(issue);
      expect(issue.posees).toEqual([]);
      expect(issue.reactionRepondue).toBe(false);
      expect(
        issue.events
          .filter((event) => event.toolCallId === "appel-2-1")
          .map((event) => String(event.type)),
      ).toEqual(["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]);
      expect(issue.events.some((event) => event.toolCallId === "partiel")).toBe(
        false,
      );
      const ids = issue.messages.flatMap((message) =>
        message.role === "assistant"
          ? (message.toolCalls?.map((call) => call.id) ?? [])
          : [],
      );
      expect(ids).toEqual(
        etape === "entrelacés"
          ? ["appel-1-0", "appel-2-0", "appel-2-1", "complet"]
          : ["appel-1-0", "appel-2-0", "appel-2-1"],
      );
    });
});

describe("quand l'outil est offert", () => {
  test("avec la source des réactions, il est offert au modèle, et la ligne de contexte invite à réagir avec l'action suivante", async () => {
    const appels: Appel[] = [];
    const { reactions } = serveur();
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), repondre()], appels),
      { observe: (run) => run, remise: file({ 2: [MARS] }), reactions },
    );
    await lancer(agent);
    expect(appels[0]?.outils).toContain(REACT_TO_MESSAGE_TOOL);
    const prompt = JSON.stringify(appels[1]?.prompt);
    expect(prompt).toContain(
      JSON.stringify(QUEUED_MESSAGE_NOTICE_WITH_REACTION).slice(1, -1),
    );
  });

  test("sans elle (un sous-agent, une consultation), ni l'outil ni l'invitation", async () => {
    const appels: Appel[] = [];
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([chercher(1), chercher(2), repondre()], appels),
      { observe: (run) => run, remise: file({ 2: [MARS] }) },
    );
    await lancer(agent);
    expect(appels[0]?.outils).not.toContain(REACT_TO_MESSAGE_TOOL);
    const prompt = JSON.stringify(appels[1]?.prompt);
    expect(prompt).toContain(
      JSON.stringify(QUEUED_MESSAGE_NOTICE).slice(1, -1),
    );
    expect(prompt).not.toContain(REACT_TO_MESSAGE_TOOL);
  });

  test("ni à une exécution sans outils, ni à une configuration par fabrique, ni deux fois", () => {
    const { reactions } = serveur();
    const etat = nouvellesReactions();
    const remise = nouvelleRemise();
    const sansOutils = configuration([], [], false);
    expect(avecLaReaction(sansOutils, reactions, etat, remise)).toBe(
      sansOutils,
    );
    const fabrique = {
      type: "custom",
      factory: async function* () {},
    } as unknown as BuiltInAgentConfiguration;
    expect(avecLaReaction(fabrique, reactions, etat, remise)).toBe(fabrique);
    const avec = avecLaReaction(configuration([], []), reactions, etat, remise);
    const encore = avecLaReaction(avec, reactions, etat, remise);
    expect(
      ("tools" in encore ? (encore.tools ?? []) : []).filter(
        (tool) => tool.name === REACT_TO_MESSAGE_TOOL,
      ),
    ).toHaveLength(1);
  });

  test("un clone de l'agent l'offre encore", async () => {
    const appels: Appel[] = [];
    const { reactions, posees } = serveur();
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([reagirEtChercher(1, "ok"), repondre()], appels),
      { observe: (run) => run, reactions },
    ).clone();
    await lancer(agent);
    expect(
      appels[0]?.outils.filter((nom) => nom === REACT_TO_MESSAGE_TOOL),
    ).toHaveLength(1);
    expect(posees.map((posee) => posee.messageId)).toEqual(["q"]);
  });
});

for (const ordre of ["avant", "après"] as const)
  test(`le texte publié ${ordre} l’appel retenu reste dans le prompt de reprise (#1154)`, async () => {
    const pas = appelsOutils(1, [{ nom: "send" }]);
    pas.splice(
      ordre === "avant" ? 1 : 2,
      0,
      ...repondre("Du texte").slice(1, -1),
    );
    const visible = Promise.withResolvers<void>();
    let snapshot: ApprovalContinuation | undefined;
    let envois = 0;
    const agent = new BuiltInAgentWithSaneHistory(
      configuration([pas], [], true, async () => {
        envois++;
        await visible.promise;
        snapshot = structuredClone(currentApprovalContext());
        throw new HeadlessToolSuspension("Valider ?", {
          kind: "approval",
          requestId: "carte",
          continuation: snapshot,
        });
      }),
      { observe: (run) => run },
    );
    agent.use((input, next) =>
      next.run(input).pipe(
        tap((event) => {
          if (
            event.type === "TEXT_MESSAGE_CONTENT" &&
            event.delta === "Du texte"
          )
            visible.resolve();
        }),
      ),
    );
    const { messages, erreur } = await lancer(agent);
    expect(erreur).toBeUndefined();
    if (!snapshot) throw new Error("Validation hors contexte");
    expect(messages.filter((m) => m.content === "Du texte")).toHaveLength(1);
    expect(snapshot.messages).toEqual(messages);
    const reprise = turnMessages({
      seeded: [],
      historicIds: new Set(messages.map((m) => m.id)),
      turn: QUESTION,
      stored: messages,
      continuation: {
        snapshot,
        messageId: "resultat",
        result: { content: "Envoyé." },
      },
    });
    expect(
      reprise.messages.filter((m) => m.content === "Du texte"),
    ).toHaveLength(1);
    expect(reprise.persistedInputMessages.map((m) => m.id)).toEqual([
      "resultat",
    ]);
    const appels: Appel[] = [];
    const suite = new BuiltInAgentWithSaneHistory(
      configuration([repondre("Terminé.")], appels, true, async () => {
        envois++;
        return "Doublon";
      }),
      { observe: (run) => run },
    );
    expect((await lancer(suite, reprise.messages)).erreur).toBeUndefined();
    expect(appels).toHaveLength(1);
    expect(JSON.stringify(appels[0].prompt).match(/Du texte/g)).toHaveLength(1);
    expect(envois).toBe(1);
  });
