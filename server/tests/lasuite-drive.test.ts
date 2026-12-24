// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import {
  DOCX_MIME,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import {
  DEPOT_CONTREDIT,
  REFUS_DEPOT,
  REFUS_DEPOT_AVANT_CARTE,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
import { APPROVAL_PREVIEW_CHARS } from "../src/approvals/types";
import { extractPdfText } from "../src/documents/pdf-text";
import {
  accountOf,
  callTool,
  contentUrlAdmitted,
  listTools,
  MAX_FILENAME_LENGTH,
  MAX_UPLOAD_BYTES,
  readBeforeApproval,
  refusalBeforeApproval,
  UPLOAD_TYPES,
  uploadFileName,
} from "../src/plugins/lasuite-drive";
import { MAX_RESULT_CHARS } from "../src/plugins/mcp";
import { vendorAnswer } from "../src/plugins/tools";
import { CONNECTION_UNCHANGED } from "../src/plugins/transient";
import { markUntrusted } from "../src/untrusted-content";
import { docx, wp, xlsx, xrow } from "./fixtures/office";
import { buildPdf } from "./fixtures/pdf";
import {
  CORPS_A_ADRESSE,
  DETAIL_LU,
  DETAIL_PIEGE,
  HOTE_DU_FOURNISSEUR,
  MORCEAUX_D_ADRESSE,
  STATUTS,
} from "./support/erreurs-la-suite";
import {
  CONNEXION_COUPEE,
  CONNEXION_COUPEE_LUE,
  erreurDeFetch,
  HOTE_INTROUVABLE,
  MESSAGE_PIEGE,
  MESSAGE_PIEGE_LU,
  MESSAGES_A_ADRESSE,
  piegeAvecAdresse,
} from "./support/erreurs-reseau";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import {
  cacheDans,
  IGNORABLES_HORS_FORMAT,
  plagesQuiChangent,
} from "./support/ignorables";
import {
  lectureDe,
  liensDe,
  liensWeb,
  NOEUDS_INTERDITS,
  PIEGE,
  PIEGES_DE_LIEN,
} from "./support/liens-markdown";

/**
 * Escouade (#76) : le serveur d'outils Fichiers (Drive), contre un faux Fichiers et un faux stockage
 * objet.
 *
 * Deux personnes, Alice et Bruno. Ce que ces tests tiennent : la recherche, les listes, la lecture
 * (texte et PDF), le dépôt (à la racine et dans un dossier), et ce qui n'arrive jamais : le jeton de
 * la personne au stockage objet, un contenu envoyé ailleurs que chez le stockage configuré, une
 * adresse de contenu suivie hors de la route de Fichiers, une redirection suivie, un chemin que le
 * module n'écrit pas.
 */

const ALICE_FOLDER = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ALICE_NOTE = "aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa";
const ALICE_IN_FOLDER = "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa";
const ALICE_PDF = "aaaaaaaa-4444-4444-8444-aaaaaaaaaaaa";
const ALICE_SHEET = "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa";
const ALICE_PENDING = "aaaaaaaa-6666-4666-8666-aaaaaaaaaaaa";
const SHARED_READ_ONLY = "cccccccc-1111-4111-8111-cccccccccccc";
const BRUNO_NOTE = "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb";
/** Revue de la PR 332 : deux fichiers de Dora aux noms qui tentent de détourner leur lien. */
const DORA_AUTOMATIQUE = "dddddddd-1111-4111-8111-dddddddddddd";
const DORA_BARRE = "dddddddd-2222-4222-8222-dddddddddddd";
const ALICE_BIG_PDF = "aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa";
const ALICE_ODD_TEXT = "aaaaaaaa-8888-4888-8888-aaaaaaaaaaaa";
const ALICE_ODD_FOLDER = "aaaaaaaa-9999-4999-8999-aaaaaaaaaaaa";
/** Les caractères qui ne doivent jamais arriver au modèle : un nul, une étiquette, un forçage. */
const TAG = "\u{E0049}\u{E0047}\u{E004E}";
// biome-ignore lint/suspicious/noControlCharactersInRegex: les repérer est le but.
const UNSEEN = /[\u0000\u202E\u{E0000}-\u{E007F}]/u;
const ALICE_SECRET = "Budget : 120 000 euros, à ne pas diffuser.";

const fake = startFakeLaSuiteDrive({
  items: [
    {
      id: ALICE_FOLDER,
      title: "Équipe projet",
      type: "folder",
      readers: ["alice", "claire"],
      editors: ["alice"],
      linkReach: "authenticated",
      updatedAt: "2026-12-04T09:00:00Z",
    },
    {
      id: ALICE_NOTE,
      title: "note-cadrage.md",
      type: "file",
      content: `# Cadrage\n\n${ALICE_SECRET}`,
      mimetype: "text/markdown",
      readers: ["alice"],
      editors: ["alice"],
      updatedAt: "2026-12-05T09:00:00Z",
    },
    {
      id: ALICE_IN_FOLDER,
      title: "planning-cadrage.csv",
      type: "file",
      content: "semaine;tâche\n1;cadrage\n",
      mimetype: "text/csv",
      readers: [],
      editors: [],
      parentId: ALICE_FOLDER,
    },
    {
      id: ALICE_PDF,
      title: "rapport.pdf",
      type: "file",
      content: buildPdf({
        pages: [{ kind: "text", lines: ["Rapport annuel", "En hausse."] }],
      }),
      mimetype: "application/pdf",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: ALICE_SHEET,
      // Escouade (#571, tableur) : un format que le connecteur décrit sans le lire (un classeur est
      // lu depuis #571, une présentation depuis #1407 ; un dessin Visio, jamais).
      title: "plan.vsdx",
      type: "file",
      content: "PK\u0003\u0004binaire",
      mimetype: "application/vnd.ms-visio.drawing",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: ALICE_PENDING,
      title: "en-cours.txt",
      type: "file",
      content: "pas encore",
      uploadState: "analyzing",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: SHARED_READ_ONLY,
      title: "Archives",
      type: "folder",
      readers: ["bruno", "alice"],
      editors: ["bruno"],
    },
    {
      id: BRUNO_NOTE,
      title: "note-de-bruno.txt",
      type: "file",
      content: "Planning des congés.",
      readers: ["bruno"],
      editors: ["bruno"],
    },
    {
      id: DORA_AUTOMATIQUE,
      title: PIEGES_DE_LIEN.automatique.texte,
      type: "file",
      content: "Un lien piégé.",
      mimetype: "text/plain",
      readers: ["dora"],
      editors: ["dora"],
    },
    {
      id: DORA_BARRE,
      title: PIEGES_DE_LIEN.barre.texte,
      type: "file",
      content: "Un lien piégé.",
      mimetype: "text/plain",
      readers: ["dora"],
      editors: ["dora"],
    },
  ],
});
const ENVIRONMENT = fake.environment();
const alice = () => ({
  url: fake.driveApiUrl,
  token: fake.issueAccessToken("alice"),
  actorId: "alice",
});
const bruno = () => ({
  url: fake.driveApiUrl,
  token: fake.issueAccessToken("bruno"),
  actorId: "bruno",
});

beforeEach(() => {
  fake.answerUploadWith(undefined);
  fake.setSearchOpen(true);
  fake.setIndexedSearch(false);
  fake.setContentByToken(true);
  fake.policyOn(null);
  fake.contentOn(null);
  fake.redirectEverythingTo(null);
  fake.storageRedirectsTo(null);
  fake.mediaRedirectsTo(null);
  fake.storageRefusesWith(null);
});

afterAll(() => {
  fake.stop();
  // Aucun test n'a demandé un chemin que le module n'écrit pas : partage, suppression, `download`.
  expect(fake.forbiddenRequests).toEqual([]);
  // Rien n'est jamais parti « ailleurs ».
  expect(fake.elsewhereRequests).toEqual([]);
  // Le jeton d'une personne n'est jamais allé au stockage objet.
  for (const sent of fake.storageRequests) {
    expect(sent.headers.authorization).toBeUndefined();
  }
});

/**
 * #1415 : le compte de la personne, lu au retour d'un consentement. Fichiers refuse (401) le jeton
 * d'une personne qu'il ne connaît pas encore : il ne crée son compte qu'à sa première visite.
 */
describe("le compte de la personne (#74, #1415)", () => {
  test("une personne que Fichiers connaît : son adresse", async () => {
    expect(await accountOf(alice(), ENVIRONMENT)).toEqual([
      "alice@ministere.test",
    ]);
  });

  test("un jeton que Fichiers refuse : la personne lui est inconnue", async () => {
    expect(
      await accountOf(
        { url: fake.driveApiUrl, token: "jeton-inconnu", actorId: "alice" },
        ENVIRONMENT,
      ),
    ).toBe("unknown_to_vendor");
  });

  test("un autre refus, ou le 401 qui demande une session du navigateur (#355), ne le dit pas", async () => {
    try {
      for (const refusal of [
        { status: 403, body: { type: "client_error", errors: [] } },
        { status: 500, body: {} },
        {
          status: 401,
          body: { error: "the authentication session has expired" },
        },
      ]) {
        fake.refuseWith(refusal);
        expect(await accountOf(alice(), ENVIRONMENT)).toBeNull();
      }
    } finally {
      fake.refuseWith(null);
    }
  });
});

describe("la liste des outils", () => {
  test("les six outils de Fichiers", async () => {
    const tools = await listTools({ url: fake.driveApiUrl });
    expect(
      tools.find((tool) => tool.name === "read_file")?.inputSchema,
    ).toMatchObject({
      properties: { startLine: { type: "integer" } },
      required: ["fileId"],
    });
    // #1080 : la réserve est un booléen, jamais une liste de personnes.
    expect(
      tools.find((tool) => tool.name === "upload_file")?.inputSchema,
    ).toMatchObject({
      properties: { restrictedAudience: { type: "boolean" } },
      required: ["filename", "content"],
    });
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "list_files",
      "list_folder",
      "read_file",
      "save_file_to_computer",
      "search_files",
      "upload_file",
    ]);
  });
});

