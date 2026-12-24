// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1974) : une lecture d'un connecteur intégré qui échoue pour une raison qui passe est
 * relancée, comme le guide du RSSI le dit de toute application.
 *
 * Ces connecteurs rendent leur propre phrase (« data.gouv.fr a répondu 503. », « SearXNG answered
 * 503. »), où `transientAnswer` ne lisait aucun mot connu : une panne d'une seconde était rendue
 * tout de suite au collègue IA. Ils marquent maintenant la réponse, d'après l'état HTTP ou l'erreur.
 *
 * Chaque cas passe par le vrai `callTool` du connecteur et les vraies relances (`withReadRetries`),
 * sans leurs attentes. Seul le premier `fetch` échoue ; les suivants atteignent le faux service.
 * Que le magasin ne relance jamais une écriture est tenu par `relances-lecture.integration.test.ts`.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { installerLecteurAgenda } from "../src/plugins/agenda-coffre";
import { callTool as agenda } from "../src/plugins/caldav";
import {
  callTool as donneesOuvertes,
  oublierLesFiches,
} from "../src/plugins/donnees-ouvertes";
import { callTool as googleDrive } from "../src/plugins/google-drive-rest";
import { callTool as grist } from "../src/plugins/grist";
import { callTool as docs } from "../src/plugins/lasuite-docs";
import { callTool as fichiers } from "../src/plugins/lasuite-drive";
import type { McpCallResult } from "../src/plugins/mcp";
import { callTool as microsoft } from "../src/plugins/microsoft-graph";
import { resetSearchBudget, callTool as searxng } from "../src/plugins/searxng";
import { withReadRetries } from "../src/plugins/transient";
import { agendasFictifs, demarrerCalDavDeTest } from "./support/caldav-de-test";
import { startFakeGrist } from "./support/fake-grist";
import { startFakeLaSuite } from "./support/fake-lasuite";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

const NOTE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const PERSONNE = "personne-alice";

