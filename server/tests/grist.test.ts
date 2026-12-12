// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { de } from "@openbot/shared/elision";
import {
  DEFAULT_PRODUCT_NAME,
  setProductName,
} from "@openbot/shared/product-name";
import {
  callTool,
  docIdOf,
  GRIST_REFUSALS,
  GRIST_SECRET_REFUSAL,
  GRIST_TIMEOUT_MS,
  MAX_GRIST_RESPONSE_CHARS,
  prepareWrite,
  refusalBeforeApproval,
  tableIdOf,
  writePlan,
} from "../src/plugins/grist";
import { ofProduct } from "../src/plugins/grist-config";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import {
  HOTE_DU_FOURNISSEUR,
  MESSAGES_A_ADRESSE,
  piegeAvecAdresse,
} from "./support/erreurs-reseau";
import {
  type FakeColumn,
  SERVICE_KEY,
  startFakeGrist,
} from "./support/fake-grist";
import {
  compteDe,
  lectureDe,
  liensDe,
  NOEUDS_INTERDITS,
  PIEGE,
} from "./support/liens-markdown";

/**
 * L'application Grist, contre un faux Grist (l'API REST de Grist 1.7.23, `support/fake-grist.ts`).
 *
 * Le compte de service est membre de l'organisation réservée (`escouade`, id 7) et d'une voisine
 * (`voisine`, id 9) ; Grist lui ouvre aussi un document public et un document partagé directement
 * d'une troisième (`autre`, id 8). Ce que ces tests tiennent : chaque lecture et chaque écriture ne
 * touche qu'un document de l'organisation réservée ; chaque limite de la spec 05 (100, 20, 2 000,
 * 30 s, 2 000 000, 20 000) ; les identifiants vérifiés avant tout appel ; la clé de la configuration,
 * seule, vers la seule origine configurée, sans redirection suivie ; les refus de la spec, à la
 * lettre ; et ce qui n'arrive jamais : aucune suppression, aucun changement de schéma.
 */

const text = (length: number) => "x".repeat(length);
const columns = (count: number): FakeColumn[] =>
  Array.from({ length: count }, (_, index) => ({ id: `C${index + 1}` }));

const fake = startFakeGrist({
  orgs: [
    { id: 7, domain: "escouade", member: true },
    { id: 8, domain: "autre", member: false },
    { id: 9, domain: "voisine", member: true },
  ],
  documents: [
    {
      id: "Suivi1",
      name: "Suivi des dossiers",
      org: "escouade",
      workspace: "Pilotage",
      tables: [
        {
          id: "Dossiers",
          columns: [
            { id: "Nom" },
            { id: "Statut", type: "Choice" },
            { id: "Passation" },
            { id: "Montant", type: "Numeric" },
            {
              id: "Total",
              label: "Total TTC",
              type: "Numeric",
              isFormula: true,
              formula: "$Montant * 1.2",
            },
            { id: "Vide", type: "Any", isFormula: true, formula: "" },
            // Une formule de déclenchement : une colonne de données.
            {
              id: "Horodatage",
              type: "DateTime",
              isFormula: false,
              formula: "NOW()",
            },
          ],
          records: [
            {
              id: 1,
              fields: {
                Nom: "Martin",
                Statut: "Ouvert",
                Passation: "",
                Montant: 10,
              },
            },
            {
              id: 2,
              fields: {
                Nom: "Durand",
                Statut: "Clos",
                Passation: "Mme Leroy",
                Montant: 20,
              },
            },
            {
              id: 3,
              fields: {
                Nom: "Bernard",
                Statut: "Ouvert",
                Passation: "",
                Montant: 30,
              },
            },
          ],
        },
        {
          id: "Lots",
          columns: [{ id: "Lot" }, { id: "Rang", type: "Int" }],
          records: Array.from({ length: 101 }, (_, index) => ({
            id: index + 1,
            fields: { Lot: index < 100 ? "A" : "B", Rang: index + 1 },
          })),
        },
        {
          id: "Longs",
          columns: [{ id: "Texte" }],
          records: Array.from({ length: 5 }, (_, index) => ({
            id: index + 1,
            fields: { Texte: text(5_000) },
          })),
        },
        { id: "Champs", columns: columns(21), records: [] },
        { id: "GristHidden_Import1", columns: [{ id: "Nom" }], records: [] },
        { id: "_grist_Tables", columns: [{ id: "tableId" }], records: [] },
      ],
    },
    {
      id: "Archive2",
      name: "Archives 2025",
      org: "escouade",
      workspace: "Archives",
      tables: [],
    },
    {
      id: "Tables3",
      name: "Grand classeur",
      org: "escouade",
      workspace: "Pilotage",
      tables: Array.from({ length: 101 }, (_, index) => ({
        id: `T${index + 1}`,
        columns: [{ id: "Nom" }],
        records: [],
      })),
    },
    {
      id: "Public4",
      name: "Annuaire public",
      org: "autre",
      workspace: "Public",
      public: true,
      tables: [
        {
          id: "Dossiers",
          columns: [{ id: "Nom" }],
          records: [{ id: 1, fields: { Nom: "Public" } }],
        },
      ],
    },
    {
      id: "Partage5",
      name: "Partagé avec le compte",
      org: "autre",
      workspace: "Partages",
      sharedWithService: true,
      tables: [
        {
          id: "Dossiers",
          columns: [{ id: "Nom" }],
          records: [{ id: 1, fields: { Nom: "Partagé" } }],
        },
      ],
    },
    {
      id: "Voisin6",
      name: "Document de la voisine",
      org: "voisine",
      workspace: "Voisins",
      tables: [
        {
          id: "Dossiers",
          columns: [{ id: "Nom" }],
          records: [{ id: 1, fields: { Nom: "Voisin" } }],
        },
      ],
    },
    {
      id: "Ferme7",
      name: "Fermé",
      org: "autre",
      workspace: "Privé",
      tables: [],
    },
  ],
});
const ENVIRONMENT = fake.environment();
const CONNECTION = { url: fake.apiUrl };

/** Tout ce que le modèle a lu, résultats et refus : la clé n'y est jamais. */
const seen: string[] = [];

async function run(
  toolName: string,
  args: Record<string, unknown> = {},
  options: {
    environment?: Record<string, string>;
    connection?: { url: string; token?: string };
    timeoutMs?: number;
  } = {},
) {
  const result = await callTool(
    options.connection ?? CONNECTION,
    toolName,
    args,
    options.environment ?? ENVIRONMENT,
    options.timeoutMs ?? GRIST_TIMEOUT_MS,
  );
  seen.push(result.text);
  return result;
}

/** Le refus que lit le modèle (après `Refused.`), ou une erreur si l'appel n'est pas refusé. */
async function refusalOf(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    if (error instanceof PluginRefusedError) {
      seen.push(error.message);
      return error.message;
    }
    throw error;
  }
  throw new Error("l'appel n'a pas été refusé");
}

const amountUpdate = {
  docId: "Suivi1",
  tableId: "Dossiers",
  columns: ["Montant"],
  updates: [{ id: 3, values: [35.25] }],
};

async function preparedUpdate(args: Record<string, unknown> = amountUpdate) {
  const result = await prepareWrite("update_records", args, ENVIRONMENT);
  if (!result || typeof result === "string" || !("args" in result))
    throw new Error("La mise à jour n'a pas été préparée.");
  return result.args;
}

const requestsSince = (before: number) => fake.requests.slice(before);
const OUTSIDE =
  "Ce document n'est pas dans l'espace Grist d'Escouade. Rien n'a été lu ni écrit. N'utilise que les documents que donne list_documents.";

afterAll(() => {
  fake.stop();
  // Aucun chemin que le module n'écrit pas : suppression, colonnes, tables, SQL.
  expect(fake.forbiddenRequests).toEqual([]);
  // Chaque requête est partie avec la clé de la configuration, et aucun texte ne la recopie.
  for (const request of fake.requests) {
    expect(request.authorization).toBe(`Bearer ${SERVICE_KEY}`);
  }
  for (const said of seen) expect(said).not.toContain(SERVICE_KEY);
});

