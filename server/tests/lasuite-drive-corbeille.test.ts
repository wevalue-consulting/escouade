// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { REFUS_DEPOT } from "@openbot/shared/lasuite-drive";
import { callTool, readBeforeApproval } from "../src/plugins/lasuite-drive";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

/**
 * Escouade (#2178) : un élément à la corbeille de Fichiers. Fichiers v1.2.0 le rend encore à son
 * propriétaire, puis refuse (403) son contenu et sa liste. Avant, le collègue IA lisait que
 * l'instance n'ouvrait pas la lecture à l'API externe, et envoyait la personne vers son
 * administration. Vérifié contre un vrai Fichiers v1.2.0 (`docker/lasuite/`).
 */

const FICHIER = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const DOSSIER = "aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa";
const DEDANS = "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa";
const OUVERT = "aaaaaaaa-4444-4444-8444-aaaaaaaaaaaa";
const SOUS_DOSSIER = "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa";

const personnes = { readers: ["alice", "bruno"], editors: ["alice"] };
const fake = startFakeLaSuiteDrive({
  items: [
    {
      id: FICHIER,
      title: "fiche-03.txt",
      type: "file",
      content: "Fiche supprimée.",
      deletedAt: "2026-12-24T22:23:34.756634Z",
      ...personnes,
    },
    {
      id: DOSSIER,
      title: "Ancien dossier",
      type: "folder",
      deletedAt: "2026-12-23T08:00:00Z",
      ...personnes,
    },
    {
      id: DEDANS,
      title: "dedans.txt",
      type: "file",
      content: "Rangé dans le dossier supprimé.",
      readers: [],
      editors: [],
      parentId: DOSSIER,
    },
    {
      id: SOUS_DOSSIER,
      title: "Sous-dossier",
      type: "folder",
      readers: [],
      editors: [],
      parentId: DOSSIER,
    },
    {
      id: OUVERT,
      title: "fiche-04.txt",
      type: "file",
      content: "Fiche lisible.",
      ...personnes,
    },
  ],
});
const ENVIRONMENT = fake.environment();
const compte = (personne: "alice" | "bruno") => ({
  url: fake.driveApiUrl,
  token: fake.issueAccessToken(personne),
  actorId: personne,
});
const lire = (fileId: string, personne: "alice" | "bruno" = "alice") =>
  callTool(compte(personne), "read_file", { fileId }, ENVIRONMENT);
const contenusDemandes = () =>
  fake.requests.filter((request) => request.path.startsWith("/media/")).length;

afterAll(() => fake.stop());

test("lire un fichier à la corbeille : le dire avec sa date, sans demander son contenu", async () => {
  const avant = contenusDemandes();
  const result = await lire(FICHIER);
  expect(result.isError).toBe(true);
  expect(result.definitive).toBe(true);
  expect(result.identifiers).toEqual({ fileId: FICHIER });
  expect(result.text).toContain("fiche-03");
  expect(result.text).toContain(
    "This file is in the Drive trash (deleted on 2026-12-24)",
  );
  expect(result.text).toContain("restore it from the trash");
  // La cause fausse : un réglage de l'administration.
  expect(result.text).not.toContain("EXTERNAL_API");
  expect(result.text).not.toContain("administrator");
  expect(contenusDemandes()).toBe(avant);
});

test("un fichier d'un dossier supprimé, dont la date manque : la corbeille aussi", async () => {
  const avant = contenusDemandes();
  const result = await lire(DEDANS);
  expect(result.isError).toBe(true);
  expect(result.text).toContain(
    "This file was deleted with a folder above it, which is in the Drive trash",
  );
  // Fichiers ne restaure pas un élément qui n'a pas été supprimé lui-même.
  expect(result.text).toContain("restore that folder");
  expect(result.text).not.toContain("EXTERNAL_API");
  expect(contenusDemandes()).toBe(avant);
});

