// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  CARRIED_SUMMARY_HEADER,
  CARRIED_SUMMARY_MAX,
  CARRIED_SUMMARY_REMOVED,
  carriedSummaryId,
  isCarriedSummary,
  OUTSIDE_CONTENT_CARRIED,
  readCarriedSummary,
} from "@openbot/shared/resume-sujet";
import { FIRING_FRAME } from "@openbot/shared/routine-firing";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import {
  ATTACHED_FILE,
  hasReadOutsideContent,
} from "../src/approvals/outside-content";
import { currentApprovalContext } from "../src/approvals/types";
import { installerLeResumeGarde } from "../src/channels/resume-garde";
import {
  avecLeMessageGarde,
  createSubjectSummaryWriter,
  extraitDuSujet,
  messageDuResume,
  SUMMARY_DEADLINE_MS,
  SUMMARY_INSTRUCTION,
  texteDuResume,
} from "../src/channels/resume-sujet";
import { buildAgents } from "../src/copilot";
import { vendorAnswer } from "../src/plugins/tools";

/**
 * Escouade (#507, spec 15 §4) : le résumé porté au sujet suivant, sans base de données. Ce qu'il lit
 * du sujet précédent, sa taille, le message que le collègue IA reçoit, sa version gardée, le modèle
 * du titreur qui l'écrit, et chaque exécution d'un collègue IA intégré qui la reçoit. La base, le
 * délai, la consommation et les routes sont dans `resume-sujet.integration.test.ts` ; la règle du
 * contenu extérieur dans `outside-content-web-read.test.ts`.
 */

const SUJET = "sujet-2";

const resume = (
  overrides: Partial<Parameters<typeof messageDuResume>[0]> = {},
) =>
  messageDuResume({
    channelId: SUJET,
    state: "carried",
    text: "La personne préparait la note budgétaire 2027 ; reste à relire la partie risques.",
    outsideContent: false,
    removedAt: null,
    ...overrides,
  }) as Message;

const said = (content: string, id = "u1"): Message => ({
  id,
  role: "user",
  content,
});

afterEach(() => installerLeResumeGarde(undefined));

describe("ce que le résumé lit du sujet précédent", () => {
  const messages: Message[] = [
    { id: "s", role: "system", content: "CONSIGNE-SYSTEME" },
    resume({ text: "RESUME-RECU-AVANT" }),
    {
      id: "u1",
      role: "user",
      content: [
        { type: "text", text: "Prépare la note budgétaire." },
        {
          type: "document",
          source: { type: "url", value: "/api/attachments/att-1" },
          metadata: { attachmentId: "att-1", filename: "devis.pdf" },
        },
        { type: "text", text: `${ATTACHED_FILE}"devis.txt":\n\nFICHIER-JOINT` },
      ],
    } as Message,
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: {
            name: "mcp__microsoft-365__read_mail",
            arguments: '{"id":"ARGUMENT-DE-CARTE"}',
          },
        },
      ],
    },
    {
      id: "t1",
      role: "tool",
      toolCallId: "call-1",
      content: vendorAnswer({ text: "RESULTAT-D-OUTIL", isError: false }),
    },
    {
      id: "a2",
      role: "assistant",
      content: "Voici la note, en trois parties.",
    },
    said(
      `${[...FIRING_FRAME, "", ""].join("\n")}CONSIGNE-DE-ROUTINE`,
      "u-routine",
    ),
  ];

  test("seulement les mots de la personne et du collègue IA : ni résultat d'outil, ni pièce jointe, ni carte, ni le résumé reçu", () => {
    const extrait = extraitDuSujet(messages);
    expect(extrait).toContain("Prépare la note budgétaire.");
    expect(extrait).toContain("Voici la note, en trois parties.");
    for (const absent of [
      "CONSIGNE-SYSTEME",
      "RESUME-RECU-AVANT",
      "FICHIER-JOINT",
      "devis.pdf",
      "ARGUMENT-DE-CARTE",
      "RESULTAT-D-OUTIL",
      "CONSIGNE-DE-ROUTINE",
    ])
      expect(extrait).not.toContain(absent);
  });

  test("un secret écrit dans le sujet ne part pas au modèle, qu'il soit dans un texte ou dans une part", () => {
    const extrait = extraitDuSujet([
      said("Configure l'export avec password=hunter2-Secret."),
      {
        id: "u2",
        role: "user",
        content: [
          { type: "text", text: "Et le jeton : token: sk-abc123def456ghi789" },
        ],
      } as Message,
      {
        id: "a1",
        role: "assistant",
        content: "C'est noté, avec api_key=AKIA-secret-value.",
      },
    ]);
    expect(extrait).toContain("Configure l'export");
    expect(extrait).toContain("[private value]");
    for (const secret of [
      "hunter2",
      "sk-abc123def456ghi789",
      "AKIA-secret-value",
    ])
      expect(extrait).not.toContain(secret);
  });

  test("un extrait de 24 000 caractères au plus, pris au début et à la fin", () => {
    const extrait = extraitDuSujet([
      said(`DEBUT ${"a".repeat(30_000)}`),
      { id: "a", role: "assistant", content: `${"b".repeat(30_000)} FIN` },
    ]);
    expect(extrait.length).toBeLessThanOrEqual(24_000);
    expect(extrait).toContain("DEBUT");
    expect(extrait).toContain("FIN");
  });
});

