// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * La lecture d'un PDF (`server/src/documents/pdf-text.ts`) : chaque cas que la personne peut
 * rencontrer, chaque limite, et l'isolement du processus qui lit.
 *
 * Les PDF viennent de `fixtures/pdf.ts`, qui les construit en clair ; les enfants de remplacement
 * (qui ne répondent pas, qui gonflent, qui mentent) de `fixtures/pdf-children/`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_EXTRACTED_CHARACTERS } from "@openbot/shared/attachments";
import { getResolvedPDFJS } from "unpdf";
import {
  createPdfExtractor,
  extractPdfText,
  PDF_LIMITS,
  type PdfExtraction,
  pdfCutNote,
  pdfRefusalMessage,
} from "../src/documents/pdf-text";
import { pdfFixtures } from "./fixtures/pdf";

const CHILDREN = join(import.meta.dir, "fixtures", "pdf-children");
const child = (name: string) => join(CHILDREN, `${name}.ts`);

function refusal(extraction: PdfExtraction): string {
  return extraction.ok ? "lu" : extraction.reason;
}

describe("un PDF texte", () => {
  test("rend son texte, page par page, avec le numéro de chaque page", async () => {
    const read = await extractPdfText(pdfFixtures.text());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);

    expect(read.value.pages).toBe(2);
    expect(read.value.pagesRead).toBe(2);
    expect(read.value.truncated).toBe(false);
    expect(read.value.text).toBe(
      [
        "[Page 1 sur 2]",
        "Cahier des charges de la mission",
        "Le prestataire livre un rapport d'étape.",
        "",
        "[Page 2 sur 2]",
        "Annexe : calendrier prévisionnel, été 2027.",
      ].join("\n"),
    );
  });

  test("chiffré sans mot de passe d'ouverture et avec tous les droits, il se lit", async () => {
    // Le chiffrement seul n'est pas un refus : beaucoup d'outils chiffrent par défaut, sans rien
    // restreindre. Ce cas prouve aussi que le déchiffrement passe bien de bout en bout.
    const read = await extractPdfText(pdfFixtures.encryptedOpen());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(read.value.text).toContain("Chiffré, mais lisible par tous.");
  });
});

describe("les PDF qu'on ne lit pas", () => {
  test("scanné, sans couche texte : « ne contient que des images »", async () => {
    expect(refusal(await extractPdfText(pdfFixtures.scanned()))).toBe(
      "scanned",
    );
    expect(pdfRefusalMessage("scanned", "scan.pdf")).toContain(
      "ce PDF ne contient que des images",
    );
  });

  test("protégé par un mot de passe : chiffré", async () => {
    expect(refusal(await extractPdfText(pdfFixtures.passwordProtected()))).toBe(
      "encrypted",
    );
  });

  test("la fixture chiffrée est juste : avec le bon mot de passe, son texte se relit", async () => {
    // Sans ce test, un chiffrement raté dans la fixture rendrait un PDF illisible pour une autre
    // raison, et le cas « chiffré » passerait sans rien prouver.
    const pdfjs = await getResolvedPDFJS();
    const document = await pdfjs.getDocument({
      data: pdfFixtures.passwordProtected(),
      password: "secret",
      verbosity: 0,
    }).promise;
    const page = await document.getPage(1);
    const items = (await page.getTextContent()).items as { str?: string }[];
    expect(items.map((item) => item.str ?? "").join("")).toBe(
      "Document confidentiel de la mission.",
    );
  });

  test("copie du texte interdite par l'auteur : protégé", async () => {
    expect(refusal(await extractPdfText(pdfFixtures.copyProtected()))).toBe(
      "protected",
    );
  });

  test("la fixture « copie interdite » s'ouvre sans mot de passe et n'accorde pas le droit de copier", async () => {
    // Ce qui distingue ce cas du précédent : pdf.js l'ouvre, le texte est là, c'est l'auteur qui a
    // retiré le droit (bit 5 de /P). Le refus vient de ce droit, pas d'un échec de lecture.
    const pdfjs = await getResolvedPDFJS();
    const document = await pdfjs.getDocument({
      data: pdfFixtures.copyProtected(),
      verbosity: 0,
    }).promise;
    const permissions = await document.getPermissions();
    expect(permissions).not.toBeNull();
    expect(
      new Set(permissions as Iterable<number>).has(pdfjs.PermissionFlag.COPY),
    ).toBe(false);
    const page = await document.getPage(1);
    const items = (await page.getTextContent()).items as { str?: string }[];
    expect(items.map((item) => item.str ?? "").join("")).toBe(
      "Texte dont la copie est interdite.",
    );
  });

  test("malformé : un en-tête de PDF suivi de rien de lisible", async () => {
    expect(refusal(await extractPdfText(pdfFixtures.malformed()))).toBe(
      "malformed",
    );
  });

  test("trop gros : refusé sur sa taille, sans qu'aucun enfant ne soit lancé", async () => {
    // L'enfant de remplacement ne répond jamais : si la taille n'était pas vérifiée d'abord, la
    // lecture finirait en délai dépassé, pas en « trop gros ».
    const extract = createPdfExtractor({ timeoutMs: 2_000 }, child("silent"));
    const bytes = new Uint8Array(PDF_LIMITS.maxBytes + 1);
    bytes.set(new TextEncoder().encode("%PDF-1.7\n"));
    expect(refusal(await extract(bytes))).toBe("too-large");
  });

  test("pas un PDF : refusé sur sa signature, même passé directement à la fonction", async () => {
    // Le serveur vérifie la signature à l'arrivée ; un autre appelant (un connecteur) ne l'a pas
    // forcément fait. La fonction revérifie, avant de lancer quoi que ce soit.
    const extract = createPdfExtractor({ timeoutMs: 2_000 }, child("silent"));
    const html = new TextEncoder().encode("<html>%PDF-1.7 plus loin</html>");
    expect(refusal(await extract(html))).toBe("not-pdf");
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(refusal(await extract(png))).toBe("not-pdf");
  });
});

