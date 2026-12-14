// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1316) : un classeur JOINT se relit à partir d'une feuille et d'une cellule, par l'outil
 * `read_attached_spreadsheet` qu'un tour reçoit quand ses messages nomment une pièce jointe.
 *
 * Tout passe par ce qui tourne en production, sauf le modèle : la vraie route d'envoi
 * (`createChannelAttachmentRoutes`), le vrai chargeur du tour (`loadActorAttachment`, donc
 * `loadAttachmentForTurn` et son contrôle d'accès), `buildAgents` et l'outil tel que le collègue IA le
 * reçoit. `BuiltInAgent.run` est remplacé : ce que le modèle aurait reçu (les messages, les outils)
 * est relevé, et l'outil est appelé comme le modèle l'appellerait. La base de test est requise
 * (`TEST_DATABASE_URL`).
 *
 * Le classeur est celui de l'essai de #579 (`fixtures/classeur-579.ts`) : joint, il s'arrête à
 * `Fonctionnement!E519`, et la feuille Investissement manque.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { EventType, type RunAgentInput } from "@ag-ui/client";
import { BuiltInAgent } from "@copilotkit/runtime/v2";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { EMPTY } from "rxjs";
import { createAgentFetch } from "../src/agents/endpoint";
import type { AppVariables } from "../src/auth/guards";
import {
  createChannelAttachmentRoutes,
  loadActorAttachment,
} from "../src/channels/attachments";
import { READ_ATTACHED_SPREADSHEET } from "../src/channels/classeur-joint";
import { forgetOfficeTexts } from "../src/channels/office-attachments";
import {
  buildAgents,
  type LoadAttachment,
  standingRoleMessage,
} from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  channelThreads,
  users,
} from "../src/db/schema";
import { proactiveInitiator } from "../src/proactive/initiator";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { CLASSEUR_579, ligne579 } from "./fixtures/classeur-579";
import { docx, wp } from "./fixtures/office";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `classeur-joint-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];

afterEach(() => {
  forgetOfficeTexts();
});

afterAll(async () => {
  for (const id of createdChannelIds.splice(0)) {
    await database.delete(attachments).where(eq(attachments.channelId, id));
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
  await database.$client.close();
});

async function person(): Promise<string> {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@example.test` });
  createdUserIds.push(userId);
  return userId;
}

/** Un sujet de cette personne, avec son fil, comme `makeChannel` les écrit. */
async function subject(
  userId: string,
): Promise<{ channelId: string; threadId: string }> {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database.insert(channels).values({
    id: channelId,
    name: "Budget",
    description: "Préparation budgétaire.",
  });
  createdChannelIds.push(channelId);
  await database.insert(channelMemberships).values({ channelId, userId });
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database.insert(channelThreads).values({ channelId, userId, threadId });
  return { channelId, threadId };
}

function signedInAs(
  userId: string,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    });
    await next();
  };
}