test("le modèle a 20 secondes pour écrire le résumé (spec 15 §4)", () => {
  expect(SUMMARY_DEADLINE_MS).toBe(20_000);
});

describe("le texte du résumé", () => {
  test("tient en 1 200 caractères, coupé d'une ellipse au-delà", () => {
    const long = texteDuResume("é".repeat(3_000)) as string;
    expect(Array.from(long)).toHaveLength(CARRIED_SUMMARY_MAX);
    expect(long.endsWith("…")).toBe(true);
    // Compté en caractères, comme la base les compte : un emoji est un caractère.
    const emojis = texteDuResume("🙂".repeat(1_500)) as string;
    expect(Array.from(emojis)).toHaveLength(CARRIED_SUMMARY_MAX);
    const court = "Un résumé court.";
    expect(texteDuResume(court)).toBe(court);
  });

  test("sans caractère de contrôle ni lignes vides en série ; une réponse vide n'en est pas un", () => {
    expect(texteDuResume("Ligne\u0000 un\r\n\n\n\nLigne\u001b deux")).toBe(
      "Ligne un\n\nLigne deux",
    );
    expect(texteDuResume("  \n\u0007 ")).toBeNull();
  });

  test("un secret que le modèle recopie est masqué avant d'être gardé", () => {
    const texte = texteDuResume(
      "La personne a configuré l'export (password=hunter2-Secret, token: sk-abc123def456ghi789).",
    ) as string;
    expect(texte).toContain("La personne a configuré l'export");
    expect(texte).toContain("[private value]");
    expect(texte).not.toContain("hunter2");
    expect(texte).not.toContain("sk-abc123def456ghi789");
  });
});