describe("les plafonds", () => {
  test("caractères : on s'arrête à 120 000, en le disant, sans lire les pages suivantes", async () => {
    const read = await extractPdfText(pdfFixtures.long());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);

    expect(read.value.text.length).toBeLessThanOrEqual(
      MAX_EXTRACTED_CHARACTERS,
    );
    expect(read.value.text.length).toBeGreaterThan(
      MAX_EXTRACTED_CHARACTERS - 200,
    );
    expect(read.value.truncated).toBe("characters");
    // La lecture s'arrête dès la limite atteinte : 60 pages de 4 000 caractères, on n'en lit pas
    // plus de la moitié. Sans cet arrêt, l'enfant lirait tout pour n'en garder qu'une part.
    expect(read.value.pages).toBe(60);
    expect(read.value.pagesRead).toBeLessThan(40);
    expect(pdfCutNote(read.value)).toContain(
      `lu jusqu'à la page ${read.value.pagesRead} sur 60`,
    );
  });

  test("pages : au-delà du plafond, les pages ne sont pas lues, et la note le dit", async () => {
    const extract = createPdfExtractor({ maxPages: 2 });
    const read = await extract(pdfFixtures.manyPages(5));
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);

    expect(read.value.pagesRead).toBe(2);
    expect(read.value.truncated).toBe("pages");
    expect(read.value.text).toContain("Page 2. Ligne de texte.");
    expect(read.value.text).not.toContain("Page 3.");
    expect(pdfCutNote(read.value)).toBe(
      "[PDF coupé : seules les 2 premières pages sur 5 ont été lues.]",
    );
  });

  test("un PDF lu en entier n'a pas de note de coupe", async () => {
    const read = await extractPdfText(pdfFixtures.text());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(pdfCutNote(read.value)).toBe("");
  });

  test(
    "délai : un enfant qui ne répond pas est tué au bout du délai",
    async () => {
      const extract = createPdfExtractor({ timeoutMs: 500 }, child("silent"));
      const started = performance.now();
      expect(refusal(await extract(pdfFixtures.text()))).toBe("timeout");
      expect(performance.now() - started).toBeLessThan(3_000);
    },
    { timeout: 8_000 },
  );

  test(
    "mémoire : un enfant qui gonfle est tué au-delà du plafond",
    async () => {
      const extract = createPdfExtractor(
        { maxMemoryBytes: 160 * 1024 * 1024, timeoutMs: 6_000 },
        child("hungry"),
      );
      expect(refusal(await extract(pdfFixtures.text()))).toBe("memory");
    },
    { timeout: 10_000 },
  );

  test(
    "mémoire : une bombe de décompression est arrêtée par le même plafond",
    async () => {
      // Une page dont le contenu, 300 Ko compressés, se décompresse en 300 Mo. Avec le vrai lecteur.
      const extract = createPdfExtractor({
        maxMemoryBytes: 160 * 1024 * 1024,
        timeoutMs: 6_000,
      });
      expect(refusal(await extract(pdfFixtures.inflateBomb(300_000_000)))).toBe(
        "memory",
      );
    },
    { timeout: 10_000 },
  );

  test("sortie : un enfant qui inonde sa sortie est tué dès le plafond, pas au délai", async () => {
    // « failed » et pas « timeout » : c'est le plafond de sortie qui l'a arrêté, pas l'horloge.
    const extract = createPdfExtractor({ timeoutMs: 5_000 }, child("chatty"));
    expect(refusal(await extract(pdfFixtures.text()))).toBe("failed");
  });

  test("réponse : un enfant qui ment sur ce qu'il a lu n'est pas cru", async () => {
    // Chaque mensonge tient sous le plafond de sortie : c'est la vérification de la réponse, et elle
    // seule, qui doit le rejeter.
    const extract = createPdfExtractor({ maxCharacters: 1_000 }, child("liar"));
    for (const lie of ["characters", "pages", "truncated", "refusal"]) {
      const read = await extract(new TextEncoder().encode(`%PDF-lie:${lie}`));
      expect({ lie, reason: refusal(read) }).toEqual({ lie, reason: "failed" });
    }
  });

  test(
    "file d'attente : au-delà des lectures en attente permises, on répond « réessayez »",
    async () => {
      const extract = createPdfExtractor(
        { maxConcurrent: 1, maxWaiting: 1, timeoutMs: 1_000 },
        child("silent"),
      );
      const bytes = pdfFixtures.text();
      const running = extract(bytes);
      const waiting = extract(bytes);
      expect(refusal(await extract(bytes))).toBe("busy");
      expect(refusal(await running)).toBe("timeout");
      expect(refusal(await waiting)).toBe("timeout");
    },
    { timeout: 8_000 },
  );
});