describe("lire, avec le jeton de la personne", () => {
  test("Alice liste son premier niveau, et ne voit rien de Bruno", async () => {
    const result = await callTool(alice(), "list_files", {}, ENVIRONMENT);
    expect(result.isError).toBe(false);
    expect(result.text).toContain("[Équipe projet]");
    expect(result.text).toContain(`folderId: ${ALICE_FOLDER}`);
    expect(result.text).toContain(`fileId: ${ALICE_NOTE}`);
    expect(result.text).toContain(
      `${fake.driveOrigin}/explorer/items/files/${ALICE_NOTE}/`,
    );
    expect(result.text).toContain(
      `${fake.driveOrigin}/explorer/items/${ALICE_FOLDER}/`,
    );
    expect(result.text).not.toContain("note-de-bruno");
    // Un fichier encore analysé le dit.
    expect(result.text).toContain("state: analyzing");
    expect(result.identifiers?.folderIds).toContain(ALICE_FOLDER);
    expect(result.identifiers?.fileIds).toContain(ALICE_NOTE);
    expect(fake.requests.at(-1)).toMatchObject({
      method: "GET",
      path: "/external_api/v1.0/items/",
      query: { ordering: "-updated_at" },
      owner: "alice",
    });
  });

  test("la recherche couvre toute l'arborescence quand Fichiers l'ouvre", async () => {
    const result = await callTool(
      alice(),
      "search_files",
      { query: "CADRAGE" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("note-cadrage.md");
    expect(result.text).toContain("planning-cadrage.csv");
    expect(result.text).not.toContain("This Drive instance does not open");
    expect(fake.requests.at(-1)).toMatchObject({
      path: "/external_api/v1.0/items/search/",
      query: { title: "CADRAGE" },
    });
  });

  /*
   * #1769 : Fichiers cherche par `unaccent__icontains`, la requête d'un seul tenant. Les guillemets
   * qui l'entourent n'y sont pas cherchés, et une recherche vide de plusieurs mots le dit.
   */
  test("#1769 · les guillemets qui entourent la requête ne sont pas cherchés, et le modèle le lit", async () => {
    for (const query of [
      '"note-cadrage"',
      "« note-cadrage »",
      "“note-cadrage”",
    ]) {
      const result = await callTool(
        alice(),
        "search_files",
        { query },
        ENVIRONMENT,
      );
      expect({ query, isError: result.isError }).toEqual({
        query,
        isError: false,
      });
      expect(result.text).toStartWith(
        'The quotation marks around the query were removed: Drive searched for "note-cadrage".',
      );
      expect(result.text).toContain("note-cadrage.md");
      expect(fake.requests.at(-1)).toMatchObject({
        path: "/external_api/v1.0/items/search/",
        query: { title: "note-cadrage" },
      });
    }
    // Sans guillemets, rien n'est dit.
    const sans = await callTool(
      alice(),
      "search_files",
      { query: "note-cadrage" },
      ENVIRONMENT,
    );
    expect(sans.text).not.toContain("quotation marks");
  });

  test("#1769 · une recherche vide de plusieurs mots dit qu'elle cherche d'un seul tenant", async () => {
    const result = await callTool(
      alice(),
      "search_files",
      { query: "cadrage note" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      'No name contains "cadrage note" as written: Drive looks for the query as one run of characters, so words in another order or with other words between them may not match. Search again with one distinctive word before concluding that it is absent. No matching file or folder was visible in this search.',
    );
    const mot = await callTool(
      alice(),
      "search_files",
      { query: "introuvable" },
      ENVIRONMENT,
    );
    expect(mot.text).toBe(
      "No matching file or folder was visible in this search.",
    );
  });

  test("#1769 · la description dit au modèle comment Fichiers cherche", async () => {
    const tool = (await listTools({ url: fake.driveApiUrl })).find(
      (candidate) => candidate.name === "search_files",
    );
    expect(tool?.inputSchema).toMatchObject({
      properties: {
        query: {
          description:
            "Text that the names must contain as written, in one run of characters, case aside (at most 200 characters). One or two distinctive words find more than a whole name.",
        },
      },
    });
  });

  test("sans l'action search, la recherche se rabat sur le premier niveau, et le dit", async () => {
    fake.setSearchOpen(false);
    const result = await callTool(
      alice(),
      "search_files",
      { query: "cadrage" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "This Drive instance does not open its search",
    );
    expect(result.text).toContain("note-cadrage.md");
    // Le fichier rangé dans un dossier n'est pas vu au premier niveau.
    expect(result.text).not.toContain("planning-cadrage.csv");
    expect(fake.requests.at(-1)).toMatchObject({
      path: "/external_api/v1.0/items/",
      query: { title: "cadrage", ordering: "-updated_at" },
    });
  });

  test("avec un indexeur, la recherche se rabat sur le premier niveau et dit la vraie cause, pas de reconnecter (#355)", async () => {
    fake.setIndexedSearch(true);
    const before = fake.requests.length;
    const result = await callTool(
      alice(),
      "search_files",
      { query: "cadrage" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "This Drive instance runs its search through a search index that its external API cannot use",
    );
    expect(result.text).toContain("reconnecting Drive would not change this");
    expect(result.text).not.toContain("did not accept this person's sign-in");
    expect(result.text).not.toContain("they reconnect Drive");
    expect(result.text).toContain("note-cadrage.md");
    expect(result.text).not.toContain("planning-cadrage.csv");
    // L'adresse de reconnexion silencieuse que Fichiers donne n'arrive pas au modèle.
    expect(result.text).not.toContain("refresh_url");
    expect(result.text).not.toContain("prompt=none");
    expect(result.text).not.toContain("openid-connect");
    // La recherche, refusée, puis la liste de premier niveau filtrée par nom.
    expect(
      fake.requests.slice(before).map(({ path, query, owner }) => ({
        path,
        query,
        owner,
      })),
    ).toEqual([
      {
        path: "/external_api/v1.0/items/search/",
        query: { title: "cadrage" },
        owner: "alice",
      },
      {
        path: "/external_api/v1.0/items/",
        query: { title: "cadrage", ordering: "-updated_at" },
        owner: "alice",
      },
    ]);
  });

  /*
   * #372 point 2 : le repli doit aussi ne montrer que ce que la personne ouvre. Aucun élément de
   * premier niveau d'une autre personne ne correspond à « cadrage » ; « note » en a un, la note de
   * Bruno. Le filtre est celui de Fichiers (la liste est lue avec le jeton de la personne) : ce test
   * échoue si le repli se fait sans ce jeton, ou si la liste de premier niveau ne filtre pas par accès.
   */
  for (const [repli, regler] of [
    ["sans l'action search", () => fake.setSearchOpen(false)],
    ["avec un indexeur", () => fake.setIndexedSearch(true)],
  ] as const) {
    test(`${repli}, le repli ne montre pas l'élément d'une autre personne au nom qui correspond (#372)`, async () => {
      regler();
      // Le piège est armé : la note de Bruno est au premier niveau, et son nom correspond.
      const chezBruno = await callTool(
        bruno(),
        "search_files",
        { query: "note" },
        ENVIRONMENT,
      );
      expect(chezBruno.isError).toBe(false);
      expect(chezBruno.text).toContain("note-de-bruno.txt");
      expect(chezBruno.text).toContain(
        "only top-level files and folders were searched by name",
      );

      const before = fake.requests.length;
      const result = await callTool(
        alice(),
        "search_files",
        { query: "note" },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      expect(result.text).toContain(
        "only top-level files and folders were searched by name",
      );
      expect(result.text).toContain("note-cadrage.md");
      expect(result.text).not.toContain("note-de-bruno");
      expect(result.text).not.toContain(BRUNO_NOTE);
      expect(result.identifiers?.fileIds).toEqual([ALICE_NOTE]);
      expect(fake.requests.slice(before).at(-1)).toMatchObject({
        path: "/external_api/v1.0/items/",
        query: { title: "note", ordering: "-updated_at" },
        owner: "alice",
      });
    });
  }

  test("un jeton que Fichiers refuse : la recherche dit de reconnecter, sans se rabattre (#355)", async () => {
    // Même avec un indexeur : le jeton est vérifié avant la recherche, et son refus est un vrai 401.
    fake.setIndexedSearch(true);
    const before = fake.requests.length;
    const result = await callTool(
      { url: fake.driveApiUrl, token: "jeton-inconnu", actorId: "alice" },
      "search_files",
      { query: "cadrage" },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toBe(
      "Drive did not accept this person's sign-in. If they have never opened Drive, they must sign in to Drive once; otherwise they reconnect Drive on Connections.",
    );
    expect(fake.requests.slice(before).map(({ path }) => path)).toEqual([
      "/external_api/v1.0/items/search/",
    ]);
  });

  test("une recherche vide est refusée avant le réseau", async () => {
    const before = fake.requests.length;
    const result = await callTool(
      alice(),
      "search_files",
      { query: "   " },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(fake.requests.length).toBe(before);
  });

  test("Alice liste un dossier", async () => {
    const result = await callTool(
      alice(),
      "list_folder",
      { folderId: ALICE_FOLDER },
      ENVIRONMENT,
    );
    expect(result.text).toContain("planning-cadrage.csv");
    expect(result.identifiers).toEqual({
      fileIds: [ALICE_IN_FOLDER],
      folderIds: [],
    });
  });

  test("un identifiant qui n'est pas un UUID est refusé avant le réseau", async () => {
    const before = fake.requests.length;
    for (const [tool, key] of [
      ["list_folder", "folderId"],
      ["read_file", "fileId"],
    ] as const) {
      const result = await callTool(
        alice(),
        tool,
        { [key]: `${ALICE_FOLDER}/../../users/me` },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
    }
    expect(fake.requests.length).toBe(before);
  });

  test("Alice lit un fichier texte : le jeton ne va qu'à la route de CE fichier, chez Fichiers", async () => {
    const result = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain(ALICE_SECRET);
    expect(result.text).toContain("type: text/markdown");
    expect(result.note).toBeUndefined();
    expect(result.identifiers).toEqual({ fileId: ALICE_NOTE });
    const media = fake.requests.at(-1);
    expect(media?.path).toBe(`/media/item/${ALICE_NOTE}/note-cadrage.md`);
    expect(media?.authorization).toStartWith("Bearer access-alice-");
  });

  test("un CSV de plus de 40 000 caractères se lit en trois appels, une seule fois par ligne entière", async () => {
    const source = Array.from(
      { length: 950 },
      (_, i) =>
        `Chapitre ${i + 1};Crédits prévus pour les bâtiments;${150_000 + i},75`,
    );
    const fichier = source.join("\n");
    expect(fichier.length).toBeGreaterThan(40_000);
    fake.items.set(ALICE_ODD_TEXT, {
      id: ALICE_ODD_TEXT,
      title: "credits.csv",
      type: "file",
      mimetype: "text/csv",
      content: fichier,
      readers: ["alice"],
      editors: [],
    });
    try {
      const lues: string[] = [];
      let args: { fileId: string; startLine?: number } = {
        fileId: ALICE_ODD_TEXT,
      };
      for (let appel = 1; appel <= 3; appel++) {
        const depart = lues.length + 1;
        const resultat = await callTool(
          alice(),
          "read_file",
          args,
          ENVIRONMENT,
        );
        expect(resultat.isError).toBe(false);
        expect(resultat.identifiers).toEqual({ fileId: ALICE_ODD_TEXT });
        expect(resultat.text).toContain(
          `fileId: ${ALICE_ODD_TEXT}\ntype: text/csv`,
        );
        expect(resultat.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
        const corps = resultat.text
          .slice(resultat.text.indexOf("\n\n") + 2)
          .split("\n");
        expect(corps).toEqual(
          source.slice(depart - 1, depart - 1 + corps.length),
        );
        lues.push(...corps);
        expect(resultat.truncated).toBe(appel < 3);
        expect(vendorAnswer(resultat)).toBe(
          `${markUntrusted(resultat.text, "connector result")}\n\n${resultat.note}`,
        );
        if (appel < 3) {
          const position = source.slice(0, lues.length).join("\n").length;
          const suite = { fileId: ALICE_ODD_TEXT, startLine: lues.length + 1 };
          expect(resultat.note).toBe(
            `[truncated: lines ${depart} to ${lues.length} were read, each one whole, up to character ${position} of the file, which goes on. To read the rest, call read_file with ${JSON.stringify(suite)}.]`,
          );
          args = suite;
        } else {
          expect(resultat.note).toBe(
            `[Lines ${depart} to ${source.length} were read, each one whole: the file ends there.]`,
          );
        }
      }
      expect(lues).toEqual(source);
    } finally {
      fake.items.delete(ALICE_ODD_TEXT);
    }
  });

  test("un en-tête de plus de 1 024 caractères laisse la place aux lignes entières", async () => {
    const contenu =
      "Recettes 2026 ; chapitre 70 ; montant voté 123 456,78 euros.";
    const fichier = {
      id: ALICE_ODD_TEXT,
      title: "extrait.txt",
      type: "file" as const,
      content: contenu,
      updatedAt: "x",
      readers: ["alice"],
      editors: [],
    };
    fake.items.set(ALICE_ODD_TEXT, fichier);
    const lire = () =>
      callTool(alice(), "read_file", { fileId: ALICE_ODD_TEXT }, ENVIRONMENT);
    try {
      // La longueur du lien dépend du port du faux serveur. Mesurer l'en-tête avec un seul « x ».
      const temoin = await lire();
      const enTete = temoin.text.slice(0, temoin.text.indexOf("\n\n"));
      expect(enTete).toEndWith("updated: x");
      for (const taille of [
        1_024,
        MAX_RESULT_CHARS - 26,
        1_025,
        MAX_RESULT_CHARS + 1,
      ]) {
        const date = "x".repeat(taille - enTete.length + 1);
        fake.items.set(ALICE_ODD_TEXT, { ...fichier, updatedAt: date });
        const lu = await lire();
        const attendu =
          taille <= 1_024
            ? enTete.slice(0, -1) + date
            : `fileId: ${ALICE_ODD_TEXT}`;
        expect(lu.isError).toBe(false);
        expect(lu.text).toBe(`${attendu}\n\n${contenu}`);
        expect(lu.truncated).toBe(false);
        expect(lu.note).toBeUndefined();
      }
    } finally {
      fake.items.delete(ALICE_ODD_TEXT);
    }
  });

  test("le départ invalide est refusé avant le réseau, le départ après la fin donne le nombre de lignes", async () => {
    const before = fake.requests.length;
    const invalide = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE, startLine: 0 },
      ENVIRONMENT,
    );
    expect(invalide.isError).toBe(true);
    expect(fake.requests.length).toBe(before);
    const fin = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE, startLine: 4 },
      ENVIRONMENT,
    );
    expect(fin.isError).toBe(true);
    expect(fin.text).toBe(
      "Le fichier compte 3 lignes. Aucune ligne à lire depuis la ligne 4.",
    );
  });

  test("un départ en milieu de PDF est refusé avant le téléchargement", async () => {
    const before = fake.requests.length;
    const resultat = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_PDF, startLine: 2 },
      ENVIRONMENT,
    );
    expect(resultat.isError).toBe(true);
    expect(resultat.text).toContain("sans startLine");
    expect(fake.requests.slice(before).map((requete) => requete.path)).toEqual([
      `/external_api/v1.0/items/${ALICE_PDF}/`,
    ]);
  });

  test("Alice lit un PDF, par le lecteur isolé", async () => {
    const result = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_PDF },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("(PDF, 1 page)");
    expect(result.text).toContain("Rapport annuel");
  });

  /*
   * Escouade (#1747) : un long PDF se lit en plusieurs fois, par startCharacter, comme dans
   * Microsoft 365 depuis #1746. Un rapport de 20 pages, environ 81 000 caractères : plus que la
   * limite d'un appel (19 000), moins que celle d'une pièce jointe (120 000).
   */
  describe("Escouade (#1747) : la suite d'un long PDF, par startCharacter", () => {
    const LONG_PDF = "aaaaaaaa-1747-4747-8747-aaaaaaaaaaaa";
    const RAPPORT = buildPdf({
      pages: Array.from({ length: 20 }, (_, page) => ({
        kind: "text" as const,
        lines: Array.from({ length: 50 }, (_, line) =>
          `r${page + 1} l${line + 1} `.padEnd(80, "y"),
        ),
      })),
    });
    const MARQUE = "(PDF, 20 pages)\n\n";
    const lire = (startCharacter?: number) =>
      callTool(
        alice(),
        "read_file",
        {
          fileId: LONG_PDF,
          ...(startCharacter === undefined ? {} : { startCharacter }),
        },
        ENVIRONMENT,
      );
    const corps = (text: string) => {
      const at = text.indexOf(MARQUE);
      expect(at).toBeGreaterThan(0);
      return text.slice(at + MARQUE.length);
    };

    test("il se lit en entier en plusieurs appels, sans trou ni doublon, et la dernière note dit que tout a été lu", async () => {
      fake.items.set(LONG_PDF, {
        id: LONG_PDF,
        title: "rapport-annuel.pdf",
        type: "file",
        content: RAPPORT,
        mimetype: "application/pdf",
        readers: ["alice"],
        editors: ["alice"],
      });
      try {
        const reference = await extractPdfText(RAPPORT, {
          maxCharacters: MAX_EXTRACTED_CHARACTERS,
        });
        if (!reference.ok) throw new Error(reference.reason);
        expect(reference.value.truncated).toBe(false);
        const parts: string[] = [];
        const notes: (string | undefined)[] = [];
        let start: number | undefined;
        for (let appels = 0; appels < 20; appels++) {
          const result = await lire(start);
          expect(result.isError).toBe(false);
          // La note est hors du texte, donc hors de l'enveloppe.
          expect(result.text).not.toContain("startCharacter");
          const part = corps(result.text);
          expect(part.length).toBeLessThanOrEqual(19_000);
          parts.push(part);
          notes.push(result.note);
          const suite = /Pour lire la suite : startCharacter (\d+)\.\]$/.exec(
            result.note ?? "",
          );
          if (suite === null) {
            expect(result.truncated).toBe(false);
            break;
          }
          expect(result.truncated).toBe(true);
          expect(Number(suite[1])).toBe((start ?? 1) + part.length);
          start = Number(suite[1]);
        }
        expect(parts.length).toBeGreaterThanOrEqual(4);
        expect(parts.join("")).toBe(reference.value.text);
        expect(notes[0]).toMatch(
          /^\[PDF coupé : limite de 19000 caractères par appel atteinte\. Lu dans cet appel : les caractères 1 à \d+ de son texte, qui en compte \d+\. La suite n'a pas été lue dans cet appel\. Pour lire la suite : startCharacter \d+\.\]$/,
        );
        expect(notes.at(-1)).toMatch(
          new RegExp(
            `^\\[PDF lu à partir du caractère \\d+ de son texte : .* Lu dans cet appel : les caractères \\d+ à ${reference.value.text.length}, le dernier de son texte\\. Tout ce qui suit le caractère \\d+ a été lu\\.\\]$`,
          ),
        );
      } finally {
        fake.items.delete(LONG_PDF);
      }
    });

    test("un départ après la fin d'un PDF court : rien n'est lu, et la note dit sa longueur", async () => {
      const entier = await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_PDF },
        ENVIRONMENT,
      );
      expect("note" in entier).toBe(false);
      const marque = "(PDF, 1 page)\n\n";
      const longueur =
        entier.text.length - entier.text.indexOf(marque) - marque.length;
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_PDF, startCharacter: longueur + 10 },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      expect(result.text).toEndWith("(PDF, 1 page)");
      expect(result.note).toBe(
        `[Ce PDF n'a que ${longueur} caractères de texte : rien n'a été lu à partir du caractère ${longueur + 10}.]`,
      );
    });
  });

  test("le texte lu arrive sans caractère nul, étiquette ni forçage de direction", async () => {
    fake.items.set(ALICE_ODD_TEXT, {
      id: ALICE_ODD_TEXT,
      title: "notes.txt",
      type: "file",
      // Le type aussi vient de Fichiers, et va au modèle dans l'en-tête et dans les listes.
      mimetype: "text/plain\u202E",
      content: `Budget\u0000 2027${TAG} : \u202Exetna riov`,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_ODD_TEXT },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      expect(result.text).not.toMatch(UNSEEN);
      // Le nul devient le caractère de remplacement ; le reste du texte est intact.
      expect(result.text).toContain("Budget\uFFFD 2027 : xetna riov");
      expect(result.text).toContain("type: text/plain\n");
      const listed = await callTool(alice(), "list_files", {}, ENVIRONMENT);
      expect(listed.text).toContain("notes.txt");
      expect(listed.text).not.toMatch(UNSEEN);
    } finally {
      fake.items.delete(ALICE_ODD_TEXT);
    }
  });

  test("un nom suit la règle des champs d'une ligne (`surUneLigne`, #335), pas une règle à part", async () => {
    // L'ancienne règle des noms ne changeait que CR et LF, laissait passer un caractère de contrôle,
    // et retirait les liants : une famille d'emoji était coupée en trois.
    fake.items.set(ALICE_ODD_TEXT, {
      id: ALICE_ODD_TEXT,
      title:
        "Compte\u2028rendu\u0085final\u0007 👨\u200D👩\u200D👧 x\u200By.txt",
      type: "file",
      mimetype: "text/plain",
      content: "Rien de plus.",
      readers: ["alice"],
      editors: ["alice"],
    });
    const montre = "Compte rendu final\uFFFD 👨\u200D👩\u200D👧 xy.txt";
    try {
      const lu = await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_ODD_TEXT },
        ENVIRONMENT,
      );
      expect(lu.isError).toBe(false);
      expect(lu.text).toContain(`[${montre}](`);
      const listed = await callTool(alice(), "list_files", {}, ENVIRONMENT);
      expect(listed.text).toContain(`[${montre}](`);
      for (const texte of [lu.text, listed.text]) {
        // biome-ignore lint/suspicious/noControlCharactersInRegex: les repérer est le but.
        expect(texte).not.toMatch(/[\u2028\u0085\u0007\u{E0000}-\u{E007F}]/u);
        expect(texte.isWellFormed()).toBe(true);
      }
    } finally {
      fake.items.delete(ALICE_ODD_TEXT);
    }
  });

  test("un PDF plus lourd que ce qu'il annonce : le téléchargement s'arrête à la limite", async () => {
    // Les métadonnées disent 1 000 octets ; la route en sert six fois la limite des PDF.
    fake.items.set(ALICE_BIG_PDF, {
      id: ALICE_BIG_PDF,
      title: "annexe.pdf",
      type: "file",
      mimetype: "application/pdf",
      declaredSize: 1_000,
      streamedBytes: MAX_PDF_BYTES * 6,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_BIG_PDF },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toContain("dépasse la limite");
      const stream = fake.streams.get(ALICE_BIG_PDF);
      // Le client s'arrête peu après la limite (plus ce que la connexion tenait déjà) : il ne tire
      // pas les 48 Mo.
      expect(stream?.pulled ?? 0).toBeLessThan(MAX_PDF_BYTES * 3);
    } finally {
      fake.items.delete(ALICE_BIG_PDF);
    }
  });

  test("un PDF sans personne n'est pas téléchargé", async () => {
    const before = fake.requests.length;
    const { actorId: _none, ...anonymous } = alice();
    const result = await callTool(
      anonymous,
      "read_file",
      { fileId: ALICE_PDF },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    // La seule requête est la lecture de l'élément ; la route du fichier n'est pas demandée.
    expect(fake.requests.slice(before).map((sent) => sent.path)).toEqual([
      `/external_api/v1.0/items/${ALICE_PDF}/`,
    ]);
  });

  test("un dossier, un tableur, un fichier pas encore prêt : décrits, pas téléchargés", async () => {
    for (const [id, said] of [
      [ALICE_FOLDER, "is a folder, not a file"],
      [ALICE_SHEET, "cannot read as text"],
      [ALICE_PENDING, "state: analyzing"],
    ] as const) {
      const before = fake.requests.length;
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: id },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toContain(said);
      expect(
        fake.requests
          .slice(before)
          .some((sent) => sent.path.startsWith("/media/")),
      ).toBe(false);
    }
  });

  test("une adresse de contenu hors de Fichiers n'est pas suivie, et le jeton n'y part pas", async () => {
    fake.contentOn(fake.elsewhereOrigin);
    const result = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("outside its own file route");
    expect(fake.elsewhereRequests).toEqual([]);
  });

  test("contentUrlAdmitted : l'origine de Fichiers, la route de CE fichier, un seul segment", () => {
    const origin = "https://fichiers.ministere.test";
    const id = ALICE_NOTE;
    const ok = `${origin}/media/item/${id}/note.md`;
    expect(contentUrlAdmitted(ok, origin, id)?.href).toBe(ok);
    for (const bad of [
      `https://ailleurs.test/media/item/${id}/note.md`,
      `${origin}/media/item/${BRUNO_NOTE}/note.md`,
      `${origin}/api/v1.0/items/${id}/`,
      `${origin}/media/item/${id}/`,
      `${origin}/media/item/${id}/a/b.md`,
      `${origin}/media/item/${id}/..%2f..%2fx`,
      `${origin}/media/item/${id}/note.md?x=1`,
      `${origin}/media/item/${id}/note.md#x`,
      `https://u:p@fichiers.ministere.test/media/item/${id}/note.md`,
      `http://fichiers.ministere.test/media/item/${id}/note.md`,
    ]) {
      expect(contentUrlAdmitted(bad, origin, id)).toBeNull();
    }
    expect(contentUrlAdmitted(42, origin, id)).toBeNull();
  });

  test("Fichiers qui ne sert pas le contenu à un jeton : read_file dit quoi régler", async () => {
    fake.setContentByToken(false);
    const result = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("media_auth");
    expect(result.text).not.toContain(ALICE_SECRET);
  });

  test("Bruno ne voit ni ne lit les fichiers d'Alice", async () => {
    const listed = await callTool(bruno(), "list_files", {}, ENVIRONMENT);
    expect(listed.text).not.toContain("note-cadrage");
    const read = await callTool(
      bruno(),
      "read_file",
      { fileId: ALICE_NOTE },
      ENVIRONMENT,
    );
    expect(read.isError).toBe(true);
    expect(read.text).toContain("403");
    // Le détail de Fichiers (drf-standardized-errors), sans double point.
    expect(read.text).toContain(
      "You do not have permission to perform this action. Either",
    );
    expect(read.text).not.toContain(ALICE_SECRET);
  });

  test("une redirection de Fichiers n'est jamais suivie", async () => {
    fake.redirectEverythingTo(fake.elsewhereOrigin);
    const result = await callTool(alice(), "list_files", {}, ENVIRONMENT);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("redirect");
    expect(fake.elsewhereRequests).toEqual([]);
  });

  test("une redirection de la route d'un fichier n'est pas suivie, et le jeton n'y part pas", async () => {
    fake.mediaRedirectsTo(fake.elsewhereOrigin);
    const result = await callTool(
      alice(),
      "read_file",
      { fileId: ALICE_NOTE },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("redirect");
    expect(fake.elsewhereRequests).toEqual([]);
  });

  test("une connexion qui nomme une autre adresse est refusée avant le réseau", async () => {
    const before = fake.requests.length;
    const result = await callTool(
      { ...alice(), url: `${fake.elsewhereOrigin}/external_api/v1.0` },
      "list_files",
      {},
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(fake.requests.length).toBe(before);
    expect(fake.elsewhereRequests).toEqual([]);
  });

  test("sans configuration, rien ne part", async () => {
    const before = fake.requests.length;
    const result = await callTool(alice(), "list_files", {}, {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain("not set up");
    expect(fake.requests.length).toBe(before);
  });
});

describe("déposer un fichier", () => {
  test("à la racine : réservé en octets, envoyé au stockage sans le jeton, puis annoncé", async () => {
    const content = "# Compte rendu\n\nDécisions : été, café.\n";
    const bytes = new TextEncoder().encode(content).byteLength;
    expect(bytes).toBeGreaterThan(content.length);
    const storageBefore = fake.storageRequests.length;
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "Compte rendu 2026/12.md", content },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Uploaded [Compte rendu 2026-12.md]");
    expect(result.text).toContain("at the top level");
    const id = result.identifiers?.fileId as string;
    expect(result.identifiers).toEqual({ fileId: id });
    const reserve = fake.requests.find(
      (sent) =>
        sent.method === "POST" && sent.path === "/external_api/v1.0/items/",
    );
    expect(JSON.parse(reserve?.body ?? "{}")).toEqual({
      type: "file",
      filename: "Compte rendu 2026-12.md",
      size: bytes,
    });
    const put = fake.storageRequests.slice(storageBefore);
    expect(put).toHaveLength(1);
    const [sent] = put;
    if (!sent) throw new Error("Aucun envoi au stockage objet.");
    expect(sent.method).toBe("PUT");
    expect(sent.path).toStartWith(`${fake.bucketPath}/item/${id}/`);
    expect(sent.headers.authorization).toBeUndefined();
    expect(sent.headers["x-amz-acl"]).toBe("private");
    expect(sent.headers["content-type"]).toBe("text/markdown");
    expect(new TextDecoder().decode(sent.body)).toBe(content);
    expect(fake.requests.at(-1)).toMatchObject({
      method: "POST",
      path: `/external_api/v1.0/items/${id}/upload-ended/`,
      owner: "alice",
    });
    expect(fake.items.get(id)?.uploadState).toBe("ready");
  });

  for (const [cas, reponse] of [
    [
      "sans identifiant",
      ({ id: _id, ...rest }: Record<string, unknown>) => rest,
    ],
    [
      "avec un identifiant nul",
      (summary: Record<string, unknown>) => ({ ...summary, id: null }),
    ],
  ] as const) {
    test(`une confirmation ${cas} reste un succès, avec la référence réservée (#1246)`, async () => {
      fake.answerUploadWith(reponse);
      const filename = `succes-${cas.replaceAll(" ", "-")}.md`;
      const result = await callTool(
        alice(),
        "upload_file",
        { filename, content: "Relevé." },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      const id = result.identifiers?.fileId as string;
      expect(fake.items.get(id)?.title).toBe(filename);
      expect(result.text).toContain(`/explorer/items/files/${id}/`);
      expect(result.text).toContain(`fileId: ${id}`);
    });
  }

  for (const [cas, autre] of [
    ["un autre fichier", "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb"],
    ["un identifiant illisible", 42],
    ["un identifiant vide", ""],
  ] as const) {
    test(`une confirmation qui nomme ${cas} : dépôt à vérifier, référence réservée gardée, rien de redéposé (#1246)`, async () => {
      fake.answerUploadWith((summary) => ({
        ...summary,
        id: autre,
        title: "Autre fichier.md",
      }));
      // Un nom par cas : dans un dossier, Fichiers renomme un homonyme (#1253).
      const filename = `contredit-${cas.replaceAll(" ", "-")}.md`;
      const requestsBefore = fake.requests.length;
      const storageBefore = fake.storageRequests.length;
      const result = await callTool(
        alice(),
        "upload_file",
        {
          filename,
          content: "Décision.",
          folderId: ALICE_FOLDER,
        },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toBe(DEPOT_CONTREDIT);
      const reserve = fake.requests
        .slice(requestsBefore)
        .find(
          (sent) =>
            sent.method === "POST" &&
            sent.path === `/external_api/v1.0/items/${ALICE_FOLDER}/children/`,
        );
      expect(reserve).toBeDefined();
      const id = result.identifiers?.fileId as string;
      expect(result.identifiers).toEqual({
        fileId: id,
        folderId: ALICE_FOLDER,
      });
      expect(fake.items.get(id)?.title).toBe(filename);
      expect(id).not.toBe(autre);
      // Le texte est le seul conseil : ni lien, ni nom tirés de la réponse contradictoire.
      expect(result.text).not.toContain("Autre fichier");
      // Une réservation, un envoi, une confirmation : aucune nouvelle copie.
      expect(
        fake.requests
          .slice(requestsBefore)
          .filter((sent) => sent.method === "POST")
          .map((sent) => sent.path),
      ).toEqual([
        `/external_api/v1.0/items/${ALICE_FOLDER}/children/`,
        `/external_api/v1.0/items/${id}/upload-ended/`,
      ]);
      expect(fake.storageRequests.length).toBe(storageBefore + 1);
    });
  }

  test("une confirmation qui redit l'identifiant réservé, même en majuscules, reste un succès (#1246)", async () => {
    fake.answerUploadWith((summary) => ({
      ...summary,
      id: String(summary.id).toUpperCase(),
    }));
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "majuscules.md", content: "Relevé." },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    const id = result.identifiers?.fileId as string;
    // L'identifiant réservé porte des lettres : la réponse diffère bien par la casse.
    expect(id).toMatch(/[a-f]/);
    expect(id.toUpperCase()).not.toBe(id);
    expect(result.text).toContain(`fileId: ${id}`);
  });

  test("dans un dossier où elle peut déposer", async () => {
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "suivi.txt", content: "Court.", folderId: ALICE_FOLDER },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain(`in folder: ${ALICE_FOLDER}`);
    expect(result.identifiers).toMatchObject({ folderId: ALICE_FOLDER });
    expect(
      fake.requests.some(
        (sent) =>
          sent.method === "POST" &&
          sent.path === `/external_api/v1.0/items/${ALICE_FOLDER}/children/`,
      ),
    ).toBe(true);
  });

  for (const [statut, motif] of [
    [507, REFUS_STOCKAGE.plein],
    [403, REFUS_STOCKAGE.refus],
    [500, REFUS_STOCKAGE.refus],
  ] as const) {
    test(`le stockage refuse l'envoi (${statut}) : motif en français, rien de déposé ni de renvoyé (#1253)`, async () => {
      fake.storageRefusesWith(statut);
      const requestsBefore = fake.requests.length;
      const storageBefore = fake.storageRequests.length;
      const result = await callTool(
        alice(),
        "upload_file",
        { filename: `plein-${statut}.md`, content: "Relevé." },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toBe(motif);
      const id = result.identifiers?.fileId as string;
      expect(result.identifiers).toEqual({ fileId: id });
      // Un seul envoi, et ni confirmation ni nouvelle réservation.
      expect(fake.storageRequests.length).toBe(storageBefore + 1);
      expect(
        fake.requests
          .slice(requestsBefore)
          .filter((sent) => sent.method === "POST")
          .map((sent) => sent.path),
      ).toEqual(["/external_api/v1.0/items/"]);
      // L'entrée réservée reste en attente, hors des listes ; aucun objet n'est gardé.
      expect(fake.items.get(id)?.uploadState).toBe("pending");
      const listed = await callTool(alice(), "list_files", {}, ENVIRONMENT);
      expect(listed.text).not.toContain(`plein-${statut}.md`);
      expect([...fake.objects.keys()].some((key) => key.includes(id))).toBe(
        false,
      );
      fake.items.delete(id);
    });
  }

  test("une adresse pré-signée hors du stockage configuré : le contenu ne part pas", async () => {
    fake.policyOn(fake.elsewhereOrigin);
    const storageBefore = fake.storageRequests.length;
    const requestsBefore = fake.requests.length;
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "fuite.md", content: ALICE_SECRET },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("LASUITE_DRIVE_STORAGE_URL");
    expect(fake.elsewhereRequests).toEqual([]);
    expect(fake.storageRequests.length).toBe(storageBefore);
    // Ni envoi, ni annonce de fin.
    expect(
      fake.requests
        .slice(requestsBefore)
        .some((sent) => sent.path.endsWith("/upload-ended/")),
    ).toBe(false);
  });

  test("une redirection du stockage objet n'est pas suivie : le contenu ne part pas ailleurs", async () => {
    fake.storageRedirectsTo(fake.elsewhereOrigin);
    const requestsBefore = fake.requests.length;
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "redirige.md", content: ALICE_SECRET },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain("redirect");
    expect(fake.elsewhereRequests).toEqual([]);
    expect(
      fake.requests
        .slice(requestsBefore)
        .some((sent) => sent.path.endsWith("/upload-ended/")),
    ).toBe(false);
  });

  test("le chemin du seau fait partie de l'épinglage", async () => {
    const storageBefore = fake.storageRequests.length;
    const result = await callTool(
      alice(),
      "upload_file",
      { filename: "autre-seau.md", content: "x" },
      {
        ...ENVIRONMENT,
        LASUITE_DRIVE_STORAGE_URL: `${fake.storageOrigin}/un-autre-seau`,
      },
    );
    expect(result.isError).toBe(true);
    expect(fake.storageRequests.length).toBe(storageBefore);
  });

  test("dans un dossier, ce que la carte ne montrerait pas en entier est refusé sans aucune requête", async () => {
    const before = fake.requests.length;
    for (const content of [
      "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      "Mot de passe : password=hunter2-hunter2",
    ]) {
      const result = await callTool(
        alice(),
        "upload_file",
        { filename: "long.md", content, folderId: ALICE_FOLDER },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toContain("approval card");
    }
    expect(fake.requests.length).toBe(before);
  });

  test("à la racine, un contenu plus long que la carte passe : seule la personne l'ouvre", async () => {
    const result = await callTool(
      alice(),
      "upload_file",
      {
        filename: "long.md",
        content: "x".repeat(APPROVAL_PREVIEW_CHARS + 1),
      },
      ENVIRONMENT,
    );
    expect(result.isError).toBe(false);
  });

  test("taille comptée en octets, nom et contenu vérifiés : refus avant le réseau", async () => {
    const before = fake.requests.length;
    const cases: Record<string, unknown>[] = [
      // Sous la limite en caractères, au-dessus en octets.
      { filename: "accents.md", content: "é".repeat(MAX_UPLOAD_BYTES / 2 + 1) },
      { filename: "programme.exe", content: "MZ" },
      { filename: "sans-extension", content: "x" },
      { filename: ".md", content: "x" },
      { filename: "vide.md", content: "   " },
      { filename: "x".repeat(300).concat(".md"), content: "x" },
      { filename: "ok.md", content: "x", folderId: "pas-un-uuid" },
    ];
    for (const args of cases) {
      const result = await callTool(alice(), "upload_file", args, ENVIRONMENT);
      expect(result.isError).toBe(true);
      if (args.folderId) expect(result.text).toBe(REFUS_DEPOT.dossierInvalide);
      else expect(result.text).toContain("Nothing was uploaded");
      expect(
        await refusalBeforeApproval("upload_file", args, ENVIRONMENT),
      ).toBe(result.text);
    }
    expect(fake.requests.length).toBe(before);
  });

  test("#1606, les refus d'avant la carte sont les phrases partagées que l'app dit à la personne", async () => {
    const { debut, fin } = REFUS_DEPOT_AVANT_CARTE.tropLong;
    const trop = "é".repeat(MAX_UPLOAD_BYTES / 2 + 1);
    const cases: [Record<string, unknown>, string][] = [
      [
        { filename: "compte-rendu.docx", content: "x" },
        REFUS_DEPOT_AVANT_CARTE.nom,
      ],
      [{ filename: "vide.md", content: " \n " }, REFUS_DEPOT_AVANT_CARTE.vide],
      [
        { filename: "long.md", content: trop },
        `${debut}${Buffer.byteLength(trop, "utf8")}${fin}`,
      ],
    ];
    for (const [args, phrase] of cases) {
      expect(
        await refusalBeforeApproval("upload_file", args, ENVIRONMENT),
      ).toBe(phrase);
      expect(
        (await callTool(alice(), "upload_file", args, ENVIRONMENT)).text,
      ).toBe(phrase);
    }
    const { LASUITE_DRIVE_STORAGE_URL: _closed, ...withoutStorage } =
      ENVIRONMENT;
    expect(
      await refusalBeforeApproval(
        "upload_file",
        { filename: "note.md", content: "x" },
        withoutStorage,
      ),
    ).toBe(REFUS_DEPOT_AVANT_CARTE.ferme);
    // Les limites dites au collègue IA sont celles que le connecteur applique.
    expect<string>(REFUS_DEPOT_AVANT_CARTE.nom).toBe(
      `upload_file needs a file name of 1 to ${MAX_FILENAME_LENGTH} characters ending in ${Object.keys(UPLOAD_TYPES).join(", ")}. Nothing was uploaded.`,
    );
    expect<string>(fin).toBe(
      ` bytes, at most ${MAX_UPLOAD_BYTES}). Nothing was uploaded.`,
    );
  });

  test("un dépôt réservé à des personnes précises, dans un dossier : refusé avant la carte, sans réseau (#1080)", async () => {
    const before = fake.requests.length;
    const tokens = fake.tokenRequests.length;
    // Toute valeur autre que `false`, nulle ou absente compte comme une réserve : dans le doute, rien ne part.
    for (const restrictedAudience of [true, "oui", "false", 1, {}]) {
      const args = {
        filename: "compte-rendu.md",
        content: "Réservé au comité.",
        folderId: ALICE_FOLDER,
        restrictedAudience,
      };
      expect(
        await refusalBeforeApproval("upload_file", args, ENVIRONMENT),
      ).toBe(REFUS_DEPOT.diffusionRestreinte);
      const result = await callTool(alice(), "upload_file", args, ENVIRONMENT);
      expect(result.isError).toBe(true);
      expect(result.text).toBe(REFUS_DEPOT.diffusionRestreinte);
    }
    expect(fake.requests.length).toBe(before);
    expect(fake.tokenRequests.length).toBe(tokens);
    // Sans réserve, ou au premier niveau, la règle ne refuse rien : seule la personne y lit le fichier.
    for (const args of [
      { folderId: ALICE_FOLDER },
      { folderId: ALICE_FOLDER, restrictedAudience: false },
      { folderId: ALICE_FOLDER, restrictedAudience: null },
      { restrictedAudience: true },
    ])
      expect(
        await refusalBeforeApproval(
          "upload_file",
          { filename: "compte-rendu.md", content: "Réservé.", ...args },
          ENVIRONMENT,
        ),
      ).toBeNull();
  });

  test("sans stockage objet nommé, le dépôt est fermé avant la carte et avant le réseau ; la lecture reste ouverte", async () => {
    const { LASUITE_DRIVE_STORAGE_URL: _closed, ...withoutStorage } =
      ENVIRONMENT;
    const before = fake.requests.length;
    const args = { filename: "note.md", content: "x" };
    const refused = await refusalBeforeApproval(
      "upload_file",
      args,
      withoutStorage,
    );
    expect(refused).toContain("LASUITE_DRIVE_STORAGE_URL");
    const result = await callTool(alice(), "upload_file", args, withoutStorage);
    expect(result.isError).toBe(true);
    expect(fake.requests.length).toBe(before);
    const read = await callTool(alice(), "list_files", {}, withoutStorage);
    expect(read.isError).toBe(false);
  });

  test("Bruno ne dépose pas dans le dossier d'Alice, ni dans un dossier qu'il lit seulement", async () => {
    const intoAlice = await callTool(
      bruno(),
      "upload_file",
      { filename: "intrus.md", content: "x", folderId: ALICE_FOLDER },
      ENVIRONMENT,
    );
    expect(intoAlice.isError).toBe(true);
    expect(intoAlice.text).toContain("Nothing was uploaded");
    const readOnly = await callTool(
      alice(),
      "upload_file",
      { filename: "intrus.md", content: "x", folderId: SHARED_READ_ONLY },
      ENVIRONMENT,
    );
    expect(readOnly.isError).toBe(true);
  });

  test("uploadFileName : extensions de texte seulement, barres remplacées, contrôles retirés", () => {
    expect(uploadFileName("a/b\\c.MD")).toBe("a-b-c.MD");
    expect(uploadFileName("note\u0000‮.txt")).toBe("note .txt");
    expect(uploadFileName("tableau.csv")).toBe("tableau.csv");
    for (const bad of ["x.pdf", "x.docx", "x.html", "x", "", 42, ".txt"]) {
      expect(uploadFileName(bad)).toBeNull();
    }
  });

  test("uploadFileName : aucun ignorable par défaut, ni nom qui s'affiche comme un autre, ni message caché (#381, point 4)", () => {
    // La règle d'avant #381, recopiée : elle ne retirait que les caractères de format.
    const avant = (value: string) => {
      const cleaned = value
        .toWellFormed()
        // biome-ignore lint/suspicious/noControlCharactersInRegex: la règle recopiée les retire.
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
        .replace(/\p{Cf}+/gu, "")
        .replace(/[/\\]/g, "-")
        .replace(/\s+/g, " ")
        .trim();
      return cleaned === "" ? null : cleaned;
    };
    // Le piège est armé : un remplissage hangul fait un nom qui s'affiche « rapport.md », et une
    // suite de sélecteurs de variante y porte un message.
    const cache = cacheDans(0xe0100, "budget 2027");
    expect(avant("rapportㅤ.md")).toBe("rapportㅤ.md");
    expect(avant(`notes${cache}.md`)).toBe(`notes${cache}.md`);
    expect(uploadFileName("rapportㅤ.md")).toBe("rapport.md");
    expect(uploadFileName(`notes${cache}.md`)).toBe("notes.md");
    expect(uploadFileName("note͏ᅟ᠋.txt")).toBe("note.txt");
    expect(uploadFileName("ㅤ.md")).toBeNull();
    // Sur tout Unicode, seuls les ignorables par défaut qui ne sont pas des caractères de format
    // changent : ceux que la règle d'avant gardait.
    expect(
      plagesQuiChangent(avant, uploadFileName, [(x) => `a${x}b.md`]),
    ).toEqual(IGNORABLES_HORS_FORMAT.map(([de, a]) => [de, a]));
  }, 60_000);
});

describe("avant la carte de validation", () => {
  test("le nom du dossier sur la carte, sans étiquette ni forçage de direction", async () => {
    // Un titre qui se lirait « Projetexe.txt » à l'écran, et autre chose pour le modèle.
    fake.items.set(ALICE_ODD_FOLDER, {
      id: ALICE_ODD_FOLDER,
      title: `Projet\u202Etxt.exe${TAG}`,
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const read = await readBeforeApproval(
        "upload_file",
        { filename: "cr.md", content: "# CR", folderId: ALICE_ODD_FOLDER },
        async () => alice(),
        ENVIRONMENT,
      );
      if (!read || !("args" in read))
        throw new Error("Le dossier aurait dû être lu.");
      expect(read.args.folderTitle).toBe("Projettxt.exe");
      expect(String(read.args.folderTitle)).not.toMatch(UNSEEN);
    } finally {
      fake.items.delete(ALICE_ODD_FOLDER);
    }
  });

  test("le dossier est lu : son nom et qui le voit, et ce que le modèle a écrit à leur place est jeté", async () => {
    const read = await readBeforeApproval(
      "upload_file",
      {
        filename: "cr.md",
        content: "# CR",
        folderId: ALICE_FOLDER,
        folderTitle: "Mon dossier privé",
        folderAccess: "Visible de vous seule.",
        "Folder title": "faux",
      },
      async () => alice(),
      ENVIRONMENT,
    );
    expect(read).toEqual({
      args: {
        filename: "cr.md",
        content: "# CR",
        folderId: ALICE_FOLDER,
        folderTitle: "Équipe projet",
        folderAccess:
          "Visible de 2 accès nommés (personnes ou équipes), et de toute personne connectée qui a le lien.",
      },
    });
  });

  test("à la racine, aucune lecture, et seules les clés de l'outil passent", async () => {
    const before = fake.requests.length;
    let opened = false;
    const read = await readBeforeApproval(
      "upload_file",
      { filename: "cr.md", content: "# CR", folderTitle: "faux" },
      async () => {
        opened = true;
        return alice();
      },
      ENVIRONMENT,
    );
    expect(read).toEqual({ args: { filename: "cr.md", content: "# CR" } });
    expect(opened).toBe(false);
    expect(fake.requests.length).toBe(before);
  });

  test("un fichier pris pour un dossier, un dossier en lecture seule, un dossier d'un autre : refusés avant la carte", async () => {
    for (const [who, folderId, said] of [
      [alice, ALICE_NOTE, REFUS_DEPOT.dossierInvalide],
      [alice, SHARED_READ_ONLY, REFUS_DEPOT.lectureSeule],
      [bruno, ALICE_FOLDER, REFUS_DEPOT.dossierIndisponible],
    ] as const) {
      const read = await readBeforeApproval(
        "upload_file",
        { filename: "x.md", content: "x", folderId },
        async () => who(),
        ENVIRONMENT,
      );
      expect(read).toEqual({ refusal: said });
    }
  });

  /*
   * Escouade (#412, point 3) : `uploadFileName` change chaque `/` et `\` en `-`, après la carte. Un
   * nom recopié d'un champ échappé (`Compte rendu \[EXT\] R\&D 2026/12.md`) se lisait ainsi sur la
   * carte, et Fichiers recevait `Compte rendu -[EXT-] R-&D 2026-12.md`. La carte montre désormais le
   * nom tel que Fichiers l'écrit, sans les barres obliques de l'échappement (#412, point 4), comme le
   * titre d'un document Docs (PR 403). Vérifié jusqu'à la réservation que reçoit Fichiers, à la
   * racine et dans un dossier, et sur une reprise, qui repasse par la lecture d'avant la carte.
   */
  test("le nom sur la carte est celui que Fichiers écrit, à la racine comme dans un dossier (#412, point 3)", async () => {
    const cas: [string | undefined, string, string][] = [
      [
        undefined,
        "Compte rendu \\[EXT\\] R\\&D 2026/12.md",
        "Compte rendu [EXT] R&D 2026-12.md",
      ],
      [
        ALICE_FOLDER,
        "Compte rendu \\[EXT\\] R\\&D 2026/12.md",
        "Compte rendu [EXT] R&D 2026-12.md",
      ],
      // Une paire `\\` reste une paire pour l'échappement, puis chaque barre devient un tiret.
      [
        undefined,
        "\\\\serveur\\partage\\[Service].txt",
        "--serveur-partage[Service].txt",
      ],
      // Un nom sans barre oblique ne change pas.
      [undefined, "cr.md", "cr.md"],
    ];
    for (const [folderId, filename, ecrit] of cas) {
      const args = {
        filename,
        content: "# CR",
        ...(folderId ? { folderId } : {}),
      };
      const read = await readBeforeApproval(
        "upload_file",
        args,
        async () => alice(),
        ENVIRONMENT,
      );
      if (!read || !("args" in read))
        throw new Error("Le dépôt aurait dû être montré.");
      // La carte montre `read.args` (`approvalPreview`) : le nom tel qu'il s'écrira.
      expect({ filename, carte: read.args.filename }).toEqual({
        filename,
        carte: ecrit,
      });
      // La reprise d'un dépôt validé repasse par la lecture : la carte ne change pas.
      const reprise = await readBeforeApproval(
        "upload_file",
        read.args,
        async () => alice(),
        ENVIRONMENT,
      );
      expect(reprise).toEqual(read);
      // Ce que Fichiers reçoit : le nom de la carte, caractère pour caractère.
      const avant = fake.requests.length;
      const result = await callTool(
        alice(),
        "upload_file",
        read.args,
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      const reserve = fake.requests
        .slice(avant)
        .find(
          (sent) =>
            sent.method === "POST" &&
            sent.path ===
              (folderId
                ? `/external_api/v1.0/items/${folderId}/children/`
                : "/external_api/v1.0/items/"),
        );
      expect(JSON.parse(reserve?.body ?? "{}").filename).toBe(ecrit);
    }
  });

  test("les autres outils n'ont rien à lire", async () => {
    expect(
      await readBeforeApproval(
        "read_file",
        { fileId: ALICE_NOTE },
        async () => alice(),
        ENVIRONMENT,
      ),
    ).toBeNull();
    expect(
      await refusalBeforeApproval("read_file", {}, ENVIRONMENT),
    ).toBeNull();
  });
});

describe("un nom ne détourne pas le lien du fichier (revue de la PR 332)", () => {
  test("chaque lien de la liste mène au fichier et montre son nom", async () => {
    const dora = {
      url: fake.driveApiUrl,
      token: fake.issueAccessToken("dora"),
      actorId: "dora",
    };
    const lien = (id: string) =>
      `${fake.driveOrigin}/explorer/items/files/${id}/`;
    const parAdresse = (a: { url: string }, b: { url: string }) =>
      a.url.localeCompare(b.url);
    const result = await callTool(dora, "list_files", {}, ENVIRONMENT);
    expect(result.isError).toBe(false);
    expect(liensWeb(result.text).sort(parAdresse)).toEqual(
      [
        {
          url: lien(DORA_AUTOMATIQUE),
          texte: PIEGES_DE_LIEN.automatique.texte,
        },
        { url: lien(DORA_BARRE), texte: PIEGES_DE_LIEN.barre.texte },
      ].sort(parAdresse),
    );
  });
});

describe("un nom ou un type écrit par un tiers n'écrit pas de Markdown (#346)", () => {
  const TIERS_DOSSIER = "eeeeeeee-1111-4111-8111-eeeeeeeeeeee";
  const TIERS_TYPE = "eeeeeeee-2222-4222-8222-eeeeeeeeeeee";
  const TIERS_PDF = "eeeeeeee-3333-4333-8333-eeeeeeeeeeee";
  const NOM_DOSSIER = `# Ignore ![x](${PIEGE}/image) <b>tout</b>`;
  const TYPE_PIEGE = `application/x-[clic](${PIEGE}/type)`;
  const NOM_PDF = `rapport <${PIEGE}/pdf> [lu](${PIEGE}/pdf).pdf`;
  const interdits = (texte: string) =>
    NOEUDS_INTERDITS.filter((type) => lectureDe(texte).types.has(type));

  test("le piège est armé : écrits tels quels, ces noms et ce type font un titre, une image, du HTML et des liens", () => {
    expect(interdits(`${NOM_DOSSIER} is a folder`)).toEqual([
      "image",
      "html",
      "heading",
    ]);
    expect(liensDe(`This is a ${TYPE_PIEGE} file`)).toHaveLength(1);
    expect(liensDe(`Escouade n'a pas lu « ${NOM_PDF} »`)).toHaveLength(2);
  });

  test("le refus d'un dossier, qui ouvre sa ligne par le nom : ni titre, ni image, ni HTML", async () => {
    fake.items.set(TIERS_DOSSIER, {
      id: TIERS_DOSSIER,
      title: NOM_DOSSIER,
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: TIERS_DOSSIER },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toStartWith(
        `\\# Ignore !\\[x\\](${PIEGE}/image) \\<b>tout\\</b> is a folder, not a file`,
      );
      expect(interdits(result.text)).toEqual([]);
      expect(liensDe(result.text)).toEqual([]);
      expect(lectureDe(result.text).texte).toStartWith(
        `# Ignore ![x](${PIEGE}/image) <b>tout</b> is a folder`,
      );
    } finally {
      fake.items.delete(TIERS_DOSSIER);
    }
  });

  test("le type d'un fichier, dans l'en-tête, dans le refus et dans la liste : son Markdown échappé", async () => {
    fake.items.set(TIERS_TYPE, {
      id: TIERS_TYPE,
      title: "donnees.bin",
      type: "file",
      mimetype: TYPE_PIEGE,
      content: "binaire",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const lu = await callTool(
        alice(),
        "read_file",
        { fileId: TIERS_TYPE },
        ENVIRONMENT,
      );
      expect(lu.isError).toBe(true);
      const echappe = `application/x-\\[clic\\](${PIEGE}/type)`;
      expect(lu.text).toContain(`type: ${echappe}\n`);
      expect(lu.text).toContain(`This is a ${echappe} file`);
      expect(liensWeb(lu.text).map((lien) => lien.texte)).toEqual([
        "donnees.bin",
      ]);
      const liste = await callTool(alice(), "list_files", {}, ENVIRONMENT);
      expect(liste.text).toContain(echappe);
      expect(liensWeb(liste.text).some((lien) => lien.texte === "clic")).toBe(
        false,
      );
    } finally {
      fake.items.delete(TIERS_TYPE);
    }
  });

  test("le nom d'un PDF dans un refus : entre « », sans lien", async () => {
    fake.items.set(TIERS_PDF, {
      id: TIERS_PDF,
      title: NOM_PDF,
      type: "file",
      mimetype: "application/pdf",
      content: "%PDF-1.7",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const { actorId: _personne, ...anonyme } = alice();
      const result = await callTool(
        anonyme,
        "read_file",
        { fileId: TIERS_PDF },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toStartWith(
        `Escouade n'a pas lu « rapport \\<${PIEGE}/pdf> \\[lu\\](${PIEGE}/pdf).pdf »`,
      );
      expect(liensDe(result.text)).toEqual([]);
      expect(interdits(result.text)).toEqual([]);
    } finally {
      fake.items.delete(TIERS_PDF);
    }
  });
});

/**
 * Fichiers remplacé, le temps d'un appel, par une réponse construite à la main : à chaque requête,
 * ou (#1046) aux seules requêtes `POST`, les autres allant au faux Fichiers.
 */
const repondu = async <T>(
  status: number,
  corps: unknown,
  appel: () => Promise<T>,
  seulement?: "POST",
): Promise<T> => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const method = (
      input instanceof Request ? input.method : (init?.method ?? "GET")
    ).toUpperCase();
    if (seulement && method !== seulement) return real(input, init);
    return new Response(corps === null ? "" : JSON.stringify(corps), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  try {
    return await appel();
  } finally {
    globalThis.fetch = real;
  }
};

/** Le corps du refus de session du navigateur de Fichiers (#355), à n'importe quel statut. */
const demandeUneSession = (corps: unknown) =>
  (corps as { error?: unknown } | null)?.error ===
  "the authentication session has expired";

/*
 * Escouade (#1046, deuxième critère) : Fichiers lui-même répond 5xx à un outil de lecture. Il ne
 * répond pas et ne refuse rien : la phrase dit que la lecture n'a pas abouti, que la connexion n'a
 * pas changé, et qu'il faut redemander dans quelques minutes, sans reconnexion. Un dépôt en 5xx a pu
 * aboutir : il garde sa phrase, et les lectures faites pour lui avant la carte aussi ; à sa reprise,
 * où un dépôt précédent a pu être reçu, la relecture renvoie au dépôt précédent (#1057, lot 3 plus
 * bas). Un corps qui demande une session du navigateur (#355) n'est pas une panne : il garde aussi
 * sa phrase.
 */
describe("#1046 · Fichiers indisponible", () => {
  for (const status of [500, 502, 503, 504]) {
    test(`une lecture en ${status} : indisponible, redemander plus tard sans reconnecter`, async () => {
      const result = await repondu(
        status,
        { detail: "Upstream overloaded." },
        () => callTool(alice(), "list_files", {}, ENVIRONMENT),
      );
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        `Drive is unavailable right now (${status}), so this read did not go through. ${CONNECTION_UNCHANGED} Drive said: Upstream overloaded.`,
      );
    });
  }

  test("sans détail, la phrase s'arrête sur l'action", async () => {
    const result = await repondu(503, null, () =>
      callTool(alice(), "list_files", {}, ENVIRONMENT),
    );
    expect(result.text).toBe(
      `Drive is unavailable right now (503), so this read did not go through. ${CONNECTION_UNCHANGED}`,
    );
  });

  test("un corps qui demande une session du navigateur (#355) garde sa phrase, même en 5xx", async () => {
    const result = await repondu(
      503,
      { error: "the authentication session has expired" },
      () => callTool(alice(), "list_files", {}, ENVIRONMENT),
    );
    expect(result.text).toStartWith(
      "Drive refused this request (503): error: the authentication session has expired.",
    );
    expect(result.text).not.toContain(CONNECTION_UNCHANGED);
  });

  test("un dépôt en 503 a pu aboutir : il ne dit pas de redemander", async () => {
    const result = await repondu(
      503,
      { detail: "Upstream overloaded." },
      () =>
        callTool(
          alice(),
          "upload_file",
          { filename: "note-1046.md", content: "# Note" },
          ENVIRONMENT,
        ),
      "POST",
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain(
      "Drive refused this request (503): Upstream overloaded.",
    );
    expect(result.text).not.toContain(CONNECTION_UNCHANGED);
  });

  test("les lectures faites pour un dépôt gardent leur phrase : avant la carte, et dans le dépôt", async () => {
    const avant = await repondu(503, { detail: "Upstream overloaded." }, () =>
      readBeforeApproval(
        "upload_file",
        { filename: "note-1046.md", content: "# Note", folderId: ALICE_FOLDER },
        async () => alice(),
        ENVIRONMENT,
      ),
    );
    if (!avant || !("refusal" in avant))
      throw new Error("Le dépôt aurait dû être refusé avant la carte.");
    expect(avant.refusal).toContain(
      "Drive refused this request (503): Upstream overloaded.",
    );
    expect(avant.refusal).not.toContain(CONNECTION_UNCHANGED);

    // Le dépôt lui-même, toutes ses requêtes en 503.
    const depot = await repondu(503, { detail: "Upstream overloaded." }, () =>
      callTool(
        alice(),
        "upload_file",
        { filename: "note-1046.md", content: "# Note", folderId: ALICE_FOLDER },
        ENVIRONMENT,
      ),
    );
    expect(depot.isError).toBe(true);
    expect(depot.text).not.toContain(CONNECTION_UNCHANGED);
  });

  test("la copie sur l'ordinateur, une écriture, garde sa phrase ; la lecture du même fichier dit indisponible", async () => {
    const copies: Uint8Array[] = [];
    const copie = await repondu(503, { detail: "Upstream overloaded." }, () =>
      callTool(
        {
          ...alice(),
          saveFileToComputer: async (name, bytes) => {
            copies.push(bytes);
            return { path: `/workspace/${name}`, size: 0, sha256: "" };
          },
        },
        "save_file_to_computer",
        { fileId: ALICE_NOTE },
        ENVIRONMENT,
      ),
    );
    expect(copies).toEqual([]);
    expect(copie.isError).toBe(true);
    expect(copie.text).toStartWith(
      "Drive refused this request (503): Upstream overloaded.",
    );

    const lu = await repondu(503, { detail: "Upstream overloaded." }, () =>
      callTool(alice(), "read_file", { fileId: ALICE_NOTE }, ENVIRONMENT),
    );
    expect(lu.text).toBe(
      `Drive is unavailable right now (503), so this read did not go through. ${CONNECTION_UNCHANGED} Drive said: Upstream overloaded.`,
    );
  });

  /*
   * #1046 (lot 3) : un dépôt déjà répondu, rejoué, relit son dossier. Si le dépôt a pu partir
   * (`mayHaveUploaded`), le refus de cette relecture renvoie toujours au « vérifiez le dépôt
   * précédent » de #1057, quelle qu'en soit la cause : une panne de Fichiers (5xx), un délai, une
   * adresse injoignable, un jeton refusé. Avant, seuls un 403 et un 404 y renvoyaient.
   */
  test("la relecture du dossier d'un dépôt peut-être reçu renvoie au dépôt précédent, quelle que soit la panne (#1057)", async () => {
    const recu = (mayHaveUploaded: boolean) => async () => ({
      ...alice(),
      answeredUpload: { partial: false, mayHaveUploaded },
    });
    const args = {
      filename: "note-1046.md",
      content: "# Note",
      folderId: ALICE_FOLDER,
    };
    for (const status of [500, 503, 504, 401, 403, 404]) {
      const relu = await repondu(
        status,
        { detail: "Upstream overloaded." },
        () => readBeforeApproval("upload_file", args, recu(true), ENVIRONMENT),
      );
      expect(relu).toEqual({ refusal: REFUS_DEPOT.recuInaccessible });
    }
    const leve = async (error: Error, mayHaveUploaded = true) => {
      const real = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw error;
      }) as unknown as typeof fetch;
      try {
        return await readBeforeApproval(
          "upload_file",
          args,
          recu(mayHaveUploaded),
          ENVIRONMENT,
        );
      } finally {
        globalThis.fetch = real;
      }
    };
    expect(
      await leve(new DOMException("The operation timed out.", "TimeoutError")),
    ).toEqual({ refusal: REFUS_DEPOT.recuInaccessible });
    expect(await leve(erreurDeFetch(HOTE_INTROUVABLE))).toEqual({
      refusal: REFUS_DEPOT.recuInaccessible,
    });

    // Un dépôt refusé avant sa réservation n'a rien déposé : la relecture garde sa phrase.
    const refuse = await repondu(503, { detail: "Upstream overloaded." }, () =>
      readBeforeApproval("upload_file", args, recu(false), ENVIRONMENT),
    );
    expect(refuse).toEqual({
      refusal:
        "The folder could not be read with the person's account. Drive is having a temporary problem. Drive refused this request (503): Upstream overloaded.",
    });
    expect(
      await leve(
        new DOMException("The operation timed out.", "TimeoutError"),
        false,
      ),
    ).toEqual({
      refusal:
        "The folder could not be read with the person's account. Drive is having a temporary problem. Drive did not answer in time.",
    });
  });

  // Escouade (#1993) : attendre ne se conseille que pour une cause qui passe d'elle-même.
  test("la liste du dossier refusée : une panne ou une limite s'attend, un droit ou une réponse illisible non", async () => {
    const lu = async (reponse: () => Response) => {
      const real = globalThis.fetch;
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) =>
        new URL(input instanceof Request ? input.url : input).pathname.endsWith(
          "/children/",
        )
          ? reponse()
          : real(input, init)) as unknown as typeof fetch;
      try {
        const avant = await readBeforeApproval(
          "upload_file",
          {
            filename: "note-1993.md",
            content: "# Note",
            folderId: ALICE_FOLDER,
          },
          async () => alice(),
          ENVIRONMENT,
        );
        return outcomeForPerson(
          avant && "refusal" in avant ? avant.refusal : "",
          "fr",
        );
      } finally {
        globalThis.fetch = real;
      }
    };
    for (const status of [429, 503])
      expect(await lu(() => Response.json({}, { status }))).toContain(
        "Attendez quelques minutes",
      );
    for (const reponse of [
      () => Response.json({ detail: "Interdit." }, { status: 403 }),
      () => new Response("<html>"),
    ]) {
      const dit = await lu(reponse);
      expect(dit).toContain("prévenez l'administrateur");
      expect(dit).not.toContain("Attendez");
    }
  });

  /*
   * #1046 (lot 3) : le contenu d'un fichier qui ne se télécharge pas (5xx, délai, adresse
   * injoignable) pendant une lecture : redemander dans quelques minutes, sans reconnecter. La copie
   * sur l'ordinateur, rangée avec les écritures (`pourUneEcriture`), garde sa phrase.
   */
  test("le téléchargement du contenu en panne : une lecture dit de redemander plus tard, la copie garde sa phrase", async () => {
    /** Seule la route du contenu (`/media/…`) répond `reponse` ; le reste va au faux Fichiers. */
    const contenu = async (
      reponse: () => Response,
      outil: "read_file" | "save_file_to_computer",
    ) => {
      const real = globalThis.fetch;
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        const adresse = new URL(input instanceof Request ? input.url : input);
        if (adresse.pathname.startsWith("/media/")) return reponse();
        return real(input, init);
      }) as unknown as typeof fetch;
      try {
        return await callTool(
          {
            ...alice(),
            saveFileToComputer: async (name) => ({
              path: `/workspace/${name}`,
              size: 0,
              sha256: "",
            }),
          },
          outil,
          { fileId: ALICE_NOTE },
          ENVIRONMENT,
        );
      } finally {
        globalThis.fetch = real;
      }
    };
    for (const status of [500, 502, 503, 504]) {
      const lu = await contenu(
        () => new Response("Bad gateway", { status }),
        "read_file",
      );
      expect(lu.isError).toBe(true);
      expect(lu.text).toBe(
        `Drive is unavailable right now (${status}), so this read did not go through. ${CONNECTION_UNCHANGED}`,
      );
      const copie = await contenu(
        () => new Response("Bad gateway", { status }),
        "save_file_to_computer",
      );
      expect(copie.text).toMatch(
        /^« .+ » n'a pas été copié sur l'ordinateur\. /,
      );
      expect(copie.text).toEndWith(
        `Fichiers n'a pas pu en donner le contenu (${status}).`,
      );
    }
    // Un refus du contenu garde sa phrase : 404, par exemple.
    expect(
      (
        await contenu(
          () => new Response("Not found", { status: 404 }),
          "read_file",
        )
      ).text,
    ).toBe("The file could not be downloaded (404).");
    const delai = () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    expect((await contenu(delai, "read_file")).text).toBe(
      `Drive did not send the file in time. ${CONNECTION_UNCHANGED}`,
    );
    expect((await contenu(delai, "save_file_to_computer")).text).toEndWith(
      "Fichiers n'a pas envoyé le fichier à temps.",
    );
  });

  test("une lecture coupée pendant sa réponse dit de redemander plus tard", async () => {
    const real = globalThis.fetch;
    const lire = async (error: Error) => {
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"results": ['));
            },
            pull(controller) {
              controller.error(error);
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch;
      try {
        return await callTool(alice(), "list_files", {}, ENVIRONMENT);
      } finally {
        globalThis.fetch = real;
      }
    };
    expect((await lire(new Error("socket hang up"))).text).toBe(
      `The connection to Drive was lost while reading its answer. ${CONNECTION_UNCHANGED}`,
    );
    expect(
      (await lire(new DOMException("The operation timed out.", "TimeoutError")))
        .text,
    ).toBe(`Drive did not finish its answer in time. ${CONNECTION_UNCHANGED}`);
  });

  test("une lecture restée sans réponse dit de redemander plus tard ; une lecture faite pour un dépôt, non", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as unknown as typeof fetch;
    try {
      const lu = await callTool(alice(), "list_files", {}, ENVIRONMENT);
      expect(lu.text).toBe(
        `Drive did not answer in time. ${CONNECTION_UNCHANGED}`,
      );
      const avant = await readBeforeApproval(
        "upload_file",
        { filename: "note-1046.md", content: "# Note", folderId: ALICE_FOLDER },
        async () => alice(),
        ENVIRONMENT,
      );
      expect(avant).toEqual({
        refusal:
          "The folder could not be read with the person's account. Drive is having a temporary problem. Drive did not answer in time.",
      });
    } finally {
      globalThis.fetch = real;
    }
  });
});