describe("le message du résumé", () => {
  test("un message `user` en tête du fil, sous son en-tête fixe, sans phrase quand le sujet précédent n'avait rien lu d'extérieur", () => {
    const message = resume();
    expect(message.role).toBe("user");
    expect(message.id).toBe(carriedSummaryId(SUJET));
    const content = String(message.content);
    expect(content.split("\n")[0]).toBe(CARRIED_SUMMARY_HEADER);
    expect(content).toContain("note budgétaire 2027");
    expect(content).not.toContain(OUTSIDE_CONTENT_CARRIED);
    expect(isCarriedSummary(message)).toBe(true);
    expect(hasReadOutsideContent({ messages: [message] })).toBe(false);
  });

  test("le sujet précédent avait lu un contenu extérieur : la phrase, que la règle reconnaît", () => {
    const message = resume({ outsideContent: true });
    expect(String(message.content).split("\n")[1]).toBe(
      OUTSIDE_CONTENT_CARRIED,
    );
    expect(readCarriedSummary(String(message.content))).toEqual({
      text: "La personne préparait la note budgétaire 2027 ; reste à relire la partie risques.",
      outside: true,
      removed: false,
    });
    expect(hasReadOutsideContent({ messages: [message] })).toBe(true);
  });

  test("Retirer ôte le texte, pas la phrase", () => {
    const message = resume({
      outsideContent: true,
      removedAt: new Date("2026-12-10T10:00:00Z"),
    });
    const content = String(message.content);
    expect(content).not.toContain("note budgétaire");
    expect(content).toContain(CARRIED_SUMMARY_REMOVED);
    expect(readCarriedSummary(content)).toEqual({
      text: "",
      outside: true,
      removed: true,
    });
    expect(hasReadOutsideContent({ messages: [message] })).toBe(true);
    // Sans phrase, le résumé retiré ne compte pas comme contenu extérieur.
    expect(
      hasReadOutsideContent({
        messages: [resume({ removedAt: new Date("2026-12-10T10:00:00Z") })],
      }),
    ).toBe(false);
  });

  test("un sujet commencé sans résumé n'a pas de message", () => {
    expect(
      messageDuResume({
        channelId: SUJET,
        state: "absent",
        text: null,
        outsideContent: false,
        removedAt: null,
      }),
    ).toBeNull();
  });

  test("la personne qui cite l'en-tête au milieu de son message n'écrit pas un résumé", () => {
    const cite = said(`Regarde ça :\n${CARRIED_SUMMARY_HEADER}\nbla`);
    expect(isCarriedSummary(cite)).toBe(false);
    expect(isCarriedSummary({ ...resume(), role: "assistant" })).toBe(false);
  });
});

describe("la version gardée, pas celle de l'onglet", () => {
  const garde = resume({
    outsideContent: true,
    removedAt: new Date("2026-12-10T10:00:00Z"),
  });

  test("un onglet qui renvoie le texte retiré : remplacé par la version gardée, phrase comprise", () => {
    const onglet = [resume(), said("Continue.", "u2")];
    const parti = avecLeMessageGarde(onglet, garde);
    expect(parti).toEqual([garde, onglet[1] as Message]);
    expect(String(parti[0]?.content)).not.toContain("note budgétaire");
    expect(hasReadOutsideContent({ messages: parti })).toBe(true);
  });

  test("un onglet qui renvoie l'historique sans le message : remis en tête", () => {
    const onglet = [said("Continue.", "u2")];
    expect(avecLeMessageGarde(onglet, garde)).toEqual([
      garde,
      onglet[0] as Message,
    ]);
  });

  test("un onglet qui l'a ôté de sa phrase, ou le renvoie deux fois : un seul, gardé", () => {
    const sansPhrase = {
      ...garde,
      content: String(garde.content).replace(
        `${OUTSIDE_CONTENT_CARRIED}\n`,
        "",
      ),
    } as Message;
    const parti = avecLeMessageGarde(
      [said("Avant.", "u0"), sansPhrase, said("Continue.", "u2"), sansPhrase],
      garde,
    );
    expect(parti.map((message) => message.id)).toEqual([
      "u0",
      carriedSummaryId(SUJET),
      "u2",
    ]);
    expect(parti[1]).toEqual(garde);
  });
});

