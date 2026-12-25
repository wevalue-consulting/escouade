// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { officeToolResult } from "../src/documents/office-result";
import { callTool } from "../src/plugins/lasuite-drive";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

/**
 * Escouade (#2226) : un fichier de 0 octet est dit vide. Fichiers v1.2.0 le type
 * `application/x-empty`, quel que soit son nom (vérifié sur `docker/lasuite/`) : il était dit binaire,
 * ou « pas un document Word… lisible ».
 */

const NOMS = ["vide.txt", "demande.docx", "budget.xlsx", "scan.pdf"];
const id = (rang: number) => `aaaaaaaa-0000-4000-8000-00000000000${rang}`;
const fake = startFakeLaSuiteDrive({
  items: [
    ...NOMS.map((title, rang) => ({
      id: id(rang),
      title,
      type: "file" as const,
      content: "",
      mimetype: "application/x-empty",
      readers: ["alice"],
      editors: ["alice"],
    })),
    {
      id: id(9),
      title: "inconnu.bin",
      type: "file" as const,
      content: "x",
      mimetype: "application/x-empty",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const lire = (fileId: string) =>
  callTool(
    {
      url: fake.driveApiUrl,
      token: fake.issueAccessToken("alice"),
      actorId: "alice",
    },
    "read_file",
    { fileId },
    fake.environment(),
  );
afterAll(() => fake.stop());

test.each(NOMS.map((nom, rang) => [nom, rang] as const))(
  "Fichiers : %s de 0 octet est dit vide, sans être téléchargé",
  async (nom, rang) => {
    const result = await lire(id(rang));
    expect(result.isError).toBe(false);
    expect(result.text).toContain(nom.split(".")[0] ?? "");
    expect(result.text).toContain("Ce fichier est vide (0 octet)");
    expect(result.text).not.toContain("cannot read as text");
    expect(result.identifiers).toEqual({ fileId: id(rang) });
    expect(
      fake.requests.filter((request) => request.path.startsWith("/media/")),
    ).toEqual([]);
  },
);

test("Fichiers : c'est la taille qui le dit, pas le type", async () => {
  const result = await lire(id(9));
  expect(result.isError).toBe(true);
  expect(result.text).not.toContain("0 octet");
});

test("un document vide d'un autre connecteur est dit vide, sans ouvrir le lecteur", async () => {
  let lectures = 0;
  const result = await officeToolResult({
    response: new Response(new Uint8Array(0)),
    head: "demande.docx",
    name: "demande.docx",
    reader: "alice",
    source: "Microsoft 365",
    claimsSpreadsheet: false,
    extract: async () => {
      lectures += 1;
      return { ok: false, reason: "not-office" };
    },
  });
  expect(result.isError).toBe(false);
  expect(result.text).toBe(
    "demande.docx\n\nCe fichier est vide (0 octet) : il ne contient rien à lire.",
  );
  expect(lectures).toBe(0);
});