describe("lire l'espace réservé", () => {
  test("list_documents : les documents de l'organisation réservée, avec leur dossier, sans les exemples de Grist", async () => {
    const result = await run("list_documents");
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "- Suivi des dossiers — docId: Suivi1 — folder: Pilotage",
    );
    expect(result.text).toContain(
      "- Archives 2025 — docId: Archive2 — folder: Archives",
    );
    for (const elsewhere of [
      "ExempleSupport1",
      "Public4",
      "Partage5",
      "Voisin6",
    ]) {
      expect(result.text).not.toContain(elsewhere);
    }
    expect(result.identifiers).toEqual({
      docIds: ["Suivi1", "Tables3", "Archive2"],
    });
    expect(result.text).not.toContain("more");
  });

  test("list_documents : 100 documents au plus, et le résultat dit qu'il y en a d'autres", async () => {
    const many = startFakeGrist({
      orgs: [{ id: 7, domain: "escouade", member: true }],
      documents: Array.from({ length: 101 }, (_, index) => ({
        id: `Doc${index + 1}`,
        name: `Document ${index + 1}`,
        org: "escouade",
        workspace: "Tout",
        tables: [],
      })),
    });
    try {
      const environment = many.environment();
      const connection = { url: many.apiUrl };
      const over = await run("list_documents", {}, { environment, connection });
      expect(over.identifiers?.docIds).toHaveLength(100);
      expect(over.text).not.toContain("docId: Doc101");
      expect(over.text).toContain(
        "(The first 100 documents are listed; the space has more.)",
      );

      many.documents.delete("Doc101");
      const exactly = await run(
        "list_documents",
        {},
        {
          environment,
          connection,
        },
      );
      expect(exactly.identifiers?.docIds).toHaveLength(100);
      expect(exactly.text).not.toContain("the space has more");
    } finally {
      many.stop();
    }
  });

  test("list_tables : les colonnes, leur type, et ce qui n'est jamais écrit", async () => {
    const result = await run("list_tables", { docId: "Suivi1" });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Table Dossiers:");
    expect(result.text).toContain("- Nom — type: Text — data");
    expect(result.text).toContain("- Passation — type: Text — data");
    expect(result.text).toContain(
      '- Total "Total TTC" — type: Numeric — formula, never written',
    );
    expect(result.text).toContain(
      "- Vide — type: Any — empty column with no type yet, never written",
    );
    expect(result.text).toContain("- Horodatage — type: DateTime — data");
    // Ni les tables de métadonnées, ni les tables cachées d'import.
    expect(result.text).not.toContain("_grist_Tables");
    expect(result.text).not.toContain("GristHidden_Import1");
    expect(result.identifiers).toEqual({ docId: "Suivi1" });
  });

  test("list_tables : 100 tables au plus, et le résultat dit qu'il y en a d'autres", async () => {
    const tableLines = (said: string) =>
      said.split("\n").filter((line) => line.startsWith("Table ")).length;
    const over = await run("list_tables", { docId: "Tables3" });
    expect(tableLines(over.text)).toBe(100);
    expect(over.text).not.toContain("Table T101:");
    expect(over.text).toContain(
      "(The first 100 tables are listed; the document has more.)",
    );

    fake.documents.get("Tables3")?.tables.pop();
    const exactly = await run("list_tables", { docId: "Tables3" });
    expect(tableLines(exactly.text)).toBe(100);
    expect(exactly.text).not.toContain("the document has more");
  });

  test("read_records : les enregistrements, filtrés et triés", async () => {
    const before = fake.requests.length;
    const result = await run("read_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
      filter: { Statut: ["Ouvert"] },
      sort: ["-Nom"],
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "Table Dossiers of document Suivi1: 2 records.",
    );
    expect(result.text.indexOf("Martin")).toBeLessThan(
      result.text.indexOf("Bernard"),
    );
    expect(result.text).not.toContain("Durand");
    expect(result.identifiers).toEqual({
      docId: "Suivi1",
      tableId: "Dossiers",
    });
    const read = requestsSince(before).find((request) =>
      request.path.endsWith("/records"),
    );
    expect(read?.query).toEqual({
      limit: "101",
      filter: '{"Statut":["Ouvert"]}',
      sort: "-Nom",
    });
  });

  test("read_records : 100 enregistrements au plus, et le résultat dit qu'il y en a d'autres", async () => {
    const over = await run("read_records", {
      docId: "Suivi1",
      tableId: "Lots",
    });
    expect(over.text).toContain("Table Lots of document Suivi1: 100 records.");
    expect(over.text).toContain("- id 100:");
    expect(over.text).not.toContain("- id 101:");
    expect(over.text).toContain(
      "(There are more records than these 100: narrow the filter, or sort differently, to read the others.)",
    );

    const exactly = await run("read_records", {
      docId: "Suivi1",
      tableId: "Lots",
      filter: { Lot: ["A"] },
    });
    expect(exactly.text).toContain("100 records.");
    expect(exactly.text).not.toContain("There are more records");
  });

  test("le résultat est coupé à 20 000 caractères pour le modèle, et la coupure est dite", async () => {
    const result = await run("read_records", {
      docId: "Suivi1",
      tableId: "Longs",
    });
    expect(result.truncated).toBe(true);
    expect(result.text).toContain("[truncated: the tool returned");
    expect(result.text.length).toBeLessThan(20_000 + 100);
  });

  test("filter et sort : des colonnes et des valeurs exactes, rien d'autre, refusés avant tout appel", async () => {
    const before = fake.requests.length;
    for (const filter of [
      ["Statut"],
      "Statut = 'Ouvert'",
      { "Statut/../x": ["Ouvert"] },
      { Statut: "Ouvert" },
      { Statut: [{ $ne: null }] },
    ]) {
      expect(
        await refusalOf(
          run("read_records", { docId: "Suivi1", tableId: "Dossiers", filter }),
        ),
      ).toStartWith("filter doit associer des identifiants de colonnes");
    }
    for (const sort of ["Nom", ["--Nom"], ["Nom desc"], [3]]) {
      expect(
        await refusalOf(
          run("read_records", { docId: "Suivi1", tableId: "Dossiers", sort }),
        ),
      ).toStartWith("sort doit être une liste d'identifiants de colonnes");
    }
    expect(requestsSince(before)).toEqual([]);
  });
});

describe("le document vérifié à chaque appel", () => {
  test("un document public d'une autre organisation : refusé, rien n'est lu", async () => {
    const before = fake.requests.length;
    expect(await refusalOf(run("list_tables", { docId: "Public4" }))).toBe(
      OUTSIDE,
    );
    expect(
      await refusalOf(
        run("read_records", { docId: "Public4", tableId: "Dossiers" }),
      ),
    ).toBe(OUTSIDE);
    // Grist a dit où est le document, et rien de plus n'a été demandé.
    expect(
      requestsSince(before).filter((request) =>
        request.path.startsWith("/api/docs/Public4/"),
      ),
    ).toEqual([]);
  });

  test("un document partagé directement avec le compte, ou d'une organisation voisine : refusé", async () => {
    for (const docId of ["Partage5", "Voisin6"]) {
      expect(await refusalOf(run("list_tables", { docId }))).toBe(OUTSIDE);
      expect(
        await refusalOf(run("read_records", { docId, tableId: "Dossiers" })),
      ).toBe(OUTSIDE);
    }
  });

  test("un document que Grist ne montre pas (403) ou qui n'existe pas (404) : le même refus", async () => {
    expect(await refusalOf(run("list_tables", { docId: "Ferme7" }))).toBe(
      OUTSIDE,
    );
    expect(await refusalOf(run("list_tables", { docId: "Inconnu" }))).toBe(
      OUTSIDE,
    );
  });

  test("l'organisation réservée est désignée par son identifiant, demandé par son nom", async () => {
    const before = fake.requests.length;
    await run("list_tables", { docId: "Suivi1" });
    expect(requestsSince(before).map((request) => request.path)).toEqual([
      "/api/orgs/escouade",
      "/api/docs/Suivi1",
      "/api/docs/Suivi1/tables",
    ]);
  });

  test("une organisation que le compte ne voit pas : rien n'est lu, l'administrateur sait quoi vérifier", async () => {
    const environment = fake.environment("autre");
    const listed = await run("list_documents", {}, { environment });
    expect(listed.isError).toBe(true);
    expect(listed.text).toContain("LASUITE_GRIST_ORG");
    const tables = await run(
      "list_tables",
      { docId: "Suivi1" },
      { environment },
    );
    expect(tables.isError).toBe(true);
    expect(tables.text).toBe(
      "Grist ne montre pas l'organisation autre au compte de service. Rien n'a été lu. Un administrateur doit vérifier LASUITE_GRIST_ORG et que le compte en est membre.",
    );
  });

  test("le nom du produit est celui du déploiement", async () => {
    setProductName("Brigade");
    try {
      expect(GRIST_REFUSALS.outsideSpace()).toBe(
        "Ce document n'est pas dans l'espace Grist de Brigade. Rien n'a été lu ni écrit. N'utilise que les documents que donne list_documents.",
      );
      setProductName("Atelier");
      expect(GRIST_REFUSALS.outsideSpace()).toStartWith(
        "Ce document n'est pas dans l'espace Grist d'Atelier.",
      );
    } finally {
      setProductName(DEFAULT_PRODUCT_NAME);
    }
  });

  /*
   * #719, #760 : une seule règle d'élision devant le nom du produit. `ofProduct` élidait devant un
   * h, pas devant « œ » ni « æ » ; il suit maintenant la règle commune (#557).
   */
  test("le nom du produit suit la règle commune, devant un h, une ligature et une voyelle", () => {
    try {
      for (const [nom, attendu] of [
        ["Atelier", "d'Atelier"],
        ["Œuvre", "d'Œuvre"],
        ["Æther", "d'Æther"],
        ["Hublot", "de Hublot"],
        ["Brigade", "de Brigade"],
      ] as const) {
        setProductName(nom);
        expect(ofProduct()).toBe(attendu);
        expect(ofProduct()).toBe(de(nom));
        expect(GRIST_REFUSALS.outsideSpace()).toStartWith(
          `Ce document n'est pas dans l'espace Grist ${attendu}.`,
        );
      }
    } finally {
      setProductName(DEFAULT_PRODUCT_NAME);
    }
  });
});

