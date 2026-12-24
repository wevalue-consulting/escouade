// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un PDF joint par la vraie route d'envoi, avec la base de test : ce qui est accepté, ce qui est
 * refusé et avec quelle phrase, ce qui est écrit en base, et comment le fichier est resservi.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { MAX_PDF_BYTES } from "@openbot/shared/attachments";
import { DOCUMENT_CUT_HEADER } from "@openbot/shared/document-cut";
import { readPersonMessage } from "@openbot/shared/person-messages";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { resolveAttachmentParts } from "../src/channels/attachment-parts";
import {
  createAttachmentRoutes,
  createChannelAttachmentRoutes,
  loadAttachmentForTurn,
} from "../src/channels/attachments";
import { forgetPdfTexts } from "../src/channels/pdf-attachments";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { buildPdf, pdfFixtures } from "./fixtures/pdf";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { fillPdfLane } from "./support/pdf-lane";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `pdf-routes-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];

afterEach(async () => {
  forgetPdfTexts();
  for (const id of createdChannelIds.splice(0)) {
    await database.delete(attachments).where(eq(attachments.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  for (const id of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, id));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function memberChannel() {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@example.test` });
  createdUserIds.push(userId);
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "PDF", description: "Pièces jointes PDF." });
  createdChannelIds.push(channelId);
  await database.insert(channelMemberships).values({ channelId, userId });
  return { userId, channelId };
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

async function upload(
  userId: string,
  channelId: string,
  bytes: Uint8Array,
  name: string,
  type = "application/pdf",
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  const body = new FormData();
  body.set("file", new File([new Uint8Array(bytes)], name, { type }));
  body.set("uploadGroup", randomUUID());
  return await routes.request(`http://test/${channelId}/attachments`, {
    method: "POST",
    body,
  });
}

async function rowsIn(channelId: string) {
  return await database
    .select({ id: attachments.id })
    .from(attachments)
    .where(eq(attachments.channelId, channelId));
}

describe("joindre un PDF", () => {
  test("un PDF texte est accepté, rangé sous son vrai type, et resservi en téléchargement", async () => {
    const { userId, channelId } = await memberChannel();
    const bytes = pdfFixtures.text();
    const response = await upload(userId, channelId, bytes, "cahier.pdf");

    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      id: string;
      mimeType: string;
      sizeBytes: number;
    };
    expect(created.mimeType).toBe("application/pdf");
    expect(created.sizeBytes).toBe(bytes.byteLength);

    // Resservi tel quel, mais jamais affiché dans la page : un PDF se télécharge.
    const fetches = new Hono<{ Variables: AppVariables }>();
    fetches.route("/", createAttachmentRoutes(database, signedInAs(userId)));
    const served = await fetches.request(`http://test/${created.id}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-disposition")).toStartWith(
      "attachment;",
    );
    expect(
      Buffer.compare(
        Buffer.from(await served.arrayBuffer()),
        Buffer.from(bytes),
      ),
    ).toBe(0);
  });

  test("ce qui n'a pas été lu d'un PDF se garde et se redit, sur la seule pièce autorisée (#2124)", async () => {
    const { userId, channelId } = await memberChannel();
    const autre = await memberChannel();
    const routes = createAttachmentRoutes(database, signedInAs(userId));
    const tiers = createAttachmentRoutes(database, signedInAs(autre.userId));
    const texte = { kind: "text" as const, lines: ["Compte rendu."] };
    for (const [bytes, attendu] of [
      [buildPdf({ pages: [texte] }), /^$/],
      [buildPdf({ pages: [texte, { kind: "image" }] }), /^pdf:2\/2;2$/],
      [pdfFixtures.long(), /^pdf:\d+\/\d+!$/],
    ] as const) {
      const response = await upload(userId, channelId, bytes, "rapport.pdf");
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      forgetPdfTexts();
      for (const method of ["HEAD", "GET"]) {
        const lu = await routes.request(`/${id}`, { method });
        expect(lu.headers.get(DOCUMENT_CUT_HEADER) ?? "").toMatch(attendu);
        const refus = await tiers.request(`/${id}`, { method });
        expect(refus.status).toBe(404);
        expect(refus.headers.has(DOCUMENT_CUT_HEADER)).toBe(false);
      }
      // Une valeur incohérente en base n'est jamais reprise dans l'en-tête.
      await database
        .update(attachments)
        .set({ spreadsheetCut: "pdf:9/2!" })
        .where(eq(attachments.id, id));
      const sonde = await routes.request(`/${id}`, { method: "HEAD" });
      expect(sonde.headers.has(DOCUMENT_CUT_HEADER)).toBe(false);
    }
  });

  test("un PDF annoncé sans type, ou comme texte, est reconnu à ses octets", async () => {
    const { userId, channelId } = await memberChannel();
    for (const type of ["", "text/plain", "application/octet-stream"]) {
      const response = await upload(
        userId,
        channelId,
        pdfFixtures.text(),
        "sans-type.pdf",
        type,
      );
      expect(response.status).toBe(201);
      expect(((await response.json()) as { mimeType: string }).mimeType).toBe(
        "application/pdf",
      );
    }
  });

  test("le texte lu à l'envoi sert au tour suivant, à travers le contrôle d'accès du tour", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      pdfFixtures.text(),
      "cahier.pdf",
    );
    const { id } = (await response.json()) as { id: string };

    const load = (attachmentId: string) =>
      loadAttachmentForTurn(
        database,
        { actorId: userId, threadId: channelId },
        attachmentId,
      );
    const [part] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${id}`,
            mimeType: "application/pdf",
          },
          metadata: { attachmentId: id, filename: "cahier.pdf" },
        },
      ],
      load,
    )) as Array<{ type: string; text: string }>;
    expect(part.type).toBe("text");
    expect(part.text).toStartWith("PDF joint « cahier.pdf » (2 pages) :");
    expect(part.text).toContain("Le prestataire livre un rapport d'étape.");
  });

  test("le cache chaud ne dispense pas du contrôle d'accès : un non-membre n'a pas le texte", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      pdfFixtures.text(),
      "cahier.pdf",
    );
    const { id } = (await response.json()) as { id: string };
    // L'envoi vient de lire le PDF : son texte est en cache, sous cet identifiant.

    const outsider = `${prefix}-user-${randomUUID()}`;
    await database
      .insert(users)
      .values({ id: outsider, email: `${outsider}@example.test` });
    createdUserIds.push(outsider);
    const part = {
      type: "document",
      source: {
        type: "url",
        value: `/api/attachments/${id}`,
        mimeType: "application/pdf",
      },
      metadata: { attachmentId: id, filename: "cahier.pdf" },
    };
    const loadAs = (actorId: string) => (attachmentId: string) =>
      loadAttachmentForTurn(
        database,
        { actorId, threadId: channelId },
        attachmentId,
      );

    await expect(
      resolveAttachmentParts([part], loadAs(outsider)),
    ).rejects.toThrow("could not be loaded");
    const [note] = (await resolveAttachmentParts(
      [part],
      loadAs(outsider),
      "note",
    )) as Array<{ type: string; text: string }>;
    expect(note.text).toBe('[attachment "cahier.pdf" is no longer available]');
    expect(note.text).not.toContain("Le prestataire");
  });
});

