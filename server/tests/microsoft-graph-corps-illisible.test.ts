// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1992) : une lecture de Microsoft 365 dont le corps ne se lit pas n'est pas une liste vide.
 *
 * Graph annonce une réponse réussie (200), puis la connexion se coupe, le délai passe, ou le corps
 * n'est pas du JSON. Avant, le collègue IA lisait « Nothing was found » et pouvait répondre à la
 * personne qu'elle n'avait aucun courriel.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { callTool } from "../src/plugins/microsoft-graph";

const vraiFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = vraiFetch;
});

/** Un corps commencé, puis perdu. */
const perdu = (erreur: Error) =>
  new Response(
    new ReadableStream({
      start(controleur) {
        controleur.enqueue(new TextEncoder().encode('{"value":['));
      },
      pull(controleur) {
        controleur.error(erreur);
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
const coupe = () => perdu(new TypeError("connexion coupée"));
const lent = () => perdu(new DOMException("trop lent", "TimeoutError"));
const pasDuJson = () => new Response("<html>Connexion</html>");

/** Répond à chaque requête par la première réponse dont l'adresse contient la clé. */
function graphRepond(reponses: [string, () => Response][]) {
  globalThis.fetch = (async (adresse: URL | string) => {
    const reponse = reponses.find(([cle]) => String(adresse).includes(cle));
    if (!reponse) throw new Error(`requête imprévue : ${adresse}`);
    return reponse[1]();
  }) as typeof fetch;
}
const appeler = (outil: string, args: Record<string, unknown>) =>
  callTool(
    {
      url: "https://graph.example/v1.0",
      token: "jeton",
      actorId: "alice",
      saveFileToComputer: async () => {
        throw new Error("rien ne devait être copié");
      },
    },
    outil,
    args,
  );

const FICHIER = { driveId: "b!disque", itemId: "01FICHIER" };
const LECTURES: [string, Record<string, unknown>][] = [
  ["list_recent_mail", {}],
  ["search_mail", { query: "budget" }],
  ["read_mail", { messageId: "AAMk-1" }],
  ["search_files", { query: "budget" }],
  ["read_file", FICHIER],
  ["save_file_to_computer", FICHIER],
];
const FIN =
  "Nothing was read, so do not conclude that nothing exists: ask again, or tell the person.";

describe("un corps illisible est une erreur (#1992)", () => {
  test.each(LECTURES)(
    "%s : coupé en route, et relançable",
    async (outil, args) => {
      graphRepond([["", coupe]]);
      const lue = await appeler(outil, args);
      expect(lue).toMatchObject({
        isError: true,
        transient: true,
        text: `The connection to Microsoft 365 was lost while reading its answer. ${FIN}`,
      });
    },
  );

  test.each(LECTURES)("%s : trop lent, sans relance", async (outil, args) => {
    graphRepond([["", lent]]);
    const lue = await appeler(outil, args);
    expect(lue.isError).toBe(true);
    expect(lue.text).toBe(
      `Microsoft 365 did not finish its answer in time. ${FIN}`,
    );
    expect(lue.transient).toBeUndefined();
  });

  test.each(LECTURES)("%s : pas du JSON, sans relance", async (outil, args) => {
    for (const reponse of [pasDuJson, () => new Response("null")]) {
      graphRepond([["", reponse]]);
      const lue = await appeler(outil, args);
      expect(lue.isError).toBe(true);
      expect(lue.text).toBe(
        `Microsoft 365 answered with something other than JSON. ${FIN}`,
      );
      expect(lue.transient).toBeUndefined();
    }
  });

  test("le registre garde l'identifiant du fichier qui ne s'est pas lu", async () => {
    graphRepond([["", () => Response.json({ name: "Dossier" })]]);
    const dossier = await appeler("read_file", FICHIER);
    expect(dossier.identifiers).toBeDefined();
    graphRepond([["", coupe]]);
    const lue = await appeler("read_file", FICHIER);
    expect(lue.identifiers).toEqual(dossier.identifiers);
  });
});

describe("ce qui ne change pas (#1992)", () => {
  test("une liste de pièces jointes ou une fiche trop longue reste dite trop longue (#519)", async () => {
    const tropLong = () => new Response("x".repeat(2_000_001));
    graphRepond([
      ["/attachments", tropLong],
      ["/items/", tropLong],
      ["", () => Response.json({ id: "AAMk-1", hasAttachments: true })],
    ]);
    for (const [outil, args] of [
      ["read_mail", { messageId: "AAMk-1" }],
      ["read_file", FICHIER],
    ] as const) {
      const lue = await appeler(outil, args);
      expect(lue.isError).toBe(true);
      expect(lue.text).toContain("answered with more than 2000000 characters");
    }
  });

  test.each([
    ["list_recent_mail", {}],
    ["search_mail", { query: "budget" }],
    ["search_files", { query: "budget" }],
  ] as [string, Record<string, unknown>][])(
    "%s : une vraie liste vide reste une liste vide",
    async (outil, args) => {
      graphRepond([["", () => Response.json({ value: [] })]]);
      const lue = await appeler(outil, args);
      expect(lue.isError).toBe(false);
      expect(lue.text).toContain("Nothing was found");
    },
  );

  test("l'agenda garde sa propre phrase", async () => {
    graphRepond([["", coupe]]);
    const lue = await appeler("list_events", {
      start: "2026-12-08T00:00:00Z",
      end: "2026-12-09T00:00:00Z",
    });
    expect(lue.isError).toBe(true);
    expect(lue.text).toContain("unreadable calendar");
  });
});

describe("les pièces jointes d'un courriel (#1992)", () => {
  const courriel = () =>
    Response.json({
      id: "AAMk-1",
      subject: "Budget",
      hasAttachments: true,
      body: { contentType: "text", content: "Voir la pièce jointe." },
    });
  const INCONNUES =
    "attachments: this message has some, but Microsoft 365 did not list them. Do not say it has none.";

  test.each([
    ["liste coupée", coupe],
    ["liste refusée", () => new Response("{}", { status: 503 })],
  ])("%s : le courriel se lit, et dit qu'il en a", async (_nom, reponse) => {
    graphRepond([
      ["/attachments", reponse],
      ["", courriel],
    ]);
    const lue = await appeler("read_mail", { messageId: "AAMk-1" });
    expect(lue.isError).toBe(false);
    expect(lue.text).toContain("Voir la pièce jointe.");
    expect(lue.text).toContain(INCONNUES);
  });

  test("liste lue : leurs noms, sans cette phrase", async () => {
    graphRepond([
      [
        "/attachments",
        () => Response.json({ value: [{ name: "budget.ods", size: 12 }] }),
      ],
      ["", courriel],
    ]);
    const lue = await appeler("read_mail", { messageId: "AAMk-1" });
    expect(lue.text).toContain("budget.ods");
    expect(lue.text).not.toContain(INCONNUES);
  });
});
