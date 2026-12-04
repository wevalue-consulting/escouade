// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un PDF de OneDrive ou SharePoint lu par `read_file` (#40), contre le faux Graph de #27.
 *
 * Ce que ces tests tiennent : le texte arrive avec ses numéros de page ; un PDF qu'on ne lit pas
 * devient une phrase en français pour le modèle, jamais une erreur brute ; les plafonds des pièces
 * jointes valent ici (taille annoncée par Graph, puis octets reçus) ; le texte tient dans un
 * résultat d'outil ; et le téléchargement garde ses portes de #27 (SharePoint seulement, sans jeton).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { MAX_PDF_BYTES } from "@openbot/shared/attachments";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { callTool } from "../src/plugins/microsoft-graph";
import { pdfFixtures } from "./fixtures/pdf";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";

const DRIVE = "b!driveAlice";
const pdf = (
  itemId: string,
  name: string,
  content: Uint8Array | string,
  extra: Partial<FakeFile> = {},
): FakeFile => ({
  driveId: DRIVE,
  itemId,
  name,
  mimeType: "application/pdf",
  content,
  ...extra,
});

const fake = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [],
      events: [],
      files: [
        pdf("01PDFTEXT", "cahier.pdf", pdfFixtures.text()),
        pdf("01PDFOCTET", "annexe.pdf", pdfFixtures.text(), {
          mimeType: "application/octet-stream",
        }),
        pdf("01PDFSECRET", "secret.pdf", pdfFixtures.passwordProtected()),
        pdf("01PDFSCAN", "scan.pdf", pdfFixtures.scanned()),
        pdf("01PDFFAUX", "faux.pdf", "Je ne suis pas un PDF."),
        pdf("01PDFLONG", "long.pdf", pdfFixtures.long()),
        // Graph annonce plus de 8 Mo : refusé avant tout téléchargement, même si le contenu est petit.
        pdf("01PDFGROS", "enorme.pdf", pdfFixtures.text(), {
          size: MAX_PDF_BYTES + 1,
        }),
        // Graph annonce une petite taille, mais le téléchargement ne finit jamais.
        pdf("01PDFSANSFIN", "sans-fin.pdf", "", { size: 1024, endless: true }),
      ],
    },
  },
});

const alice = { url: fake.graphUrl, token: fake.issueAccessToken("alice") };
const read = (itemId: string) =>
  callTool(alice, "read_file", { driveId: DRIVE, itemId });

afterAll(() => {
  expect(fake.sendingRequests()).toEqual([]);
  fake.stop();
});

describe("read_file et les PDF", () => {
  test("un PDF texte : son texte, page par page, sans jeton chez l'hôte de téléchargement", async () => {
    const before = fake.downloads.length;
    const result = await read("01PDFTEXT");

    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toStartWith(
      "cahier.pdf (PDF, 2 pages)\n\n[Page 1 sur 2]\n",
    );
    expect(result.text).toContain("Cahier des charges de la mission");
    expect(result.text).toContain("[Page 2 sur 2]");
    expect(result.identifiers).toEqual({ file: `${DRIVE}/01PDFTEXT` });
    expect(fake.downloads.length).toBe(before + 1);
    for (const download of fake.downloads.slice(before))
      expect(download.authorization).toBeNull();
  });

  test("un .pdf que Graph annonce sans type précis est lu comme un PDF", async () => {
    const result = await read("01PDFOCTET");
    expect(result.isError).toBe(false);
    expect(result.text).toContain("[Page 1 sur 2]");
  });

  test("chiffré : une phrase en français pour le modèle, pas une erreur brute", async () => {
    const result = await read("01PDFSECRET");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "« secret.pdf » : ce PDF est protégé par un mot de passe et ne peut pas être lu. Dites-le à la personne plutôt que de répondre sur son contenu.",
    );
  });

  test("scanné, ou pas un PDF du tout : chacun sa phrase", async () => {
    expect((await read("01PDFSCAN")).text).toContain(
      "ce PDF ne contient que des images",
    );
    expect((await read("01PDFFAUX")).text).toContain("n'est pas un PDF");
  });

  test("trop gros d'après Graph : refusé sans être téléchargé", async () => {
    const before = fake.downloads.length;
    const result = await read("01PDFGROS");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("« enorme.pdf » dépasse la limite de 8 Mo");
    expect(fake.downloads.length).toBe(before);
  });

  test("trop gros à la réception : la lecture s'arrête à 8 Mo, le reste n'est pas téléchargé", async () => {
    // Graph a annoncé 1 Ko ; le corps, lui, ne finit jamais. Sans le plafond sur les octets
    // reçus, cet appel ne rendrait jamais la main.
    const started = Date.now();
    const result = await read("01PDFSANSFIN");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("« sans-fin.pdf » dépasse la limite de 8 Mo");
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  test("un long PDF tient dans un résultat d'outil, et la note dit où la lecture s'est arrêtée", async () => {
    const result = await read("01PDFLONG");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result.text).toStartWith("long.pdf (PDF, 60 pages)");
    expect(result.text).toMatch(
      /\n\n\[PDF coupé : lu jusqu'à la page \d+ sur 60, limite de 19000 caractères atteinte\. La suite du document n'a pas été lue\.\]$/,
    );
  });

  test("le téléchargement d'un PDF garde ses portes : jamais hors de SharePoint", async () => {
    const before = fake.downloads.length;
    fake.redirectDownloadsTo("localhost");
    try {
      const result = await read("01PDFTEXT");
      expect(result.isError).toBe(true);
      expect(result.text).toContain("outside SharePoint");
      expect(result.text).not.toContain("Cahier des charges");
      expect(fake.downloads.length).toBe(before);
    } finally {
      fake.redirectDownloadsTo("127.0.0.1");
    }
  });
});
