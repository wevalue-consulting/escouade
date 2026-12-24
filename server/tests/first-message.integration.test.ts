// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MAX_EXTRACTED_CHARACTERS } from "@openbot/shared/attachments";
import { MAX_QUEUED_TEXT } from "@openbot/shared/file-d-attente";
import {
  MINUTES_REQUEST_EN,
  MINUTES_REQUEST_FR,
  PREVIOUS_MINUTES_REQUESTS,
} from "@openbot/shared/meeting-minutes";
import { readPersonMessage } from "@openbot/shared/person-messages";
import { RUNTIME_STATE_TOOLS } from "@openbot/toolkit/copilotkit/agents";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { constructeurDuTour } from "../src/agents/cablage-du-tour";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { PERSON_INITIATOR } from "../src/audit";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
  loadActorAttachment,
  markAttachmentsSent,
} from "../src/channels/attachments";
import { createFileDAttente } from "../src/channels/file-d-attente";
import { turnContent } from "../src/channels/file-d-attente-serveur";
import { createModelChoices } from "../src/channels/model-choice";
import { installPdfOcr } from "../src/channels/pdf-attachments";
import { createChannelStore } from "../src/channels/routes";
import { draftSteps } from "../src/channels/texte-joint";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { ASKED_RUN, isAskedRun } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { createModelCatalogue } from "../src/model-catalogue";
import { pdfFixtures } from "./fixtures/pdf";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startOpenAICompatibleEndpoint } from "./support/openai-compatible-endpoint";
import { jourDuReleve } from "./support/releves-de-modeles";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profiles,
  createThreadIdentity("test"),
);
const queue = createFileDAttente({ database });
const model = { provider: "openai" as const, defaultModel: "gpt-5.5" };
const catalogue = createModelCatalogue({
  model,
  apiKey: async () => "synthetic-key",
  now: jourDuReleve,
  environment: { OPENAI_BASE_URL: "https://api.openai.com/v1" },
  fetch: (async (url: string | Request | URL) =>
    Response.json(
      await Bun.file(
        `${import.meta.dir}/fixtures/model-listings/${String(url) === "https://models.dev/api.json" ? "models-dev-api" : "openai-models"}.json`,
      ).json(),
    )) as typeof fetch,
});
const models = createModelChoices({ database, model, catalogue });
const people: string[] = [];
const bots: string[] = [];
afterEach(async () => {
  const owned = await database
    .select()
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, people));
  await database.delete(channels).where(
    inArray(
      channels.id,
      owned.map(({ channelId }) => channelId),
    ),
  );
  await database.delete(agents).where(inArray(agents.id, bots.splice(0)));
  await database.delete(users).where(inArray(users.id, people.splice(0)));
});
afterAll(async () => {
  await database.$client.close();
});

async function person(): Promise<AuthenticatedActor> {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await database.insert(users).values({ id, email });
  people.push(id);
  return { id, email, role: "user" };
}
function auth(
  actor: AuthenticatedActor,
): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", actor);
    await next();
  };
}
async function setup() {
  const owner = await person();
  const other = await person();
  const bot = await profiles.create(owner, {
    name: "Analyse",
    title: "Synthèse",
    roleDescription: "Résumer.",
    visibility: "private",
  });
  bots.push(bot.id);
  const requestId = randomUUID();
  const created: string[] = [];
  const send = (
    actor = owner,
    change?: (form: FormData) => void,
    check = profiles.get,
  ) => {
    const form = new FormData();
    form.set("agentId", bot.id);
    form.set("owner", owner.id);
    form.set("requestId", requestId);
    form.set("text", "Résume le point.");
    form.set(
      "file",
      new File(["01:02. Luc dit bonjour."], "entretien.txt", {
        type: "text/plain",
      }),
    );
    change?.(form);
    return createChannelAttachmentRoutes(database, auth(actor), {
      channels: store,
      profiles: { get: check },
      models,
      onCreated: async (_actor, channel) => {
        created.push(channel.id);
      },
    }).request("/first-message", { method: "POST", body: form });
  };
  const none = async () => {
    expect((await store.list(owner)).channels).toHaveLength(0);
    expect(await store.currentSubject(owner, bot.id)).toBeNull();
    expect(
      await database
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.uploadedBy, owner.id)),
    ).toHaveLength(0);
    expect(created).toHaveLength(0);
  };
  return { owner, other, bot, send, none, created };
}

