// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MAX_QUEUED_TEXT } from "@openbot/shared/file-d-attente";
import { readPersonMessage } from "@openbot/shared/person-messages";
import { eq, inArray } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
  markAttachmentsSent,
} from "../src/channels/attachments";
import { createFileDAttente } from "../src/channels/file-d-attente";
import { createModelChoices } from "../src/channels/model-choice";
import { installPdfOcr } from "../src/channels/pdf-attachments";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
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