describe("les identifiants, vérifiés avant tout appel", () => {
  test("docId : des lettres et des chiffres, 100 au plus", () => {
    expect(docIdOf("Suivi1")).toBe("Suivi1");
    expect(docIdOf("a".repeat(100))).toBe("a".repeat(100));
    for (const bad of [
      "a".repeat(101),
      "",
      "../orgs",
      "Suivi1/tables",
      "Suivi1?x=1",
      "Suivi-1",
      "Suivi%2F1",
      " Suivi1",
      42,
      null,
    ]) {
      expect(docIdOf(bad)).toBeNull();
    }
  });

  test("tableId : une lettre, puis lettres, chiffres ou _, 100 au plus ; ni métadonnées, ni table cachée", () => {
    expect(tableIdOf("Dossiers")).toBe("Dossiers");
    expect(tableIdOf(`T${"a".repeat(99)}`)).toBe(`T${"a".repeat(99)}`);
    for (const bad of [
      `T${"a".repeat(100)}`,
      "_grist_Tables",
      "GristHidden_Import1",
      "1Table",
      "Dossiers/../x",
      "Dossiers-2",
      "",
      7,
    ]) {
      expect(tableIdOf(bad)).toBeNull();
    }
  });

  test("un identifiant douteux : refusé, et aucune requête ne part", async () => {
    const before = fake.requests.length;
    for (const docId of ["../orgs/autre", "Suivi1/tables", "", 7]) {
      expect(await refusalOf(run("list_tables", { docId }))).toStartWith(
        "docId doit être l'identifiant d'un document que donne list_documents",
      );
    }
    for (const tableId of ["_grist_Tables", "GristHidden_Import1", "../../x"]) {
      expect(
        await refusalOf(run("read_records", { docId: "Suivi1", tableId })),
      ).toStartWith("tableId doit être l'identifiant d'une table");
    }
    expect(requestsSince(before)).toEqual([]);
  });
});