test("copier un fichier à la corbeille sur l'ordinateur : même réponse, rien n'est écrit", async () => {
  let ecrits = 0;
  const result = await callTool(
    {
      ...compte("alice"),
      saveFileToComputer: async () => {
        ecrits += 1;
        throw new Error("rien ne doit être écrit");
      },
    },
    "save_file_to_computer",
    { fileId: FICHIER },
    ENVIRONMENT,
  );
  expect(result.isError).toBe(true);
  expect(result.text).toContain("in the Drive trash");
  expect(ecrits).toBe(0);
});

test("lister un dossier à la corbeille : le dire, pas un droit ni un réglage", async () => {
  const result = await callTool(
    compte("alice"),
    "list_folder",
    { folderId: DOSSIER },
    ENVIRONMENT,
  );
  expect(result.isError).toBe(true);
  expect(result.text).toContain(
    "This folder is in the Drive trash (deleted on 2026-12-23)",
  );
  expect(result.text).not.toContain("EXTERNAL_API");
});

test("déposer dans un dossier à la corbeille, ou dans un de ses sous-dossiers : refusé avant la carte", async () => {
  for (const [folderId, refusal] of [
    [DOSSIER, REFUS_DEPOT.dossierCorbeille],
    [SOUS_DOSSIER, REFUS_DEPOT.dossierParentCorbeille],
  ] as const) {
    expect(
      await readBeforeApproval(
        "upload_file",
        { filename: "note.md", content: "texte", folderId },
        async () => compte("alice"),
        ENVIRONMENT,
      ),
    ).toEqual({ refusal });
  }
});

test("une autre personne n'apprend pas qu'un élément est à la corbeille", async () => {
  const result = await lire(FICHIER, "bruno");
  expect(result.text).toBe(
    "Drive has no item with this id that the person can open.",
  );
});

test("hors de la corbeille, rien ne change : le contenu se lit, et une lecture fermée garde sa cause", async () => {
  expect((await lire(OUVERT)).text).toContain("Fiche lisible.");
  expect((await lire(OUVERT, "bruno")).text).toContain("Fiche lisible.");
  fake.setContentByToken(false);
  const fermee = await lire(OUVERT);
  expect(fermee.text).toContain("EXTERNAL_API");
  expect(fermee.text).not.toContain("trash");
  fake.setContentByToken(true);
});

/**
 * Une réponse que l'imitation ne rend pas : l'action `children` fermée (403) sur un dossier dont
 * `retrieve` donne ces droits.
 */
async function listeFermee(element: Record<string, unknown>) {
  const serveur = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) =>
      new URL(request.url).pathname.endsWith("/children/")
        ? Response.json(
            { errors: [{ code: "permission_denied", detail: "Fermé." }] },
            { status: 403 },
          )
        : Response.json({ id: DOSSIER, type: "folder", ...element }),
  });
  try {
    const origine = `http://127.0.0.1:${serveur.port}`;
    return await callTool(
      {
        ...compte("alice"),
        url: fake.driveApiUrl.replace(
          new URL(fake.driveApiUrl).origin,
          origine,
        ),
      },
      "list_folder",
      { folderId: DOSSIER },
      {
        ...ENVIRONMENT,
        LASUITE_DRIVE_URL: origine,
        MCP_ALLOWED_HOSTS: `${ENVIRONMENT.MCP_ALLOWED_HOSTS},127.0.0.1:${serveur.port}`,
      },
    );
  } finally {
    serveur.stop(true);
  }
}

test("une liste refusée sur un dossier qui n'est pas supprimé garde sa cause", async () => {
  for (const abilities of [
    { media_auth: true, restore: true },
    // Sans être propriétaire, une lecture fermée ne dit pas la corbeille.
    { media_auth: false, restore: false },
  ]) {
    const result = await listeFermee({ deleted_at: null, abilities });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("EXTERNAL_API");
    expect(result.text).not.toContain("trash");
  }
});

test("une date de suppression suffit, même sans les droits", async () => {
  const result = await listeFermee({ deleted_at: "2026-12-23T08:00:00Z" });
  expect(result.text).toContain("(deleted on 2026-12-23)");
});
