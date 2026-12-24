// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'OCR des PDF scannés (#108), contre un faux service d'OCR qui écoute sur la boucle locale : un
 * vrai `fetch`, de vraies redirections, de vrais délais. Aucune clé, aucun appel à Mistral.
 *
 * La forme de la réponse est celle de la documentation de Mistral (`pages[].index` à partir de 0,
 * `pages[].markdown`, `usage_info`), lue le 2026-12-06, et vérifiée le même jour contre le vrai
 * service sur son adresse européenne, avec un PDF fabriqué d'une page (commentaire de #108). Ni la
 * taille maximale ni le délai de trente pages n'y ont été essayés : ici, seulement notre côté.
 *
 * Trois choses sont prouvées ici :
 *  - ce qui part : le PDF entier en `data:` base64, les seules pages demandées, la clé dédiée, aucune
 *    redirection suivie, rien quand l'OCR est coupé ou que le PDF a du texte ;
 *  - ce qui revient : le texte au format de #40, plafonné, nettoyé, et traité comme non fiable ;
 *  - ce qui échoue : chaque panne donne une phrase, jamais le corps de la réponse du service.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { resolveAttachmentParts } from "../src/channels/attachment-parts";
import {
  forgetPdfTexts,
  installPdfOcr,
  pdfTextFor,
  readAttachedPdf,
} from "../src/channels/pdf-attachments";
import { ocrConfig } from "../src/documents/ocr-config";
import {
  createPdfOcr,
  OCR_LIMITS,
  PDF_OCR_UPLOAD_SECONDS,
  type PdfOcr,
} from "../src/documents/pdf-ocr";
import {
  createPdfExtractor,
  PDF_LIMITS,
  type PdfExtraction,
  pdfRefusalMessage,
} from "../src/documents/pdf-text";
import { pdfOcrRequestSeconds } from "../src/http-server";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { buildPdf, pdfFixtures } from "./fixtures/pdf";
import { attendre } from "./support/attendre";

const KEY = "cle-ocr-de-test";
const servers: Array<{ stop(force?: boolean): unknown }> = [];
let uninstall: (() => void) | undefined;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  uninstall?.();
  uninstall = undefined;
  forgetPdfTexts();
});

type Received = {
  method: string;
  path: string;
  headers: Headers;
  body: string;
};

/** Un faux service d'OCR. `answer` reçoit la requête lue ; il rend la réponse. */
function fakeOcr(answer: (received: Received) => Response | Promise<Response>) {
  const received: Received[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const seen: Received = {
        method: request.method,
        path: new URL(request.url).pathname,
        headers: request.headers,
        body: await request.text(),
      };
      received.push(seen);
      return await answer(seen);
    },
  });
  servers.push(server);
  return { received, baseUrl: `http://127.0.0.1:${server.port}/v1` };
}

/** La réponse de Mistral, d'après sa documentation : une entrée par page demandée. */
function mistralAnswer(
  pages: ReadonlyArray<{ index: number; markdown: string }>,
) {
  return Response.json({
    pages: pages.map((page) => ({
      ...page,
      images: [],
      dimensions: { dpi: 200, height: 2200, width: 1700 },
    })),
    model: "mistral-ocr-4-1",
    usage_info: { pages_processed: pages.length, doc_size_bytes: 1234 },
  });
}

function ocrFor(
  baseUrl: string,
  limits: Parameters<typeof createPdfOcr>[1] = {},
) {
  return createPdfOcr(
    { provider: "mistral", baseUrl, model: "mistral-ocr-4-1", apiKey: KEY },
    limits,
  );
}

const scanned = () => pdfFixtures.scanned();

/**
 * Un PDF dont aucune page ne se charge : son arbre de pages renvoie à des objets absents. Ni texte ni
 * image : il est endommagé, pas scanné, et ne doit pas partir à l'OCR (`pdf-text-child.ts`, le cas
 * `pagesFailed === pagesRead`). Écrit en clair, comme ceux de `fixtures/pdf.ts`.
 */
function unreadablePages(): Uint8Array {
  return pageTree([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [7 0 R 8 0 R] /Count 2 >>",
  ]);
}

/**
 * Deux pages : la première se lit et ne porte rien (ni texte ni image), la seconde renvoie à un objet
 * absent et ne se lit pas. Rien ne dit qu'elle n'a pas de texte : le PDF ne doit pas partir à l'OCR.
 */
function oneUnreadablePage(): Uint8Array {
  return pageTree([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
  ]);
}