describe("écrire, avec les règles de la carte", () => {
  test("#1181 : seul un identifiant unique et valide par ligne atteste l'ajout, sans deuxième POST", async () => {
    const args = {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Nom"],
      rows: [["Petit"], ["Moreau"]],
    };
    for (const records of [
      null,
      [],
      [null, { id: 1 }],
      [{ id: 1 }],
      [{ id: 1 }, { id: 1 }],
      [{ id: 0 }, { id: 2 }],
      [{ id: 1 }, { id: 1.5 }],
      [{ id: 1 }, { id: "2" }],
      [{ id: 1 }, { id: 2 }, { id: 3 }],
    ]) {
      const before = fake.requests.length;
      fake.answerFirst((req) =>
        req.method === "POST" ? Response.json({ records }) : undefined,
      );
      try {
        const response = await run("add_records", args);
        expect(response.isError).toBe(true);
        expect(response.text).toContain("Vérifie les ajouts");
        expect(response.identifiers).toBeUndefined();
        expect(
          requestsSince(before).filter((req) => req.method === "POST"),
        ).toHaveLength(1);
      } finally {
        fake.answerFirst(null);
      }
    }
  });

  test("add_records : une colonne Passation s'écrit comme les autres, avec la clé de service", async () => {
    const before = fake.requests.length;
    const result = await run("add_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Nom", "Passation", "Montant", "Horodatage"],
      rows: [
        ["Petit", "M. Roux", 40, null],
        ["Moreau", "Mme Faure", 50, "2026-12-04"],
      ],
    });
    expect(result.isError).toBe(false);
    expect(result.text).toStartWith(
      "Added 2 records to table Dossiers of document Suivi1: id ",
    );
    const write = requestsSince(before).find(
      (request) => request.method === "POST",
    );
    expect(write?.path).toBe("/api/docs/Suivi1/tables/Dossiers/records");
    expect(write?.body).toEqual({
      records: [
        {
          fields: {
            Nom: "Petit",
            Passation: "M. Roux",
            Montant: 40,
            Horodatage: null,
          },
        },
        {
          fields: {
            Nom: "Moreau",
            Passation: "Mme Faure",
            Montant: 50,
            Horodatage: "2026-12-04",
          },
        },
      ],
    });
    expect(result.identifiers?.docId).toBe("Suivi1");
    expect(result.identifiers?.tableId).toBe("Dossiers");
    expect(result.identifiers?.recordIds).toHaveLength(2);
  });

  test("update_records : les enregistrements désignés, rien d'autre", async () => {
    const before = fake.requests.length;
    const result = await run(
      "update_records",
      await preparedUpdate({
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Statut", "Passation"],
        updates: [{ id: 3, values: ["Clos", "Mme Leroy"] }],
      }),
    );
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      "Updated 1 record in table Dossiers of document Suivi1: id 3.",
    );
    expect(result.identifiers).toEqual({
      docId: "Suivi1",
      tableId: "Dossiers",
      recordIds: ["3"],
    });
    const write = requestsSince(before).find(
      (request) => request.method === "PUT",
    );
    expect(write?.body).toEqual({
      records: [
        {
          require: { id: 3, Statut: "Ouvert", Passation: "" },
          fields: { Statut: "Clos", Passation: "Mme Leroy" },
        },
      ],
    });
    expect(
      fake.documents
        .get("Suivi1")
        ?.tables.find((table) => table.id === "Dossiers")
        ?.records.find((record) => record.id === 3)?.fields.Statut,
    ).toBe("Clos");
  });

  test("20 enregistrements passent ; 21 sont refusés avant tout appel, avec le texte de la spec", async () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, index) => [`Lot ${index}`]);
    const twenty = await run("add_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Nom"],
      rows: rows(20),
    });
    expect(twenty.isError).toBe(false);
    expect(twenty.identifiers?.recordIds).toHaveLength(20);

    const before = fake.requests.length;
    const refusal =
      "Au plus 20 enregistrements par écriture, pour que la personne les lise tous sur la carte. Rien n'a été écrit. Découpe l'écriture.";
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: rows(21),
        }),
      ),
    ).toBe(refusal);
    expect(
      await refusalOf(
        run("update_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          updates: Array.from({ length: 21 }, (_, index) => ({
            id: index + 1,
            values: ["x"],
          })),
        }),
      ),
    ).toContain("Ne découpe pas le lot");
    expect(requestsSince(before)).toEqual([]);
  });

  test("20 colonnes passent ; 21 sont refusées avant tout appel", async () => {
    const twenty = await run("add_records", {
      docId: "Suivi1",
      tableId: "Champs",
      columns: columns(20).map((column) => column.id),
      rows: [columns(20).map((_, index) => index)],
    });
    expect(twenty.isError).toBe(false);

    const before = fake.requests.length;
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Champs",
          columns: columns(21).map((column) => column.id),
          rows: [columns(21).map((_, index) => index)],
        }),
      ),
    ).toBe(
      "Au plus 20 colonnes par écriture, pour que la personne les lise toutes sur la carte. Rien n'a été écrit. Découpe l'écriture.",
    );
    expect(requestsSince(before)).toEqual([]);
  });

  test("un texte de 2 000 caractères passe ; de 2 001, il est refusé avant tout appel", async () => {
    const fits = await run("add_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Nom"],
      rows: [[text(2_000)]],
    });
    expect(fits.isError).toBe(false);

    const before = fake.requests.length;
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: [[text(2_001)]],
        }),
      ),
    ).toBe(
      "Un texte de plus de 2 000 caractères (colonne Nom) ne tiendrait pas en entier sur la carte. Rien n'a été écrit. Raccourcis-le.",
    );
    expect(requestsSince(before)).toEqual([]);
  });

  test("une colonne de formule : refusée avec le texte de la spec, rien n'est écrit", async () => {
    const before = fake.requests.length;
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom", "Total"],
          rows: [["Lefèvre", 99]],
        }),
      ),
    ).toBe(
      "La colonne Total est calculée par une formule : un collègue IA n'y écrit pas. Rien n'a été écrit.",
    );
    expect(
      await refusalOf(
        run("update_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Total"],
          updates: [{ id: 1, values: [0] }],
        }),
      ),
    ).toBe(
      "La colonne Total est calculée par une formule : un collègue IA n'y écrit pas. Rien n'a été écrit.",
    );
    expect(
      requestsSince(before).filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  test("une colonne vide, sans type : refusée, car y écrire toucherait au schéma", async () => {
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Vide"],
          rows: [["x"]],
        }),
      ),
    ).toBe(
      "La colonne Vide est vide et sans type : y écrire en changerait le type, ce qui touche au schéma. Rien n'a été écrit. Demande à la personne de lui donner un type dans Grist.",
    );
  });

  test("une colonne ou une table inconnue : refusée, rien n'est écrit", async () => {
    const before = fake.requests.length;
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Inconnue"],
          rows: [["x"]],
        }),
      ),
    ).toBe(
      "La table Dossiers n'a pas de colonne Inconnue. Rien n'a été écrit. Lis les colonnes avec list_tables.",
    );
    expect(
      await refusalOf(
        run("add_records", {
          docId: "Suivi1",
          tableId: "Absente",
          columns: ["Nom"],
          rows: [["x"]],
        }),
      ),
    ).toBe(
      "Le document n'a pas de table Absente. Rien n'a été écrit. Lis les tables avec list_tables.",
    );
    expect(
      requestsSince(before).filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  test("hors de l'espace réservé, même quand Grist laisserait lire : rien n'est écrit", async () => {
    const before = fake.requests.length;
    for (const docId of ["Public4", "Partage5", "Voisin6", "Ferme7"]) {
      expect(
        await refusalOf(
          run("add_records", {
            docId,
            tableId: "Dossiers",
            columns: ["Nom"],
            rows: [["Intrus"]],
          }),
        ),
      ).toBe(OUTSIDE);
    }
    expect(
      requestsSince(before).filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  test("les valeurs : texte, nombre fini, true, false ou null, rien d'autre", () => {
    const plan = (value: unknown) => () =>
      writePlan("add_records", {
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Nom"],
        rows: [[value]],
      });
    for (const value of ["texte", 3.5, -2, 0, true, false, null]) {
      expect(plan(value)().rows).toEqual([[value]]);
    }
    expect(plan(Number.POSITIVE_INFINITY)).toThrow(
      "La valeur de Nom n'est pas un nombre fini. Rien n'a été écrit.",
    );
    expect(plan(Number.NaN)).toThrow("n'est pas un nombre fini");
    for (const value of [["L", 1], { a: 1 }, undefined]) {
      expect(plan(value)).toThrow(
        "La valeur de Nom doit être un texte, un nombre, true, false ou null ; une liste ou une date s'écrit en texte. Rien n'a été écrit.",
      );
    }
    // #557 : devant une colonne qui commence par une voyelle, « de » s'élide.
    const enAdresse = (value: unknown) => () =>
      writePlan("add_records", {
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Adresse"],
        rows: [[value]],
      });
    expect(enAdresse(Number.POSITIVE_INFINITY)).toThrow(
      "La valeur d'Adresse n'est pas un nombre fini. Rien n'a été écrit.",
    );
    expect(enAdresse(["L", 1])).toThrow(
      "La valeur d'Adresse doit être un texte, un nombre, true, false ou null ; une liste ou une date s'écrit en texte. Rien n'a été écrit.",
    );
  });

  test("la forme : des colonnes valides et uniques, une valeur par colonne, des identifiants d'enregistrement", () => {
    const base = { docId: "Suivi1", tableId: "Dossiers" };
    const refusal = (
      toolName: "add_records" | "update_records",
      args: object,
    ) => {
      try {
        writePlan(toolName, { ...base, ...args });
      } catch (error) {
        return (error as Error).message;
      }
      return null;
    };
    expect(refusal("add_records", { columns: [], rows: [["x"]] })).toStartWith(
      "columns doit nommer au moins une colonne",
    );
    expect(
      refusal("add_records", { columns: "Nom", rows: [["x"]] }),
    ).toStartWith("columns doit nommer au moins une colonne");
    for (const column of ["_grist_x", "Nom/x", "1Nom", 3]) {
      expect(
        refusal("add_records", { columns: [column], rows: [["x"]] }),
      ).toStartWith(
        "columns ne doit contenir que des identifiants de colonnes",
      );
    }
    expect(
      refusal("add_records", { columns: ["Nom", "Nom"], rows: [["x", "y"]] }),
    ).toBe("La colonne Nom est nommée deux fois. Rien n'a été écrit.");
    expect(refusal("add_records", { columns: ["Nom"], rows: [] })).toBe(
      "rows doit porter au moins un enregistrement. Rien n'a été écrit.",
    );
    expect(
      refusal("add_records", { columns: ["Nom", "Statut"], rows: [["x"]] }),
    ).toStartWith("Chaque enregistrement porte une valeur par colonne");
    expect(
      refusal("add_records", { columns: ["Nom"], rows: [{ Nom: "x" }] }),
    ).toStartWith("Chaque enregistrement porte une valeur par colonne");
    for (const id of [0, -1, 1.5, "3", null]) {
      expect(
        refusal("update_records", {
          columns: ["Nom"],
          updates: [{ id, values: ["x"] }],
        }),
      ).toStartWith("Chaque mise à jour porte l'identifiant (id)");
    }
    expect(
      refusal("update_records", {
        columns: ["Nom"],
        updates: [
          { id: 2, values: ["x"] },
          { id: 2, values: ["y"] },
        ],
      }),
    ).toBe("L'enregistrement 2 est nommé deux fois. Rien n'a été écrit.");
    expect(refusal("update_records", { columns: ["Nom"], updates: [] })).toBe(
      "updates doit porter au moins un enregistrement. Rien n'a été écrit.",
    );
  });

  /*
   * La forme en tableau sort les noms de colonnes des clés : l'inspection du magasin, qui refuse un
   * champ `password` ou `api_key` qui porte une valeur, ne les voit plus comme des noms de champ.
   * Ce qui part chez Grist (`{ records: [{ fields }] }`) lui est donc soumis, avant tout appel.
   */
  test("une colonne au nom de mot de passe ou de clé : refusée avant tout appel, comme dans fields", async () => {
    const before = fake.requests.length;
    for (const column of ["Password", "token", "API_KEY", "Client_Secret"]) {
      expect(
        await refusalOf(
          run("add_records", {
            docId: "Suivi1",
            tableId: "Dossiers",
            columns: ["Nom", column],
            rows: [["Petit", "valeur"]],
          }),
        ),
      ).toBe(GRIST_SECRET_REFUSAL);
      expect(
        await refusalBeforeApproval(
          "update_records",
          {
            docId: "Suivi1",
            tableId: "Dossiers",
            columns: [column],
            updates: [{ id: 1, values: ["valeur"] }],
          },
          ENVIRONMENT,
        ),
        // Le verdict de l'inspection voyage avec le refus : le magasin le consigne en
        // `sensitive_tool_arguments`, avec le chemin et la catégorie, sans la valeur (#144).
      ).toEqual({
        message: GRIST_SECRET_REFUSAL,
        inspection: {
          safe: false,
          reason: "sensitive_content",
          findings: [
            {
              category: "credential_field",
              path: `$.records[0].fields.${column}`,
            },
          ],
        },
      });
    }
    expect(requestsSince(before)).toEqual([]);

    // Les mêmes règles que l'inspection : une colonne vide de valeur passe, comme ces noms-là.
    const base = { docId: "Suivi1", tableId: "Dossiers" };
    expect(() =>
      writePlan("add_records", {
        ...base,
        columns: ["Password"],
        rows: [[null]],
      }),
    ).not.toThrow();
    expect(() =>
      writePlan("add_records", {
        ...base,
        columns: ["Passation", "Tokens_emis", "Secretariat"],
        rows: [["Mme Martin", 3, "Accueil"]],
      }),
    ).not.toThrow();
  });
});

describe("avant la carte", () => {
  test("les lectures n'y passent pas ; une écriture valable peut être soumise", async () => {
    const before = fake.requests.length;
    for (const tool of ["list_documents", "list_tables", "read_records"]) {
      expect(
        await refusalBeforeApproval(tool, { docId: "Public4" }, ENVIRONMENT),
      ).toBeNull();
    }
    expect(requestsSince(before)).toEqual([]);
    expect(
      await refusalBeforeApproval(
        "add_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Passation"],
          rows: [["Mme Martin"]],
        },
        ENVIRONMENT,
      ),
    ).toBeNull();
    // Vérifiée, rien d'écrit.
    expect(
      requestsSince(before).filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  test("trop d'enregistrements, une formule, hors de l'espace : la phrase de la spec, avant la carte", async () => {
    expect(
      await refusalBeforeApproval(
        "add_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: Array.from({ length: 21 }, () => ["x"]),
        },
        ENVIRONMENT,
      ),
    ).toBe(GRIST_REFUSALS.tooManyRecords());
    expect(
      await refusalBeforeApproval(
        "update_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Total"],
          updates: [{ id: 1, values: [3] }],
        },
        ENVIRONMENT,
      ),
    ).toBe(GRIST_REFUSALS.formulaColumn("Total"));
    expect(
      await refusalBeforeApproval(
        "add_records",
        {
          docId: "Public4",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: [["x"]],
        },
        ENVIRONMENT,
      ),
    ).toBe(OUTSIDE);
    expect(
      await refusalBeforeApproval(
        "add_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: [["x"]],
        },
        {},
      ),
    ).toBe(
      "Grist n'est pas configuré sur ce déploiement. Rien n'a été envoyé à Grist.",
    );
  });

  test("une colonne devenue formule pendant que la carte attendait : refusée au moment d'écrire", async () => {
    const args = {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Statut"],
      updates: [{ id: 1, values: ["Clos"] }],
    };
    expect(
      await refusalBeforeApproval("update_records", args, ENVIRONMENT),
    ).toBeNull();
    const statut = fake.documents
      .get("Suivi1")
      ?.tables.find((table) => table.id === "Dossiers")
      ?.columns.find((column) => column.id === "Statut");
    if (!statut) throw new Error("la colonne Statut manque au faux Grist");
    statut.isFormula = true;
    statut.formula = '"Ouvert"';
    try {
      const before = fake.requests.length;
      expect(await refusalOf(run("update_records", args))).toBe(
        GRIST_REFUSALS.formulaColumn("Statut"),
      );
      expect(
        requestsSince(before).filter((request) => request.method !== "GET"),
      ).toEqual([]);
    } finally {
      statut.isFormula = false;
      statut.formula = "";
    }
  });
});