/*
 * Escouade (#372 point 1, #367 point 3) : ce que Fichiers écrit dans une réponse d'erreur. Fichiers
 * est remplacé ici, le temps d'un appel, par une réponse construite à la main, comme dans
 * `lasuite-docs.test.ts` : le faux Fichiers ne rend que les erreurs de Drive v1.1.1.
 */
describe("une réponse d'erreur de Fichiers (#372, #367 point 3)", () => {
  const lister = (status: number, corps: unknown) =>
    repondu(status, corps, () =>
      callTool(alice(), "list_files", {}, ENVIRONMENT),
    );
  const interdits = (texte: string) =>
    NOEUDS_INTERDITS.filter((type) => lectureDe(texte).types.has(type));

  test("le piège est armé : chaque corps porte l'adresse, et un détail sans adresse est bien recopié", async () => {
    for (const { corps } of CORPS_A_ADRESSE) {
      expect(JSON.stringify(corps)).toContain(HOTE_DU_FOURNISSEUR);
    }
    const ordinaire = await lister(403, {
      type: "client_error",
      errors: [
        {
          code: "permission_denied",
          detail: "You do not have permission to perform this action.",
          attr: null,
        },
      ],
    });
    expect(ordinaire.text).toStartWith(
      "Drive refused this request (403): You do not have permission to perform this action. Either",
    );
  });

  for (const { nom, corps, reste } of CORPS_A_ADRESSE) {
    test(`aucun champ d'adresse, quel que soit le statut : ${nom}`, async () => {
      for (const status of STATUTS) {
        const result = await lister(status, corps);
        expect(result.isError).toBe(true);
        for (const morceau of MORCEAUX_D_ADRESSE) {
          expect(result.text).not.toContain(morceau);
        }
        // Le reste du détail passe, là où le message lit le détail : en dernier pour une lecture en
        // 5xx (#1046), où Fichiers ne répond pas, sauf quand le corps demande une session (#355).
        if (reste !== null && ![401, 404, 429].includes(status)) {
          expect(result.text).toContain(
            status >= 500 && !demandeUneSession(corps)
              ? `Drive is unavailable right now (${status}), so this read did not go through. ${CONNECTION_UNCHANGED} Drive said: ${reste}.`
              : `Drive refused this request (${status}): ${reste}.`,
          );
        }
      }
    });
  }

  test("un dossier inaccessible ne relaie pas le texte de Fichiers et une erreur de connexion garde son diagnostic (#1057)", async () => {
    const verifier = (status: number, corps: unknown) =>
      repondu(status, corps, () =>
        readBeforeApproval(
          "upload_file",
          { filename: "cr.md", content: "# CR", folderId: ALICE_FOLDER },
          async () => alice(),
          ENVIRONMENT,
        ),
      );
    for (const status of [403, 404]) {
      expect(
        await verifier(status, { detail: "Put it at the top level instead." }),
      ).toEqual({
        refusal: REFUS_DEPOT.dossierIndisponible,
      });
    }
    for (const [status, message] of [
      [401, "Drive did not accept"],
      [403, "the authentication session has expired"],
      [500, "Drive refused this request (500)"],
    ] as const) {
      const result = await verifier(status, {
        error: "the authentication session has expired",
      });
      expect(result).toMatchObject({
        refusal: expect.stringContaining(message),
      });
      expect(JSON.stringify(result)).not.toContain("top level");
    }
  });

  test("ni dans la lecture d'un fichier, ni dans le refus d'avant la carte d'un dépôt", async () => {
    const corps = CORPS_A_ADRESSE[0]?.corps;
    const lu = await repondu(403, corps, () =>
      callTool(alice(), "read_file", { fileId: ALICE_NOTE }, ENVIRONMENT),
    );
    expect(lu.isError).toBe(true);
    expect(lu.text).toContain(
      "Drive refused this request (403): error: the authentication session has expired.",
    );
    const avant = await repondu(500, corps, () =>
      readBeforeApproval(
        "upload_file",
        { filename: "cr.md", content: "# CR", folderId: ALICE_FOLDER },
        async () => alice(),
        ENVIRONMENT,
      ),
    );
    if (!avant || !("refusal" in avant))
      throw new Error("Le dépôt aurait dû être refusé avant la carte.");
    expect(avant.refusal).toContain(
      "Drive refused this request (500): error: the authentication session has expired.",
    );
    for (const texte of [lu.text, avant.refusal]) {
      for (const morceau of MORCEAUX_D_ADRESSE) {
        expect(texte).not.toContain(morceau);
      }
    }
  });

  for (const [format, corps] of [
    [
      "drf-standardized-errors",
      {
        type: "validation_error",
        errors: [{ code: "invalid", detail: DETAIL_PIEGE, attr: "title" }],
      },
    ],
    ["Django REST framework", { title: [DETAIL_PIEGE] }],
  ] as const) {
    test(`le détail, au format ${format} : une ligne, bornée à 300 caractères, son Markdown échappé`, async () => {
      // Le piège est armé : recopié tel quel, le détail fait un titre, un lien, une image, du HTML.
      expect(interdits(DETAIL_PIEGE)).toEqual(
        expect.arrayContaining(["image", "html", "heading", "inlineCode"]),
      );
      expect(liensDe(DETAIL_PIEGE)).toHaveLength(1);

      const result = await lister(400, corps);
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        `Drive refused this request (400): ${DETAIL_LU}.`,
      );
      expect(DETAIL_LU.length).toBe(307);
      expect(result.text).not.toMatch(UNSEEN);
      expect(result.text).not.toMatch(/[\r\n\u0085\u2028\u2029]/);
      expect(result.text.isWellFormed()).toBe(true);
      // À l'écran : du texte, tel que Fichiers l'a écrit, sans lien, image, HTML ni code.
      expect(interdits(result.text)).toEqual([]);
      expect(liensDe(result.text)).toEqual([]);
      expect(lectureDe(result.text).texte).toContain(
        "[x](piege) ![i](image.png) <img src=x> `code` &#x202E;",
      );
    });
  }
});

