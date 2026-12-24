// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { ComputerSeat } from "../src/computer/computer-key";
import type { OfficeExtraction } from "../src/documents/office-text";
import {
  preparerDepotSurOrdinateur,
  saveDownloadedFile,
} from "../src/plugins/fichier-ordinateur";
import { callTool } from "../src/plugins/lasuite-drive";
import { FICHE_READ_ONLY, fiche, ficheMarqueeFinale } from "./fixtures/office";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

type Options = Parameters<typeof preparerDepotSurOrdinateur>[0];
const demande = {
  actorId: "camille",
  botId: "budget",
  initiator: { kind: "routine" as const, id: "mensuel" },
};
const siege: ComputerSeat = {
  key: { kind: "person", personId: "camille" },
  botId: "budget",
};
const recu = { path: "import-exemple.csv", size: 0, sha256: "exemple" };

function poste(changements: Partial<Options> = {}) {
  const depots: unknown[][] = [];
  const options: Options = {
    gateway: {
      seatFor: async () => siege,
      saveFileToComputer: async (...args) => {
        depots.push(args);
        return recu;
      },
    },
    isolation: "per-person",
    singleUser: false,
    actorFor: async (id) => ({ id, role: "user" }),
    profileFor: async () => ({ ownerUserId: "camille", visibility: "private" }),
    ...changements,
  };
  return { options, depots, preparer: preparerDepotSurOrdinateur(options) };
}

test("un dépôt de tâche programmée utilise le siège et l'initiateur de la personne", async () => {
  const { preparer, depots } = poste();
  const sauver = await preparer(demande);
  const bytes = Uint8Array.of(0, 255, 1);
  expect(await sauver("budget.csv", bytes)).toEqual(recu);
  expect(depots).toEqual([
    [
      siege,
      { id: "camille", userId: "camille", initiator: demande.initiator },
      "budget.csv",
      bytes,
    ],
  ]);
});

test("l'absence de poste, le poste partagé et le droit retiré arrêtent le dépôt", async () => {
  await expect(poste({ gateway: undefined }).preparer(demande)).rejects.toThrow(
    "Aucun ordinateur",
  );
  await expect(
    poste({ isolation: "shared" }).preparer(demande),
  ).rejects.toThrow("réservé");
  const { options } = poste();
  const autreSiege = poste({
    gateway: {
      ...options.gateway!,
      seatFor: async () => ({
        botId: "budget",
        key: { kind: "bot", botId: "budget" },
      }),
    },
  });
  await expect(autreSiege.preparer(demande)).rejects.toThrow("réservé");
  let autorise = false;
  const { preparer, depots } = poste({
    profileFor: async () =>
      autorise ? { ownerUserId: "camille", visibility: "private" } : null,
  });
  await expect(preparer(demande)).rejects.toThrow("ne peut pas utiliser");
  autorise = true;
  const sauver = await preparer(demande);
  autorise = false;
  await expect(sauver("budget.csv", Uint8Array.of(1))).rejects.toThrow(
    "ne peut pas utiliser",
  );
  expect(depots).toBeEmpty();
});

test("une réponse partielle ne produit ni fichier ni empreinte", async () => {
  let depots = 0;
  const connexion = {
    saveFileToComputer: async () => {
      depots++;
      return recu;
    },
  };
  for (const response of [
    new Response("abc", { status: 206 }),
    new Response("abc", { headers: { "content-range": "bytes 0-2/9" } }),
    new Response("abc", { headers: { "content-length": "9" } }),
  ]) {
    expect(
      await saveDownloadedFile(connexion, "budget.csv", response),
    ).toMatchObject({
      isError: true,
      text: expect.stringContaining("incomplet"),
    });
  }
  expect(depots).toBe(0);
  expect(
    (
      await saveDownloadedFile(
        connexion,
        "budget.csv",
        new Response(new Uint8Array(0)),
      )
    ).isError,
  ).toBe(false);
  expect(depots).toBe(1);
});

/**
 * Escouade (#682) : un corps qui commence, puis dont la connexion tombe. L'erreur porte la phrase
 * du runtime, que ni le modèle ni le registre ne doivent recevoir.
 */
const ERREUR_DU_FLUX = "socket hang up (connexion coupée par le faux service)";
function fluxCoupe(avantLaCoupure?: () => void) {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode("Section;Chapitre\n"));
      await Bun.sleep(5);
      avantLaCoupure?.();
      controller.error(new Error(ERREUR_DU_FLUX));
    },
  });
}

test("un téléchargement coupé en route donne le message prévu, sans aucun octet sur le poste ni réussite", async () => {
  let octetsRecus = 0;
  let depots = 0;
  const connexion = {
    saveFileToComputer: async (_name: string, bytes: Uint8Array) => {
      depots++;
      octetsRecus += bytes.byteLength;
      return recu;
    },
  };
  const enTetes: Record<string, string>[] = [{}, { "content-length": "4096" }];
  for (const headers of enTetes) {
    const resultat = await saveDownloadedFile(
      connexion,
      "budget.csv",
      new Response(fluxCoupe(), { headers }),
    );
    expect(resultat).toEqual({
      text: "Le téléchargement est incomplet. Aucun fichier n'a été déposé.",
      isError: true,
      truncated: false,
      definitive: true,
    });
  }
  expect(depots).toBe(0);
  expect(octetsRecus).toBe(0);
});

