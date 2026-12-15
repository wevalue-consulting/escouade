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
import { withReadRetries } from "../src/plugins/transient";
import { pdfFixtures } from "./fixtures/pdf";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";
import { fillPdfLane } from "./support/pdf-lane";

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
        // Escouade (#1591) : la page 2 est une image seule.
        pdf("01PDFMIXTE", "conseil.pdf", pdfFixtures.mixed()),
        // Graph annonce plus de 8 Mo : refusé avant tout téléchargement, même si le contenu est petit.
        pdf("01PDFGROS", "enorme.pdf", pdfFixtures.text(), {
          size: MAX_PDF_BYTES + 1,
        }),
        // Graph annonce une petite taille, mais le téléchargement ne finit jamais.
        pdf("01PDFSANSFIN", "sans-fin.pdf", "", { size: 1024, endless: true }),
        // Le téléchargement commence, puis la connexion tombe.
        pdf("01PDFCOUPE", "coupe.pdf", "", { size: 1024, broken: true }),
        // Un nom choisi par qui a déposé le fichier, qui dit « timeout » (#111).
        pdf("01PDFTIMEOUT", "timeout.pdf", pdfFixtures.passwordProtected()),
        // Un fichier que le connecteur ne lit pas, au nom qui dit « timeout » lui aussi.
        pdf("01ZIPTIMEOUT", "timeout.zip", "PK", {
          mimeType: "application/zip",
        }),
        // Un nom semé de caractères de format invisibles : une étiquette et un forçage de direction.
        pdf("01PDFNOM", "note\u{E0041}\u202Esecrete.pdf", pdfFixtures.text()),
        // Deux demi-paires isolées autour d'un caractère de format : retiré, il les recollerait en
        // une étiquette (U+E0041). Graph les écrirait `\uDB40` et `\uDC41` dans son JSON.
        pdf("01PDFDEMI", "note\uDB40\uFEFF\uDC41.pdf", pdfFixtures.text()),
      ],
    },
  },
});

