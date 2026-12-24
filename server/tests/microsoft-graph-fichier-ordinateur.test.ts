// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_COMPUTER_FILE_BYTES } from "../src/plugins/fichier-ordinateur";
import { callTool } from "../src/plugins/microsoft-graph";
import { type FakeFile, startFakeMicrosoft } from "./support/fake-microsoft";

const guide = join(import.meta.dir, "../../docs/guide");
const ordinateur = mkdtempSync(join(tmpdir(), "escouade-budget-"));
const driveId = "b!Finances";
const outil = "save_file_to_computer";
const fichiers: FakeFile[] = [
  ["01BUDGET", "budget-vote-2026.csv"],
  ["01EXECUTION", "execution-chapitres-2026-11.csv"],
].map(([itemId, name]) => ({
  driveId,
  itemId,
  name,
  mimeType: "text/csv",
  content: readFileSync(join(guide, "exemples/execution-budget", name)),
}));
const graph = startFakeMicrosoft({
  mailboxes: {
    finances: {
      messages: [],
      events: [],
      files: [
        ...fichiers,
        {
          driveId,
          itemId: "01EXPORT",
          name: "export.csv",
          mimeType: "application/vnd.ms-excel",
          content: Uint8Array.of(
            0x43,
            0x61,
            0x66,
            0xe9,
            0x3b,
            0x31,
            0x0d,
            0x0a,
          ),
        },
        {
          driveId,
          itemId: "01DOSSIER",
          name: "Budget",
          mimeType: null,
          content: "",
        },
        {
          ...fichiers[0],
          itemId: "01GRAND",
          size: MAX_COMPUTER_FILE_BYTES + 1,
        },
        // Escouade (#682) : le téléchargement commence, puis la connexion tombe.
        {
          driveId,
          itemId: "01COUPE",
          name: "execution-chapitres-coupe.csv",
          mimeType: "text/csv",
          content: "",
          size: 4096,
          broken: true,
        },
      ],
    },
  },
});
const connexion = {
  url: graph.graphUrl,
  actorId: "finances",
  token: graph.issueAccessToken("finances"),
  async saveFileToComputer(name: string, bytes: Uint8Array) {
    const path = join(ordinateur, name);
    writeFileSync(path, bytes);
    return {
      path,
      size: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  },
};

afterAll(() => {
  graph.stop();
  rmSync(ordinateur, { recursive: true, force: true });
});

test("les deux CSV de OneDrive arrivent octet pour octet et seuls le nom, le chemin, la taille et l'empreinte reviennent", async () => {
  for (const { itemId, name } of fichiers) {
    const source = readFileSync(join(guide, "exemples/execution-budget", name));
    const result = await callTool(connexion, outil, { driveId, itemId });
    expect(result.isError).toBe(false);
    const path = join(ordinateur, name);
    expect(JSON.parse(result.text)).toEqual({
      path,
      size: source.length,
      sha256: createHash("sha256").update(source).digest("hex"),
      name,
    });
    expect(readFileSync(path)).toEqual(source);
    expect(result.identifiers).toEqual({ file: `${driveId}/${itemId}` });
  }
  expect(graph.downloads.map((download) => download.authorization)).toEqual([
    null,
    null,
  ]);
});

test("un export Windows-1252 conserve son accent et sa fin de ligne avec le type annoncé par Excel", async () => {
  const result = await callTool(connexion, outil, {
    driveId,
    itemId: "01EXPORT",
  });
  expect(result.isError).toBe(false);
  expect([...readFileSync(join(ordinateur, "export.csv"))]).toEqual([
    0x43, 0x61, 0x66, 0xe9, 0x3b, 0x31, 0x0d, 0x0a,
  ]);
});

test("sans personne ou sans ordinateur, aucune requête ne part vers Graph", async () => {
  for (const sansDroit of [
    { ...connexion, actorId: undefined },
    { ...connexion, saveFileToComputer: undefined },
  ]) {
    const avant = graph.requests.length;
    expect(
      (await callTool(sansDroit, outil, { driveId, itemId: "01INTROUVABLE" }))
        .isError,
    ).toBe(true);
    expect(graph.requests.length).toBe(avant);
  }
});

test("un dossier et un fichier annoncé au-delà du plafond sont refusés dès les métadonnées", async () => {
  for (const itemId of ["01DOSSIER", "01GRAND"]) {
    const avant = graph.requests.length;
    const telechargements = graph.downloads.length;
    const resultat = await callTool(connexion, outil, { driveId, itemId });
    expect(resultat.isError).toBe(true);
    // #1993 : un fichier trop lourd est nommé, avec la limite.
    if (itemId === "01GRAND")
      expect(resultat.text).toMatch(
        /^« .+ » n'a pas été copié sur l'ordinateur\. .+ 1 Mo \(1 000 000 octets\) au plus\.$/,
      );
    expect(graph.requests.slice(avant).map((r) => r.path)).toEqual([
      `/drives/${encodeURIComponent(driveId)}/items/${itemId}`,
    ]);
    expect(graph.downloads.length).toBe(telechargements);
  }
});

test("un téléchargement coupé en route est dit incomplet, et rien n'arrive sur l'ordinateur", async () => {
  const telechargements = graph.downloads.length;
  const avant = readdirSync(ordinateur).sort();
  let depots = 0;
  const resultat = await callTool(
    {
      ...connexion,
      async saveFileToComputer(name: string, bytes: Uint8Array) {
        depots++;
        return connexion.saveFileToComputer(name, bytes);
      },
    },
    outil,
    { driveId, itemId: "01COUPE" },
  );
  // La coupure vient pendant la lecture du corps : le téléchargement est bien parti.
  expect(graph.downloads.length).toBe(telechargements + 1);
  expect(resultat).toEqual({
    text: expect.stringMatching(
      /^« .+ » n'a pas été copié sur l'ordinateur\. Le téléchargement est incomplet\. Aucun fichier n'a été déposé\.$/,
    ),
    isError: true,
    truncated: false,
    definitive: true,
    identifiers: { file: `${driveId}/01COUPE` },
  });
  expect(depots).toBe(0);
  expect(readdirSync(ordinateur).sort()).toEqual(avant);
});

test("la copie refuse une adresse de téléchargement hors de SharePoint", async () => {
  const avant = graph.downloads.length;
  graph.redirectDownloadsTo("localhost");
  try {
    const result = await callTool(connexion, outil, {
      driveId,
      itemId: "01BUDGET",
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("outside SharePoint");
    expect(graph.downloads.length).toBe(avant);
  } finally {
    graph.redirectDownloadsTo("127.0.0.1");
  }
});