test("un arrêt du tour pendant le téléchargement reste un arrêt, sans dépôt", async () => {
  let depots = 0;
  const arret = new AbortController();
  const connexion = {
    signal: arret.signal,
    saveFileToComputer: async () => {
      depots++;
      return recu;
    },
  };
  await expect(
    saveDownloadedFile(
      connexion,
      "budget.csv",
      new Response(fluxCoupe(() => arret.abort())),
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(depots).toBe(0);
});

// Escouade (#2136) : le collègue IA modifie le fichier sur son ordinateur. La copie doit lui dire ce que
// la lecture lui dit (#1077), sinon un document protégé est modifié sans que personne l'apprenne.
describe("la copie d'un document Word prévient avant une modification", () => {
  const copier = (nom: string, bytes: Uint8Array) =>
    saveDownloadedFile(
      { actorId: "camille", saveFileToComputer: async () => recu },
      nom,
      new Response(new Uint8Array(bytes)),
    );
  const PREVENIR = "dites-lui ce qui précède, en nommant le document";

  test.each([
    ["protégé", fiche({ document: FICHE_READ_ONLY }), "lecture seule imposée"],
    ["marqué comme final", ficheMarqueeFinale(), "marqué comme final"],
    [
      "suivi",
      fiche({ document: "<w:trackRevisions/>" }),
      "Le suivi des modifications est activé",
    ],
    [
      "suivi, valeur écrite",
      fiche({ document: '<w:trackRevisions w:val="1"/>' }),
      "Le suivi des modifications est activé",
    ],
  ])("un document %s", async (_cas, bytes, phrase) => {
    const copie = await copier("Fiche.DOCX", bytes);
    expect(copie.isError).toBe(false);
    // Le reçu reste entier ; la note est à part, hors de l'enveloppe des contenus extérieurs.
    expect(JSON.parse(copie.text)).toEqual(recu);
    expect(copie.note).toContain(phrase);
    expect(copie.note).toContain(PREVENIR);
  });

  test("par le connecteur Fichiers, la note arrive avec le résultat", async () => {
    const fake = startFakeLaSuiteDrive({
      items: [
        {
          id: "00000000-2136-4000-8000-000000000001",
          title: "fiche-17.docx",
          type: "file",
          content: fiche({ document: FICHE_READ_ONLY }),
          mimetype:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          readers: ["camille"],
          editors: ["camille"],
        },
      ],
    });
    try {
      const copie = await callTool(
        {
          url: fake.driveApiUrl,
          token: fake.issueAccessToken("camille"),
          actorId: "camille",
          saveFileToComputer: async () => recu,
        },
        "save_file_to_computer",
        { fileId: "00000000-2136-4000-8000-000000000001" },
        fake.environment(),
      );
      expect(copie.isError).toBe(false);
      expect(copie.note).toContain("lecture seule imposée");
    } finally {
      fake.stop();
    }
  });

  test("protégé et suivi : les deux se disent, la consigne une fois", async () => {
    const { note = "" } = await copier(
      "fiche.docx",
      fiche({ document: `<w:trackRevisions/>${FICHE_READ_ONLY}` }),
    );
    expect(note).toContain("lecture seule imposée");
    expect(note).toContain("Le suivi des modifications est activé");
    expect(note.split(PREVENIR)).toHaveLength(2);
  });

  test.each([
    ["ordinaire", fiche()],
    [
      "dont le suivi est désactivé",
      fiche({ document: '<w:trackRevisions w:val="false"/>' }),
    ],
    [
      "dont la valeur du suivi est inconnue",
      fiche({ document: '<w:trackRevisions w:val="peut-être"/>' }),
    ],
  ])("un document %s ne porte aucune note", async (_cas, bytes) => {
    expect(await copier("fiche.docx", bytes)).toEqual({
      text: JSON.stringify(recu),
      isError: false,
      truncated: false,
    });
  });
});

test("une protection qui n'a pas pu être vérifiée se dit, sans rien changer à la copie", async () => {
  const lectures: string[] = [];
  const reussie = {
    text: JSON.stringify(recu),
    isError: false,
    truncated: false,
  };
  const copier = (nom: string, lire: () => Promise<OfficeExtraction>) =>
    saveDownloadedFile(
      { actorId: "camille", saveFileToComputer: async () => recu },
      nom,
      new Response("abc"),
      async () => {
        lectures.push(nom);
        return lire();
      },
    );
  const lus: (() => Promise<OfficeExtraction>)[] = [
    async () => {
      throw new Error("lecteur indisponible");
    },
    async () => ({ ok: false, reason: "busy" }),
    async () => ({
      ok: true,
      value: {
        text: "",
        format: "docx",
        truncated: false,
        restriction: { state: "unknown", doubt: "settings-unreadable" },
      },
    }),
  ];
  for (const lire of lus)
    expect(await copier("fiche.docx", lire)).toEqual({
      ...reussie,
      note: expect.stringContaining("n'a pas pu être vérifiée"),
    });
  // Un autre format n'est pas lu, et ne dit rien.
  expect(await copier("budget.csv", lus[0])).toEqual(reussie);
  expect(lectures).toEqual(["fiche.docx", "fiche.docx", "fiche.docx"]);
});