test("première pièce : deux envois concurrents et une réponse perdue donnent un seul sujet et une seule prise", async () => {
  const { owner, other, bot, send, created } = await setup();
  const pick = (form: FormData) => {
    form.set("model", "gpt-6.1-sol");
    form.set("effort", "high");
  };
  const responses = await Promise.all([send(owner, pick), send(owner, pick)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
  const { channelId } = (await responses[0].json()) as { channelId: string };
  expect(await responses[1].json()).toEqual({ channelId });
  expect(created).toEqual([channelId]);
  expect((await store.list(owner)).channels[0]?.opening).toBe(
    "Résume le point.",
  );
  expect(await store.currentSubject(owner, bot.id)).toBe(channelId);
  expect(await models.read(owner.id, channelId)).toEqual({
    model: "gpt-6.1-sol",
    effort: "high",
  });
  const pending = await queue.list(owner.id, channelId);
  expect(pending.messages).toHaveLength(1);
  const [message] = pending.messages;
  expect(message.text).toBe("Résume le point.");
  expect(message.attachments).toHaveLength(1);
  const file = message.attachments[0];
  expect(file.name).toBe("entretien.txt");
  expect(
    (await createAttachmentRoutes(database, auth(other)).request(`/${file.id}`))
      .status,
  ).toBe(404);
  await expect(queue.list(other.id, channelId)).rejects.toMatchObject({
    status: 404,
  });
  const claims = await Promise.all([
    queue.claim(owner.id, channelId),
    queue.claim(owner.id, channelId),
  ]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  const channel = await store.get(owner, channelId);
  const claim = claims.find((entry) => entry !== null);
  if (!claim || !channel) throw new Error("Premier message absent.");
  await markAttachmentsSent(
    database,
    { actorId: owner.id, threadId: channel.threadId },
    [file.id],
  );
  await queue.settle(owner.id, channelId, claim.messageId);
  // Même après l'envoi définitif, la perte de l'accusé ne réinsère pas la demande.
  expect((await send(owner, pick)).status).toBe(200);
  expect(
    (await send(owner, (form) => form.set("text", "Autre demande"))).status,
  ).toBe(409);
  expect((await queue.list(owner.id, channelId)).messages).toHaveLength(0);
  expect((await store.list(owner)).channels).toHaveLength(1);
});

// #1303. Vérifier la requête reçue par le fournisseur, y compris les outils
// ajoutés après la sélection par le navigateur et le runtime.
const vtt = "WEBVTT\n\n00:01.000 --> 00:04.000\nLe vote est reporté.";
const srt = "1\n00:00:01,000 --> 00:00:04,000\nLe vote est reporté.";
/**
 * #1403. Une transcription plus longue que le plafond d'une pièce jointe : sa première lecture
 * s'arrête au plafond. Son premier brouillon reste sans application, mais il a l'outil qui en lit la
 * suite (`read_attached_text`), et lui seul.
 */
const longue = `${srt}${Array.from(
  { length: 1200 },
  (_, index) =>
    `\n\n${index + 2}\n00:${String(Math.floor(index / 10) % 60).padStart(2, "0")}:00,000 --> 00:${String(Math.floor(index / 10) % 60).padStart(2, "0")}:05,000\nLe comité examine la mesure ${index + 2} et note la suite à donner, sans rien décider.`,
).join("")}\n`;
/**
 * #1504. Un export Markdown de Transcripts, au format exact de `buildTranscriptMarkdown` : son premier
 * brouillon part sans outils, joint en `.md` comme en `.txt`. Un programme de journée, aux heures en
 * gras, n'en est pas un : son tour garde ses outils.
 */
const exportTranscripts = [
  "# Conseil du 12 mars",
  "**00:05 · Participant 1** Bonjour à tous.",
  "**01:27 · Participant 2** Le vote est reporté.",
  "**01:02:03 · Participant 1** Merci, la séance est levée.",
].join("\n\n");
const programme = [
  "# Programme",
  "**09:00 · Accueil** Café.",
  "**10:00 · Séance** Le vote est reporté.",
].join("\n\n");
for (const [nom, contenu, texte, brouillon, voie] of [
  ["conseil.vtt", vtt, MINUTES_REQUEST_FR, true],
  ["conseil.md", exportTranscripts, MINUTES_REQUEST_FR, true],
  ["conseil.txt", exportTranscripts, MINUTES_REQUEST_EN, true],
  ["programme.md", programme, MINUTES_REQUEST_FR, false],
  ["conseil.srt", srt, MINUTES_REQUEST_EN, true],
  // #1292. Un onglet ouvert avant la mise à jour insère encore l'ancienne demande.
  ["ancien.vtt", vtt, PREVIOUS_MINUTES_REQUESTS[0] ?? "", true],
  ["file.vtt", vtt, MINUTES_REQUEST_FR, true, "file"],
  ["routine.vtt", vtt, MINUTES_REQUEST_FR, false, "routine"],
  ["groupe.vtt", vtt, MINUTES_REQUEST_FR, false, "groupe"],
  ["notes.txt", vtt, MINUTES_REQUEST_FR, false],
  ["comite-long.srt", longue, MINUTES_REQUEST_FR, true],
  [
    "conseil.vtt",
    vtt,
    `${MINUTES_REQUEST_FR} Cherche aussi le dernier compte rendu.`,
    false,
  ],
] as const) {
  test(`#1303, ${nom}, ${brouillon ? "brouillon seul" : "outils disponibles"}`, async () => {
    const { owner, other, bot, send } = await setup();
    const response = await send(owner, (form) => {
      form.set("text", texte);
      form.set(
        "file",
        new File([contenu], nom, {
          type: nom.endsWith(".md") ? "text/markdown" : "text/plain",
        }),
      );
    });
    expect(response.status).toBe(201);
    const { channelId } = (await response.json()) as { channelId: string };
    const channel = await store.get(owner, channelId);
    const [message] = (await queue.list(owner.id, channelId)).messages;
    if (!channel || !message) throw new Error("Premier message absent.");
    if (voie === "groupe")
      await database
        .insert(channelMemberships)
        .values({ userId: other.id, channelId });
    const endpoint = startOpenAICompatibleEndpoint();
    const adresse = process.env.OPENAI_BASE_URL;
    try {
      process.env.OPENAI_BASE_URL = endpoint.baseUrl;
      const resolver = createActorAgentResolver({
        model,
        loadAgents: async () => [
          {
            id: bot.id,
            name: bot.name,
            type: "built_in",
            systemPrompt: "Rédige.",
          },
        ],
        resolveModelApiKey: async () => "synthetic-key",
        loadAttachmentForActor: (id) => loadActorAttachment(database, id),
        loadToolsForActor: () => async () => [
          {
            ref: "docs/search",
            name: "mcp__docs__search",
            description: "Rechercher un document",
            parameters: z.object({}),
            execute: async () => "ok",
          },
        ],
        reactionsForActor: () => () => ({
          surLeLanceur: true,
          poser: async () => "posee",
        }),
      });
      // Si l'onglet est fermé, queueTurn remet le même message au lanceur
      // avec PERSON_INITIATOR, sans la marque du navigateur. Une routine
      // portant les mêmes mots reste un tour ordinaire avec ses outils.
      const serveur = voie === "file" || voie === "routine";
      const agent = serveur
        ? await constructeurDuTour({
            actorFor: async () => owner,
            resolveAgentForActor: resolver.resolveAgentForActor,
          })({
            ownerUserId: owner.id,
            agentId: bot.id,
            initiator:
              voie === "file"
                ? PERSON_INITIATOR
                : { kind: "routine", id: randomUUID() },
          })
        : (
            await resolver.resolveAgentForActor(owner, bot.id, {
              holdsTools: isAskedRun,
            })
          ).clone();
      agent.threadId = channel.threadId;
      const demander = () =>
        agent.runAgent({
          runId: randomUUID(),
          forwardedProps: serveur ? {} : { [ASKED_RUN]: true },
          tools: [
            {
              name: "ouvrir",
              description: "Ouvrir",
              parameters: { type: "object", properties: {} },
            },
          ],
        });
      agent.addMessage({
        id: message.id,
        role: "user",
        content: turnContent(message.text, message.attachments),
      });
      await demander();
      expect(endpoint.requests).toHaveLength(1);
      expect(JSON.stringify(endpoint.conversations[0])).toContain(
        "Le vote est reporté.",
      );
      if (brouillon) {
        // #1403. Le brouillon d'une transcription coupée n'a que l'outil qui lit sa suite, à côté
        // des deux outils d'état que le runtime ajoute à tout tour qui n'est pas réponse seule.
        expect(endpoint.requests[0]?.tools).toEqual(
          contenu.length > MAX_EXTRACTED_CHARACTERS
            ? ["read_attached_text", ...RUNTIME_STATE_TOOLS]
            : [],
        );
        agent.addMessage({
          id: randomUUID(),
          role: "user",
          content: "Recherche le dernier compte rendu.",
        });
        await demander();
        expect(endpoint.requests).toHaveLength(2);
      }
      expect(endpoint.requests.at(-1)?.tools).toEqual(
        expect.arrayContaining([
          "mcp__docs__search",
          "ouvrir",
          "react_to_message",
        ]),
      );
      // #1403. La transcription coupée dit comment lire la suite, avec l'outil que le tour a.
      if (contenu.length > MAX_EXTRACTED_CHARACTERS) {
        expect(endpoint.requests[0]?.tools).toContain("read_attached_text");
        expect(JSON.stringify(endpoint.conversations[0])).toContain(
          "To read the rest, call read_attached_text with attachmentId ",
        );
      }
    } finally {
      if (adresse === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = adresse;
      await endpoint.stop();
    }
  }, 15_000);
}

test("seul un premier envoi déplace le pointeur du sujet en cours, jamais sa reprise", async () => {
  const { owner, bot, send } = await setup();
  const first = await send();
  expect(first.status).toBe(201);
  const { channelId } = (await first.json()) as { channelId: string };
  // Sans pointeur, currentSubject se rabattrait sur le dernier sujet créé.
  expect(await store.subjectPointer(owner, bot.id)).toBe(channelId);

  const next = await send(owner, (form) => form.set("requestId", randomUUID()));
  expect(next.status).toBe(201);
  const { channelId: newer } = (await next.json()) as { channelId: string };
  expect(newer).not.toBe(channelId);
  expect(await store.subjectPointer(owner, bot.id)).toBe(newer);

  const retry = await send();
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ channelId });
  expect(await store.subjectPointer(owner, bot.id)).toBe(newer);
});

test("une session remplacée, un collègue privé ou un accès retiré pendant la lecture refusent le dépôt", async () => {
  const { owner, other, bot, send, none } = await setup();
  expect((await send(other)).status).toBe(403);
  expect((await send(other, (f) => f.set("owner", other.id))).status).toBe(404);
  expect(
    (
      await send(owner, undefined, async (actor, id) => {
        const was = await profiles.get(actor, id);
        await database
          .update(agentProfiles)
          .set({ deletedAt: new Date() })
          .where(eq(agentProfiles.agentId, bot.id));
        return was;
      })
    ).status,
  ).toBe(404);
  await none();
});

test("une pièce invalide, un PDF chiffré, un modèle refusé ou un échec de mise en file ne laissent rien", async () => {
  const { owner, send, none } = await setup();
  expect(
    (
      await send(owner, (f) =>
        f.append("file", new File(["second"], "deux.txt")),
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await send(owner, (f) =>
        f.set(
          "file",
          new File(["pas un PDF"], "faux.pdf", { type: "application/pdf" }),
        ),
      )
    ).status,
  ).toBe(415);
  const protectedPdf = await send(owner, (f) =>
    f.set(
      "file",
      new File(
        [new Uint8Array(pdfFixtures.passwordProtected())],
        "bloque.pdf",
        { type: "application/pdf" },
      ),
    ),
  );
  expect(protectedPdf.status).toBe(422);
  const refusal = (await protectedPdf.json()) as {
    code: string;
    params: unknown;
  };
  expect(readPersonMessage(refusal.code, refusal.params, "fr")).toContain(
    "mot de passe",
  );
  expect((await send(owner, (f) => f.set("model", "absent"))).status).toBe(400);
  expect(
    (await send(owner, (f) => f.set("text", "a".repeat(MAX_QUEUED_TEXT + 1))))
      .status,
  ).toBe(400);
  await none();
});

test("première pièce scannée : la reprise ne renvoie pas le PDF au service OCR", async () => {
  const { owner, send, created } = await setup();
  const scanned = new File(
    [new Uint8Array(pdfFixtures.scanned())],
    "scanne.pdf",
    { type: "application/pdf" },
  );
  const pick = (form: FormData) => form.set("file", scanned);
  let calls = 0;
  const unset = installPdfOcr(async () =>
    ++calls === 1
      ? {
          ok: true,
          value: {
            text: "Copie lisible",
            pages: 1,
            pagesRead: 1,
            truncated: false,
          },
        }
      : { ok: false, reason: "ocr-failed" },
  );
  try {
    expect(
      (
        await send(owner, (f) => {
          pick(f);
          f.set("model", "absent");
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(owner, (f) => {
          pick(f);
          f.set("text", "x".repeat(MAX_QUEUED_TEXT + 1));
        })
      ).status,
    ).toBe(400);
    expect(calls).toBe(0);
    const responses = await Promise.all([send(owner, pick), send(owner, pick)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    expect((await send(owner, pick)).status).toBe(200);
    expect(
      (
        await send(owner, (f) => {
          pick(f);
          f.set("text", "autre");
        })
      ).status,
    ).toBe(409);
    expect(created).toHaveLength(1);
    expect(calls).toBe(1);
  } finally {
    unset();
  }
});

/**
 * #2083. Une réunion de deux heures exportée de Teams : un identifiant, un horaire et un nom pour chaque
 * bout de phrase. Huit étapes n'en lisaient que 253 000 caractères : la fin manquait au brouillon.
 */
const exportTeams = (passages: number, fin: string) =>
  `WEBVTT\n\n${Array.from({ length: passages }, (_, index) => {
    const s = index * 3;
    const heure = (t: number) =>
      [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
    const mots =
      index === passages - 1
        ? fin
        : `le comité examine la mesure ${index + 1} et`;
    return `4f1c2a90-7b3e-4d52-9c11-0a6f5e2d8b77/${index}-0\n${heure(s)}.140 --> ${heure(s + 2)}.900\n<v Claire Vasseur>${mots}</v>`;
  }).join("\n\n")}\n`;

/** Un modèle qui suit chaque note de reprise, puis répond : ce qu'il a reçu, étape par étape. */
function modeleQuiLitLaSuite(memoire = Number.POSITIVE_INFINITY) {
  const recus: { texte: string; outils: number }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as {
        messages: { content: unknown }[];
        tools?: unknown[];
      };
      const texte = JSON.stringify(body.messages.at(-1)?.content);
      recus.push({ texte, outils: body.tools?.length ?? 0 });
      if (JSON.stringify(body.messages).length > memoire)
        return Response.json(
          {
            error: {
              message:
                "This model's maximum context length is 128000 tokens. However, your messages resulted in 141210 tokens.",
              type: "invalid_request_error",
              param: "messages",
              code: "context_length_exceeded",
            },
          },
          { status: 400 },
        );
      const suite =
        /call read_attached_text with attachmentId ([0-9a-f-]{36}) and startLine (\d+)/.exec(
          texte,
        );
      const delta =
        suite && body.tools?.length
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${recus.length}`,
                  type: "function",
                  function: {
                    name: "read_attached_text",
                    arguments: JSON.stringify({
                      attachmentId: suite[1],
                      startLine: Number(suite[2]),
                    }),
                  },
                },
              ],
            }
          : { content: "Brouillon." };
      const morceau = (d: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: d, finish_reason: finish }] })}\n\n`;
      return new Response(
        `${morceau({ role: "assistant", ...delta }, null)}${morceau({}, "tool_calls" in delta ? "tool_calls" : "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return {
    recus,
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    stop: () => server.stop(true),
  };
}

/** Le premier brouillon d'un export Teams, par le vrai tour, puis ce que le modèle a reçu. */
async function redigerDepuisTeams(
  contenu: string,
  memoire: number | undefined,
  verifier: (
    recus: readonly { texte: string; outils: number }[],
    refus: string | undefined,
  ) => void,
) {
  const { owner, bot, send } = await setup();
  const response = await send(owner, (form) => {
    form.set("text", MINUTES_REQUEST_FR);
    form.set("file", new File([contenu], "teams.vtt"));
  });
  expect(response.status).toBe(201);
  const { channelId } = (await response.json()) as { channelId: string };
  const channel = await store.get(owner, channelId);
  const [message] = (await queue.list(owner.id, channelId)).messages;
  if (!channel || !message) throw new Error("Premier message absent.");
  const endpoint = modeleQuiLitLaSuite(memoire);
  const adresse = process.env.OPENAI_BASE_URL;
  try {
    process.env.OPENAI_BASE_URL = endpoint.baseUrl;
    const agent = (
      await createActorAgentResolver({
        model,
        loadAgents: async () => [
          {
            id: bot.id,
            name: bot.name,
            type: "built_in",
            systemPrompt: "Rédige.",
          },
        ],
        resolveModelApiKey: async () => "synthetic-key",
        loadAttachmentForActor: (id) => loadActorAttachment(database, id),
      }).resolveAgentForActor(owner, bot.id, { holdsTools: isAskedRun })
    ).clone();
    agent.threadId = channel.threadId;
    agent.addMessage({
      id: message.id,
      role: "user",
      content: turnContent(message.text, message.attachments),
    });
    const refus = await agent
      .runAgent({
        runId: randomUUID(),
        forwardedProps: { [ASKED_RUN]: true },
      })
      .then(
        () => undefined,
        (error: unknown) => String(error),
      );
    verifier(endpoint.recus, refus);
  } finally {
    if (adresse === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = adresse;
    await endpoint.stop();
  }
}

const FIN_TEAMS = "TEMOIN-FIN, le budget du belvédère est rejeté.";
for (const [cas, passages, entiere] of [
  // Environ 330 000 caractères : au-delà de ce que huit étapes lisent.
  ["deux heures : lue jusqu'à la dernière phrase", 2600, true],
  // Environ 510 000 caractères : le plafond arrête la lecture, et la dernière réponse part sans outil.
  ["au-delà du plafond : la lecture s'arrête", 4000, false],
] as const) {
  test(`#2083, un export Teams, ${cas}`, async () => {
    const contenu = exportTeams(passages, FIN_TEAMS);
    expect(contenu.length).toBeGreaterThan(253_000);
    await redigerDepuisTeams(contenu, undefined, (recus, refus) => {
      expect(refus).toBeUndefined();
      expect(recus.some(({ texte }) => texte.includes("TEMOIN-FIN"))).toBe(
        entiere,
      );
      // Chaque lecture sert : la réponse suit la dernière, sans étape de plus.
      expect(recus.length).toBeGreaterThan(8);
      expect(recus.length).toBeLessThanOrEqual(
        draftSteps(Buffer.byteLength(contenu)),
      );
      // Au plafond, le serveur retire les outils et demande de dire ce qui manque.
      expect(recus.at(-1)?.texte.includes("last step")).toBe(!entiere);
    });
  }, 30_000);
}

test("#2083, trop long pour le modèle : la phrase dit de couper le fichier, et rien n'est relancé", async () => {
  await redigerDepuisTeams(
    exportTeams(2600, FIN_TEAMS),
    300_000,
    (recus, refus) => {
      expect(refus).toContain("this transcript is too long for the model");
      expect(refus).toContain("Split the file in two");
      // Un seul refus : la demande trop longue n'est ni répétée, ni reprise au début.
      expect(
        recus.filter(({ texte }) => texte.includes("startLine")).length,
      ).toBe(recus.length);
      expect(new Set(recus.map(({ texte }) => texte)).size).toBe(recus.length);
    },
  );
}, 30_000);

test("#2083, une transcription courte refusée par un modèle à petite mémoire reçoit le même conseil", async () => {
  const contenu = exportTeams(500, FIN_TEAMS);
  // Lue d'un coup : ce brouillon n'a aucun outil.
  expect(contenu.length).toBeLessThan(MAX_EXTRACTED_CHARACTERS);
  await redigerDepuisTeams(contenu, 20_000, (recus, refus) => {
    expect(recus).toHaveLength(1);
    expect(recus[0]?.outils).toBe(0);
    expect(refus).toContain("Split the file in two");
  });
}, 30_000);
