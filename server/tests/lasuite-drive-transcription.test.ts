// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  NOTE_REPERES_FICHIER_SRT,
  NOTE_REPERES_FICHIER_VTT,
} from "../src/channels/reperes-transcription";
import { callTool } from "../src/plugins/lasuite-drive";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

/**
 * Escouade (#1748) : une transcription SRT ou WebVTT rangée dans Fichiers, lue par `read_file`.
 *
 * Un `.srt` que Fichiers type `application/x-subrip` (le type que la table des types d'un système
 * donne à l'extension, et que Firefox annonce sous Linux) était refusé comme un fichier binaire. Un
 * `.vtt` ou un `.srt` lu arrivait au collègue IA sans rien qui dise que ses repères sont des temps
 * écoulés depuis le début de l'enregistrement, pas des heures de la journée : la note que porte la
 * même transcription jointe à la conversation (#1737).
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

const SRT_SOUS_SON_TYPE = randomUUID();
const SRT_EN_TEXTE = randomUUID();
const VTT_SOUS_SON_TYPE = randomUUID();
const VTT_EN_TEXTE = randomUUID();
const LONG_SRT = randomUUID();
const SRT_SANS_REPERES = randomUUID();
const TXT_AVEC_REPERES = randomUUID();
const SRT_COMPOSITE = randomUUID();

/** Un long SRT : plus qu'une lecture n'en rend, pour lire la suite par `startLine`. */
const LONG = Array.from(
  { length: 3_000 },
  (_, i) =>
    `${i + 1}\n00:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")},000 --> 00:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")},900\nPassage ${i + 1} de la réunion, dit par une personne du comité.\n`,
).join("\n");

const fichier = (
  id: string,
  title: string,
  content: string | Uint8Array,
  mimetype: string,
) => ({
  id,
  title,
  type: "file" as const,
  content,
  mimetype,
  readers: ["alice"],
  editors: ["alice"],
});

const fake = startFakeLaSuiteDrive({
  items: [
    fichier(SRT_SOUS_SON_TYPE, "comite.srt", SRT, "application/x-subrip"),
    fichier(SRT_EN_TEXTE, "comite.srt", SRT, "text/plain"),
    fichier(VTT_SOUS_SON_TYPE, "littoral.vtt", VTT, "text/vtt"),
    fichier(VTT_EN_TEXTE, "littoral.vtt", VTT, "text/plain"),
    fichier(LONG_SRT, "seminaire.srt", LONG, "application/x-subrip"),
    fichier(
      SRT_SANS_REPERES,
      "notes.srt",
      "Rien que du texte, sans repère.",
      "application/x-subrip",
    ),
    fichier(TXT_AVEC_REPERES, "comite.txt", SRT, "text/plain"),
    fichier(
      SRT_COMPOSITE,
      "comite.srt",
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]),
      "application/x-subrip",
    ),
  ],
});
const ENVIRONMENT = fake.environment();
const alice = () => ({
  url: fake.driveApiUrl,
  token: fake.issueAccessToken("alice"),
  actorId: "alice",
});
const lire = (fileId: string, startLine?: number) =>
  callTool(
    alice(),
    "read_file",
    startLine === undefined ? { fileId } : { fileId, startLine },
    ENVIRONMENT,
  );

afterAll(() => {
  fake.stop();
  expect(fake.elsewhereRequests).toEqual([]);
});

describe("Fichiers · une transcription SRT ou WebVTT lue par read_file (#1748)", () => {
  test("un .srt typé application/x-subrip est lu, avec la note de ses repères", async () => {
    const lu = await lire(SRT_SOUS_SON_TYPE);
    expect(lu.isError).toBe(false);
    expect(lu.text.endsWith(`\n\n${SRT.slice(0, -1)}`)).toBe(true);
    expect(lu.note).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("un .srt typé text/plain porte la même note", async () => {
    const lu = await lire(SRT_EN_TEXTE);
    expect(lu.isError).toBe(false);
    expect(lu.note).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("un .vtt typé text/vtt ou text/plain porte la note du WebVTT", async () => {
    for (const id of [VTT_SOUS_SON_TYPE, VTT_EN_TEXTE]) {
      const lu = await lire(id);
      expect(lu.isError).toBe(false);
      expect(lu.text.endsWith(`\n\n${VTT.slice(0, -1)}`)).toBe(true);
      expect(lu.note).toBe(NOTE_REPERES_FICHIER_VTT);
    }
  });

  test("un long SRT : la note de coupe d'abord, celle des repères ensuite, à chaque lecture", async () => {
    const debut = await lire(LONG_SRT);
    expect(debut.truncated).toBe(true);
    const [coupe, reperes] = (debut.note ?? "").split("\n");
    expect(coupe?.startsWith("[truncated: lines 1 to ")).toBe(true);
    expect(reperes).toBe(NOTE_REPERES_FICHIER_SRT);
    const suite = await lire(LONG_SRT, 4_001);
    expect(suite.isError).toBe(false);
    expect(suite.text).toContain("Passage 1001 de la réunion");
    expect((suite.note ?? "").split("\n")[1]).toBe(NOTE_REPERES_FICHIER_SRT);
  });

  test("sans ligne de repères dans ce qui est lu, aucune note : rien ne fait passer un texte pour une transcription", async () => {
    const sans = await lire(SRT_SANS_REPERES);
    expect(sans.isError).toBe(false);
    expect(sans.text.endsWith("\n\nRien que du texte, sans repère.")).toBe(
      true,
    );
    expect(sans.note).toBeUndefined();
  });

  test("un .txt aux lignes de repères reste un texte, sans note", async () => {
    const txt = await lire(TXT_AVEC_REPERES);
    expect(txt.isError).toBe(false);
    expect(txt.note).toBeUndefined();
  });

  test("un fichier composite nommé .srt et typé application/x-subrip reste refusé, sans note", async () => {
    const composite = await lire(SRT_COMPOSITE);
    expect(composite.isError).toBe(true);
    expect(composite.note).toBeUndefined();
    expect(composite.text).not.toContain("transcript timestamps");
  });
});
