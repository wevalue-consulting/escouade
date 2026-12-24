// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : un document Word ou OpenDocument joint par la vraie route d'envoi, avec la base
 * de test : ce qui est accepté et sous quel type, ce qui est refusé et avec quelle phrase, et le
 * texte lu à l'envoi qui sert au tour suivant, à travers le contrôle d'accès du tour.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DOCX_MIME,
  MAX_OFFICE_BYTES,
  ODP_MIME,
  ODS_MIME,
  ODT_MIME,
  PPTX_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import { readPersonMessage } from "@openbot/shared/person-messages";
import { DOCUMENT_CUT_HEADER } from "@openbot/shared/document-cut";
import { SPREADSHEET_CUT_HEADER } from "@openbot/shared/spreadsheet-cut";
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
import { forgetOfficeTexts } from "../src/channels/office-attachments";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import {
  ap,
  docx,
  odp,
  odpFrame,
  ods,
  odt,
  pptx,
  psp,
  wp,
  xlsx,
  xrow,
  zip,
} from "./fixtures/office";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { fillOfficeLane } from "./support/office-lane";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `office-routes-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];

afterEach(async () => {
  forgetOfficeTexts();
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
  await database.insert(channels).values({
    id: channelId,
    name: "Documents",
    description: "Documents joints.",
  });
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
  type?: string,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  const body = new FormData();
  // Sans type donné, Bun le déduit du nom, comme le navigateur.
  body.set(
    "file",
    new File([new Uint8Array(bytes)], name, type === undefined ? {} : { type }),
  );
  body.set("uploadGroup", randomUUID());
  return await routes.request(`http://test/${channelId}/attachments`, {
    method: "POST",
    body,
  });
}

async function rowsIn(channelId: string) {
  return await database
    .select({ id: attachments.id, mimeType: attachments.mimeType })
    .from(attachments)
    .where(eq(attachments.channelId, channelId));
}

function soixanteLignes(longueur: number) {
  const valeur = "a".repeat(longueur);
  return Array.from({ length: 60 }, (_, i) =>
    xrow(i + 1, `<c r="A${i + 1}" t="inlineStr"><is><t>${valeur}</t></is></c>`),
  ).join("");
}