describe("l'isolement du processus qui lit", () => {
  test("il ne reçoit aucune variable d'environnement : ni base, ni clé", async () => {
    const extract = createPdfExtractor({}, child("environment"));
    const read = await extract(pdfFixtures.text());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(JSON.parse(read.value.text)).toEqual([]);
  });

  test("il n'a pas de réseau", async () => {
    const extract = createPdfExtractor({}, child("network"));
    const read = await extract(pdfFixtures.text());
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(read.value.text).toBe("fermé");
  });

  test("le vrai enfant coupe le réseau et la console avant de charger pdf.js", () => {
    // Le test précédent prouve que `closeTheNetwork` ferme le réseau ; celui-ci, que l'enfant de
    // production l'appelle, et avant tout ce qui touche au PDF. Le lancer pour l'observer
    // demanderait une porte d'entrée de test dans du code de production : on lit donc sa source.
    const source = readFileSync(
      join(import.meta.dir, "..", "src", "documents", "pdf-text-child.ts"),
      "utf8",
    );
    const network = source.indexOf("\ncloseTheNetwork();");
    const quiet = source.indexOf("\nsilenceTheConsole();");
    const pdfjs = source.indexOf('await import("unpdf")');
    const stdin = source.indexOf("Bun.stdin");
    expect(network).toBeGreaterThan(-1);
    expect(quiet).toBeGreaterThan(-1);
    // `import("unpdf")` est dans `extract`, définie plus haut mais appelée après ces deux lignes ;
    // ce qui compte est qu'aucun octet du PDF n'est lu avant elles.
    expect(pdfjs).toBeGreaterThan(-1);
    expect(stdin).toBeGreaterThan(Math.max(network, quiet));
    expect(source).not.toMatch(/^import .* from "unpdf"/m);
  });

  test("le pdf.js livré ne compile aucun code à partir de texte", () => {
    // pdf.js < 4.2.67 compilait les glyphes d'une police en JavaScript (CVE-2024-4367). La version
    // embarquée n'a plus ce chemin ; une mise à jour qui le réintroduirait échoue ici. Les deux
    // motifs sont assemblés à partir de morceaux pour ne pas les écrire en toutes lettres.
    const bundle = readFileSync(
      join(import.meta.dir, "..", "node_modules", "unpdf", "dist", "pdfjs.mjs"),
      "utf8",
    );
    const evalCall = new RegExp(`\\b${"ev"}al\\(`);
    const functionConstructor = new RegExp(`${"new"} ${"Func"}tion\\(`);
    expect(bundle).not.toMatch(evalCall);
    expect(bundle).not.toMatch(functionConstructor);
  });
});

describe("les phrases dites à la personne", () => {
  test("chacune nomme le fichier, en français", () => {
    for (const reason of [
      "not-pdf",
      "too-large",
      "scanned",
      "encrypted",
      "protected",
      "malformed",
      "timeout",
      "memory",
      "busy",
      "failed",
    ] as const) {
      expect(pdfRefusalMessage(reason, "devis.pdf")).toContain("« devis.pdf »");
    }
    expect(pdfRefusalMessage("encrypted", "x.pdf")).toContain("mot de passe");
    expect(pdfRefusalMessage("protected", "x.pdf")).toContain(
      "interdit la copie",
    );
    expect(pdfRefusalMessage("malformed", "x.pdf")).toContain("endommagé");
    expect(pdfRefusalMessage("too-large", "x.pdf")).toContain("8 Mo");
  });
});