/** Joint par la vraie route d'envoi : l'identifiant de la pièce. */
async function joindre(
  userId: string,
  channelId: string,
  bytes: Uint8Array,
  name: string,
): Promise<string> {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  const body = new FormData();
  body.set("file", new File([new Uint8Array(bytes)], name));
  body.set("uploadGroup", randomUUID());
  const response = await routes.request(
    `http://test/${channelId}/attachments`,
    { method: "POST", body },
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** Un message de la personne qui porte une pièce jointe, comme le composeur l'envoie. */
const portant = (
  messageId: string,
  attachmentId: string,
  filename: string,
) => ({
  id: messageId,
  role: "user" as const,
  content: [
    {
      type: "document",
      source: { type: "url", value: `/api/attachments/${attachmentId}` },
      metadata: { attachmentId, filename },
    },
    { type: "text", text: "Voici le classeur." },
  ],
});

/** Une pièce jointe plus ancienne, puis une question sans pièce : la pièce est dans l'historique. */
const plusTot = (attachmentId: string, filename: string) => [
  portant("m1", attachmentId, filename),
  { id: "m2", role: "assistant" as const, content: "Je l'ai." },
  { id: "m3", role: "user" as const, content: "Relis la suite." },
];

const assistant = {
  id: "general-assistant",
  name: "General Assistant",
  type: "built_in" as const,
  systemPrompt: "Be helpful.",
};
const model = { provider: "openai" as const, defaultModel: "gpt-5.6-terra" };

type OutilVu = {
  name: string;
  execute: (args: unknown, execution?: unknown) => Promise<string>;
};
type TourVu = {
  messages: RunAgentInput["messages"];
  outils: OutilVu[];
  /** L'outil qui relit un classeur joint, tel que le modèle l'appellerait. */
  relire: (args: Record<string, unknown>) => Promise<string>;
};

/**
 * Un tour d'un collègue IA intégré, pour cette personne, dans ce fil, avec ces messages : ce que le
 * modèle aurait reçu.
 */
async function tour(
  load: LoadAttachment,
  threadId: string,
  messages: unknown[],
  initiator?: AuditInitiator,
): Promise<TourVu> {
  const agents = await buildAgents(
    [assistant],
    model,
    "openai-secret",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    initiator,
    load,
  );
  const agent = agents["general-assistant"];
  if (!agent) throw new Error('buildAgents returned no "general-assistant"');
  let vu: { messages: RunAgentInput["messages"]; outils: OutilVu[] } | null =
    null;
  const spy = spyOn(BuiltInAgent.prototype, "run").mockImplementation(function (
    this: unknown,
    received: RunAgentInput,
  ) {
    const configuration = (this as { configuration?: { tools?: OutilVu[] } })
      .configuration;
    vu = { messages: received.messages, outils: configuration?.tools ?? [] };
    return EMPTY;
  });
  try {
    await new Promise<void>((resolve, reject) => {
      agent
        .run({
          threadId,
          runId: `run-${randomUUID()}`,
          messages: messages as RunAgentInput["messages"],
          tools: [],
          context: [],
          forwardedProps: {},
          state: {},
        })
        .subscribe({ complete: resolve, error: reject });
    });
  } finally {
    spy.mockRestore();
  }
  const seen = vu as {
    messages: RunAgentInput["messages"];
    outils: OutilVu[];
  } | null;
  if (!seen) throw new Error("le modèle n'a pas été appelé");
  const outil = seen.outils.find(
    (tool) => tool.name === READ_ATTACHED_SPREADSHEET,
  );
  return {
    ...seen,
    relire: async (args) => {
      if (!outil) throw new Error("le tour n'a pas l'outil");
      return await outil.execute(args, {});
    },
  };
}

/** Le texte de la première partie d'un message que le modèle a reçu. */
function partie(messages: RunAgentInput["messages"], index: number): string {
  const content = (messages[index] as { content?: unknown }).content;
  if (!Array.isArray(content)) throw new Error("pas de parties");
  return (content[0] as { text?: string }).text ?? "";
}

const FIN_ENVELOPPE = "</untrusted_data>";

/** Une réponse de l'outil : l'enveloppe, entière et marquée, puis la note qui la suit. */
function lue(answer: string): { texte: string; note: string } {
  const fin = answer.lastIndexOf(FIN_ENVELOPPE) + FIN_ENVELOPPE.length;
  const enveloppe = answer.slice(0, fin);
  expect(isMarkedUntrusted(enveloppe, "document attachment")).toBe(true);
  expect(answer.slice(fin, fin + 2)).toBe("\n\n");
  return { texte: enveloppe, note: answer.slice(fin + 2) };
}

const REFUS_INCONNU =
  "aucune pièce jointe de cette conversation ne porte cet identifiant";

describe("relire un classeur joint à partir d'une feuille et d'une cellule (#1316)", () => {
  test("le classeur de l'essai de #579 : la pièce s'arrête à Fonctionnement!E519 et dit comment lire la suite ; l'outil reprend à E519, puis lit une cellule d'Investissement, chaque valeur à son adresse d'origine", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "maquette-579.xlsx")],
    );

    // La pièce jointe : coupée à E519, la cellule d'avant entière, et la note qui dit la suite.
    const piece = partie(vu.messages, 0);
    expect(piece).toStartWith("Classeur Excel joint « maquette-579.xlsx » :");
    expect(piece).toContain(`\n${ligne579("Fonctionnement", "D519")}\n`);
    expect(piece).not.toContain("Investissement");
    expect(piece).toEndWith(
      `</untrusted_data>\n\n[Classeur coupé : limite de 120000 caractères atteinte dans la feuille 1 sur 2, à la cellule E519. La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière. La suite de cette feuille et les feuilles suivantes n'ont pas été lues, ni les commentaires des cellules. Pour lire la suite : startSheet 1 et startCell E519, la lecture reprend au début de cette cellule.]\n[Ce classeur joint se relit avec l'outil read_attached_spreadsheet, attachmentId ${id.toLowerCase()}, à partir de la feuille et de la cellule voulues.]`,
    );
    expect(vu.outils.map((tool) => tool.name)).toContain(
      READ_ATTACHED_SPREADSHEET,
    );

    // La suite : E519 entière, à son adresse, et rien d'avant.
    const suite = lue(
      await vu.relire({ attachmentId: id, startSheet: 1, startCell: "E519" }),
    );
    expect(suite.texte).toContain(
      `Classeur joint « maquette-579.xlsx »\n(classeur Excel)\n\n## Feuille 1 sur 2 : « Fonctionnement »\n\n${ligne579("Fonctionnement", "E519")}\n${ligne579("Fonctionnement", "F519")}\n${ligne579("Fonctionnement", "A520")}\n`,
    );
    expect(suite.texte).not.toContain("Fonctionnement!D519 =");
    expect(suite.texte).not.toContain("Investissement");
    expect(suite.note).toMatch(
      /^\[Classeur lu à partir de la feuille 1 sur 2, cellule E519, ligne par ligne\. Ce qui précède n'a pas été lu dans cet appel : les lignes 1 à 518 de la feuille 1, les cellules à gauche de E519 sur sa ligne, ni leurs commentaires\. Classeur coupé : limite de 19000 caractères atteinte dans la feuille 1 sur 2, à la cellule [A-F]\d+\..* Pour lire la suite : startSheet 1 et startCell [A-F]\d+, la lecture reprend au début de cette cellule\.\]$/,
    );
    expect(suite.texte.length).toBeLessThan(21_000);

    // La deuxième feuille, à partir de la cellule voulue.
    const seconde = lue(
      await vu.relire({ attachmentId: id, startSheet: 2, startCell: "D700" }),
    );
    expect(seconde.texte).toContain(
      `## Feuille 2 sur 2 : « Investissement »\n\n${ligne579("Investissement", "D700")}\n${ligne579("Investissement", "E700")}\n`,
    );
    expect(seconde.texte).not.toContain("Fonctionnement!");
    expect(seconde.texte).not.toContain("Investissement!C700 =");
    expect(seconde.note).toStartWith(
      "[Classeur lu à partir de la feuille 2 sur 2, cellule D700, ligne par ligne. Ce qui précède n'a pas été lu dans cet appel : la feuille 1, les lignes 1 à 699 de la feuille 2, les cellules à gauche de D700 sur sa ligne, ni leurs commentaires.",
    );
  }, 30_000);

  test("une reprise entre deux feuilles : partie tard dans Fonctionnement, la lecture passe dans Investissement, coupée, et reprend à sa cellule de coupe", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      plusTot(id, "maquette-579.xlsx"),
    );

    const traversee = lue(
      await vu.relire({ attachmentId: id, startSheet: 1, startCell: "A1150" }),
    );
    // La fin de la première feuille, puis le début de la seconde, chacune à ses adresses.
    expect(traversee.texte).toContain(
      `## Feuille 1 sur 2 : « Fonctionnement »\n\n${ligne579("Fonctionnement", "A1150")}\n`,
    );
    expect(traversee.texte).toContain(
      `\n${ligne579("Fonctionnement", "F1201")}\n`,
    );
    expect(traversee.texte).toContain(
      `## Feuille 2 sur 2 : « Investissement »\n\n${ligne579("Investissement", "A1")}\n${ligne579("Investissement", "B1")}\n`,
    );
    expect(traversee.texte).toContain(
      `\n${ligne579("Investissement", "E2")}\n`,
    );
    const coupe = traversee.note.match(
      /Classeur coupé : limite de 19000 caractères atteinte dans la feuille 2 sur 2, à la cellule ([A-F]\d+)\..* Pour lire la suite : startSheet 2 et startCell \1, la lecture reprend au début de cette cellule\.\]$/,
    )?.[1];
    if (!coupe)
      throw new Error(`pas de coupe dans Investissement : ${traversee.note}`);

    const reprise = lue(
      await vu.relire({ attachmentId: id, startSheet: 2, startCell: coupe }),
    );
    expect(reprise.texte).toContain(
      `## Feuille 2 sur 2 : « Investissement »\n\n${ligne579("Investissement", coupe)}\n`,
    );
    expect(reprise.texte).not.toContain("Fonctionnement!");
  }, 30_000);

  test("la pièce d'une autre conversation de la même personne est refusée, comme au chargement des pièces", async () => {
    const alice = await person();
    const premier = await subject(alice);
    const second = await subject(alice);
    const id = await joindre(
      alice,
      premier.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    // Son propre sujet la relit : le refus qui suit tient au sujet, pas à la pièce.
    const chezElle = await tour(
      loadActorAttachment(database, alice),
      premier.threadId,
      plusTot(id, "maquette-579.xlsx"),
    );
    expect(lue(await chezElle.relire({ attachmentId: id })).texte).toContain(
      ligne579("Fonctionnement", "A1"),
    );

    // Nommée dans l'autre sujet : la remise la dit absente, et l'outil la refuse.
    const ailleurs = await tour(
      loadActorAttachment(database, alice),
      second.threadId,
      plusTot(id, "maquette-579.xlsx"),
    );
    expect(partie(ailleurs.messages, 0)).toBe(
      '[attachment "maquette-579.xlsx" is no longer available]',
    );
    const refus = await ailleurs.relire({ attachmentId: id, startSheet: 2 });
    expect(refus).toStartWith("The attached spreadsheet was not read:\n");
    expect(refus).toContain(REFUS_INCONNU);
    expect(refus).not.toContain("Investissement");
  }, 30_000);

  test("la pièce d'un autre compte est refusée, dans son sujet à lui comme dans celui de la personne qui l'a jointe", async () => {
    const alice = await person();
    const bob = await person();
    const sienne = await subject(alice);
    const sien = await subject(bob);
    const id = await joindre(
      alice,
      sienne.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    for (const threadId of [sien.threadId, sienne.threadId]) {
      const vu = await tour(
        loadActorAttachment(database, bob),
        threadId,
        plusTot(id, "maquette-579.xlsx"),
      );
      const refus = await vu.relire({
        attachmentId: id,
        startSheet: 1,
        startCell: "E519",
      });
      expect({ threadId, refus: refus.includes(REFUS_INCONNU) }).toEqual({
        threadId,
        refus: true,
      });
      expect(refus).not.toContain("Fonctionnement!");
    }
  }, 30_000);

  test("sur un fil qu'aucun sujet ne tient, l'outil ne relit que les pièces que les messages du tour nomment", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const nommee = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    const autre = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "autre-579.xlsx",
    );
    // Un fil de relais : `load` y admet toute pièce des sujets d'Alice.
    const relais = `${prefix}-relais-${randomUUID()}`;
    const vu = await tour(
      loadActorAttachment(database, alice),
      relais,
      plusTot(nommee, "maquette-579.xlsx"),
    );
    expect(lue(await vu.relire({ attachmentId: nommee })).texte).toContain(
      ligne579("Fonctionnement", "A1"),
    );
    const refus = await vu.relire({ attachmentId: autre });
    expect(refus).toContain(REFUS_INCONNU);
    expect(refus).not.toContain("Fonctionnement!");
  }, 30_000);

  test("un document qui n'est pas un classeur est refusé sans être relu ; un départ illisible aussi", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const note = await joindre(
      alice,
      sujet.channelId,
      docx(wp("Le budget de la voirie passe à 12 000 euros.")),
      "note.docx",
    );
    const vu = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", note, "note.docx")],
    );
    const refus = await vu.relire({ attachmentId: note, startSheet: 1 });
    expect(refus).toContain(
      "ne relit qu'un classeur Excel ou OpenDocument joint (.xlsx, .ods)",
    );
    expect(refus).not.toContain("voirie");
    // Le nom du fichier, qu'un membre choisit, reste dans l'enveloppe.
    expect(
      isMarkedUntrusted(
        refus.slice("The attached spreadsheet was not read:\n".length),
        "document attachment error",
      ),
    ).toBe(true);
    const illisible = await vu.relire({
      attachmentId: note,
      startCell: "Investissement!A1",
    });
    expect(illisible).toContain("startSheet doit être le rang d'une feuille");
  }, 30_000);

  test("ni le tour d'un spécialiste consulté, ni un point de suivi, ni un tour sans pièce jointe ne reçoivent l'outil ; la note d'une pièce coupée n'y promet pas de suite ; une routine, si", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    const consulte = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "maquette-579.xlsx")],
      { kind: "consultation", id: `run-${randomUUID()}` },
    );
    expect(consulte.outils.map((tool) => tool.name)).not.toContain(
      READ_ATTACHED_SPREADSHEET,
    );
    const piece = partie(consulte.messages, 0);
    expect(piece).toContain("à la cellule E519");
    expect(piece).not.toContain("startSheet");
    expect(piece).not.toContain(READ_ATTACHED_SPREADSHEET);

    // Un point de suivi ne fait que lire ce que la personne a ouvert : pas d'outil, pas de suite promise.
    const suivi = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "maquette-579.xlsx")],
      proactiveInitiator(`run-${randomUUID()}`),
    );
    expect(suivi.outils.map((tool) => tool.name)).not.toContain(
      READ_ATTACHED_SPREADSHEET,
    );
    expect(partie(suivi.messages, 0)).not.toContain(READ_ATTACHED_SPREADSHEET);

    // Une routine de la personne, elle, le reçoit : l'exclusion ne vise que les deux tours d'avant.
    const routine = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [portant("m1", id, "maquette-579.xlsx")],
      { kind: "routine", id: `routine-${randomUUID()}` },
    );
    expect(routine.outils.map((tool) => tool.name)).toContain(
      READ_ATTACHED_SPREADSHEET,
    );

    const sansPiece = await tour(
      loadActorAttachment(database, alice),
      sujet.threadId,
      [{ id: "m1", role: "user", content: "Bonjour." }],
    );
    expect(sansPiece.outils.map((tool) => tool.name)).not.toContain(
      READ_ATTACHED_SPREADSHEET,
    );
  }, 30_000);
});

