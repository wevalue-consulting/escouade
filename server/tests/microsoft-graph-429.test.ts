// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1726) : un 429 de Microsoft Graph dit au collègue IA combien attendre.
 *
 * Graph limite les requêtes par un 429, et dit dans `Retry-After` combien attendre : un nombre de
 * secondes, ou une date HTTP. Avant, le refus ne disait que son statut, son code et la phrase de
 * Graph : le collègue IA ne savait pas combien attendre, et pouvait réessayer aussitôt.
 *
 * Le faux Graph répond l'erreur que Microsoft documente (`{ error: { code, message } }`), avec
 * l'en-tête que chaque test choisit.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { delaiAnnonce } from "../src/plugins/delai-annonce";
import { callTool } from "../src/plugins/microsoft-graph";
import { reportedFailureForTheTrail } from "../src/plugins/plugin-store/model";
import { transientAnswer } from "../src/plugins/transient";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/** L'en-tête `Retry-After` et la phrase de Graph, choisis par chaque test. */
let retryAfter: string | null = null;
let phrase = "Application is over its MailboxConcurrency limit.";

const graph = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () =>
    Response.json(
      { error: { code: "TooManyRequests", message: phrase } },
      {
        status: 429,
        headers: retryAfter === null ? {} : { "retry-after": retryAfter },
      },
    ),
});
const connexion = { url: graph.url.origin, token: "jeton" };

afterAll(() => {
  graph.stop(true);
});

const REFUS = "Microsoft 365 refused this request (429, TooManyRequests).";
const SANS_DELAI = `${REFUS} Wait about a minute before trying again; nothing was retried.`;
const apres = (secondes: number) =>
  `${REFUS} Wait ${secondes} s before trying again; nothing was retried.`;

/** Une lecture, un brouillon et une invitation : les trois passent par la même requête à Graph. */
const OUTILS = [
  ["list_recent_mail", {}],
  [
    "create_draft",
    {
      to: ["directrice@example.test"],
      subject: "Compte rendu",
      body: "Bonjour.",
    },
  ],
  [
    "create_event",
    {
      subject: "Échéance du rapport",
      start: "2027-01-07T09:00:00Z",
      end: "2027-01-07T10:00:00Z",
      attendees: ["directrice@example.test"],
    },
  ],
] as const;

const appeler = async (outil: string, args: Record<string, unknown>) =>
  await callTool(connexion, outil, { ...args });

describe("#1726. Un 429 de Graph dit combien attendre", () => {
  test("un délai en secondes : le refus le dit, pour une lecture comme pour une écriture", async () => {
    retryAfter = "30";
    for (const [outil, args] of OUTILS) {
      const resultat = await appeler(outil, args);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toBe(apres(30));
    }
  });

  test("un délai en date HTTP : le refus dit les secondes qui restent", async () => {
    retryAfter = new Date(Date.now() + 90_000).toUTCString();
    for (const [outil, args] of OUTILS) {
      const resultat = await appeler(outil, args);
      const secondes = Number(/Wait (\d+) s /.exec(resultat.text)?.[1]);
      // La date HTTP est à la seconde : 89 à 90 s selon l'instant de la requête.
      expect(secondes).toBeGreaterThanOrEqual(88);
      expect(secondes).toBeLessThanOrEqual(90);
      expect(resultat.text).toBe(apres(secondes));
    }
  });

  test("un délai démesuré est borné à une heure, une date passée vaut 0 s", async () => {
    retryAfter = "999999999999";
    expect((await appeler("list_recent_mail", {})).text).toBe(apres(3_600));
    retryAfter = new Date(Date.now() + 86_400_000).toUTCString();
    expect((await appeler("list_recent_mail", {})).text).toBe(apres(3_600));
    retryAfter = "Wed, 21 Oct 2015 07:28:00 GMT";
    expect((await appeler("list_recent_mail", {})).text).toBe(apres(0));
  });

  test("une valeur absente ou illisible : environ une minute, sans rien casser ni rien recopier", async () => {
    for (const valeur of [
      null,
      "",
      "  ",
      "abc",
      "-5",
      "1.5",
      "0x10",
      "1e3",
      "12/31/2999",
      "<b>30</b>",
    ]) {
      retryAfter = valeur;
      for (const [outil, args] of OUTILS) {
        const resultat = await appeler(outil, args);
        expect(resultat.isError).toBe(true);
        expect(resultat.text).toBe(SANS_DELAI);
      }
    }
  });

  test("la phrase de Graph n'est pas recopiée, et la ligne du registre garde le délai", async () => {
    retryAfter = "45";
    phrase = `Panne ${"[lien](https://exemple.test) ".repeat(40)}`;
    try {
      for (const [outil, args] of OUTILS) {
        const resultat = await appeler(outil, args);
        expect(resultat.text).toBe(apres(45));
        expect(resultat.text).not.toContain("Panne");
        // La ligne `mcp.call_failed` que garde le registre, bornée à 400 caractères.
        expect(
          reportedFailureForTheTrail(resultat.text, "microsoft-graph"),
        ).toBe(resultat.text);
      }
    } finally {
      phrase = "Application is over its MailboxConcurrency limit.";
    }
  });

  test("le refus n'est pas pris pour une panne passagère : rien ne le rejoue avant le délai", async () => {
    for (const valeur of ["30", null]) {
      retryAfter = valeur;
      const resultat = await appeler("list_recent_mail", {});
      expect(transientAnswer(resultat)).toBe(false);
    }
  });
});