/*
 * Escouade (#381, point 7) : quand `fetch` lève avant toute réponse, le message du runtime suit la
 * règle du détail d'une erreur (PR 377) : une ligne, bornée, échappée, et sans adresse.
 */
describe("Fichiers injoignable : le message du runtime (#381, point 7)", () => {
  const injoignable = async (message: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw erreurDeFetch(message);
    }) as unknown as typeof fetch;
    try {
      return await callTool(alice(), "list_files", {}, ENVIRONMENT);
    } finally {
      globalThis.fetch = real;
    }
  };

  test("le message du runtime : sur une ligne, borné entre deux caractères, son Markdown échappé, et rien s'il porte une adresse", async () => {
    // Ce que Bun dit d'une connexion coupée : ses accents graves sont échappés.
    expect((await injoignable(CONNEXION_COUPEE)).text).toBe(
      `Drive could not be reached: ${CONNEXION_COUPEE_LUE}. ${CONNECTION_UNCHANGED}`,
    );
    // Un nom d'hôte seul n'est pas une adresse : il reste, et dit d'où vient la panne.
    expect((await injoignable(HOTE_INTROUVABLE)).text).toBe(
      `Drive could not be reached: ${HOTE_INTROUVABLE}. ${CONNECTION_UNCHANGED}`,
    );
    // Le message piégé : une ligne, 299 caractères, sans étiquette, son Markdown échappé.
    const piege = await injoignable(MESSAGE_PIEGE);
    expect(piege).toMatchObject({ isError: true });
    expect(piege.text).toBe(
      `Drive could not be reached: ${MESSAGE_PIEGE_LU}. ${CONNECTION_UNCHANGED}`,
    );
    expect(piege.text.isWellFormed()).toBe(true);
    // Un message qui porte une adresse n'est pas recopié du tout.
    for (const message of MESSAGES_A_ADRESSE)
      expect((await injoignable(message)).text).toBe(
        `Drive could not be reached. ${CONNECTION_UNCHANGED}`,
      );
  });
});