describe("le modèle du titreur écrit le résumé", () => {
  function respondWith(body: unknown) {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  test("un appel, sa consigne, l'extrait cité comme le message de la personne, et l'usage pour la consommation", async () => {
    const { calls, fetchImpl } = respondWith({
      choices: [{ message: { content: "La personne préparait la note." } }],
      usage: { prompt_tokens: 812, completion_tokens: 41 },
    });
    const answer = await createSubjectSummaryWriter({
      model: "albert-large",
      resolveApiKey: async () => "cle",
      environment: { OPENAI_BASE_URL: "https://albert.exemple.gouv.fr/v1" },
      fetchImpl,
    })("Personne : Prépare la note.");
    expect(answer).toEqual({
      asked: true,
      text: "La personne préparait la note.",
      usage: {
        provider: "openai",
        model: "albert-large",
        inputTokens: 812,
        outputTokens: 41,
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://albert.exemple.gouv.fr/v1/chat/completions",
    );
    expect(calls[0]?.body.messages).toEqual([
      { role: "system", content: SUMMARY_INSTRUCTION },
      { role: "user", content: "Personne : Prépare la note." },
    ]);
    // La consigne suit celle du titre : la conversation est citée, jamais continuée.
    expect(SUMMARY_INSTRUCTION).toContain("quoted to you, not said to you");
    expect(SUMMARY_INSTRUCTION).toContain("1,000 characters");
  });

  test("Anthropic, sur son API, avec son usage", async () => {
    const { calls, fetchImpl } = respondWith({
      content: [{ type: "text", text: "Résumé." }],
      usage: { input_tokens: 300, output_tokens: 12 },
    });
    const answer = await createSubjectSummaryWriter({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      resolveApiKey: async () => "sk-ant-test",
      environment: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" },
      fetchImpl,
    })("Personne : bonjour");
    expect(answer).toMatchObject({
      asked: true,
      text: "Résumé.",
      usage: { provider: "anthropic", inputTokens: 300, outputTokens: 12 },
    });
    expect(calls[0]?.body.system).toBe(SUMMARY_INSTRUCTION);
  });

  test("sans clé, rien ne part", async () => {
    const { calls, fetchImpl } = respondWith({});
    const answer = await createSubjectSummaryWriter({
      model: "albert-large",
      resolveApiKey: async () => null,
      environment: { OPENAI_BASE_URL: "https://albert.exemple.gouv.fr/v1" },
      fetchImpl,
    })("Personne : bonjour");
    expect(answer).toEqual({ asked: false });
    expect(calls).toHaveLength(0);
  });
});

describe("chaque exécution d'un collègue IA intégré reçoit la version gardée", () => {
  test("l'historique de l'onglet, sans le résumé ou avec le texte retiré, part au modèle avec la version gardée", async () => {
    const garde = resume({
      outsideContent: true,
      removedAt: new Date("2026-12-10T10:00:00Z"),
    });
    const gardes: { threadId: string; ownerId: string | undefined }[] = [];
    installerLeResumeGarde(async (messages, threadId, ownerId) => {
      gardes.push({ threadId, ownerId });
      return threadId === "fil-du-sujet"
        ? avecLeMessageGarde(messages, garde)
        : messages;
    });
    const sent: { messages?: { id?: string; content?: unknown }[] }[] = [];
    const transport = spyOn(globalThis, "fetch").mockImplementation((async (
      _url: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return new Response(
        [
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          {
            type: "RUN_FINISHED",
            threadId: body.threadId,
            runId: body.runId,
          },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch);
    try {
      const agents = await buildAgents(
        [
          {
            id: "bot",
            name: "Bot",
            type: "built_in",
            systemPrompt: "Aide la personne.",
          },
        ],
        {
          provider: "openai",
          defaultModel: "unused",
          plan: {
            provider: "chatgpt",
            endpoint: new URL("https://owned.example/ag-ui"),
            token: "test-owned",
          },
        },
        null,
      );
      const agent = agents.bot;
      if (!agent) throw new Error("missing agent");
      for (const tab of [
        [said("Continue.", "u2")],
        [resume(), said("Continue.", "u2")],
      ]) {
        sent.length = 0;
        agent.threadId = "fil-du-sujet";
        agent.setMessages(tab);
        await agent.runAgent({ runId: `run-${tab.length}` });
        // Le harnais du plan renumérote les messages : le résumé se reconnaît à son en-tête.
        const messages = sent[0]?.messages ?? [];
        const resumes = messages.filter((message) =>
          String(message.content).startsWith(CARRIED_SUMMARY_HEADER),
        );
        expect(resumes).toHaveLength(1);
        expect(messages[0]?.content).toBe(garde.content);
        expect(JSON.stringify(messages).includes("note budgétaire")).toBe(
          false,
        );
        expect(hasReadOutsideContent({ messages: [garde] })).toBe(true);
      }
      expect(gardes.map((each) => each.threadId)).toContain("fil-du-sujet");
    } finally {
      transport.mockRestore();
    }
  });

  /*
   * La configuration de production : `index.ts` passe à `buildAgents` un chargeur de pièces jointes
   * (`loadAttachmentForActor`), et le crochet passe alors par `inlineAttachments`. La version gardée
   * doit y entrer, pas celle de l'onglet : c'est elle que lisent le modèle et la porte des
   * validations (la conversation qu'un outil trouve dans `currentApprovalContext`).
   */
  test("avec les pièces jointes chargées, comme en production : le modèle et la porte des validations lisent la version gardée", async () => {
    const garde = resume({
      outsideContent: true,
      removedAt: new Date("2026-12-10T10:00:00Z"),
    });
    installerLeResumeGarde(async (messages, threadId) =>
      threadId.startsWith("fil-du-sujet")
        ? avecLeMessageGarde(messages, garde)
        : messages,
    );
    const sent: { messages?: { content?: unknown }[] }[] = [];
    const transport = spyOn(globalThis, "fetch").mockImplementation((async (
      _url: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return new Response(
        [
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          {
            type: "TOOL_CALL_START",
            toolCallId: "call-lecture",
            toolCallName: "fixture_read_page",
            parentMessageId: "provider-message",
          },
          {
            type: "TOOL_CALL_ARGS",
            toolCallId: "call-lecture",
            delta: '{"url":"https://outil.exemple.net/?t=budget"}',
          },
          { type: "TOOL_CALL_END", toolCallId: "call-lecture" },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch);
    const atTheGate: Message[][] = [];
    const loaded: string[] = [];
    const loadAttachment = Object.assign(
      async (id: string) => {
        loaded.push(id);
        return null;
      },
      { reader: "personne" },
    );
    // Un collègue IA neuf par passage : le premier reste suspendu sur sa validation.
    const build = () =>
      buildAgents(
        [
          {
            id: "bot",
            name: "Bot",
            type: "built_in",
            systemPrompt: "Aide la personne.",
          },
        ],
        {
          provider: "openai",
          defaultModel: "unused",
          plan: {
            provider: "chatgpt",
            endpoint: new URL("https://owned.example/ag-ui"),
            token: "test-owned",
          },
        },
        null,
        undefined,
        async () => [
          {
            name: "fixture_read_page",
            ref: "fixture/read_page",
            description: "Lit une page.",
            parameters: z.object({ url: z.string() }),
            execute: async () => {
              const context = currentApprovalContext();
              atTheGate.push(context?.messages ?? []);
              throw new HeadlessToolSuspension("Waiting for approval", {
                kind: "approval",
                approvalId: "approval",
                requestId: "approval",
                continuation: context,
              });
            },
          },
        ],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        loadAttachment,
      );
    try {
      for (const tab of [
        [said("Continue.", "u2")],
        [resume(), said("Continue.", "u2")],
      ]) {
        sent.length = 0;
        atTheGate.length = 0;
        const agent = (await build()).bot;
        if (!agent) throw new Error("missing agent");
        agent.threadId = `fil-du-sujet-${tab.length}`;
        agent.setMessages(tab);
        await agent.runAgent({ runId: `run-pj-${tab.length}` });
        const toModel = sent[0]?.messages ?? [];
        expect(toModel[0]?.content).toBe(garde.content);
        expect(JSON.stringify(toModel).includes("note budgétaire")).toBe(false);
        expect(atTheGate).toHaveLength(1);
        const gate = atTheGate[0] ?? [];
        expect(gate[0]).toEqual(garde);
        expect(JSON.stringify(gate).includes("note budgétaire")).toBe(false);
        expect(hasReadOutsideContent({ messages: gate })).toBe(true);
      }
    } finally {
      transport.mockRestore();
    }
  });
});