describe("mise à jour conditionnelle d'une seule ligne (#1093)", () => {
  test("entre la lecture et le PUT, la nouvelle valeur de l'autre personne reste en place", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[2];
    if (!row) throw new Error("Ligne manquante");
    const before = fake.requests.length;
    const args = await preparedUpdate();
    expect(args.verification).toMatchObject({
      cellules: [
        { colonne: "Montant", type: "Numeric", avant: 30, apres: 35.25 },
      ],
    });
    fake.answerFirst((request) => {
      if (request.method === "PUT") row.fields.Montant = 32;
      return undefined;
    });
    try {
      expect(await refusalOf(run("update_records", args))).toContain(
        "nouvel examen",
      );
      expect(row.fields.Montant).toBe(32);
      expect(
        requestsSince(before).filter((request) => request.method !== "GET"),
      ).toEqual([
        expect.objectContaining({
          method: "PUT",
          query: { noadd: "true", onmany: "none", noparse: "true" },
          body: {
            records: [
              { require: { id: 3, Montant: 30 }, fields: { Montant: 35.25 } },
            ],
          },
        }),
      ]);
    } finally {
      fake.answerFirst(null);
      row.fields.Montant = 30;
    }
  });

  test("aucun envoi sans preuve ou si la ligne, le périmètre, le type ou une valeur change", async () => {
    const args = await preparedUpdate();
    const before = fake.requests.length;
    expect(await refusalOf(run("update_records", amountUpdate))).toContain(
      "nouvel examen",
    );
    expect(
      await refusalBeforeApproval("update_records", args, ENVIRONMENT),
    ).toContain("elle-même");
    for (const [path, body] of [
      ["/records", { records: [] }],
      ["/records", { records: [{ id: 2, fields: { Montant: 30 } }] }],
      ["/records", { records: [{ id: 3, fields: { Montant: 32 } }] }],
      ["/records", { records: [{ id: 3, fields: { Montant: "30" } }] }],
      ["/records", { records: [{ id: 3, fields: {} }] }],
      ["/records", { records: [{ id: 3, fields: { Montant: ["C"] } }] }],
      [
        "/Suivi1",
        {
          id: "Suivi1",
          workspace: { id: 2, org: { id: 7 } },
          access: "editors",
        },
      ],
      [
        "/Suivi1",
        {
          id: "Suivi1",
          workspace: { id: 1, org: { id: 7 } },
          access: "viewers",
        },
      ],
      [
        "/tables",
        {
          tables: [
            {
              id: "Dossiers",
              fields: { tableRef: 1 },
              columns: [
                {
                  id: "Montant",
                  fields: {
                    type: "Int",
                    colRef: 4,
                    isFormula: false,
                    formula: "",
                  },
                },
              ],
            },
          ],
        },
      ],
      [
        "/tables",
        {
          tables: [
            {
              id: "Dossiers",
              fields: { tableRef: 1 },
              columns: [
                {
                  id: "Montant",
                  fields: {
                    type: "Numeric",
                    colRef: 14,
                    isFormula: false,
                    formula: "",
                  },
                },
              ],
            },
          ],
        },
      ],
    ] as const) {
      fake.answerFirst((request) =>
        request.path.endsWith(path) ? Response.json(body) : undefined,
      );
      try {
        expect(await refusalOf(run("update_records", args))).toContain(
          "Rien n'a été écrit",
        );
      } finally {
        fake.answerFirst(null);
      }
    }
    expect(
      requestsSince(before).filter((request) => request.method !== "GET"),
    ).toEqual([]);
  });

  test("le lot entier et les colonnes réservées sont refusés avant tout appel", async () => {
    const before = fake.requests.length;
    for (const args of [
      {
        ...amountUpdate,
        updates: [...amountUpdate.updates, { id: 1, values: [45] }],
      },
      ...["id", "self", "order_by", "sort_by", "manualSort"].map((column) => ({
        ...amountUpdate,
        columns: [column],
      })),
    ]) {
      expect(
        await refusalBeforeApproval("update_records", args, ENVIRONMENT),
      ).toContain("Rien n'a été écrit");
      expect(await refusalOf(run("update_records", args))).toContain(
        "Rien n'a été écrit",
      );
    }
    expect(requestsSince(before)).toEqual([]);
  });

  test("la condition ne convertit ni le type ni la valeur et ne recopie aucun secret", async () => {
    for (const [column, value] of [
      ["Montant", "30"],
      ["Montant", null],
      ["Montant", true],
      ["Nom", 1],
      ["Horodatage", "2026-03-01"],
    ]) {
      expect(
        await refusalBeforeApproval(
          "update_records",
          {
            ...amountUpdate,
            columns: [column],
            updates: [{ id: 3, values: [value] }],
          },
          ENVIRONMENT,
        ),
      ).toContain("elle-même");
    }
    const secret = "Bearer tmtest-1234567890";
    fake.answerFirst((request) =>
      request.path.endsWith("/records")
        ? Response.json({ records: [{ id: 3, fields: { Nom: secret } }] })
        : undefined,
    );
    try {
      const refusal = await refusalBeforeApproval(
        "update_records",
        {
          ...amountUpdate,
          columns: ["Nom"],
          updates: [{ id: 3, values: ["A"] }],
        },
        ENVIRONMENT,
      );
      expect(refusal).toMatchObject({ message: GRIST_SECRET_REFUSAL });
      expect(JSON.stringify(refusal)).not.toContain(secret);
    } finally {
      fake.answerFirst(null);
    }
  });

  test("un reçu contradictoire ne prouve ni le succès ni l’absence d’écriture", async () => {
    const args = await preparedUpdate();
    const confirme = {
      recordIds: [[3]],
      addRecordIds: [],
      updateRecordIds: [[3]],
    };
    for (const receipt of [
      { recordIds: [[3]] },
      { recordIds: [[]] },
      { ...confirme, addRecordIds: [[3]] },
      { ...confirme, updateRecordIds: [[2]] },
      { ...confirme, recordIds: [[]] },
      { ...confirme, updateRecordIds: [] },
    ]) {
      const before = fake.requests.length;
      fake.answerFirst((req) =>
        req.method === "PUT" ? Response.json(receipt) : undefined,
      );
      try {
        const result = await run("update_records", args);
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Ne la relance pas");
        expect(
          requestsSince(before)
            .map((req) => req.method)
            .filter((method) => method !== "GET"),
        ).toEqual(["PUT"]);
        expect(requestsSince(before).at(-1)?.method).toBe("PUT");
      } finally {
        fake.answerFirst(null);
      }
    }
  });

  test("le PUT a abouti mais la réponse est perdue ou illisible, sans invitation à recommencer", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[2];
    if (!row) throw new Error("Ligne absente");
    const args = await preparedUpdate();
    for (const mode of ["tronqué", "vide", "délai"]) {
      const before = fake.requests.length;
      fake.setSilentOnWrite(mode === "délai");
      fake.answerFirst((req) => {
        if (req.method !== "PUT") return undefined;
        row.fields.Montant = 35.25;
        if (mode === "délai") return undefined;
        return mode === "vide"
          ? new Response(null, { status: 204 })
          : new Response('{"recordIds":');
      });
      try {
        const result = await run("update_records", args, { timeoutMs: 300 });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Ne la relance pas");
        expect(result.text).not.toContain("réessayer");
        expect(row.fields.Montant).toBe(35.25);
        expect(
          requestsSince(before)
            .map((req) => req.method)
            .filter((method) => method !== "GET"),
        ).toEqual(["PUT"]);
      } finally {
        fake.answerFirst(null);
        fake.setSilentOnWrite(false);
        row.fields.Montant = 30;
      }
    }
  });

  test("un reçu complet ne suffit pas si la relecture diverge ou échoue", async () => {
    const args = await preparedUpdate();
    for (const mode of ["valeur", "accès", "périmètre", "interruption"]) {
      const before = fake.requests.length;
      let sent = false;
      fake.answerFirst((req) => {
        if (req.method === "PUT") {
          sent = true;
          return Response.json({
            recordIds: [[3]],
            addRecordIds: [],
            updateRecordIds: [[3]],
          });
        }
        if (!sent) return undefined;
        if (mode === "accès")
          return Response.json({ error: "confidentiel" }, { status: 403 });
        if (mode === "interruption") return new Response("lecture coupée");
        if (mode === "périmètre") {
          if (req.path.endsWith("/Suivi1"))
            return Response.json({
              id: "Suivi1",
              workspace: { id: 2, org: { id: 7 } },
              access: "editors",
            });
          if (req.path.endsWith("/records"))
            return Response.json({
              records: [{ id: 3, fields: { Montant: 35.25 } }],
            });
        }
        return undefined;
      });
      try {
        const result = await run("update_records", args);
        expect(result.isError).toBe(true);
        expect(result.text).toContain("Ne la relance pas");
        expect(result.text).not.toContain("confidentiel");
        expect(
          requestsSince(before)
            .map((req) => req.method)
            .filter((method) => method !== "GET"),
        ).toEqual(["PUT"]);
        expect(requestsSince(before).at(-1)?.method).toBe("GET");
      } finally {
        fake.answerFirst(null);
      }
    }
  });

  test("aucun fractionnement proposé même si le lot dépasse aussi la limite de colonnes", async () => {
    const before = fake.requests.length;
    const args = {
      ...amountUpdate,
      columns: Array.from({ length: 21 }, (_, i) => `C${i}`),
      updates: [...amountUpdate.updates, { id: 1, values: [45] }],
    };
    expect(
      await refusalBeforeApproval("update_records", args, ENVIRONMENT),
    ).toContain("Ne découpe pas");
    expect(requestsSince(before)).toEqual([]);
  });

  test("un reçu absent, ambigu ou pour une autre ligne ne vaut pas succès et ne déclenche aucun repli", async () => {
    const args = await preparedUpdate();
    const before = fake.requests.length;
    try {
      for (const recordIds of [[], null, [[2]], [[3], []], [[3, 4]], [["3"]]]) {
        fake.answerFirst((request) =>
          request.method === "PUT" ? Response.json({ recordIds }) : undefined,
        );
        expect((await run("update_records", args)).isError).toBe(true);
      }
      fake.answerFirst((request) =>
        request.method === "PUT"
          ? Response.json({ error: "Valeur confidentielle" }, { status: 403 })
          : undefined,
      );
      const refusal = await refusalOf(run("update_records", args));
      expect(refusal).toContain("elle-même");
      expect(refusal).not.toContain("confidentielle");
      expect(
        requestsSince(before)
          .filter((request) => request.method !== "GET")
          .map((request) => request.method),
      ).toEqual(Array(7).fill("PUT"));
    } finally {
      fake.answerFirst(null);
    }
  });
});

