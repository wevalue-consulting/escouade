// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { noteJourConnu } from "../src/channels/jour-de-la-reunion";
import {
  NOTE_REPERES_FICHIER_SRT,
  NOTE_REPERES_FICHIER_VTT,
} from "../src/channels/reperes-transcription";
import { callTool as callGoogle } from "../src/plugins/google-drive-rest";
import { callTool as callGraph } from "../src/plugins/microsoft-graph";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";
import { sansLeJour } from "./support/sans-le-jour";

/**
 * Escouade (#1761) : une transcription SRT ou WebVTT rangée dans OneDrive, SharePoint ou Google
 * Drive, lue par `read_file` ou `read_file_content`. Le pendant de `lasuite-drive-transcription.test.ts`
 * (#1748, Fichiers).
 *
 * Un `.srt` typé `application/x-subrip` était refusé comme un fichier binaire, et un `.vtt` typé
 * `text/vtt` arrivait au collègue IA sans la note qui dit que ses repères sont des temps écoulés
 * depuis le début de l'enregistrement, pas des heures de la journée (#1737). Un binaire renommé
 * `.srt` reste refusé.
 */

const SRT = [
  "1",
  "00:00:00,000 --> 00:00:24,000",
  "Maëlle, présidente. Ouvrons la séance.",
  "",
  "2",
  "01:36:00,000 --> 01:36:12,500",
  "Idriss. La grille horaire passe au vote.",
  "",
].join("\n");

const VTT = [
  "WEBVTT",
  "",
  "00:00.000 --> 00:24.000",
  "Maëlle, présidente. Ouvrons la séance.",
  "",
  "02:12.000 --> 02:35.000",
  "Maëlle. Je transmettrai la grille demain avant midi.",
  "",
].join("\n");

/** Le début d'un PNG : sa signature (0x1A en est un contrôle), puis son en-tête IHDR. */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x01, 0x00,
]);

// ---------------------------------------------------------------------------------------------
// Microsoft 365
// ---------------------------------------------------------------------------------------------

const DRIVE = "b!driveAlice";
const fichier = (
  itemId: string,
  name: string,
  content: string | Uint8Array,
  mimeType: string,
): FakeFile => ({ driveId: DRIVE, itemId, name, content, mimeType });

const microsoft = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [],
      events: [],
      files: [
        fichier("01SRT", "comite.srt", SRT, "application/x-subrip"),
        fichier("01VTT", "littoral.vtt", VTT, "text/vtt"),
        fichier("01DATE", "comite-2026-12-01.vtt", VTT, "text/vtt"),
        fichier("01SRTTEXTE", "comite.srt", SRT, "text/plain"),
        fichier("01TXT", "comite.txt", SRT, "text/plain"),
        fichier("01SRTIMAGE", "x.srt", PNG, "application/x-subrip"),
      ],
    },
  },
});
const lireGraph = (itemId: string) =>
  callGraph(
    {
      url: microsoft.graphUrl,
      token: microsoft.issueAccessToken("alice"),
      actorId: "alice",
    },
    "read_file",
    { driveId: DRIVE, itemId },
  );

// ---------------------------------------------------------------------------------------------
// Google Drive
// ---------------------------------------------------------------------------------------------

const google = {
  url: "https://www.googleapis.com/drive/v3",
  token: "test-token",
  actorId: "alice",
};
const realFetch = globalThis.fetch;

