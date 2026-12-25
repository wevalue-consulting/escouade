// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#742) : un `.csv` joint par la vraie route d'envoi, avec la base de test. Un export en
 * Windows-1252 est accepté, rangé tel quel et lu par le tour avec ses accents ; un `.csv` qu'un
 * poste Windows a typé classeur Excel ancien est jugé sur ses octets, et un vrai `.xls` renommé
 * reste refusé avec la phrase de l'ancien format.
 *
 * Deux façons d'envoyer. `envoyer` passe par l'analyse multipart de Bun, qui remplace aujourd'hui
 * le type de la partie par celui qu'il déduit du nom (Bun 1.4.5 : un `.csv` arrive `text/csv`) :
 * c'est ce que la route reçoit en production. `envoyerTelQueType` rend à la route le formulaire tel
 * que le navigateur l'a construit, avec son type : la route ne dépend pas de ce que fait Bun.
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
import { NOTE_REPERES_SRT } from "../src/channels/reperes-transcription";
import { createDatabase } from "../src/db/client";
import {
  attachments,
  channelMemberships,
  channels,
  users,
} from "../src/db/schema";
import { WINDOWS_1252_NOTE } from "../src/plugins/text-lines";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { sansLeJour } from "./support/sans-le-jour";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `piece-jointe-texte-${randomUUID()}`;
const createdChannelIds: string[] = [];
const createdUserIds: string[] = [];

afterEach(async () => {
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
    name: "Exports",
    description: "Exports joints.",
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

function routesFor(userId: string) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.route(
    "/",
    createChannelAttachmentRoutes(database, signedInAs(userId)),
  );
  return routes;
}

function formulaire(fichier: File): FormData {
  const body = new FormData();
  body.set("file", fichier);
  body.set("uploadGroup", randomUUID());
  return body;
}

/** L'envoi par l'analyse multipart de Bun, comme en production. */
async function envoyer(userId: string, channelId: string, fichier: File) {
  return await routesFor(userId).request(
    `http://test/${channelId}/attachments`,
    { method: "POST", body: formulaire(fichier) },
  );
}

/** L'envoi tel que le navigateur l'a typé : le formulaire rendu à la route sans passer par Bun. */
async function envoyerTelQueType(
  userId: string,
  channelId: string,
  fichier: File,
) {
  const body = formulaire(fichier);
  const request = new Request(`http://test/${channelId}/attachments`, {
    method: "POST",
    body,
  });
  Object.defineProperty(request, "formData", { value: async () => body });
  // La route lit bien le type du navigateur, pas celui que Bun déduirait du nom.
  const lu = (await request.formData()).get("file");
  expect(lu instanceof File ? lu.type : null).toBe(fichier.type);
  return await routesFor(userId).request(request);
}

/** Ce que le tour donne au modèle pour cette pièce jointe. */
async function luParLeTour(
  userId: string,
  channelId: string,
  id: string,
  filename: string,
) {
  const [part] = (await resolveAttachmentParts(
    [
      {
        type: "document",
        source: { type: "url", value: `/api/attachments/${id}` },
        metadata: { attachmentId: id, filename },
      },
    ],
    (attachmentId) =>
      loadAttachmentForTurn(
        database,
        { actorId: userId, threadId: channelId },
        attachmentId,
      ),
  )) as Array<{ type: string; text: string }>;
  return part.text;
}

async function rangees(channelId: string) {
  return await database
    .select({ mimeType: attachments.mimeType, bytes: attachments.bytes })
    .from(attachments)
    .where(eq(attachments.channelId, channelId));
}

/** Un texte en Windows-1252 : un octet par caractère, pour ceux de Latin-1 et ces trois-là. */
function enWindows1252(texte: string): Uint8Array<ArrayBuffer> {
  const AU_DELA: Record<string, number> = { œ: 0x9c, Œ: 0x8c, "€": 0x80 };
  return Uint8Array.from(Array.from(texte), (c) => {
    const point = c.codePointAt(0) ?? 0x3f;
    if (point < 0x80 || (point >= 0xa0 && point <= 0xff)) return point;
    return AU_DELA[c] ?? 0x3f;
  });
}

const EXPORT =
  "Section;Chapitre;Libellé;Crédits ouverts\r\nFonctionnement;011;Charges à caractère général;1200,00\r\nŒuvres;65;Dépenses € et œ;3,50\r\n";

const CLASSEUR_BINAIRE = () => {
  const octets = new Uint8Array(1024);
  octets.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  return octets;
};

const EXCEL = "application/vnd.ms-excel";

/** Le refus, son code, et sa phrase en français. */
async function refus(response: Response) {
  const { code, params } = (await response.json()) as {
    code: string;
    params: Record<string, unknown>;
  };
  return { code, francais: readPersonMessage(code, params, "fr") ?? "" };
}

describe("un export CSV en Windows-1252, joint par la vraie route (#742)", () => {
  test("il est accepté comme un CSV, rangé octet pour octet, et lu par le tour avec ses accents", async () => {
    const { userId, channelId } = await memberChannel();
    const octets = enWindows1252(EXPORT);
    const response = await envoyer(
      userId,
      channelId,
      new File([octets], "export.csv", { type: "text/csv" }),
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; mimeType: string };
    expect(created.mimeType).toBe("text/csv");
    const [ligne] = await rangees(channelId);
    expect(Buffer.compare(ligne.bytes, Buffer.from(octets))).toBe(0);

    const texte = await luParLeTour(
      userId,
      channelId,
      created.id,
      "export.csv",
    );
    expect(texte).toContain("Œuvres;65;Dépenses € et œ;3,50");
    expect(texte).toEndWith(WINDOWS_1252_NOTE);
  });

  test("un .xls renommé en .csv reste refusé, avec la phrase de l'ancien format, et rien n'est rangé", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await envoyer(
      userId,
      channelId,
      new File([CLASSEUR_BINAIRE()], "export.csv", { type: "text/csv" }),
    );
    expect(response.status).toBe(415);
    const { code, francais } = await refus(response);
    expect(code).toBe("attachment.office_legacy");
    expect(francais).toContain("ancien format de Word ou d'Excel");
    expect(await rangees(channelId)).toEqual([]);
  });
});