const fauxDocs = startFakeLaSuite({
  documents: [
    {
      id: NOTE,
      title: "Note de cadrage",
      content: "# Cadrage\n\nTexte de la note.",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const fauxFichiers = startFakeLaSuiteDrive({
  items: [
    {
      id: NOTE,
      title: "notes.md",
      type: "file",
      mimetype: "text/markdown",
      content: "# Notes de réunion",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const fauxGrist = startFakeGrist({
  orgs: [{ id: 1, domain: "escouade", member: true }],
  documents: [
    {
      id: "Suivi1",
      name: "Suivi des dossiers",
      org: "escouade",
      workspace: "Service",
      tables: [],
    },
  ],
});
const fauxAgenda = demarrerCalDavDeTest({
  style: "radicale",
  agendas: agendasFictifs(),
  adresses: [],
});

const vraiFetch = globalThis.fetch;
const avant = process.env.SEARXNG_URL;
beforeEach(() => {
  oublierLesFiches();
  resetSearchBudget();
  process.env.SEARXNG_URL = "https://recherche.example";
  installerLecteurAgenda(async () => ({
    identifiant: "alice",
    motDePasse: "essai-alice",
    adresse: "alice@essai.example",
  }));
});
afterEach(() => {
  globalThis.fetch = vraiFetch;
  if (avant === undefined) delete process.env.SEARXNG_URL;
  else process.env.SEARXNG_URL = avant;
});
afterAll(() => {
  installerLecteurAgenda(null);
  fauxDocs.stop();
  fauxFichiers.stop();
  fauxGrist.stop();
  fauxAgenda.arreter();
});

/**
 * Pendant le premier essai, chaque `fetch` échoue ainsi (l'agenda en essaie plusieurs pour se
 * trouver) ; ensuite, il atteint `service`, ou le faux serveur local.
 */
let essais = 0;
function premierEssaiEchoue(
  echec: () => Response,
  service: ((url: URL) => unknown) | undefined,
) {
  essais = 0;
  globalThis.fetch = (async (adresse: URL | string, init?: RequestInit) => {
    if (essais <= 1) return echec();
    return service
      ? Response.json(service(new URL(adresse)))
      : await vraiFetch(adresse, init);
  }) as typeof fetch;
}

type Cas = {
  lire: (signal?: AbortSignal) => Promise<McpCallResult>;
  /** Ce que la lecture réussie contient. */
  attendu: string;
  service?: (url: URL) => unknown;
};

const CONNECTEURS: [string, Cas][] = [
  [
    "Données ouvertes",
    {
      lire: (signal) =>
        donneesOuvertes(
          { url: "builtin://donnees-ouvertes", actorId: PERSONNE, signal },
          "search_datasets",
          { query: "écoles" },
        ),
      attendu: "Aucun jeu",
      service: () => ({ data: [], total: 0 }),
    },
  ],
  [
    "SearXNG",
    {
      lire: (signal) =>
        searxng({ url: "builtin://searxng", signal }, "web_search", {
          query: "écoles",
        }),
      attendu: "Annuaire",
      service: () => ({
        results: [
          { title: "Annuaire", url: "https://a.example/", content: "x" },
        ],
      }),
    },
  ],
  [
    "Microsoft 365",
    {
      lire: (signal) =>
        microsoft(
          { url: "https://graph.example/v1.0", token: "jeton", signal },
          "list_recent_mail",
          {},
        ),
      attendu: "Comité",
      service: () => ({ value: [{ id: "m1", subject: "Comité" }] }),
    },
  ],
  [
    "Google Drive",
    {
      lire: (signal) =>
        googleDrive(
          { url: "https://drive.example/v3", token: "jeton", signal },
          "list_recent_files",
          {},
        ),
      attendu: "Budget",
      service: () => ({ files: [{ id: "f1", name: "Budget" }] }),
    },
  ],
  [
    "Docs, une liste",
    {
      lire: (signal) =>
        docs(
          {
            url: fauxDocs.docsApiUrl,
            token: fauxDocs.issueAccessToken("alice"),
            signal,
          },
          "list_recent_documents",
          {},
          fauxDocs.environment(),
        ),
      attendu: "Note de cadrage",
    },
  ],
  [
    "Docs, un document",
    {
      lire: (signal) =>
        docs(
          {
            url: fauxDocs.docsApiUrl,
            token: fauxDocs.issueAccessToken("alice"),
            signal,
          },
          "read_document",
          { documentId: NOTE },
          fauxDocs.environment(),
        ),
      attendu: "Texte de la note",
    },
  ],
  [
    "Fichiers",
    {
      lire: (signal) =>
        fichiers(
          {
            url: fauxFichiers.driveApiUrl,
            token: fauxFichiers.issueAccessToken("alice"),
            signal,
          },
          "read_file",
          { fileId: NOTE },
          fauxFichiers.environment(),
        ),
      attendu: "Notes de réunion",
    },
  ],
  [
    "Grist",
    {
      lire: (signal) =>
        grist(
          { url: fauxGrist.apiUrl, signal },
          "list_documents",
          {},
          fauxGrist.environment(),
        ),
      attendu: "Suivi des dossiers",
    },
  ],
  [
    "Agenda CalDAV",
    {
      lire: (signal) =>
        agenda(
          { url: "builtin://agenda", actorId: PERSONNE, signal },
          "list_calendars",
          {},
          { AGENDA_CALDAV_URL: fauxAgenda.url, MCP_ALLOWED_HOSTS: "127.0.0.1" },
        ),
      attendu: "Travail",
    },
  ],
];

const sansAttendre = async () => {};
const relancer = (cas: Cas, signal?: AbortSignal) =>
  withReadRetries(
    () => {
      essais++;
      return cas.lire(signal);
    },
    sansAttendre,
    signal,
  );

describe("une panne qui passe est relancée (#1974)", () => {
  test.each(CONNECTEURS)("%s : un 503, puis la réponse", async (_nom, cas) => {
    premierEssaiEchoue(
      () => new Response("panne", { status: 503 }),
      cas.service,
    );
    const resultat = await relancer(cas);
    expect(resultat.text).toContain(cas.attendu);
    expect(resultat.isError).toBe(false);
    expect(essais).toBe(2);
  });

  test.each(CONNECTEURS)(
    "%s : une connexion perdue, puis la réponse",
    async (_nom, cas) => {
      premierEssaiEchoue(() => {
        throw new TypeError("fetch failed");
      }, cas.service);
      const resultat = await relancer(cas);
      expect(resultat.text).toContain(cas.attendu);
      expect(resultat.isError).toBe(false);
      expect(essais).toBe(2);
    },
  );
});

/** Une réponse annoncée réussie, dont la connexion se coupe pendant le corps. */
const coupee = (
  status: number,
  erreur: Error = new TypeError("connexion coupée"),
) =>
  new Response(
    new ReadableStream({
      start(controleur) {
        controleur.enqueue(new TextEncoder().encode('{"da'));
      },
      pull(controleur) {
        controleur.error(erreur);
      },
    }),
    { status },
  );
/**
 * Une réponse de Microsoft 365 ou de Google Drive coupée en route n'est pas relancée ici : le guide du
 * RSSI le dit. Le contenu d'un fichier de Fichiers a ses tests plus bas.
 */
const CORPS_LUS = CONNECTEURS.filter(
  ([nom]) => nom !== "Microsoft 365" && nom !== "Google Drive",
);
test.each(CORPS_LUS)(
  "%s : une réponse coupée en route est relancée (#1974)",
  async (nom, cas) => {
    premierEssaiEchoue(
      () => coupee(nom === "Agenda CalDAV" ? 207 : 200),
      cas.service,
    );
    const resultat = await relancer(cas);
    expect(resultat.text).toContain(cas.attendu);
    expect(essais).toBe(2);
  },
);

describe("le contenu d'un fichier de Fichiers, coupé en route (#1974)", () => {
  const TYPES: [string, string, string][] = [
    ["un texte", "notes.md", "text/markdown"],
    ["un PDF", "timeout.pdf", "application/pdf"],
    [
      "un document",
      "note.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  ];
  /** La fiche se lit ; seul le contenu échoue, à chaque essai. */
  async function lireCoupe(title: string, mimetype: string, erreur: Error) {
    const id = "aaaaaaaa-9999-4999-8999-aaaaaaaaaaaa";
    fauxFichiers.items.set(id, {
      id,
      title,
      type: "file",
      mimetype,
      content: "x",
      readers: ["alice"],
      editors: ["alice"],
    });
    let telechargements = 0;
    globalThis.fetch = (async (adresse: URL | string, init?: RequestInit) => {
      if (!new URL(adresse).pathname.startsWith("/media/"))
        return await vraiFetch(adresse, init);
      telechargements++;
      return coupee(200, erreur);
    }) as typeof fetch;
    try {
      const resultat = await withReadRetries(
        () =>
          fichiers(
            {
              url: fauxFichiers.driveApiUrl,
              token: fauxFichiers.issueAccessToken("alice"),
              actorId: PERSONNE,
            },
            "read_file",
            { fileId: id },
            fauxFichiers.environment(),
          ),
        sansAttendre,
      );
      expect(resultat.isError).toBe(true);
      return telechargements;
    } finally {
      fauxFichiers.items.delete(id);
    }
  }

  test.each(TYPES)("%s : relancé deux fois", async (_quoi, titre, type) => {
    expect(await lireCoupe(titre, type, new TypeError("coupée"))).toBe(3);
  });
  test.each(TYPES)(
    "%s : un délai dépassé n'est pas relancé",
    async (_quoi, titre, type) => {
      const echu = new DOMException("trop long", "TimeoutError");
      expect(await lireCoupe(titre, type, echu)).toBe(1);
    },
  );
});

test("un 429 de Google Drive n'est pas relancé, même quand il dit « Rate Limit Exceeded » (#1974)", async () => {
  const cas = CONNECTEURS.find(([nom]) => nom === "Google Drive")?.[1];
  if (!cas) throw new Error("connecteur absent");
  premierEssaiEchoue(
    () =>
      Response.json(
        { error: { code: 429, message: "Rate Limit Exceeded" } },
        { status: 429 },
      ),
    cas.service,
  );
  const resultat = await relancer(cas);
  expect(resultat.text).toContain("Rate Limit Exceeded");
  expect(essais).toBe(1);
});

describe("ce qui n'est pas relancé (#1974)", () => {
  const REFUS: [string, () => Response][] = [
    ["un 429", () => new Response("", { status: 429 })],
    ["un refus (400)", () => new Response("", { status: 400 })],
  ];
  for (const [quoi, echec] of REFUS)
    test.each(CONNECTEURS)(`%s : ${quoi}`, async (_nom, cas) => {
      premierEssaiEchoue(echec, cas.service);
      const resultat = await relancer(cas);
      expect(resultat.isError).toBe(true);
      expect(essais).toBe(1);
    });

  test.each(CONNECTEURS)("%s : un délai dépassé", async (_nom, cas) => {
    const echu = new DOMException("trop long", "TimeoutError");
    const delai = spyOn(AbortSignal, "timeout").mockImplementation(() =>
      AbortSignal.abort(echu),
    );
    try {
      premierEssaiEchoue(() => {
        throw echu;
      }, cas.service);
      // Chez Grist, un délai dépassé est un refus, que son connecteur lève.
      const resultat = await relancer(cas).catch(() => ({ isError: true }));
      expect(resultat.isError).toBe(true);
      expect(essais).toBe(1);
    } finally {
      delai.mockRestore();
    }
  });

  test.each(CONNECTEURS)("%s : un appel arrêté", async (_nom, cas) => {
    const stop = new AbortController();
    premierEssaiEchoue(() => {
      stop.abort();
      throw new DOMException("arrêté", "AbortError");
    }, cas.service);
    const resultat = await relancer(cas, stop.signal);
    expect(resultat.isError).toBe(true);
    expect(resultat.transient).toBeUndefined();
    expect(essais).toBe(1);
  });
});