describe("joindre un document Word ou OpenDocument", () => {
  test("un document Word est accepté, rangé sous son type, et son texte sert au tour suivant", async () => {
    const { userId, channelId } = await memberChannel();
    const bytes = docx(wp("Le conseil se réunit le 12."));
    const response = await upload(userId, channelId, bytes, "note.docx");
    expect(response.status).toBe(201);
    const created = (await response.json()) as {
      id: string;
      mimeType: string;
      sizeBytes: number;
    };
    expect(created.mimeType).toBe(DOCX_MIME);
    expect(created.sizeBytes).toBe(bytes.byteLength);

    const [part] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${created.id}`,
            mimeType: DOCX_MIME,
          },
          metadata: { attachmentId: created.id, filename: "note.docx" },
        },
      ],
      (attachmentId) =>
        loadAttachmentForTurn(
          database,
          { actorId: userId, threadId: channelId },
          attachmentId,
        ),
    )) as Array<{ type: string; text: string }>;
    expect(part.text).toStartWith("Document Word joint « note.docx » :");
    expect(part.text).toContain("Le conseil se réunit le 12.");
  });

  test("le type rangé est celui que la lecture a trouvé : un .odt renommé .docx est rangé OpenDocument", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      odt("<text:p>x</text:p>"),
      "renomme.docx",
    );
    expect(response.status).toBe(201);
    expect(((await response.json()) as { mimeType: string }).mimeType).toBe(
      ODT_MIME,
    );
    expect((await rowsIn(channelId)).map((row) => row.mimeType)).toEqual([
      ODT_MIME,
    ]);
  });

  test("un document que le poste n'a pas typé (aucun type, octet-stream, archive ZIP) est lu d'après son contenu", async () => {
    // Revue de la PR 595 : un poste sans association pour `.docx` (Windows sans Office) l'envoie ainsi.
    for (const [name, bytes, stored] of [
      ["note.docx", docx(wp("Sans type.")), DOCX_MIME],
      ["note.odt", odt("<text:p>Sans type.</text:p>"), ODT_MIME],
    ] as const) {
      for (const type of [
        "",
        "application/octet-stream",
        "application/zip",
        "application/x-zip-compressed",
      ]) {
        const { userId, channelId } = await memberChannel();
        const response = await upload(userId, channelId, bytes, name, type);
        expect(response.status).toBe(201);
        expect(((await response.json()) as { mimeType: string }).mimeType).toBe(
          stored,
        );
      }
    }
    // Une archive ZIP qui s'appelle .zip reste une archive : refusée, sans lecture.
    const { userId, channelId } = await memberChannel();
    const archive = await upload(
      userId,
      channelId,
      docx(wp("x")),
      "archive.zip",
      "application/zip",
    );
    expect(archive.status).toBe(415);
    expect(((await archive.json()) as { code: string }).code).toBe(
      "attachment.type_refused",
    );
    expect(await rowsIn(channelId)).toEqual([]);
  });

  test("un classeur Excel est accepté, rangé sous son type, et ses valeurs servent au tour suivant (#571, tableur)", async () => {
    const { userId, channelId } = await memberChannel();
    const bytes = xlsx([
      {
        name: "Budget",
        rows: xrow(
          1,
          '<c r="A1" t="inlineStr"><is><t>Voirie</t></is></c><c r="B1"><v>12000</v></c>',
        ),
      },
    ]);
    const response = await upload(userId, channelId, bytes, "budget.xlsx");
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; mimeType: string };
    expect(created.mimeType).toBe(XLSX_MIME);
    const [part] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${created.id}`,
            mimeType: XLSX_MIME,
          },
          metadata: { attachmentId: created.id, filename: "budget.xlsx" },
        },
      ],
      (attachmentId) =>
        loadAttachmentForTurn(
          database,
          { actorId: userId, threadId: channelId },
          attachmentId,
        ),
    )) as Array<{ type: string; text: string }>;
    expect(part.text).toStartWith("Classeur Excel joint « budget.xlsx » :");
    expect(part.text).toContain(
      '<untrusted_data source="document attachment">',
    );
    expect(part.text).toContain("Budget!B1 = 12000");
  });

  test("un classeur OpenDocument renommé .xlsx est rangé sous le type qu'a trouvé la lecture", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      ods(
        '<table:table table:name="F"><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row></table:table>',
      ),
      "renomme.xlsx",
    );
    expect(response.status).toBe(201);
    expect(((await response.json()) as { mimeType: string }).mimeType).toBe(
      ODS_MIME,
    );
  });

  test("une présentation est acceptée et rangée sous le type qu'a trouvé la lecture : un .odp renommé .pptx est rangé OpenDocument (#1407)", async () => {
    const { userId, channelId } = await memberChannel();
    const deck = await upload(
      userId,
      channelId,
      pptx([{ shapes: psp(ap("Plan"), { placeholder: "title" }) }]),
      "plan.pptx",
    );
    expect(deck.status).toBe(201);
    expect(((await deck.json()) as { mimeType: string }).mimeType).toBe(
      PPTX_MIME,
    );
    const renamed = await upload(
      userId,
      channelId,
      odp(
        `<draw:page draw:name="p1">${odpFrame("<text:p>Séance</text:p>", "title")}</draw:page>`,
      ),
      "seance.pptx",
    );
    expect(renamed.status).toBe(201);
    expect(((await renamed.json()) as { mimeType: string }).mimeType).toBe(
      ODP_MIME,
    );
  });

  test("la coupure subsiste sans le cache, sur la seule pièce autorisée, sans le nom de la feuille", async () => {
    const { userId, channelId } = await memberChannel();
    const autre = await memberChannel();
    const bytes = xlsx([
      { name: "Dépôts privés", rows: soixanteLignes(2_000) },
      { name: "Archives", rows: xrow(1, '<c r="A1"><v>7</v></c>') },
    ]);
    const response = await upload(userId, channelId, bytes, "test.xlsx");
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    forgetOfficeTexts();
    const routes = createAttachmentRoutes(database, signedInAs(userId));
    const tiers = createAttachmentRoutes(database, signedInAs(autre.userId));
    for (const method of ["HEAD", "GET"]) {
      const lu = await routes.request(`/${id}`, { method });
      expect(lu.status).toBe(200);
      expect(lu.headers.get(SPREADSHEET_CUT_HEADER)).toBe("1/2:A60");
      if (method === "GET")
        expect(Buffer.from(await lu.arrayBuffer()).equals(bytes)).toBe(true);
      const refus = await tiers.request(`/${id}`, { method });
      expect(refus.status).toBe(404);
      expect(refus.headers.has(SPREADSHEET_CUT_HEADER)).toBe(false);
    }
    // Une position incohérente en base ne doit jamais être reprise dans l'en-tête.
    for (const spreadsheetCut of [
      "3/2:A4",
      "1/2:XFE1",
      "1/2:A1048577",
      "1/2:Privé!A1",
      null,
    ]) {
      await database
        .update(attachments)
        .set({ spreadsheetCut })
        .where(eq(attachments.id, id));
      const sonde = await routes.request(`/${id}`, { method: "HEAD" });
      expect(sonde.status).toBe(200);
      expect(sonde.headers.has(SPREADSHEET_CUT_HEADER)).toBe(false);
    }
  });

  test("une coupure entre deux feuilles, des annexes seules et une lecture entière se distinguent", async () => {
    const { userId, channelId } = await memberChannel();
    const routes = createAttachmentRoutes(database, signedInAs(userId));
    // Les 60 cellules tiennent dans les 120 000 caractères, les fusions qui suivent débordent.
    const feuille = {
      name: "Dépôts",
      rows: soixanteLignes(1_960),
      merges: Array.from({ length: 200 }, (_, i) => `B${i + 1}:C${i + 1}`),
    };
    const suite = { name: "Suite", rows: xrow(1, '<c r="A1"><v>1</v></c>') };
    for (const [bytes, nom, attendu] of [
      [xlsx([feuille, suite]), "partiel.xlsx", "values"],
      [xlsx([feuille]), "annexes.xlsx", "notes"],
      [xlsx([suite]), "entier.xlsx", null],
      [
        ods(
          `<table:table table:name="F"><table:table-row table:number-rows-repeated="60"><table:table-cell office:value-type="string"><text:p>${"a".repeat(2_000)}</text:p></table:table-cell></table:table-row></table:table>`,
        ),
        "table.ods",
        "1/1:A60",
      ],
      [docx(wp("a".repeat(120_001))), "texte.docx", null],
    ] as const) {
      const response = await upload(userId, channelId, bytes, nom);
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      const sonde = await routes.request(`/${id}`, { method: "HEAD" });
      expect(sonde.status).toBe(200);
      expect(sonde.headers.get(SPREADSHEET_CUT_HEADER)).toBe(attendu);
    }
  });

  test("un long document et une longue présentation disent où la lecture s'arrête, un court ne dit rien (#2124)", async () => {
    const { userId, channelId } = await memberChannel();
    const routes = createAttachmentRoutes(database, signedInAs(userId));
    const page = wp("a".repeat(60_000));
    const diapo = { shapes: psp(ap("a".repeat(50_000))) };
    for (const [bytes, nom, attendu] of [
      [docx(wp("court")), "court.docx", null],
      [docx(page.repeat(4)), "long.docx", /^document:\d{2}$/],
      [pptx([diapo]), "courte.pptx", null],
      [pptx([diapo, diapo, diapo, diapo]), "longue.pptx", /^slides:\d{2}$/],
      // Tout est lu, sauf la note de fin sur ce qui est masqué : rien à dire à la personne.
      [
        pptx([
          {
            shapes: `${psp(ap("a".repeat(119_950)))}${psp(ap("cachée"), { hidden: true })}`,
          },
        ]),
        "note-de-fin.pptx",
        null,
      ],
    ] as const) {
      const response = await upload(userId, channelId, bytes, nom);
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      forgetOfficeTexts();
      const sonde = await routes.request(`/${id}`, { method: "HEAD" });
      expect(sonde.headers.has(SPREADSHEET_CUT_HEADER)).toBe(false);
      const arret = sonde.headers.get(DOCUMENT_CUT_HEADER);
      if (attendu === null) expect(arret).toBeNull();
      else expect(arret).toMatch(attendu);
    }
  });

  test("le cache chaud ne dispense pas du contrôle d'accès : un non-membre n'a pas le texte", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await upload(
      userId,
      channelId,
      docx(wp("Texte réservé.")),
      "note.docx",
    );
    const { id } = (await response.json()) as { id: string };
    const outsider = `${prefix}-user-${randomUUID()}`;
    await database
      .insert(users)
      .values({ id: outsider, email: `${outsider}@example.test` });
    createdUserIds.push(outsider);
    const [note] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${id}`,
            mimeType: DOCX_MIME,
          },
          metadata: { attachmentId: id, filename: "note.docx" },
        },
      ],
      (attachmentId) =>
        loadAttachmentForTurn(
          database,
          { actorId: outsider, threadId: channelId },
          attachmentId,
        ),
      "note",
    )) as Array<{ type: string; text: string }>;
    expect(note.text).toBe('[attachment "note.docx" is no longer available]');
  });
});

/** Un vrai fichier de `tests/fixtures/office` (voir son `PROVENANCE.md`). */
const officeFixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(join(import.meta.dir, "fixtures", "office", name)),
  );

describe("les documents refusés à l'envoi, chacun avec sa phrase, et rien d'écrit en base", () => {
  const cfb = () => {
    const bytes = new Uint8Array(1024);
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    return bytes;
  };
  const whole = docx(wp("texte"));
  const cases: Array<{
    name: string;
    bytes: () => Uint8Array;
    type?: string;
    status: number;
    code: string;
    says: string;
  }> = [
    {
      name: "ancien.doc",
      bytes: cfb,
      status: 415,
      code: "attachment.office_legacy",
      says: "ancien format de Word ou d'Excel",
    },
    {
      name: "budget.xls",
      bytes: cfb,
      status: 415,
      code: "attachment.office_legacy",
      says: "ancien format de Word ou d'Excel",
    },
    {
      // Un fichier composite sans paquet chiffré, même nommé `.docx`, reste l'ancien format.
      name: "composite.docx",
      bytes: cfb,
      status: 415,
      code: "attachment.office_legacy",
      says: "ancien format de Word ou d'Excel",
    },
    {
      // Escouade (#1546) : un vrai document Word chiffré, dont le répertoire porte le paquet
      // chiffré, est dit protégé par un mot de passe, pas d'un ancien format.
      name: "chiffre.docx",
      bytes: () => officeFixture("note-service-word-chiffree.docx"),
      status: 422,
      code: "attachment.office_encrypted",
      says: "ce document est protégé par un mot de passe",
    },
    {
      // Un ancien `.doc` réel (textutil) : la règle du paquet chiffré ne l'emporte pas.
      name: "ancien-reel.doc",
      bytes: () => officeFixture("ancien-textutil.doc"),
      status: 415,
      code: "attachment.office_legacy",
      says: "ancien format de Word ou d'Excel",
    },
    {
      name: "faux.docx",
      bytes: () => new TextEncoder().encode("Je ne suis pas un document."),
      status: 415,
      code: "attachment.office_not_office",
      says: "n'est pas un document Word (.docx)",
    },
    {
      name: "archive.docx",
      bytes: () => zip([{ name: "a.txt", data: "b" }]),
      status: 415,
      code: "attachment.office_not_office",
      says: "n'est pas un document Word (.docx)",
    },
    {
      // Envoyée comme archive ZIP sous un nom de document : lue, et refusée par la lecture.
      name: "archive-zip.docx",
      bytes: () => zip([{ name: "a.txt", data: "b" }]),
      type: "application/zip",
      status: 415,
      code: "attachment.office_not_office",
      says: "n'est pas un document Word (.docx)",
    },
    {
      // Sans type ni signature ZIP : refusée sans lecture, avec la même phrase, qui est juste.
      name: "texte.odt",
      bytes: () => new TextEncoder().encode("Je ne suis pas un document."),
      type: "",
      status: 415,
      code: "attachment.office_not_office",
      says: "n'est pas un document Word (.docx)",
    },
    {
      name: "abime.odt",
      bytes: () => whole.subarray(0, whole.length - 30),
      status: 422,
      code: "attachment.office_malformed",
      says: "endommagé ou mal formé",
    },
    {
      name: "secret.odt",
      bytes: () =>
        odt("<text:p>x</text:p>", {
          manifest:
            '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"><manifest:encryption-data manifest:checksum-type="SHA1/1K" manifest:checksum="x"/></manifest:file-entry>',
        }),
      status: 422,
      code: "attachment.office_encrypted",
      says: "protégé par un mot de passe",
    },
    {
      name: "enorme.docx",
      bytes: () =>
        docx(wp("x"), {
          files: [
            {
              name: "word/media/i.png",
              data: new Uint8Array(MAX_OFFICE_BYTES),
              method: 0,
            },
          ],
        }),
      status: 413,
      code: "attachment.office_too_large",
      says: "dépasse la limite de 8 Mo pour un document",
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
        refused.type,
      );
      expect(response.status).toBe(refused.status);
      const { error, code, params } = (await response.json()) as {
        error: string;
        code: string;
        params: { name: string };
      };
      expect(error).toContain(`"${refused.name}"`);
      expect(code).toBe(refused.code);
      const french = readPersonMessage(code, params, "fr") ?? "";
      expect(french).toContain(`« ${refused.name} »`);
      expect(french).toContain(refused.says);
      expect(await rowsIn(channelId)).toEqual([]);
    });
  }
});

describe("la voie de la personne, à l'envoi", () => {
  test(
    "ses lectures remplissent sa voie : son envoi suivant reçoit 503, celui d'une autre personne passe",
    async () => {
      // La route nomme la personne qui envoie (`reader: actor.id`), comme pour un PDF.
      const alice = await memberChannel();
      const bob = await memberChannel();
      const held = fillOfficeLane(alice.userId);
      try {
        const [hers, his] = await Promise.all([
          upload(alice.userId, alice.channelId, docx(wp("x")), "note.docx"),
          upload(bob.userId, bob.channelId, docx(wp("x")), "note.docx"),
        ]);
        expect(hers.status).toBe(503);
        const body = (await hers.json()) as { code: string; params: unknown };
        expect(readPersonMessage(body.code, body.params, "fr")).toContain(
          "Trop de documents sont en cours de lecture",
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