describe("#1726. Un 429 de SharePoint au téléchargement d'un fichier", () => {
  const microsoft = startFakeMicrosoft({
    mailboxes: {
      alice: {
        messages: [],
        events: [],
        files: [
          {
            driveId: "b!driveAlice",
            itemId: "01ITEMNOTES",
            name: "notes-comite.md",
            mimeType: "text/markdown",
            content: "# Comité\nDécision : budget validé.",
          },
        ],
      },
    },
  });
  afterAll(() => microsoft.stop());
  const alice = {
    url: microsoft.graphUrl,
    token: microsoft.issueAccessToken("alice"),
  };

  /** Graph répond, puis l'adresse pré-signée de SharePoint répond 429 avec cet en-tête. */
  const lire = async (valeur: string | null) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const adresse = input instanceof Request ? input.url : String(input);
      if (adresse.includes(`//${microsoft.downloadHost}/download/`))
        return new Response("Too Many Requests", {
          status: 429,
          headers: valeur === null ? {} : { "retry-after": valeur },
        });
      return real(input, init);
    }) as unknown as typeof fetch;
    try {
      return await callTool(alice, "read_file", {
        driveId: "b!driveAlice",
        itemId: "01ITEMNOTES",
      });
    } finally {
      globalThis.fetch = real;
    }
  };

  test("le refus dit combien attendre, ou environ une minute", async () => {
    const avecDelai = await lire("20");
    expect(avecDelai.isError).toBe(true);
    expect(avecDelai.text).toBe(
      "The file could not be downloaded (429). Wait 20 s before trying again; nothing was retried.",
    );
    expect(avecDelai.identifiers).toEqual({ file: "b!driveAlice/01ITEMNOTES" });
    expect((await lire("abc")).text).toBe(
      "The file could not be downloaded (429). Wait about a minute before trying again; nothing was retried.",
    );
  });
});

describe("#1726. delaiAnnonce, partagé avec les données ouvertes", () => {
  const lire = (valeur: string) =>
    delaiAnnonce(new Response(null, { headers: { "retry-after": valeur } }));

  test("des secondes entières, ou une date HTTP", () => {
    expect(lire("30")).toBe(30);
    expect(lire(" 30 ")).toBe(30);
    expect(lire("0")).toBe(0);
    expect(lire("99999")).toBe(3_600);
    expect(lire("Wed, 21 Oct 2015 07:28:00 GMT")).toBe(0);
  });

  test("une autre forme ne se lit pas : -5 n'est plus l'an -5, ni 1.5 une date", () => {
    for (const valeur of ["-5", "1.5", "abc", "12/31/2999", "Infinity", "0x10"])
      expect(lire(valeur)).toBeUndefined();
  });
});