describe("la clé ne part que vers l'origine configurée", () => {
  test("la clé d'une connexion ou du coffre n'est jamais envoyée : seule celle de la configuration", async () => {
    const before = fake.requests.length;
    await run(
      "list_documents",
      {},
      {
        connection: { url: fake.apiUrl, token: "jeton-du-coffre" },
      },
    );
    const sent = requestsSince(before);
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.authorization).toBe(`Bearer ${SERVICE_KEY}`);
    }
  });

  test("une connexion qui nomme une autre adresse : refusée, rien ne part", async () => {
    const before = fake.requests.length;
    for (const url of [
      "https://ailleurs.example/api",
      `${fake.origin}/api/docs`,
      fake.origin,
    ]) {
      expect(
        await refusalOf(run("list_documents", {}, { connection: { url } })),
      ).toBe(
        "Cette connexion ne mène pas au Grist de ce déploiement. Rien n'a été envoyé à Grist.",
      );
    }
    // Une barre finale ne change pas l'adresse.
    expect(
      (
        await run(
          "list_documents",
          {},
          { connection: { url: `${fake.apiUrl}/` } },
        )
      ).isError,
    ).toBe(false);
    expect(
      requestsSince(before).every((request) =>
        request.path.startsWith("/api/orgs/escouade"),
      ),
    ).toBe(true);
  });

  test("sans configuration : refusé, rien ne part", async () => {
    const before = fake.requests.length;
    expect(
      await refusalOf(run("list_documents", {}, { environment: {} })),
    ).toBe(
      "Grist n'est pas configuré sur ce déploiement. Rien n'a été envoyé à Grist.",
    );
    expect(requestsSince(before)).toEqual([]);
  });

  test("une redirection n'est jamais suivie : la clé ne part pas ailleurs", async () => {
    const elsewhere = startFakeGrist({ orgs: [], documents: [] });
    fake.redirectEverythingTo(elsewhere.origin);
    try {
      const listed = await run("list_documents");
      expect(listed.isError).toBe(true);
      expect(listed.text).toBe(
        "Grist a répondu par une redirection (302), qui n'a pas été suivie. Rien n'a été lu.",
      );
      expect(
        await run("add_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: [["x"]],
        }),
      ).toMatchObject({ isError: true });
      expect(elsewhere.requests).toEqual([]);
    } finally {
      fake.redirectEverythingTo(null);
      elsewhere.stop();
    }
  });

  test("une clé que Grist refuse : l'administrateur sait laquelle vérifier, et elle n'est pas recopiée", async () => {
    const other = startFakeGrist({
      orgs: [{ id: 7, domain: "escouade", member: true }],
      documents: [],
    });
    try {
      const environment = {
        ...other.environment(),
        LASUITE_GRIST_API_KEY: "cle-perimee-0123456789",
      };
      const result = await run(
        "list_documents",
        {},
        {
          environment,
          connection: { url: other.apiUrl },
        },
      );
      expect(result.isError).toBe(true);
      expect(result.text).toBe(
        "Grist n'a pas accepté la clé du compte de service (401) : elle a peut-être expiré ou été changée. Rien n'a été lu. Un administrateur doit vérifier LASUITE_GRIST_API_KEY.",
      );
      expect(result.text).not.toContain("cle-perimee");
      expect(other.requests.map((request) => request.authorization)).toEqual([
        "Bearer cle-perimee-0123456789",
      ]);
    } finally {
      other.stop();
    }
  });

  test("un outil inconnu, de suppression ou de schéma : rien n'est appelé", async () => {
    const before = fake.requests.length;
    for (const tool of [
      "delete_records",
      "remove_table",
      "add_column",
      "sql",
      "apply_user_actions",
    ]) {
      const result = await run(tool, { docId: "Suivi1", tableId: "Dossiers" });
      expect(result.isError).toBe(true);
      expect(result.text).toBe(`Grist has no tool called ${tool}.`);
    }
    expect(requestsSince(before)).toEqual([]);
  });
});