/** Les métadonnées au premier appel, les octets du fichier au second. */
function lireGoogle(
  name: string,
  mimeType: string,
  content: string | Uint8Array,
) {
  let appels = 0;
  globalThis.fetch = (async () => {
    appels += 1;
    if (appels === 1)
      return new Response(JSON.stringify({ id: "g1", name, mimeType }), {
        headers: { "content-type": "application/json" },
      });
    return new Response(
      typeof content === "string" ? content : new Uint8Array(content),
      { headers: { "content-type": "application/octet-stream" } },
    );
  }) as unknown as typeof fetch;
  return callGoogle(google, "read_file_content", { fileId: "g1" });
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(() => {
  expect(microsoft.sendingRequests()).toEqual([]);
  microsoft.stop();
});

describe("Microsoft 365 · une transcription SRT ou WebVTT lue par read_file (#1761)", () => {
  test("un .srt typé application/x-subrip est lu, avec la note de ses repères", async () => {
    const lu = await lireGraph("01SRT");
    expect(lu.isError).toBe(false);
    expect(lu.text).toBe(`comite.srt\n\n${SRT.slice(0, -1)}`);
    expect(sansLeJour(lu.note ?? "")).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("un .vtt typé text/vtt porte la note du WebVTT, un .srt typé text/plain celle du SRT", async () => {
    const vtt = await lireGraph("01VTT");
    expect(vtt.isError).toBe(false);
    expect(sansLeJour(vtt.note ?? "")).toBe(NOTE_REPERES_FICHIER_VTT);
    const srt = await lireGraph("01SRTTEXTE");
    expect(sansLeJour(srt.note ?? "")).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("le jour écrit dans le nom du fichier est dit (#1973)", async () => {
    expect((await lireGraph("01DATE")).note).toEndWith(
      noteJourConnu("2026-12-01", "the name or the title of the file"),
    );
  });

  test("un .txt aux lignes de repères reste un texte, sans note", async () => {
    const txt = await lireGraph("01TXT");
    expect(txt.isError).toBe(false);
    expect("note" in txt).toBe(false);
  });

  test("un PNG renommé .srt et typé application/x-subrip est refusé comme binaire, sans rien lire", async () => {
    const binaire = await lireGraph("01SRTIMAGE");
    expect(binaire.isError).toBe(true);
    expect(binaire.definitive).toBe(true);
    expect(binaire.text).toStartWith(
      "x.srt is a application/x-subrip file, which this connector cannot read as text.",
    );
    expect(binaire.text).not.toContain("PNG");
    expect(binaire.note).toBeUndefined();
  });
});

describe("Google Drive · une transcription SRT ou WebVTT lue par read_file_content (#1761)", () => {
  test("un .srt typé application/x-subrip est lu, avec la note de ses repères", async () => {
    const lu = await lireGoogle("comite.srt", "application/x-subrip", SRT);
    expect(lu.isError).toBe(false);
    expect(lu.text).toBe(`comite.srt\n\n${SRT.slice(0, -1)}`);
    expect(sansLeJour(lu.note ?? "")).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("un .vtt typé text/vtt porte la note du WebVTT", async () => {
    const lu = await lireGoogle("littoral.vtt", "text/vtt", VTT);
    expect(lu.isError).toBe(false);
    expect(sansLeJour(lu.note ?? "")).toBe(NOTE_REPERES_FICHIER_VTT);
  });

  test("le jour écrit dans le nom du fichier est dit (#1973)", async () => {
    const lu = await lireGoogle("comite-2026-12-01.vtt", "text/vtt", VTT);
    expect(lu.note).toEndWith(
      noteJourConnu("2026-12-01", "the name or the title of the file"),
    );
  });

  test("un .txt aux lignes de repères reste un texte, sans note", async () => {
    const lu = await lireGoogle("comite.txt", "text/plain", SRT);
    expect(lu.isError).toBe(false);
    expect(lu.note).toBeUndefined();
  });

  test("un PNG renommé .srt et typé application/x-subrip est refusé comme binaire, sans rien lire", async () => {
    const lu = await lireGoogle("x.srt", "application/x-subrip", PNG);
    expect(lu.isError).toBe(true);
    expect(lu.text).toStartWith(
      "x.srt is a application/x-subrip file, which this connector cannot read as text.",
    );
    expect(lu.text).not.toContain("PNG");
    expect(lu.note).toBeUndefined();
  });
});