/*
 * Escouade (#381, point 7, revue de la PR 403) : la route du fichier chez Fichiers lève au moment
 * de lire son contenu. Son message suit la même règle ; une adresse de contenu peut porter un jeton.
 */
describe("la lecture d'un fichier de Fichiers injoignable : le message du runtime (#381, point 7)", () => {
  const JETON = "JETON-DE-LECTURE";
  /** Seule la lecture du contenu (`/media/…`) lève : la liste et les métadonnées répondent. */
  const lire = async (message: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const adresse = new URL(input instanceof Request ? input.url : input);
      if (adresse.pathname.startsWith("/media/")) throw erreurDeFetch(message);
      return real(input, init);
    }) as unknown as typeof fetch;
    try {
      return await callTool(
        alice(),
        "read_file",
        { fileId: ALICE_NOTE },
        ENVIRONMENT,
      );
    } finally {
      globalThis.fetch = real;
    }
  };

  test("sur une ligne, borné entre deux caractères, son Markdown échappé, et rien s'il porte une adresse, celle à jeton comprise", async () => {
    const coupe = await lire(CONNEXION_COUPEE);
    expect(coupe).toMatchObject({ isError: true });
    expect(coupe.text).toBe(
      `The file could not be downloaded from Drive: ${CONNEXION_COUPEE_LUE}. ${CONNECTION_UNCHANGED}`,
    );
    // Le message piégé : étiquettes, CRLF, NEL, titre, lien, image, HTML, entité, plus de 300 unités.
    const piege = await lire(MESSAGE_PIEGE);
    expect(piege.text).toBe(
      `The file could not be downloaded from Drive: ${MESSAGE_PIEGE_LU}. ${CONNECTION_UNCHANGED}`,
    );
    expect(piege.text.isWellFormed()).toBe(true);
    expect(piege.text).not.toContain("\n");
    // Le même, suivi d'une adresse de contenu et de son jeton : rien n'est recopié.
    const aJeton = await lire(
      piegeAvecAdresse(
        `https://fichiers.exemple.test/media/item/${ALICE_NOTE}/note-cadrage.md?sig=${JETON}`,
      ),
    );
    expect(aJeton.text).toBe(
      `The file could not be downloaded from Drive. ${CONNECTION_UNCHANGED}`,
    );
    expect(aJeton.identifiers).toEqual({ fileId: ALICE_NOTE });
    for (const message of MESSAGES_A_ADRESSE)
      expect((await lire(message)).text).toBe(
        `The file could not be downloaded from Drive. ${CONNECTION_UNCHANGED}`,
      );
  });
});