describe("un collègue IA distant (#1316)", () => {
  test("reçoit l'outil, la note de la pièce coupée dit comment lire la suite, et son appel est exécuté ici : il relit une cellule d'Investissement", async () => {
    const alice = await person();
    const sujet = await subject(alice);
    const id = await joindre(
      alice,
      sujet.channelId,
      CLASSEUR_579,
      "maquette-579.xlsx",
    );
    // Le collègue IA à une vraie adresse locale : au premier pas, il demande la relecture ; au
    // second, il lit le résultat que le serveur lui renvoie.
    const pas: RunAgentInput[] = [];
    const collegue = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const input = (await request.json()) as RunAgentInput;
        pas.push(input);
        const ids = { threadId: input.threadId, runId: input.runId };
        const events: Record<string, unknown>[] = [
          { type: EventType.RUN_STARTED, ...ids },
        ];
        if (pas.length === 1) {
          events.push(
            {
              type: EventType.TOOL_CALL_START,
              toolCallId: "relire-1",
              toolCallName: READ_ATTACHED_SPREADSHEET,
              parentMessageId: "pas-1",
            },
            {
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: "relire-1",
              delta: JSON.stringify({
                attachmentId: id,
                startSheet: 2,
                startCell: "D700",
              }),
            },
            { type: EventType.TOOL_CALL_END, toolCallId: "relire-1" },
          );
        }
        events.push({ type: EventType.RUN_FINISHED, ...ids });
        return new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    try {
      const remote = {
        id: "externe-1316",
        name: "Externe",
        type: "remote_ag_ui" as const,
        title: "Collègue IA externe",
        roleDescription: "Lire les classeurs.",
      };
      const agents = await buildAgents(
        [
          {
            id: remote.id,
            name: remote.name,
            type: remote.type,
            endpoint: `http://127.0.0.1:${collegue.port}/ag-ui`,
            standingMessage: standingRoleMessage(remote),
          },
        ],
        model,
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        createAgentFetch({ allowPrivateHosts: true }),
        undefined,
        undefined,
        undefined,
        loadActorAttachment(database, alice),
      );
      const agent = agents[remote.id];
      if (!agent) throw new Error(`buildAgents returned no "${remote.id}"`);
      agent.threadId = sujet.threadId;
      agent.messages = [
        portant("m1", id, "maquette-579.xlsx"),
      ] as RunAgentInput["messages"];
      await agent.runAgent({ runId: `run-${randomUUID()}` });

      const premier = pas[0];
      if (!premier) throw new Error("le collègue IA n'a pas été appelé");
      expect(premier.tools.map((tool) => tool.name)).toContain(
        READ_ATTACHED_SPREADSHEET,
      );
      const piece = JSON.stringify(premier.messages);
      expect(piece).toContain(
        JSON.stringify(
          `Pour lire la suite : startSheet 1 et startCell E519, la lecture reprend au début de cette cellule.]\n[Ce classeur joint se relit avec l'outil read_attached_spreadsheet, attachmentId ${id.toLowerCase()}`,
        ).slice(1, -1),
      );

      // Le second pas reçoit le résultat de l'outil, exécuté ici.
      const second = pas[1];
      if (!second) throw new Error("pas de second pas");
      const resultat = second.messages.find(
        (message) =>
          message.role === "tool" &&
          (message as { toolCallId?: string }).toolCallId === "relire-1",
      ) as { content?: unknown } | undefined;
      const texte = String(resultat?.content ?? "");
      expect(texte).toContain(
        `## Feuille 2 sur 2 : « Investissement »\n\n${ligne579("Investissement", "D700")}\n${ligne579("Investissement", "E700")}\n`,
      );
      expect(texte).not.toContain("Fonctionnement!");
    } finally {
      collegue.stop(true);
    }
  }, 30_000);
});