/** La personne pour qui on lit : sans elle, aucun PDF n'est lu (#111). */
const alice = {
  url: fake.graphUrl,
  token: fake.issueAccessToken("alice"),
  actorId: "alice-personne",
};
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

  test("chiffré : un constat en français pour le modèle, pas une erreur brute", async () => {
    const result = await read("01PDFSECRET");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « secret.pdf » : ce PDF est protégé par un mot de passe.",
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
    expect(result.text).toBe(
      "Escouade n'a pas lu « enorme.pdf » : il dépasse la limite de 8 Mo pour un PDF.",
    );
    expect(result.definitive).toBe(true);
    expect(fake.downloads.length).toBe(before);
  });

  test("trop gros à la réception : la lecture s'arrête à 8 Mo, le reste n'est pas téléchargé", async () => {
    // Graph a annoncé 1 Ko ; le corps, lui, ne finit jamais. Sans le plafond sur les octets
    // reçus, cet appel ne rendrait jamais la main.
    const started = Date.now();
    const result = await read("01PDFSANSFIN");
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Escouade n'a pas lu « sans-fin.pdf » : il dépasse la limite de 8 Mo",
    );
    expect(result.definitive).toBe(true);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  test("un téléchargement qui tombe en route : un constat en français, pas l'erreur du flux", async () => {
    // Le même chemin que l'abandon au bout du délai de la requête (30 s), sans les attendre.
    const result = await read("01PDFCOUPE");
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Escouade n'a pas lu « coupe.pdf » : son téléchargement depuis Microsoft 365 n'a pas abouti.",
    );
    expect(result.definitive).toBe(true);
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

  test("une page scannée au milieu : la note après le texte dit qu'elle n'a pas été lue (#1591)", async () => {
    const result = await read("01PDFMIXTE");
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.text).toBe(
      [
        "conseil.pdf (PDF, 3 pages)",
        "",
        "[Page 1 sur 3]",
        "Note de présentation du conseil.",
        "",
        "[Page 2 sur 3]",
        "",
        "",
        "[Page 3 sur 3]",
        "Page trois : délibération.",
        "",
        "[Page 2 sans texte lisible : son contenu n'a pas été lu. C'est une page blanche, ou une image (souvent un scan) dont le texte n'est pas lu.]",
      ].join("\n"),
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

describe("les suites de la revue de la PR 58 (#111)", () => {
  test("un PDF refusé dont le nom dit « timeout » est téléchargé et lu une fois, pas trois", async () => {
    // `withReadRetries`, comme `plugin-store/calls.ts` autour d'une lecture. Le refus est marqué
    // définitif : son texte nomme le fichier, et ce nom n'est pas une panne.
    const before = fake.downloads.length;
    const result = await withReadRetries(
      () =>
        callTool(alice, "read_file", {
          driveId: DRIVE,
          itemId: "01PDFTIMEOUT",
        }),
      async () => {},
    );
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain("« timeout.pdf »");
    expect(result.text).toContain("mot de passe");
    expect(fake.downloads.length).toBe(before + 1);
  });

  test("un fichier qu'on ne lit pas, au nom qui dit « timeout » : son refus n'est demandé qu'une fois", async () => {
    const asked = () =>
      fake.requests.filter((request) => request.path.includes("01ZIPTIMEOUT"))
        .length;
    const before = asked();
    const result = await withReadRetries(
      () =>
        callTool(alice, "read_file", {
          driveId: DRIVE,
          itemId: "01ZIPTIMEOUT",
        }),
      async () => {},
    );
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toStartWith("timeout.zip is a application/zip file");
    expect(asked()).toBe(before + 1);
  });

  test("sans personne, un PDF n'est ni téléchargé ni lu", async () => {
    const before = fake.downloads.length;
    for (const sansPersonne of [
      { url: fake.graphUrl, token: fake.issueAccessToken("alice") },
      {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: "",
      },
    ]) {
      const result = await callTool(sansPersonne, "read_file", {
        driveId: DRIVE,
        itemId: "01PDFTEXT",
      });
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toBe(
        "Escouade n'a pas lu « cahier.pdf » : la lecture d'un PDF se fait pour une personne, et cet appel n'en nomme aucune.",
      );
    }
    expect(fake.downloads.length).toBe(before);
  });

  test("le nom du fichier arrive au modèle sans ses caractères de format invisibles", async () => {
    const result = await read("01PDFNOM");
    expect(result.isError).toBe(false);
    expect(result.text).toStartWith("notesecrete.pdf (PDF, 2 pages)\n\n");
  });

  test("deux demi-paires isolées autour d'un caractère de format ne se recollent pas en étiquette dans le nom", async () => {
    const result = await read("01PDFDEMI");
    expect(result.isError).toBe(false);
    expect(result.text).toStartWith("note\uFFFD\uFFFD.pdf (PDF, 2 pages)\n\n");
    expect(result.text).not.toContain("\u{E0041}");
  });
});

describe("la voie de la personne, dans read_file", () => {
  test(
    "sa voie pleine, sa lecture reçoit « occupé » même avec un jeton neuf ; une autre personne est servie",
    async () => {
      // La voie est la personne (`actorId`, passé par le transport), pas le jeton : Microsoft 365
      // en émet un neuf à chaque appel, et une voie par jeton serait une voie par lecture.
      const person = `alice-${crypto.randomUUID()}`;
      const hers = {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: person,
      };
      const someoneElse = {
        url: fake.graphUrl,
        token: fake.issueAccessToken("alice"),
        actorId: `bob-${crypto.randomUUID()}`,
      };
      const held = fillPdfLane(person);
      try {
        const [forHer, forThem] = await Promise.all([
          callTool(hers, "read_file", { driveId: DRIVE, itemId: "01PDFTEXT" }),
          callTool(someoneElse, "read_file", {
            driveId: DRIVE,
            itemId: "01PDFTEXT",
          }),
        ]);
        expect(forHer.isError).toBe(true);
        expect(forHer.text).toContain(
          "trop de PDF étaient en cours de lecture",
        );
        expect(forThem.isError).toBe(false);
        expect(forThem.text).toContain("[Page 1 sur 2]");
      } finally {
        await held;
      }
    },
    { timeout: 30_000 },
  );
});