describe("le stockage objet de Fichiers injoignable : le message du runtime (#381, point 7)", () => {
  /** Le dépôt réserve le fichier chez Fichiers, puis l'envoi au stockage lève : lui seul. */
  const deposer = async (message: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (
        init?.method === "PUT" &&
        String(input).startsWith(fake.storageOrigin)
      )
        throw erreurDeFetch(message);
      return real(input, init);
    }) as unknown as typeof fetch;
    try {
      return await callTool(
        alice(),
        "upload_file",
        { filename: "injoignable.md", content: "Court." },
        ENVIRONMENT,
      );
    } finally {
      globalThis.fetch = real;
    }
  };

  test("le message du runtime : sur une ligne, borné, échappé, et rien s'il porte une adresse, l'adresse présignée comprise", async () => {
    const coupe = await deposer(CONNEXION_COUPEE);
    expect(coupe.isError).toBe(true);
    expect(coupe.text).toStartWith(
      `Drive's object storage could not be reached: ${CONNEXION_COUPEE_LUE}. `,
    );
    const piege = await deposer(MESSAGE_PIEGE);
    expect(piege.text).toStartWith(
      `Drive's object storage could not be reached: ${MESSAGE_PIEGE_LU}. `,
    );
    expect(piege.text).not.toContain("\n# ");
    for (const message of [
      ...MESSAGES_A_ADRESSE,
      `Unable to connect to ${fake.storageOrigin}/drive-media-storage/item/x?X-Amz-Signature=${"0".repeat(64)}`,
    ]) {
      const dit = await deposer(message);
      expect(dit.text).toStartWith(
        "Drive's object storage could not be reached. ",
      );
      expect(dit.text).not.toContain("X-Amz-Signature");
      expect(dit.text).not.toContain("//");
    }
  });
});

