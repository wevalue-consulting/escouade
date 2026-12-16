// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { REFUS_DEPOT } from "@openbot/shared/lasuite-drive";
import { readBeforeApproval } from "../src/plugins/lasuite-drive";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

/**
 * Escouade (#1693) : un homonyme dans le dossier de destination se reconnaît au nom que la personne
 * lit, pas aux octets qui l'écrivent. Un nom déposé depuis un Mac porte souvent ses accents décomposés
 * (« e » suivi de l'accent, NFD) ; le nom proposé par le collègue IA les porte composés (NFC). Les deux
 * s'affichent pareil dans Fichiers. De même, le nom proposé est resserré (`uploadFileName`) : un nom
 * existant à deux espaces est le même nom pour la personne.
 */

const folderId = randomUUID();
// Le nom tel qu'un Mac l'écrit souvent : « e » suivi de l'accent aigu combinant (U+0301).
const DECOMPOSE = "Réunion du comité.md".normalize("NFD");
let fake: ReturnType<typeof startFakeLaSuiteDrive>;

function dossierAvec(titre: string) {
  fake = startFakeLaSuiteDrive({
    items: [
      {
        id: folderId,
        title: "Comité",
        type: "folder",
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: randomUUID(),
        title: titre,
        type: "file",
        parentId: folderId,
        readers: ["alice"],
        editors: ["alice"],
      },
    ],
  });
  const connection = {
    url: fake.driveApiUrl,
    actorId: "alice",
    token: fake.issueAccessToken("alice"),
  };
  return (filename: string) =>
    readBeforeApproval(
      "upload_file",
      { folderId, filename, content: "Relevé de décisions." },
      async () => connection,
      fake.environment(),
    );
}

afterEach(() => {
  fake.stop();
  expect(fake.elsewhereRequests).toEqual([]);
  // Le contrôle ne fait que lire, et n'envoie jamais le nom proposé à Fichiers.
  expect(
    fake.requests.every((r) => r.owner === "alice" && r.method === "GET"),
  ).toBe(true);
  expect(JSON.stringify(fake.requests)).not.toContain(".md");
});

describe("Fichiers · un homonyme écrit autrement arrête le dépôt avant la carte", () => {
  test("un nom existant aux accents décomposés (NFD), un nom proposé composé (NFC)", async () => {
    const existant = DECOMPOSE;
    const propose = "Réunion du comité.md";
    expect(existant).not.toBe(propose);
    expect(existant.normalize("NFC")).toBe(propose);
    expect(await dossierAvec(existant)(propose)).toEqual({
      refusal: REFUS_DEPOT.doublon,
    });
  });

  test("un nom proposé décomposé, un nom existant composé", async () => {
    expect(await dossierAvec("Réunion du comité.md")(DECOMPOSE)).toEqual({
      refusal: REFUS_DEPOT.doublon,
    });
  });

  test("un nom existant à blancs doublés, que le dépôt aurait resserrés", async () => {
    expect(
      await dossierAvec("Compte rendu  du 3 décembre.md")(
        "Compte rendu du 3 décembre.md",
      ),
    ).toEqual({ refusal: REFUS_DEPOT.doublon });
  });

  test("la casse et l'extension distinguent encore deux noms, comme le guide le dit", async () => {
    const controle = dossierAvec(DECOMPOSE);
    for (const autre of ["réunion du comité.md", "Réunion du comité.txt"]) {
      expect(await controle(autre)).toMatchObject({
        args: { filename: autre },
      });
    }
  });
});