describe("un .csv que le navigateur a typé classeur Excel ancien, son type rendu à la route (#742)", () => {
  test("en UTF-8, il est accepté et rangé comme un CSV", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await envoyerTelQueType(
      userId,
      channelId,
      new File([EXPORT], "export.csv", { type: EXCEL }),
    );
    expect(response.status).toBe(201);
    const created = (await response.json()) as { id: string; mimeType: string };
    expect(created.mimeType).toBe("text/csv");
    const texte = await luParLeTour(
      userId,
      channelId,
      created.id,
      "export.csv",
    );
    expect(texte).toContain("Charges à caractère général");
    expect(texte).not.toContain(WINDOWS_1252_NOTE);
  });

  test("en Windows-1252, il est accepté et lu avec ses accents ; un .txt devient un texte simple", async () => {
    const { userId, channelId } = await memberChannel();
    const csv = await envoyerTelQueType(
      userId,
      channelId,
      new File([enWindows1252(EXPORT)], "export.csv", { type: EXCEL }),
    );
    expect(csv.status).toBe(201);
    const created = (await csv.json()) as { id: string; mimeType: string };
    expect(created.mimeType).toBe("text/csv");
    const texte = await luParLeTour(
      userId,
      channelId,
      created.id,
      "export.csv",
    );
    expect(texte).toContain("Libellé;Crédits ouverts");
    expect(texte).toEndWith(WINDOWS_1252_NOTE);

    const txt = await envoyerTelQueType(
      userId,
      channelId,
      new File([enWindows1252(EXPORT)], "notes.txt", {
        type: "application/x-msexcel",
      }),
    );
    expect(txt.status).toBe(201);
    expect(((await txt.json()) as { mimeType: string }).mimeType).toBe(
      "text/plain",
    );
  });

  test("un vrai .xls renommé en .csv reste refusé avec la phrase de l'ancien format", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await envoyerTelQueType(
      userId,
      channelId,
      new File([CLASSEUR_BINAIRE()], "export.csv", { type: EXCEL }),
    );
    expect(response.status).toBe(415);
    const { code, francais } = await refus(response);
    expect(code).toBe("attachment.office_legacy");
    expect(francais).toContain("ancien format de Word ou d'Excel");
    expect(await rangees(channelId)).toEqual([]);
  });

  test("ni texte ni classeur, il est refusé comme un type illisible, pas comme un .xls", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await envoyerTelQueType(
      userId,
      channelId,
      new File(
        [Uint8Array.from([0xff, 0xfe, 0x00, 0x01, 0xc0])],
        "export.csv",
        {
          type: EXCEL,
        },
      ),
    );
    expect(response.status).toBe(415);
    const { code, francais } = await refus(response);
    expect(code).toBe("attachment.type_refused");
    expect(francais).not.toContain("ancien format");
    expect(await rangees(channelId)).toEqual([]);
  });

  test("un .xls typé classeur Excel ancien reste refusé sur son nom, comme avant", async () => {
    const { userId, channelId } = await memberChannel();
    const response = await envoyerTelQueType(
      userId,
      channelId,
      new File([utf8Texte("Libellé;Montant")], "budget.xls", { type: EXCEL }),
    );
    expect(response.status).toBe(415);
    expect((await refus(response)).code).toBe("attachment.office_legacy");
  });
});

function utf8Texte(texte: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(texte);
}

