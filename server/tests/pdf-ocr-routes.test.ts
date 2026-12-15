// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un PDF scanné joint par la vraie route d'envoi, avec la base de test, quand l'OCR (#108) est posé :
 * accepté et lu pour le tour, ou refusé avec sa phrase et rien d'écrit en base. L'OCR est ici un faux,
 * posé par `installPdfOcr` ; l'adaptateur de Mistral est éprouvé dans `pdf-ocr.test.ts`.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readPersonMessage } from "@openbot/shared/person-messages";
import { eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { resolveAttachmentParts } from "../src/channels/attachment-parts";
import {
  createChannelAttachmentRoutes,
  loadAttachmentForTurn,
} from "../src/channels/attachments";
import { forgetPdfTexts, installPdfOcr } from "../src/channels/pdf-attachments";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import type { PdfOcr } from "../src/documents/pdf-ocr";
import { PDF_LIMITS, type PdfExtraction } from "../src/documents/pdf-text";
import { buildPdf, pdfFixtures } from "./fixtures/pdf";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `pdf-ocr-routes-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];
let uninstall: (() => void) | undefined;

afterEach(async () => {
  uninstall?.();
  uninstall = undefined;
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
    .values({ id: channelId, name: "OCR", description: "PDF scannés." });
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
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  const body = new FormData();
  body.set(
    "file",
    new File([new Uint8Array(bytes)], name, { type: "application/pdf" }),
  );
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

/** Un faux OCR qui rend `outcome` et compte ses appels. */
function fakeOcr(outcome: PdfExtraction) {
  const calls: number[] = [];
  const readers: Array<string | undefined> = [];
  const ocr: PdfOcr = async (_bytes, pages, reader) => {
    calls.push(pages);
    readers.push(reader);
    return outcome;
  };
  return { calls, readers, ocr };
}

describe("un PDF scanné joint, l'OCR posé", () => {
  test("accepté, et le texte de l'OCR sert au tour suivant sans nouvel appel", async () => {
    const { calls, readers, ocr } = fakeOcr({
      ok: true,
      value: {
        text: "[Page 1 sur 3]\nContrat signé le 3 mars.",
        pages: 3,
        pagesRead: 3,
        truncated: false,
      },
    });
    uninstall = installPdfOcr(ocr);
    const { userId, channelId } = await memberChannel();

    const response = await upload(
      userId,
      channelId,
      pdfFixtures.scanned(),
      "contrat-scanne.pdf",
    );
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(calls).toEqual([3]);
    // L'envoi passe par la voie de la personne qui joint le PDF.
    expect(readers).toEqual([userId]);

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
          metadata: { attachmentId: id, filename: "contrat-scanne.pdf" },
        },
      ],
      load,
    )) as Array<{ type: string; text: string }>;
    expect(part.text).toStartWith(
      "PDF joint « contrat-scanne.pdf » (3 pages) :",
    );
    expect(part.text).toContain("Contrat signé le 3 mars.");
    expect(calls).toEqual([3]);
  });

  const refusals: Array<{
    outcome: PdfExtraction;
    status: number;
    says: string;
  }> = [
    {
      outcome: { ok: false, reason: "ocr-failed" },
      status: 502,
      says: "leur lecture par OCR n'a pas abouti. Réessayez dans un instant",
    },
    {
      outcome: { ok: false, reason: "ocr-empty" },
      status: 422,
      says: "l'OCR n'y a trouvé aucun texte",
    },
    {
      outcome: { ok: false, reason: "busy" },
      status: 503,
      says: "Trop de PDF sont en cours de lecture",
    },
    // L'OCR arrêté par un 401 ou un 403 : la phrase le dit, pas celle de l'OCR coupé (#40).
    {
      outcome: { ok: false, reason: "ocr-stopped" },
      status: 503,
      says: "la lecture du texte dans les images (OCR) est arrêtée sur ce serveur",
    },
  ];

  for (const refused of refusals) {
    test(`${refused.outcome.ok ? "" : refused.outcome.reason} : ${refused.status}, « ${refused.says} », rien en base`, async () => {
      uninstall = installPdfOcr(fakeOcr(refused.outcome).ocr);
      const { userId, channelId } = await memberChannel();

      const response = await upload(
        userId,
        channelId,
        pdfFixtures.scanned(),
        "scan.pdf",
      );

      expect(response.status).toBe(refused.status);
      const body = (await response.json()) as {
        error: string;
        code: string;
        params: unknown;
      };
      // Escouade (#196) : `error` est en anglais, comme pour tous les codes ; la phrase française
      // est celle que l'interface lit au catalogue par le code.
      expect(body.error).toContain('"scan.pdf"');
      const french = readPersonMessage(body.code, body.params, "fr") ?? "";
      expect(french).toContain("« scan.pdf »");
      expect(french).toContain(refused.says);
      expect(await rowsIn(channelId)).toEqual([]);
    });
  }

  test("un PDF scanné de plus de 300 pages : 422, « il n'est pas confié à l'OCR », l'OCR pas appelé, rien en base", async () => {
    const { calls, ocr } = fakeOcr({ ok: false, reason: "ocr-failed" });
    uninstall = installPdfOcr(ocr);
    const { userId, channelId } = await memberChannel();
    const long = buildPdf({
      pages: Array.from({ length: PDF_LIMITS.maxPages + 1 }, () => ({
        kind: "image" as const,
      })),
    });

    const response = await upload(userId, channelId, long, "long-scan.pdf");

    expect(response.status).toBe(422);
    const body = (await response.json()) as { code: string; params: unknown };
    const french = readPersonMessage(body.code, body.params, "fr") ?? "";
    expect(french).toContain("« long-scan.pdf »");
    expect(french).toContain(
      "il n'est pas confié à la lecture du texte dans les images (OCR)",
    );
    expect(french).not.toContain("n'est pas disponible");
    expect(calls).toEqual([]);
    expect(await rowsIn(channelId)).toEqual([]);
  });

  test("un PDF qui a du texte est lu sur place : l'OCR n'est pas appelé", async () => {
    const { calls, ocr } = fakeOcr({ ok: false, reason: "ocr-failed" });
    uninstall = installPdfOcr(ocr);
    const { userId, channelId } = await memberChannel();

    const response = await upload(
      userId,
      channelId,
      pdfFixtures.text(),
      "cahier.pdf",
    );

    expect(response.status).toBe(201);
    expect(calls).toEqual([]);
  });
});