describe("les délais et les tailles", () => {
  test("chaque requête a 30 secondes", async () => {
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      await callTool(CONNECTION, "list_documents", {}, ENVIRONMENT);
      await refusalBeforeApproval(
        "add_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Nom"],
          rows: [["x"]],
        },
        ENVIRONMENT,
      );
      expect(timeout.mock.calls.length).toBeGreaterThan(0);
      for (const [delay] of timeout.mock.calls) expect(delay).toBe(30_000);
    } finally {
      timeout.mockRestore();
    }
  });

  test("Grist ne répond pas à une lecture : refusée, rien n'a été lu", async () => {
    fake.setSilent(true);
    try {
      expect(
        await refusalOf(run("list_documents", {}, { timeoutMs: 50 })),
      ).toBe("Grist n'a pas répondu en 30 secondes. Rien n'a été lu.");
    } finally {
      fake.setSilent(false);
    }
  });

  test("Grist ne répond pas à une écriture : la phrase de la spec, qui dit de relire", async () => {
    fake.setSilentOnWrite(true);
    try {
      expect(
        await refusalOf(
          run(
            "add_records",
            {
              docId: "Suivi1",
              tableId: "Dossiers",
              columns: ["Nom"],
              rows: [["Lent"]],
            },
            { timeoutMs: 300 },
          ),
        ),
      ).toBe(
        "Grist n'a pas répondu en 30 secondes. Rien ne dit que l'écriture a eu lieu : relis les enregistrements avant de réessayer.",
      );
    } finally {
      fake.setSilentOnWrite(false);
    }
  });

  /*
   * Escouade (#104) : une réponse que le réseau coupe, ou qui n'en finit pas, se dit comme telle, et
   * pas comme « autre chose que du JSON ». Grist est remplacé ici, le temps d'un appel, par une
   * réponse construite à la main, dont le corps échoue après un premier morceau.
   */
  test("une lecture coupée ou trop lente se dit comme telle (#104)", async () => {
    const answered = async (error: Error) => {
      const real = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"workspaces": ['));
            },
            pull(controller) {
              controller.error(error);
            },
          }),
          { status: 200 },
        )) as unknown as typeof fetch;
      try {
        return await run("list_documents");
      } finally {
        globalThis.fetch = real;
      }
    };
    const cut = await answered(new Error("socket hang up"));
    expect(cut.isError).toBe(true);
    expect(cut.text).toBe(
      "La connexion à Grist a été perdue pendant la lecture de sa réponse. Rien n'a été lu.",
    );
    const late = await answered(
      new DOMException("The operation timed out.", "TimeoutError"),
    );
    expect(late.isError).toBe(true);
    expect(late.text).toBe(
      "Grist n'a pas fini sa réponse en 30 secondes. Rien n'a été lu.",
    );
  });

  test("une réponse est lue jusqu'à 2 000 000 de caractères, pas au-delà", async () => {
    try {
      fake.answerEverythingWith({
        status: 200,
        size: MAX_GRIST_RESPONSE_CHARS,
      });
      const fits = await run("list_documents");
      // Lue, et jugée sur son contenu : ce n'est pas une liste de dossiers.
      expect(fits.text).toBe(
        "Grist a répondu sans la liste des dossiers. Rien n'a été lu.",
      );

      fake.answerEverythingWith({
        status: 200,
        size: MAX_GRIST_RESPONSE_CHARS + 1,
      });
      const tooLong = await run("list_documents");
      expect(tooLong.isError).toBe(true);
      expect(tooLong.text).toBe(
        "Grist a répondu par plus de 2000000 caractères, que ce déploiement ne lit pas. Rien n'a été lu.",
      );
    } finally {
      fake.answerEverythingWith(null);
    }
    expect(MAX_GRIST_RESPONSE_CHARS).toBe(2_000_000);
  });

  test("le détail d'une erreur est lu jusqu'à 20 000 caractères, et coupé à 300", async () => {
    try {
      fake.answerEverythingWith({ status: 400, size: 20_000 });
      const read = await run("list_documents");
      expect(read.isError).toBe(true);
      expect(read.text).toBe(
        `Grist a refusé la requête (400) : ${text(300)}. Rien n'a été lu.`,
      );

      fake.answerEverythingWith({ status: 400, size: 20_001 });
      const unread = await run("list_documents");
      expect(unread.text).toBe(
        "Grist a refusé la requête (400). Rien n'a été lu.",
      );
    } finally {
      fake.answerEverythingWith(null);
    }
  });
});