describe("les PDF refusés à l'envoi, chacun avec sa phrase, et rien d'écrit en base", () => {
  const cases = [
    {
      name: "scanne.pdf",
      bytes: () => pdfFixtures.scanned(),
      status: 422,
      says: "ce PDF ne contient que des images",
    },
    {
      name: "secret.pdf",
      bytes: () => pdfFixtures.passwordProtected(),
      status: 422,
      says: "protégé par un mot de passe",
    },
    {
      name: "verrouille.pdf",
      bytes: () => pdfFixtures.copyProtected(),
      status: 422,
      says: "interdit la copie du texte",
    },
    {
      name: "abime.pdf",
      bytes: () => pdfFixtures.malformed(),
      status: 422,
      says: "endommagé ou mal formé",
    },
    {
      name: "enorme.pdf",
      bytes: () => {
        const big = new Uint8Array(MAX_PDF_BYTES + 1);
        big.set(new TextEncoder().encode("%PDF-1.7\n"));
        return big;
      },
      status: 413,
      says: "dépasse la limite de 8 Mo pour un PDF",
    },
    {
      name: "faux.pdf",
      bytes: () => new TextEncoder().encode("Je ne suis pas un PDF."),
      status: 415,
      says: "n'est pas un PDF",
    },
  ];

  for (const refused of cases) {
    test(`${refused.name} : ${refused.status}, « ${refused.says} »`, async () => {
      const { userId, channelId } = await memberChannel();
      const response = await upload(
        userId,
        channelId,
        refused.bytes(),
        refused.name,
      );

      expect(response.status).toBe(refused.status);
      const { error, code, params } = (await response.json()) as {
        error: string;
        code: string;
        params: { name: string };
      };
      // Escouade (#196) : `error` est en anglais, comme pour tous les codes ; la phrase française
      // est celle que l'interface lit au catalogue par le code.
      expect(error).toContain(`"${refused.name}"`);
      const french = readPersonMessage(code, params, "fr") ?? "";
      expect(french).toContain(`« ${refused.name} »`);
      expect(french).toContain(refused.says);
      // Escouade (#187) : le code du refus, que l'interface dit dans sa langue.
      expect(code).toStartWith("attachment.pdf_");
      expect(params.name).toBe(refused.name);
      expect(await rowsIn(channelId)).toEqual([]);
    });
  }

  test("un fichier nommé .pdf mais annoncé sans type, sans signature, est refusé comme « pas un PDF »", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      new Uint8Array([0x00, 0xff, 0x13, 0x37]),
      "rapport.pdf",
      "",
    );
    expect(response.status).toBe(415);
    const body = (await response.json()) as { code: string; params: unknown };
    expect(readPersonMessage(body.code, body.params, "fr")).toContain(
      "n'est pas un PDF",
    );
  });
});

describe("la voie de la personne, à l'envoi", () => {
  test(
    "ses lectures remplissent sa voie : son envoi suivant reçoit 503, celui d'une autre personne passe",
    async () => {
      // La route nomme la personne qui envoie (`reader: actor.id`). Sans elle, l'envoi entrerait
      // directement dans la file commune, et une personne seule pourrait la remplir.
      const alice = await memberChannel();
      const bob = await memberChannel();
      const held = fillPdfLane(alice.userId);
      try {
        const [hers, his] = await Promise.all([
          upload(
            alice.userId,
            alice.channelId,
            pdfFixtures.text(),
            "cahier.pdf",
          ),
          upload(bob.userId, bob.channelId, pdfFixtures.text(), "cahier.pdf"),
        ]);
        expect(hers.status).toBe(503);
        const body = (await hers.json()) as { code: string; params: unknown };
        expect(readPersonMessage(body.code, body.params, "fr")).toContain(
          "Trop de PDF sont en cours de lecture",
        );
        expect(await rowsIn(alice.channelId)).toEqual([]);
        expect(his.status).toBe(201);
      } finally {
        await held;
      }
    },
    { timeout: 30_000 },
  );
});