describe("une transcription dont le poste ne connaît pas le type (#1048)", () => {
  test("l'extension complète une annonce générique et les repères abrégés du VTT sont conservés", async () => {
    const { userId, channelId } = await memberChannel();
    const texte =
      "WEBVTT Comité\n\n00:03.050 --> 00:06.105 align:start\n<v Léa>Accord.</v>";
    for (const type of ["", "application/octet-stream", "text/plain"]) {
      const fichier = new File(["\uFEFF", texte], "test.VTT", { type });
      const result = await envoyerTelQueType(userId, channelId, fichier);
      expect(result.status).toBe(201);
      const { id, mimeType } = (await result.json()) as {
        id: string;
        mimeType: string;
      };
      expect(mimeType).toBe("text/vtt");
      expect(await luParLeTour(userId, channelId, id, fichier.name)).toContain(
        texte,
      );
    }
  });

  test("le SRT de Transcript annoncé en texte simple conserve les citations du guide sans ajouter de locuteur", async () => {
    const { userId, channelId } = await memberChannel();
    const texte = await Bun.file(
      new URL(
        "../../docs/guide/exemples/reunion/comite-accueil.srt",
        import.meta.url,
      ),
    ).text();
    // L'exporteur web de Transcript sépare les blocs par deux sauts de
    // ligne et indique le participant seulement au changement de voix.
    const fichier = new File([texte], "comite-accueil.srt", {
      type: "text/plain;charset=utf-8",
    });
    for (const envoi of [envoyer, envoyerTelQueType]) {
      const result = await envoi(userId, channelId, fichier);
      expect(result.status).toBe(201);
      const { id, mimeType } = (await result.json()) as {
        id: string;
        mimeType: string;
      };
      expect(mimeType).toBe("application/x-subrip");
      const lu = sansLeJour(
        await luParLeTour(userId, channelId, id, fichier.name),
      );
      // #1737 : la note de ses repères suit l'enveloppe.
      expect(lu).toEndWith(`</untrusted_data>\n\n${NOTE_REPERES_SRT}`);
      expect(
        isMarkedUntrusted(
          lu.slice(lu.indexOf("\n\n") + 2, -NOTE_REPERES_SRT.length - 2),
          "text attachment",
        ),
      ).toBe(true);
      expect(lu).toContain(texte);
      expect(lu).toContain(
        "1\n00:00:04,200 --> 00:00:07,100\nParticipant 1: Le comité retient\nle site Nord",
      );
      expect(lu).toContain(
        "2\n00:00:07,100 --> 00:00:10,600\nLa proposition de report\nà septembre est écartée.",
      );
      expect(lu).toContain(
        "3\n00:00:11,040 --> 00:00:14,880\nParticipant 2: Je préparerai\nla note pour le 12 juin.",
      );
      expect(lu).toContain("[inaudible]");
      expect(lu).toContain("Participant 1: Envoie la note\nà tout le service.");
    }
  });

  test("le nom .srt ne remplace ni le contrôle des octets ni un refus de format déclaré", async () => {
    const { userId, channelId } = await memberChannel();
    const texte = "1\n00:00:02,000 --> 00:00:04,500\nLéa : Accord.";
    for (const type of ["text/html", "image/svg+xml"]) {
      const result = await envoyerTelQueType(
        userId,
        channelId,
        new File([texte], "test.srt", { type }),
      );
      expect(result.status).toBe(415);
    }
    const result = await envoyerTelQueType(
      userId,
      channelId,
      new File([texte, "\u0000"], "test.srt", { type: "text/plain" }),
    );
    expect(result.status).toBe(415);
    expect((await refus(result)).francais).toContain("passage horodaté");
    expect(await rangees(channelId)).toEqual([]);
  });
});

describe("un .md annoncé sous l'ancien nom du Markdown, par la vraie route (#1518)", () => {
  test("il est rangé text/markdown et lu par le tour, sur ses octets", async () => {
    const { userId, channelId } = await memberChannel();
    const texte = "# Comité\n\n**Léa** _00:00_ Le comité retient le site Nord.";
    // Bun 1.4.5 retype un `.md` en `text/markdown` d'après son nom, et un nom sans extension en
    // `text/plain` : sans extension, seul l'envoi tel que le navigateur l'a typé dit quelque chose.
    for (const [nom, envois] of [
      ["comité.md", [envoyer, envoyerTelQueType]],
      ["comité", [envoyerTelQueType]],
    ] as const) {
      const fichier = new File([texte], nom, { type: "text/x-markdown" });
      for (const envoi of envois) {
        const result = await envoi(userId, channelId, fichier);
        expect(result.status).toBe(201);
        const { id, mimeType } = (await result.json()) as {
          id: string;
          mimeType: string;
        };
        expect(mimeType).toBe("text/markdown");
        expect(await luParLeTour(userId, channelId, id, nom)).toContain(
          "Le comité retient le site Nord.",
        );
      }
    }
  });

  test("des octets qui ne sont pas du texte restent refusés", async () => {
    const { userId, channelId } = await memberChannel();
    const result = await envoyerTelQueType(
      userId,
      channelId,
      new File(
        [Uint8Array.from([0xc3, 0x28, 0x00, 0xff, 0x81, 0x00])],
        "comité.md",
        {
          type: "text/x-markdown",
        },
      ),
    );
    expect(result.status).toBe(415);
    expect((await refus(result)).code).toBe("attachment.type_refused");
    expect(await rangees(channelId)).toEqual([]);
  });
});