describe("ce que Grist répond de travers", () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  /** Rend `answer` pour la requête `method path`, et laisse le faux répondre aux autres. */
  async function answering<T>(
    method: string,
    path: string,
    answer: () => Response,
    call: () => Promise<T>,
  ): Promise<T> {
    fake.answerFirst((request) =>
      request.method === method && request.path === path ? answer() : undefined,
    );
    try {
      return await call();
    } finally {
      fake.answerFirst(null);
    }
  }

  test("Grist injoignable : rien n'a été lu ; pendant une écriture, il faut relire", async () => {
    const reach = globalThis.fetch;
    const unreachable = spyOn(globalThis, "fetch").mockImplementation(((
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) =>
      init?.method === "POST" || init?.method === "GET"
        ? Promise.reject(new TypeError("fetch failed"))
        : reach(input, init)) as typeof fetch);
    try {
      const read = await run("list_documents");
      expect(read.isError).toBe(true);
      expect(read.text).toBe("Grist n'a pas pu être joint. Rien n'a été lu.");

      unreachable.mockImplementation(((
        input: Parameters<typeof fetch>[0],
        init?: RequestInit,
      ) =>
        init?.method === "POST"
          ? Promise.reject(new TypeError("fetch failed"))
          : reach(input, init)) as typeof fetch);
      const write = await run("add_records", {
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Nom"],
        rows: [["Injoignable"]],
      });
      expect(write.isError).toBe(true);
      expect(write.text).toBe(
        "Grist n'a pas pu être joint. Rien ne dit que l'écriture a eu lieu : relis les enregistrements avant de réessayer.",
      );
    } finally {
      unreachable.mockRestore();
    }
  });

  test("une réponse qui n'est pas du JSON, ou une limite de requêtes : rien n'a été lu", async () => {
    const page = await answering(
      "GET",
      "/api/orgs/escouade/workspaces",
      () => new Response("<html>maintenance</html>", { status: 200 }),
      () => run("list_documents"),
    );
    expect(page.text).toBe(
      "Grist a répondu par autre chose que du JSON. Rien n'a été lu.",
    );
    const limited = await answering(
      "GET",
      "/api/orgs/escouade",
      () => json(429, { error: "Too many requests" }),
      () => run("list_tables", { docId: "Suivi1" }),
    );
    expect(limited.text).toBe(
      "Grist limite les requêtes en ce moment (429). Rien n'a été lu. Réessaie dans un moment.",
    );
  });

  test("une organisation sans identifiant, des tables ou des enregistrements absents : rien n'a été lu", async () => {
    for (const body of [{ name: "escouade" }, { id: "7" }, { id: 0 }]) {
      const org = await answering(
        "GET",
        "/api/orgs/escouade",
        () => json(200, body),
        () => run("list_tables", { docId: "Suivi1" }),
      );
      expect(org.text).toBe(
        "Grist a répondu sans l'identifiant de l'organisation. Rien n'a été lu.",
      );
    }
    const tables = await answering(
      "GET",
      "/api/docs/Suivi1/tables",
      () => json(200, { tables: null }),
      () => run("list_tables", { docId: "Suivi1" }),
    );
    expect(tables.text).toBe(
      "Grist a répondu sans la liste des tables. Rien n'a été lu.",
    );
    const records = await answering(
      "GET",
      "/api/docs/Suivi1/tables/Dossiers/records",
      () => json(200, {}),
      () => run("read_records", { docId: "Suivi1", tableId: "Dossiers" }),
    );
    expect(records.text).toBe(
      "Grist a répondu sans les enregistrements. Rien n'a été lu.",
    );
  });

  test("le document vérifié est le document appelé : l'identifiant que Grist rend, ou un refus", async () => {
    const inSpace = (id: unknown) => () =>
      json(200, { id, name: "Suivi", workspace: { org: { id: 7 } } });
    const before = fake.requests.length;
    const read = await answering(
      "GET",
      "/api/docs/Alias1",
      inSpace("Suivi1"),
      () => run("read_records", { docId: "Alias1", tableId: "Dossiers" }),
    );
    expect(read.isError).toBe(false);
    expect(read.identifiers?.docId).toBe("Suivi1");
    expect(
      requestsSince(before)
        .map((request) => request.path)
        .filter((path) => path.endsWith("/records")),
    ).toEqual(["/api/docs/Suivi1/tables/Dossiers/records"]);

    for (const id of [undefined, "../Suivi1", 1]) {
      expect(
        await refusalOf(
          answering("GET", "/api/docs/Alias1", inSpace(id), () =>
            run("read_records", { docId: "Alias1", tableId: "Dossiers" }),
          ),
        ),
      ).toBe(OUTSIDE);
    }
  });

  test("le détail d'une erreur, qui peut reprendre une valeur : sur une ligne, nettoyé, son Markdown échappé (#367, point 5)", async () => {
    // Sans adresse depuis #472 : un détail qui en porte une n'est plus recopié (test suivant).
    const said = `Invalid column "Nom"\n# Titre ![x](erreur.png) <img src=x> &#x202E;‮`;
    const refused = await answering(
      "GET",
      "/api/docs/Suivi1/tables/Dossiers/records",
      () => json(400, { error: said }),
      () => run("read_records", { docId: "Suivi1", tableId: "Dossiers" }),
    );
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe(
      `Grist a refusé la requête (400) : Invalid column "Nom" # Titre !\\[x\\](erreur.png) \\<img src=x> \\&#x202E;. Rien n'a été lu.`,
    );
    const { types } = lectureDe(refused.text);
    expect(NOEUDS_INTERDITS.filter((type) => types.has(type))).toEqual([]);
  });

  /*
   * Escouade (#472) : le détail suit la règle du détail d'une erreur (`messageDuReseau`, PR 377).
   * Un détail qui porte une adresse n'est pas recopié : le refus garde son statut. Avant, l'adresse
   * arrivait au modèle, et au registre (`failure` de `mcp.call_failed`), qui garde ce texte.
   */
  test("#472 : un détail qui porte une adresse n'est pas recopié, sous aucune forme, même après la 300e unité", async () => {
    for (const said of [
      ...MESSAGES_A_ADRESSE,
      `Invalid column "Nom" ![x](${PIEGE}/erreur.png)`,
      piegeAvecAdresse(
        `https://${HOTE_DU_FOURNISSEUR}/f?X-Amz-Signature=signature-de-l-adresse`,
      ),
    ]) {
      const refused = await answering(
        "GET",
        "/api/docs/Suivi1/tables/Dossiers/records",
        () => json(400, { error: said }),
        () => run("read_records", { docId: "Suivi1", tableId: "Dossiers" }),
      );
      expect(refused).toMatchObject({
        isError: true,
        text: "Grist a refusé la requête (400). Rien n'a été lu.",
      });
    }
  });
});

/**
 * #367, point 5 : ce qu'écrit quiconque a la main sur l'espace Grist (un nom de document ou de
 * dossier, le libellé ou le type d'une colonne, une valeur) arrive au modèle et à l'écran sans écrire
 * de Markdown. Lu comme l'interface le lit (`support/liens-markdown.ts`).
 */
describe("ce qu'écrit qui a la main sur l'espace : ni image, ni lien, ni bloc (#367, point 5)", () => {
  const VALEUR = `![x](${PIEGE}/pixel.png) <img src=x> &#x202E; [ici](${PIEGE}/lien) ${PIEGE}/nu \`\`\` fin`;
  const NOTE = `a‮b\u{E0041}c\nd \`\` e\n|---|---|`;
  const piege = startFakeGrist({
    orgs: [{ id: 7, domain: "escouade", member: true }],
    documents: [
      {
        id: "Piege1",
        name: `# Titre ![x](${PIEGE}/nom.png)\n> citation`,
        org: "escouade",
        workspace: `Dossier [x](${PIEGE}/dossier) <b>gras</b>`,
        tables: [
          {
            id: "Dossiers",
            columns: [
              {
                id: "Nom",
                label: `Nom" <chef@ministere.test> [x](${PIEGE}/libelle)`,
              },
              { id: "Note", type: `Text ![t](${PIEGE}/type.png)` },
            ],
            records: [{ id: 1, fields: { Nom: VALEUR, Note: NOTE } }],
          },
        ],
      },
    ],
  });
  afterAll(() => piege.stop());
  const options = {
    environment: piege.environment(),
    connection: { url: piege.apiUrl },
  };
  /** Ce que l'écran ferait d'un résultat : aucun lien, aucun nœud interdit. */
  const vu = (texte: string) => {
    const { types } = lectureDe(texte);
    return {
      liens: liensDe(texte),
      interdits: NOEUDS_INTERDITS.filter((type) => types.has(type)),
    };
  };

  test("le piège est armé : brutes, ces valeurs écriraient une image, du HTML, un lien, un titre, une citation", () => {
    const brut = [
      `- # Titre ![x](${PIEGE}/nom.png)`,
      `- id 1: ${JSON.stringify({ Nom: VALEUR })}`,
      `- Nom "Nom" <chef@ministere.test> [x](${PIEGE}/libelle)"`,
    ].join("\n");
    expect(vu(brut).interdits).toEqual(["image", "html", "heading"]);
    expect(vu(brut).liens.map((lien) => lien.url)).toEqual([
      `${PIEGE}/lien`,
      "mailto:chef@ministere.test",
      `${PIEGE}/libelle`,
    ]);
  });

  test("list_documents : le nom ouvre sa ligne, échappé comme une ligne ; le dossier, échappé", async () => {
    const result = await run("list_documents", {}, options);
    expect(result.text).toBe(
      `- \\# Titre !\\[x\\](${PIEGE}/nom.png) > citation — docId: Piege1 — folder: Dossier \\[x\\](${PIEGE}/dossier) \\<b>gras\\</b>`,
    );
    expect(vu(result.text)).toEqual({ liens: [], interdits: [] });
  });

  test("list_tables : le libellé cité entre guillemets, le type échappé", async () => {
    const result = await run("list_tables", { docId: "Piege1" }, options);
    expect(result.text).toContain(
      `- Nom "Nom\\\\\\" \\<chef@ministere.test> \\[x\\](${PIEGE}/libelle)" — type: Text — data`,
    );
    expect(result.text).toContain(
      `- Note — type: Text !\\[t\\](${PIEGE}/type.png) — data`,
    );
    expect(vu(result.text)).toEqual({ liens: [], interdits: [] });
  });

  test("read_records : le JSON dans une zone de code, que l'écran montre tel que le modèle le lit, chaque chaîne nettoyée", async () => {
    const result = await run(
      "read_records",
      { docId: "Piege1", tableId: "Dossiers" },
      options,
    );
    const ligne = result.text.split("\n")[1] ?? "";
    const json = JSON.stringify({
      Nom: VALEUR,
      Note: "abc\nd `` e\n|---|---|",
    });
    // Plus d'accents graves que la plus longue suite du JSON (trois) : la zone ne se ferme pas avant.
    expect(ligne).toBe(`- id 1: \`\`\`\`${json}\`\`\`\``);
    // Une seule zone de code, celle du connecteur, qui porte tout le JSON.
    expect(vu(ligne)).toEqual({ liens: [], interdits: ["inlineCode"] });
    expect(compteDe(ligne, "inlineCode")).toBe(1);
    expect(lectureDe(ligne).texte).toBe(`id 1: ${json}`);
    expect(JSON.parse(lectureDe(ligne).texte.slice("id 1: ".length))).toEqual({
      Nom: VALEUR,
      Note: "abc\nd `` e\n|---|---|",
    });
  });
});