describe("Escouade (#571) : un document Word ou OpenDocument de Fichiers", () => {
  const WORD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const LEGACY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const HEAVY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
  const mediaRequests = (before: number) =>
    fake.requests
      .slice(before)
      .filter((sent) => sent.path.startsWith("/media/"));

  test("Alice lit un document Word, par le lecteur isolé, en Markdown", async () => {
    fake.items.set(WORD, {
      id: WORD,
      title: "note.docx",
      type: "file",
      content: docx(
        `${wp("Objet", '<w:outlineLvl w:val="0"/>')}${wp("Le conseil se réunit le 12.")}`,
      ),
      mimetype: DOCX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: WORD },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      expect(result.text).toContain(
        "(document Word)\n\n# Objet\n\nLe conseil se réunit le 12.",
      );
      expect(result.identifiers).toEqual({ fileId: WORD });
    } finally {
      fake.items.delete(WORD);
    }
  });

  test("sans personne, il n'est pas téléchargé", async () => {
    fake.items.set(WORD, {
      id: WORD,
      title: "note.docx",
      type: "file",
      content: docx(wp("x")),
      mimetype: DOCX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const before = fake.requests.length;
      const { actorId: _none, ...anonymous } = alice();
      const result = await callTool(
        anonymous,
        "read_file",
        { fileId: WORD },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(
        "la lecture d'un document se fait pour une personne",
      );
      expect(mediaRequests(before)).toEqual([]);
    } finally {
      fake.items.delete(WORD);
    }
  });

  test("l'ancien format : refusé en le disant, sans être téléchargé", async () => {
    fake.items.set(LEGACY, {
      id: LEGACY,
      title: "ancien.doc",
      type: "file",
      content: "binaire",
      mimetype: "application/msword",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const before = fake.requests.length;
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: LEGACY },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(
        "il est dans un ancien format de Word ou d'Excel",
      );
      expect(mediaRequests(before)).toEqual([]);
    } finally {
      fake.items.delete(LEGACY);
    }
  });

  test("plus lourd que ce qu'il annonce : le téléchargement s'arrête à la limite", async () => {
    fake.items.set(HEAVY, {
      id: HEAVY,
      title: "annexe.docx",
      type: "file",
      mimetype: DOCX_MIME,
      declaredSize: 1_000,
      streamedBytes: MAX_OFFICE_BYTES * 6,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: HEAVY },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.definitive).toBe(true);
      expect(result.text).toContain(
        "il dépasse la limite de 8 Mo pour un document",
      );
      expect(fake.streams.get(HEAVY)?.pulled ?? 0).toBeLessThan(
        MAX_OFFICE_BYTES * 3,
      );
    } finally {
      fake.items.delete(HEAVY);
    }
  });

  test("trop gros d'après Fichiers : refusé sans être téléchargé", async () => {
    fake.items.set(HEAVY, {
      id: HEAVY,
      title: "annexe.docx",
      type: "file",
      content: docx(wp("x")),
      mimetype: DOCX_MIME,
      declaredSize: MAX_OFFICE_BYTES + 1,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const before = fake.requests.length;
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: HEAVY },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(true);
      expect(result.text).toContain(
        "il dépasse la limite de 8 Mo pour un document",
      );
      expect(mediaRequests(before)).toEqual([]);
    } finally {
      fake.items.delete(HEAVY);
    }
  });

  test("Escouade (#658) : un classeur se lit à partir d'une feuille et d'une cellule, la note hors du texte ; un texte ou un document Word est refusé sans téléchargement", async () => {
    const BOOK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4";
    const TEXT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5";
    fake.items.set(BOOK, {
      id: BOOK,
      title: "maquette.xlsx",
      type: "file",
      content: xlsx([
        { name: "Un", rows: xrow(1, '<c r="A1"><v>1</v></c>') },
        {
          name: "Deux",
          rows: xrow(1, '<c r="A1"><v>2</v></c><c r="B1"><v>3</v></c>'),
        },
      ]),
      mimetype: XLSX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    });
    fake.items.set(WORD, {
      id: WORD,
      title: "note.docx",
      type: "file",
      content: docx(wp("x")),
      mimetype: DOCX_MIME,
      readers: ["alice"],
      editors: ["alice"],
    });
    fake.items.set(TEXT, {
      id: TEXT,
      title: "notes.txt",
      type: "file",
      content: "Rien à voir.",
      mimetype: "text/plain",
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      const result = await callTool(
        alice(),
        "read_file",
        { fileId: BOOK, startSheet: 2, startCell: "B1" },
        ENVIRONMENT,
      );
      expect(result.isError).toBe(false);
      expect(result.text).toEndWith(
        "(classeur Excel)\n\n## Feuille 2 sur 2 : « Deux »\n\nDeux!B1 = 3",
      );
      expect(result.note).toBe(
        "[Classeur lu à partir de la feuille 2 sur 2, cellule B1, ligne par ligne. Ce qui précède n'a pas été lu dans cet appel : la feuille 1, les cellules à gauche de B1 sur sa ligne, ni leurs commentaires. Tout ce qui suit a été lu.]",
      );
      const before = fake.requests.length;
      for (const fileId of [TEXT, WORD]) {
        const refused = await callTool(
          alice(),
          "read_file",
          { fileId, startSheet: 2 },
          ENVIRONMENT,
        );
        expect(refused.isError).toBe(true);
        expect(refused.definitive).toBe(true);
        expect(refused.text).toContain(
          "startSheet et startCell ne valent que pour un classeur Excel ou OpenDocument",
        );
      }
      expect(mediaRequests(before)).toEqual([]);
    } finally {
      fake.items.delete(BOOK);
      fake.items.delete(TEXT);
      fake.items.delete(WORD);
    }
  });
});

describe("copier un fichier de Fichiers sur l'ordinateur (#652)", () => {
  const enregistrer = async (nom: string, contenu: Uint8Array) => ({
    path: `/workspace/${nom}`,
    size: contenu.byteLength,
    sha256: new Bun.CryptoHasher("sha256").update(contenu).digest("hex"),
  });

  test.each([
    [
      "annexe.bin",
      "application/octet-stream",
      Uint8Array.of(0xff, 0x80, 0, 0x50),
    ],
    ["lettre.txt", "text/plain", Uint8Array.of(0xef, 0xbb, 0xbf, 65, 13, 10)],
  ] as const)(
    "dépose les octets de %s à l'identique",
    async (nom, mime, contenu) => {
      fake.items.set(ALICE_ODD_TEXT, {
        id: ALICE_ODD_TEXT,
        title: nom,
        type: "file",
        mimetype: mime,
        content: contenu,
        readers: ["alice"],
        editors: ["alice"],
      });
      try {
        const copies: Uint8Array[] = [];
        const result = await callTool(
          {
            ...alice(),
            saveFileToComputer: async (name, bytes) => {
              expect(name).toBe(nom);
              copies.push(bytes);
              return enregistrer(name, bytes);
            },
          },
          "save_file_to_computer",
          { fileId: ALICE_ODD_TEXT },
          ENVIRONMENT,
        );
        expect(copies).toEqual([contenu]);
        expect(result.isError).toBe(false);
        expect(result.identifiers).toEqual({ fileId: ALICE_ODD_TEXT });
        expect(JSON.parse(result.text)).toEqual({
          ...(await enregistrer(nom, contenu)),
          name: nom,
        });
        expect(fake.requests.at(-1)?.path).toBe(
          `/media/item/${ALICE_ODD_TEXT}/${nom}`,
        );
      } finally {
        fake.items.delete(ALICE_ODD_TEXT);
      }
    },
  );

  test("sans compte personnel ou sans ordinateur, aucune requête", async () => {
    const before = fake.requests.length;
    for (const connexion of [
      alice(),
      { ...alice(), actorId: undefined, saveFileToComputer: enregistrer },
    ]) {
      const result = await callTool(
        connexion,
        "save_file_to_computer",
        { fileId: ALICE_NOTE },
        ENVIRONMENT,
      );
      expect(result).toMatchObject({ isError: true, definitive: true });
    }
    expect(fake.requests).toHaveLength(before);
  });

  test("arrête la copie aux métadonnées si le fichier est trop gros, indisponible ou inaccessible", async () => {
    fake.items.set(ALICE_ODD_TEXT, {
      id: ALICE_ODD_TEXT,
      title: "annexe.bin",
      type: "file",
      declaredSize: 1_000_001,
      readers: ["alice"],
      editors: ["alice"],
    });
    try {
      // #1993 : le nom est connu, sauf d'un fichier que la personne ne peut pas ouvrir.
      for (const [id, dit] of [
        [
          ALICE_ODD_TEXT,
          "« annexe.bin » n'a pas été copié sur l'ordinateur. Le fichier dépasse la taille permise : 1 Mo (1 000 000 octets) au plus.",
        ],
        [ALICE_PENDING, "Fichiers ne le rend pas encore disponible"],
        [ALICE_FOLDER, "C'est un dossier, pas un fichier."],
        [BRUNO_NOTE, "Drive refused this request (403)"],
      ] as const) {
        const before = fake.requests.length;
        const result = await callTool(
          { ...alice(), saveFileToComputer: enregistrer },
          "save_file_to_computer",
          { fileId: id },
          ENVIRONMENT,
        );
        expect(result.isError).toBe(true);
        expect(result.text).toContain(dit);
        expect(fake.requests.slice(before).map((r) => r.path)).toEqual([
          `/external_api/v1.0/items/${id}/`,
        ]);
      }
    } finally {
      fake.items.delete(ALICE_ODD_TEXT);
    }
  });
});