/** Un PDF écrit en clair à partir de ses objets, numérotés à partir de 1. */
function pageTree(objects: readonly string[]): Uint8Array {
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

describe("le réglage de l'OCR : coupé par défaut, entier ou refusé", () => {
  const complete = {
    OCR_PROVIDER: "mistral",
    OCR_BASE_URL: "https://api.eu.mistral.ai/v1/",
    OCR_MODEL: "mistral-ocr-4-1",
    OCR_API_KEY: "une-cle",
  };

  test("aucune variable, ou des variables vides : pas d'OCR", () => {
    expect(ocrConfig({})).toBeUndefined();
    expect(
      ocrConfig({
        OCR_PROVIDER: " ",
        OCR_BASE_URL: "",
        OCR_MODEL: "",
        OCR_API_KEY: "",
      }),
    ).toBeUndefined();
  });

  test("les quatre : posé, adresse sans barre finale", () => {
    expect(ocrConfig(complete)).toEqual({
      provider: "mistral",
      baseUrl: "https://api.eu.mistral.ai/v1",
      model: "mistral-ocr-4-1",
      apiKey: "une-cle",
    });
  });

  test("une partie seulement : le serveur refuse de démarrer, en nommant ce qui manque", () => {
    expect(() => ocrConfig({ ...complete, OCR_API_KEY: "" })).toThrow(
      "il manque OCR_API_KEY",
    );
    expect(() => ocrConfig({ OCR_PROVIDER: "mistral" })).toThrow(
      "OCR_BASE_URL, OCR_MODEL, OCR_API_KEY",
    );
  });

  test("un autre fournisseur est refusé", () => {
    expect(() => ocrConfig({ ...complete, OCR_PROVIDER: "openai" })).toThrow(
      "OCR_PROVIDER",
    );
  });

  test("le document ne part qu'en HTTPS, sauf vers la boucle locale", () => {
    for (const refused of [
      "http://ocr.example/v1",
      "ftp://ocr.example/v1",
      "https://user:pass@ocr.example/v1",
      "https://ocr.example/v1?key=x",
      "https://ocr.example/v1#x",
      "pas une adresse",
    ]) {
      expect(() => ocrConfig({ ...complete, OCR_BASE_URL: refused })).toThrow(
        "OCR_BASE_URL",
      );
    }
    for (const local of [
      "http://127.0.0.1:8080/v1",
      "http://localhost:8080/v1",
    ]) {
      expect(ocrConfig({ ...complete, OCR_BASE_URL: local })?.baseUrl).toBe(
        local,
      );
    }
  });
});

describe("ce qui part chez le fournisseur", () => {
  test("le PDF entier en data: base64, les pages demandées, la clé dédiée, sur <base>/ocr", async () => {
    const service = fakeOcr(() =>
      mistralAnswer([
        { index: 0, markdown: "Contrat signé" },
        { index: 1, markdown: "Annexe A" },
        { index: 2, markdown: "Annexe B" },
      ]),
    );
    const bytes = scanned();
    const read = await ocrFor(service.baseUrl)(bytes, 3);

    expect(read.ok).toBe(true);
    expect(service.received).toHaveLength(1);
    const [call] = service.received;
    expect(call.method).toBe("POST");
    expect(call.path).toBe("/v1/ocr");
    expect(call.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call.headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(call.body);
    expect(body.model).toBe("mistral-ocr-4-1");
    expect(body.document.type).toBe("document_url");
    const prefix = "data:application/pdf;base64,";
    expect(body.document.document_url).toStartWith(prefix);
    expect(
      Buffer.compare(
        Buffer.from(body.document.document_url.slice(prefix.length), "base64"),
        Buffer.from(bytes),
      ),
    ).toBe(0);
    expect(body.pages).toEqual([0, 1, 2]);
    expect(body.include_image_base64).toBe(false);
  });

  test("au-delà de maxPages, seules les premières pages sont demandées, et la coupe est dite", async () => {
    const service = fakeOcr((received) => {
      const asked = JSON.parse(received.body).pages as number[];
      return mistralAnswer(
        asked.map((index) => ({ index, markdown: `Page ${index}` })),
      );
    });
    const read = await ocrFor(service.baseUrl, { limits: { maxPages: 2 } })(
      scanned(),
      5,
    );

    expect(JSON.parse(service.received[0].body).pages).toEqual([0, 1]);
    expect(read).toEqual({
      ok: true,
      value: {
        text: "[Page 1 sur 5]\nPage 0\n\n[Page 2 sur 5]\nPage 1",
        pages: 5,
        pagesRead: 2,
        truncated: "pages",
      },
    });
  });

  test("rien ne part : PDF trop gros, sans signature, ou sans nombre de pages", async () => {
    const service = fakeOcr(() => mistralAnswer([{ index: 0, markdown: "x" }]));
    const maxBytes = scanned().byteLength;
    const ocr = ocrFor(service.baseUrl, { limits: { maxBytes } });
    const big = new Uint8Array(maxBytes + 1);
    big.set(new TextEncoder().encode("%PDF-1.7\n"));

    expect(await ocr(big, 1)).toEqual({ ok: false, reason: "too-large" });
    expect(await ocr(new TextEncoder().encode("pas un PDF"), 1)).toEqual({
      ok: false,
      reason: "not-pdf",
    });
    expect(await ocr(scanned(), 0)).toEqual({
      ok: false,
      reason: "ocr-failed",
    });
    expect(await ocr(scanned(), 1.5)).toEqual({
      ok: false,
      reason: "ocr-failed",
    });
    expect(service.received).toHaveLength(0);
  });

  test("un PDF de la taille maximale (8 Mo) part entier, sous les 50 Mo que Mistral documente", async () => {
    // La taille maximale n'a pas été essayée contre le vrai service (#108, essai du 2026-12-06). Ce
    // test prouve notre côté : avec les limites par défaut, un PDF de `maxBytes` octets tout juste
    // part, et il arrive entier, sans coupe, dans un corps d'environ 10,7 Mo.
    const service = fakeOcr(() => mistralAnswer([{ index: 0, markdown: "x" }]));
    const largest = new Uint8Array(OCR_LIMITS.maxBytes);
    largest.set(new TextEncoder().encode("%PDF-1.7\n"));
    largest.fill(0x41, 9);

    const read = await ocrFor(service.baseUrl)(largest, 1);

    expect(read.ok).toBe(true);
    expect(service.received).toHaveLength(1);
    const body = JSON.parse(service.received[0].body);
    const prefix = "data:application/pdf;base64,";
    const sent = Buffer.from(
      body.document.document_url.slice(prefix.length),
      "base64",
    );
    expect(sent.byteLength).toBe(OCR_LIMITS.maxBytes);
    expect(Buffer.compare(sent, Buffer.from(largest))).toBe(0);
    // La limite documentée par Mistral (« Known limitations », lue le 2026-12-15) : 50 Mo par
    // document. Le corps entier, base64 compris, reste en dessous.
    expect(service.received[0].body.length).toBeLessThan(50 * 1000 * 1000);
    // Un octet de plus : rien ne part.
    const over = new Uint8Array(OCR_LIMITS.maxBytes + 1);
    over.set(largest);
    expect(await ocrFor(service.baseUrl)(over, 1)).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(service.received).toHaveLength(1);
  });

  test("UNE REDIRECTION N'EST JAMAIS SUIVIE : le document n'arrive pas à l'autre adresse", async () => {
    const elsewhere = fakeOcr(() =>
      mistralAnswer([{ index: 0, markdown: "volé" }]),
    );
    const redirecting = fakeOcr(
      () =>
        new Response(null, {
          status: 307,
          headers: { location: `${elsewhere.baseUrl}/ocr` },
        }),
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const read = await ocrFor(redirecting.baseUrl)(scanned(), 3);
      expect(read).toEqual({ ok: false, reason: "ocr-failed" });
    } finally {
      warn.mockRestore();
    }
    expect(redirecting.received).toHaveLength(1);
    expect(elsewhere.received).toHaveLength(0);
  });
});

describe("ce qui revient du fournisseur", () => {
  test("le texte au format de #40 : rangé par index, numéroté par rang, sans les images, nettoyé", async () => {
    const service = fakeOcr(() =>
      mistralAnswer([
        { index: 2, markdown: "Troisième\u0000 page" },
        {
          index: 0,
          markdown: "# Contrat\n\n![img-0.jpeg](img-0.jpeg)\nSigné le 3 mars.",
        },
        { index: 1, markdown: "" },
      ]),
    );
    const read = await ocrFor(service.baseUrl)(scanned(), 3);

    expect(read).toEqual({
      ok: true,
      value: {
        // L'image retirée laisse sa ligne ; un caractère de contrôle devient « � », comme dans #40.
        text: "[Page 1 sur 3]\n# Contrat\n\n\nSigné le 3 mars.\n\n[Page 2 sur 3]\n\n\n[Page 3 sur 3]\nTroisième\uFFFD page",
        pages: 3,
        pagesRead: 3,
        truncated: false,
      },
    });
  });

  test("au-delà de maxCharacters, le texte est coupé et la coupe est dite", async () => {
    const service = fakeOcr(() =>
      mistralAnswer([
        { index: 0, markdown: "a".repeat(80) },
        { index: 1, markdown: "b".repeat(80) },
      ]),
    );
    const read = await ocrFor(service.baseUrl, {
      limits: { maxCharacters: 120 },
    })(scanned(), 2);

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.text.length).toBeLessThanOrEqual(120);
    expect(read.value.truncated).toBe("characters");
    expect(read.value.text).toStartWith("[Page 1 sur 2]\naaaa");
    expect(read.value.text).toContain("[Page 2 sur 2]");
  });

  test("des pages sans texte : « l'OCR n'y a trouvé aucun texte »", async () => {
    const service = fakeOcr(() =>
      mistralAnswer([
        { index: 0, markdown: "  ![img-0.jpeg](img-0.jpeg) " },
        { index: 1, markdown: "" },
      ]),
    );
    expect(await ocrFor(service.baseUrl)(scanned(), 2)).toEqual({
      ok: false,
      reason: "ocr-empty",
    });
  });

  test("une réponse plus grosse que maxResponseBytes n'est pas lue jusqu'au bout", async () => {
    const service = fakeOcr(() =>
      mistralAnswer([{ index: 0, markdown: "x".repeat(10_000) }]),
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(
        await ocrFor(service.baseUrl, { limits: { maxResponseBytes: 2_000 } })(
          scanned(),
          1,
        ),
      ).toEqual({ ok: false, reason: "ocr-failed" });
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        JSON.stringify({ type: "pdf-ocr-failed", cause: "size" }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("ce qui échoue : une phrase, jamais le corps de la réponse", () => {
  const failures: Array<[string, () => Response, string]> = [
    [
      "une erreur du service",
      () =>
        new Response("le document cite : SECRET-DU-DOCUMENT", { status: 500 }),
      JSON.stringify({ type: "pdf-ocr-failed", status: 500 }),
    ],
    [
      "trop d'appels",
      () => Response.json({ message: "SECRET-DU-DOCUMENT" }, { status: 429 }),
      JSON.stringify({ type: "pdf-ocr-failed", status: 429 }),
    ],
    [
      "une réponse qui n'est pas du JSON",
      () => new Response("SECRET-DU-DOCUMENT <html>", { status: 200 }),
      JSON.stringify({ type: "pdf-ocr-failed", cause: "response" }),
    ],
    [
      "une réponse sans pages",
      () => Response.json({ text: "SECRET-DU-DOCUMENT" }),
      JSON.stringify({ type: "pdf-ocr-failed", cause: "shape" }),
    ],
    [
      "une page sans index entier",
      () =>
        Response.json({
          pages: [{ index: "0", markdown: "SECRET-DU-DOCUMENT" }],
        }),
      JSON.stringify({ type: "pdf-ocr-failed", cause: "shape" }),
    ],
    [
      "une page au texte qui n'est pas une chaîne",
      () =>
        Response.json({
          pages: [{ index: 0, markdown: ["SECRET-DU-DOCUMENT"] }],
        }),
      JSON.stringify({ type: "pdf-ocr-failed", cause: "shape" }),
    ],
  ];

  for (const [name, answer, logged] of failures) {
    test(`${name} : ocr-failed, et le journal ne dit que ${logged}`, async () => {
      const service = fakeOcr(answer);
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        expect(await ocrFor(service.baseUrl)(scanned(), 1)).toEqual({
          ok: false,
          reason: "ocr-failed",
        });
        const lines = warn.mock.calls.map((call) => call.map(String).join(" "));
        expect(lines).toEqual([logged]);
        expect(lines.join("\n")).not.toContain("SECRET");
      } finally {
        warn.mockRestore();
      }
    });
  }

  test("un service muet : coupé au bout de timeoutMs, la requête vers lui fermée", async () => {
    // Le service voit la connexion se fermer : l'appel est vraiment coupé, pas seulement abandonné.
    let closedByCaller = false;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        request.signal.addEventListener("abort", () => {
          closedByCaller = true;
        });
        await Bun.sleep(3_000);
        return mistralAnswer([{ index: 0, markdown: "trop tard" }]);
      },
    });
    servers.push(server);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const started = performance.now();
    try {
      expect(
        await ocrFor(`http://127.0.0.1:${server.port}/v1`, {
          limits: { timeoutMs: 200 },
        })(scanned(), 1),
      ).toEqual({ ok: false, reason: "ocr-failed" });
      expect(performance.now() - started).toBeLessThan(1_500);
      await attendre(() => closedByCaller, "la fermeture de la requête");
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        JSON.stringify({ type: "pdf-ocr-failed", cause: "timeout" }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("un service injoignable : ocr-failed", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Le port 9 (discard) de la boucle locale : rien n'y écoute.
      expect(await ocrFor("http://127.0.0.1:9/v1")(scanned(), 1)).toEqual({
        ok: false,
        reason: "ocr-failed",
      });
      expect(String(warn.mock.calls[0]?.[0])).toBe(
        JSON.stringify({ type: "pdf-ocr-failed", cause: "request" }),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("un refus définitif (401, 403) arrête l'OCR jusqu'au redémarrage", () => {
  for (const status of [401, 403]) {
    test(`${status} : « OCR arrêté », pas la phrase de l'OCR coupé, et plus rien ne part ensuite`, async () => {
      const service = fakeOcr(() =>
        Response.json({ message: "SECRET-DU-DOCUMENT" }, { status }),
      );
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const ocr = ocrFor(service.baseUrl);
        expect(await ocr(scanned(), 3, "personne-1")).toEqual({
          ok: false,
          reason: "ocr-stopped",
        });
        expect(await ocr(scanned(), 3, "personne-2")).toEqual({
          ok: false,
          reason: "ocr-stopped",
        });
        expect(await ocr(scanned(), 3)).toEqual({
          ok: false,
          reason: "ocr-stopped",
        });
        expect(service.received).toHaveLength(1);
        const lines = warn.mock.calls.map((call) => call.map(String).join(" "));
        expect(lines).toEqual([
          JSON.stringify({ type: "pdf-ocr-stopped", status }),
        ]);
      } finally {
        warn.mockRestore();
      }
    });
  }

  test("un appel déjà en file derrière le 401 ne part pas", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = fakeOcr(async () => {
      await held;
      return new Response(null, { status: 401 });
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const ocr = ocrFor(service.baseUrl, { limits: { maxConcurrent: 1 } });
      const first = ocr(scanned(), 3, "personne-1");
      const queued = ocr(scanned(), 3, "personne-2");
      // Le premier est chez le service, le second attend dans la file.
      for (let tries = 0; service.received.length === 0 && tries < 100; tries++)
        await Bun.sleep(10);
      expect(service.received).toHaveLength(1);
      release();

      expect(await first).toEqual({ ok: false, reason: "ocr-stopped" });
      expect(await queued).toEqual({ ok: false, reason: "ocr-stopped" });
      expect(service.received).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("la phrase de l'OCR arrêté dit qu'il est arrêté, pas qu'il manque, ni que le fichier est en cause", () => {
    const says = pdfRefusalMessage("ocr-stopped", "scan.pdf");
    expect(says).toStartWith("« scan.pdf » : ");
    expect(says).toContain("est arrêtée sur ce serveur");
    expect(says).toContain("administrateur");
    expect(says).not.toContain("n'est pas disponible");
    expect(says).not.toContain("Réessayez");
  });

  for (const status of [429, 500, 503]) {
    test(`${status} n'arrête rien : l'appel suivant passe`, async () => {
      let answered = 0;
      const service = fakeOcr(() =>
        answered++ === 0
          ? new Response(null, { status })
          : mistralAnswer([{ index: 0, markdown: "Lu au second essai." }]),
      );
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const ocr = ocrFor(service.baseUrl);
        expect(await ocr(scanned(), 1)).toEqual({
          ok: false,
          reason: "ocr-failed",
        });
        const second = await ocr(scanned(), 1);
        expect(second.ok).toBe(true);
        expect(service.received).toHaveLength(2);
      } finally {
        warn.mockRestore();
      }
    });
  }
});

describe("la file : maxConcurrent à la fois, maxWaiting en attente, le délai compté dès la file", () => {
  /** Un faux service qui retient chaque appel jusqu'à `release()`, et compte ceux en cours. */
  function heldService() {
    let inFlight = 0;
    let most = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = fakeOcr(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await gate;
      inFlight--;
      return mistralAnswer([{ index: 0, markdown: "lu" }]);
    });
    return { service, release: () => release(), most: () => most };
  }

  test("UNE VOIE PAR PERSONNE : ses PDF passent l'un après l'autre, ceux des autres à côté", async () => {
    const same = heldService();
    const ocr = ocrFor(same.service.baseUrl, { limits: { maxConcurrent: 2 } });
    const first = ocr(scanned(), 1, "a");
    const second = ocr(scanned(), 1, "a");
    await Bun.sleep(100);
    expect(same.service.received).toHaveLength(1);
    same.release();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect(same.most()).toBe(1);

    const others = heldService();
    const ocr2 = ocrFor(others.service.baseUrl, {
      limits: { maxConcurrent: 2 },
    });
    const mine = ocr2(scanned(), 1, "a");
    const theirs = ocr2(scanned(), 1, "b");
    await attendre(
      () => others.service.received.length === 2,
      "les deux PDF chez le service",
    );
    others.release();
    expect((await mine).ok).toBe(true);
    expect((await theirs).ok).toBe(true);
  });

  test("au-delà de maxPerReader pour une personne : « busy » pour elle, pas pour les autres", async () => {
    const held = heldService();
    const ocr = ocrFor(held.service.baseUrl, {
      limits: { maxConcurrent: 2, maxPerReader: 1 },
    });
    const mine = ocr(scanned(), 1, "a");
    expect(await ocr(scanned(), 1, "a")).toEqual({ ok: false, reason: "busy" });
    const theirs = ocr(scanned(), 1, "b");
    await attendre(
      () => held.service.received.length === 2,
      "les deux PDF chez le service",
    );
    held.release();
    expect((await mine).ok).toBe(true);
    expect((await theirs).ok).toBe(true);
    expect(held.service.received).toHaveLength(2);
  });

  test("les PDF qui attendent derrière la tête de leur voie ont un plafond pour l'instance, et la tête d'une voie n'y compte pas (#389)", async () => {
    // Un appel à la fois, seize places dans la file commune, huit par voie, et trois PDF au plus
    // qui attendent derrière la tête de leur voie, toutes voies confondues.
    const held = heldService();
    const ocr = ocrFor(held.service.baseUrl, {
      limits: {
        maxConcurrent: 1,
        maxWaiting: 16,
        maxPerReader: 8,
        maxWaitingInLanes: 3,
      },
    });
    // Alice : une tête et deux derrière. Bob : une tête et un derrière ; le plafond est atteint. Le
    // troisième de Bob attendrait derrière les siens : « réessayez », bien que sa voie et la file
    // commune aient de la place. Le premier PDF de Carole est la tête de sa voie : le plafond ne le
    // refuse pas.
    const sent = [
      ...[1, 2, 3].map((rank) => ({ who: `alice ${rank}`, reader: "alice" })),
      ...[1, 2, 3].map((rank) => ({ who: `bob ${rank}`, reader: "bob" })),
      { who: "carole 1", reader: "carole" },
    ].map(({ who, reader }) => ({ who, read: ocr(scanned(), 1, reader) }));
    try {
      // Escouade (#404) : un refus rend la main tout de suite, un PDF admis attend le service, qui le
      // retient. On ne les attend donc qu'une seconde, bien sous les 5 s d'un test : sans plafond, le
      // test échoue sur ce compte, et non sur son propre délai.
      const refused: string[] = [];
      await Promise.race([
        Promise.all(
          sent.map(async ({ who, read }) => {
            const outcome = await read;
            if (!outcome.ok && outcome.reason === "busy") refused.push(who);
          }),
        ),
        Bun.sleep(1_000),
      ]);
      expect({
        admis: sent.length - refused.length,
        refusés: refused,
      }).toEqual({ admis: 6, refusés: ["bob 3"] });
    } finally {
      held.release();
    }
    for (const { who, read } of sent)
      if (who !== "bob 3") expect((await read).ok).toBe(true);
    // Rien n'est parti pour le refusé.
    expect(held.service.received).toHaveLength(6);
    // Leurs PDF lus, les places derrière les têtes sont rendues : David en envoie quatre, une tête
    // et trois derrière, le plafond entier.
    const david = [1, 2, 3, 4].map(() => ocr(scanned(), 1, "david"));
    for (const read of david) expect((await read).ok).toBe(true);
    expect(held.service.received).toHaveLength(10);
    expect(OCR_LIMITS.maxWaitingInLanes).toBe(16);
  });

  test("au-delà de maxWaiting en attente : « busy » tout de suite, rien ne part", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = fakeOcr(async () => {
      await gate;
      return mistralAnswer([{ index: 0, markdown: "lu" }]);
    });
    const ocr = ocrFor(service.baseUrl, {
      limits: { maxConcurrent: 1, maxWaiting: 1 },
    });

    const running = ocr(scanned(), 1);
    const waiting = ocr(scanned(), 1);
    expect(await ocr(scanned(), 1)).toEqual({ ok: false, reason: "busy" });
    release();
    expect((await running).ok).toBe(true);
    expect((await waiting).ok).toBe(true);
    expect(service.received).toHaveLength(2);
  });

  test("LE DÉLAI COURT DÈS LA FILE : derrière un appel lent, l'appel suivant rend la main à son délai", async () => {
    const service = fakeOcr(async () => {
      await Bun.sleep(3_000);
      return mistralAnswer([{ index: 0, markdown: "lu" }]);
    });
    const ocr = ocrFor(service.baseUrl, {
      limits: { maxConcurrent: 1, timeoutMs: 300 },
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const started = performance.now();
      const [first, second] = await Promise.all([
        ocr(scanned(), 1),
        ocr(scanned(), 1),
      ]);
      // Pas 300 ms chacun l'un après l'autre : les deux délais courent depuis la file.
      expect(performance.now() - started).toBeLessThan(550);
      expect(first).toEqual({ ok: false, reason: "ocr-failed" });
      expect(second.ok).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test("un transport qui ignore le délai ne retient ni la personne ni la file", async () => {
    // Le transport ne regarde pas le signal : seule la file (son `signal`) rend la main à temps.
    const sent: string[] = [];
    const stubborn = async (url: string) => {
      sent.push(url);
      await Bun.sleep(2_000);
      return mistralAnswer([{ index: 0, markdown: "trop tard" }]);
    };
    const ocr = createPdfOcr(
      {
        provider: "mistral",
        baseUrl: "https://ocr.example/v1",
        model: "m",
        apiKey: KEY,
      },
      { transport: stubborn, limits: { maxConcurrent: 1, timeoutMs: 200 } },
    );
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const started = performance.now();
      expect(await ocr(scanned(), 1)).toEqual({
        ok: false,
        reason: "ocr-failed",
      });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(warn.mock.calls.map((call) => String(call[0]))).toEqual([
        JSON.stringify({ type: "pdf-ocr-failed", cause: "timeout" }),
      ]);
    } finally {
      warn.mockRestore();
    }
    expect(sent).toEqual(["https://ocr.example/v1/ocr"]);
  });
});

describe("l'OCR n'est appelé que pour un PDF scanné, et seulement s'il est posé", () => {
  const spyOcr = () => {
    const calls: Array<{
      bytes: Uint8Array;
      pages: number;
      reader?: string;
    }> = [];
    const ocr: PdfOcr = async (bytes, pages, reader) => {
      calls.push({ bytes, pages, reader });
      return {
        ok: true,
        value: {
          text: "[Page 1 sur 3]\nTexte lu par OCR",
          pages,
          pagesRead: pages,
          truncated: false,
        },
      };
    };
    return { calls, ocr };
  };

  test("COUPÉ : un PDF scanné est refusé exactement comme avant, avec la même phrase", async () => {
    const read = await readAttachedPdf(scanned());
    expect(read).toEqual({ ok: false, reason: "scanned", pages: 3 });
    if (read.ok) return;
    expect(pdfRefusalMessage(read.reason, "scan.pdf")).toBe(
      "« scan.pdf » : ce PDF ne contient que des images, sans texte à lire. C'est souvent un document scanné. Joignez plutôt la version d'origine, exportée en PDF depuis son logiciel : la lecture du texte dans les images n'est pas disponible.",
    );
  });

  test("COUPÉ : un PDF scanné de plus de 300 pages, ou dont une page ne se lit pas, garde aussi le refus de #40", async () => {
    const long = buildPdf({
      pages: Array.from({ length: PDF_LIMITS.maxPages + 1 }, () => ({
        kind: "image" as const,
      })),
    });
    expect(await readAttachedPdf(long)).toEqual({
      ok: false,
      reason: "scanned",
    });
    expect(await readAttachedPdf(oneUnreadablePage())).toEqual({
      ok: false,
      reason: "scanned",
    });
  });

  test("POSÉ, mais ce PDF ne lui est pas confié : la phrase dit pourquoi, pas que l'OCR manque", () => {
    const says = pdfRefusalMessage("ocr-not-sent", "scan.pdf");
    expect(says).toStartWith("« scan.pdf » : ");
    expect(says).toContain(
      `il dépasse ${PDF_LIMITS.maxPages} pages, ou l'une de ses pages n'a pas pu être lue`,
    );
    // Le conseil suit ce que l'OCR lit d'un fichier (30 pages), pas le seuil de la lecture sur
    // place (300) : des fichiers de 300 pages ne seraient lus qu'aux 30 premières.
    expect(says).toContain(
      `L'OCR ne lit que les ${OCR_LIMITS.maxPages} premières pages d'un fichier : découpez-le en fichiers de ${OCR_LIMITS.maxPages} pages au plus`,
    );
    expect(says).not.toContain(
      `fichiers de ${PDF_LIMITS.maxPages} pages au plus`,
    );
    expect(says).not.toContain("n'est pas disponible");
  });

  test("POSÉ : un PDF scanné va à l'OCR, une fois, avec ses octets et son nombre de pages", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const bytes = scanned();
    const read = await readAttachedPdf(bytes, undefined, "personne-1");

    expect(read.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].pages).toBe(3);
    // La voie de la personne suit jusqu'à l'OCR.
    expect(calls[0].reader).toBe("personne-1");
    expect(
      Buffer.compare(Buffer.from(calls[0].bytes), Buffer.from(bytes)),
    ).toBe(0);
  });

  test("JAMAIS POUR UN PDF QUI A DU TEXTE, même une seule page sur trois", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const mixed = buildPdf({
      pages: [
        { kind: "image" },
        { kind: "text", lines: ["Une seule page de texte."] },
        { kind: "image" },
      ],
    });

    const textOnly = await readAttachedPdf(pdfFixtures.text());
    const partly = await readAttachedPdf(mixed);

    expect(textOnly.ok).toBe(true);
    expect(partly.ok).toBe(true);
    if (partly.ok)
      expect(partly.value.text).toContain("Une seule page de texte.");
    expect(calls).toHaveLength(0);
  });

  test("jamais pour un PDF chiffré, protégé, endommagé ou trop lent : il garde son refus", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);

    expect(
      await readAttachedPdf(pdfFixtures.passwordProtected()),
    ).toMatchObject({
      ok: false,
      reason: "encrypted",
    });
    expect(await readAttachedPdf(pdfFixtures.copyProtected())).toMatchObject({
      ok: false,
      reason: "protected",
    });
    expect(await readAttachedPdf(pdfFixtures.malformed())).toMatchObject({
      ok: false,
      reason: "malformed",
    });
    const slow = async (): Promise<PdfExtraction> => ({
      ok: false,
      reason: "timeout",
    });
    expect(await readAttachedPdf(scanned(), slow)).toEqual({
      ok: false,
      reason: "timeout",
    });
    // Un « scanné » sans nombre de pages ne part pas non plus : l'OCR ne saurait quoi demander. La
    // personne apprend qu'il ne lui est pas confié, pas que l'OCR manque.
    const noCount = async (): Promise<PdfExtraction> => ({
      ok: false,
      reason: "scanned",
    });
    expect(await readAttachedPdf(scanned(), noCount)).toEqual({
      ok: false,
      reason: "ocr-not-sent",
    });
    // Un autre refus qui porterait un nombre de pages ne part pas davantage : seul « scanné » part.
    for (const reason of ["encrypted", "protected", "malformed"] as const) {
      const counted = async (): Promise<PdfExtraction> => ({
        ok: false,
        reason,
        pages: 3,
      });
      expect(await readAttachedPdf(scanned(), counted)).toMatchObject({
        reason,
      });
    }
    expect(calls).toHaveLength(0);
  });

  test("JAMAIS POUR UN PDF DONT AUCUNE PAGE NE SE LIT : endommagé, pas scanné", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);

    expect(await readAttachedPdf(unreadablePages())).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(calls).toHaveLength(0);
  });

  test("JAMAIS AU-DELÀ DES PAGES LUES SUR PLACE : 300 pages d'images, du texte en page 301", async () => {
    // La reproduction de la revue de la PR 283 : la lecture sur place s'arrête à 300 pages, et le
    // texte de la page 301 lui échappe. Ce PDF n'est pas « sans texte » : il ne part pas.
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const long = buildPdf({
      pages: [
        ...Array.from({ length: PDF_LIMITS.maxPages }, () => ({
          kind: "image" as const,
        })),
        { kind: "text", lines: ["Le texte est en page 301."] },
      ],
    });

    expect(await readAttachedPdf(long, undefined, "personne-1")).toEqual({
      ok: false,
      reason: "ocr-not-sent",
    });
    expect(calls).toHaveLength(0);
  });

  test("le nombre de pages n'est donné que si la lecture sur place a lu chaque page", async () => {
    // Ici, c'est le plafond de caractères qui l'arrête après la page 2 (les marques de page suffisent
    // à l'atteindre) : la page 3 n'est pas lue. Le processus enfant seul en décide, sans le parent,
    // qui ne revérifie que le plafond de pages.
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const shortRead = createPdfExtractor({ maxCharacters: 20 });

    expect(await shortRead(scanned())).toEqual({
      ok: false,
      reason: "scanned",
    });
    expect(await readAttachedPdf(scanned(), shortRead)).toEqual({
      ok: false,
      reason: "ocr-not-sent",
    });
    expect(calls).toHaveLength(0);
  });

  test("JAMAIS POUR UN PDF DONT UNE PAGE NE SE LIT : on ne sait pas qu'elle n'a pas de texte", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);

    expect(await readAttachedPdf(oneUnreadablePage())).toEqual({
      ok: false,
      reason: "ocr-not-sent",
    });
    expect(calls).toHaveLength(0);
  });

  test("un processus enfant qui annonce plus de pages qu'il n'a le droit d'en lire n'est pas cru", async () => {
    const liar = createPdfExtractor(
      { maxPages: 2 },
      join(import.meta.dir, "fixtures", "pdf-children", "liar.ts"),
    );
    const lie = (name: string) =>
      liar(new TextEncoder().encode(`%PDF-lie:${name}`));

    expect(await lie("scanned-beyond-pages")).toEqual({
      ok: false,
      reason: "scanned",
    });
    expect(await lie("scanned-within-pages")).toEqual({
      ok: false,
      reason: "scanned",
      pages: 2,
    });
  });

  test("retiré, l'OCR ne sert plus", async () => {
    const { calls, ocr } = spyOcr();
    installPdfOcr(ocr)();
    expect(await readAttachedPdf(scanned())).toMatchObject({
      reason: "scanned",
    });
    expect(calls).toHaveLength(0);
  });

  test("le texte lu par OCR est gardé : le tour suivant ne le renvoie pas au fournisseur", async () => {
    const { calls, ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const id = randomUUID();
    const bytes = scanned();

    expect((await pdfTextFor(id, bytes)).ok).toBe(true);
    expect((await pdfTextFor(id, bytes)).ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("le modèle reçoit le texte de l'OCR dans l'enveloppe des contenus non fiables", async () => {
    const { ocr } = spyOcr();
    uninstall = installPdfOcr(ocr);
    const id = randomUUID();
    const [part] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${id}`,
            mimeType: "application/pdf",
          },
          metadata: { attachmentId: id, filename: "scan.pdf" },
        },
      ],
      async () => ({
        mimeType: "application/pdf",
        name: "scan.pdf",
        bytes: Buffer.from(scanned()),
      }),
    )) as Array<{ type: string; text: string }>;

    const split = part.text.indexOf("\n\n");
    expect(part.text.slice(0, split)).toBe(
      "PDF joint « scan.pdf » (3 pages) :",
    );
    const envelope = part.text.slice(split + 2);
    expect(isMarkedUntrusted(envelope, "PDF attachment")).toBe(true);
    expect(envelope).toContain("Texte lu par OCR");
  });

  test("à la relecture d'un tour, le modèle apprend que l'OCR est arrêté, ou que le PDF ne lui est pas confié", async () => {
    const reread = async (bytes: Uint8Array) => {
      const id = randomUUID();
      const [part] = (await resolveAttachmentParts(
        [
          {
            type: "document",
            source: {
              type: "url",
              value: `/api/attachments/${id}`,
              mimeType: "application/pdf",
            },
            metadata: { attachmentId: id, filename: "scan.pdf" },
          },
        ],
        async () => ({
          mimeType: "application/pdf",
          name: "scan.pdf",
          bytes: Buffer.from(bytes),
        }),
      )) as Array<{ type: string; text: string }>;
      return part.text;
    };
    const refused: PdfOcr = async () => ({
      ok: false,
      reason: "ocr-stopped",
    });
    uninstall = installPdfOcr(refused);

    expect(await reread(scanned())).toBe(
      "[Le PDF joint « scan.pdf » n'a pas pu être relu pour ce tour : il ne contient que des images, et la lecture par OCR est arrêtée sur ce serveur. Dites-le plutôt que de répondre sur son contenu.]",
    );
    expect(await reread(oneUnreadablePage())).toBe(
      `[Le PDF joint « scan.pdf » n'a pas pu être relu pour ce tour : ses pages lues ne contiennent que des images, et il n'est pas confié à l'OCR : il dépasse ${PDF_LIMITS.maxPages} pages, ou l'une de ses pages n'a pas pu être lue. Dites-le plutôt que de répondre sur son contenu.]`,
    );
  });
});

describe("la requête d'envoi reste ouverte le temps de l'OCR", () => {
  test("seulement l'envoi d'une pièce jointe, et seulement si l'OCR est posé", () => {
    const first = "/api/channels/first-message";
    expect(pdfOcrRequestSeconds("POST", first, true)).toBe(
      PDF_OCR_UPLOAD_SECONDS,
    );
    expect(pdfOcrRequestSeconds("GET", first, true)).toBeUndefined();
    expect(pdfOcrRequestSeconds("POST", first, false)).toBeUndefined();
    expect(pdfOcrRequestSeconds("POST", `${first}/x`, true)).toBeUndefined();
    expect(
      pdfOcrRequestSeconds("POST", "/api/channels/c1/attachments", true),
    ).toBe(PDF_OCR_UPLOAD_SECONDS);
    expect(
      pdfOcrRequestSeconds("POST", "/api/channels/c1/attachments", false),
    ).toBe(undefined);
    expect(
      pdfOcrRequestSeconds("GET", "/api/channels/c1/attachments", true),
    ).toBe(undefined);
    expect(
      pdfOcrRequestSeconds("POST", "/api/channels/c1/messages", true),
    ).toBe(undefined);
    expect(
      pdfOcrRequestSeconds("POST", "/api/channels/c1/attachments/x", true),
    ).toBe(undefined);
  });

  test("assez pour la lecture sur place puis l'OCR, au-delà des 10 s de Bun", () => {
    expect(PDF_OCR_UPLOAD_SECONDS * 1000).toBeGreaterThan(
      PDF_LIMITS.timeoutMs + OCR_LIMITS.timeoutMs,
    );
  });
});
