// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1381) : les droits de la personne sur le fichier source, lus dans le service où il est
 * rangé, avant toute copie modifiée (`server/src/documents/droits-source.ts`, la décision de
 * `copie-modifiee.ts`, `lireDroitsSourceFichiers` et `lireDroitsSourceGoogleDrive`).
 *
 * Fichiers passe par son faux serveur (`support/fake-lasuite-drive.ts`), Google Drive par un `fetch`
 * simulé, comme dans `google-drive-rest.test.ts`. Les documents sont les fiches fictives de #1077.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
  decisionCopieModifiee,
  verifierAvantCopieModifiee,
} from "../src/documents/copie-modifiee";
import {
  CAUSES_DROITS_INDETERMINES,
  DROITS_MICROSOFT_365,
  type DroitsSource,
  droitsFichiers,
  droitsGoogleDrive,
  SERVICES_SOURCE,
} from "../src/documents/droits-source";
import type { OfficeExtraction } from "../src/documents/office-text";
import { lireDroitsSourceGoogleDrive } from "../src/plugins/google-drive-rest";
import { lireDroitsSourceFichiers } from "../src/plugins/lasuite-drive";
import { FICHE_READ_ONLY, fiche } from "./fixtures/office";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";

/** Une fiche Word lue, sans restriction de modification. */
const LIBRE: OfficeExtraction = {
  ok: true,
  value: {
    text: "Fiche 12",
    format: "docx",
    truncated: false,
    restriction: { state: "none" },
  },
};

const MODIFIABLE: DroitsSource = { etat: "modifiable", service: "fichiers" };
const CONSULTATION: DroitsSource = {
  etat: "consultation-seule",
  service: "fichiers",
  raison: "role",
};

describe("la décision tient compte des droits sur la source", () => {
  test("une fiche sans restriction, dont la source n'est qu'en consultation, est suspendue", () => {
    expect(decisionCopieModifiee(LIBRE, CONSULTATION)).toEqual({
      copie: "suspendue",
      cause: "source-en-consultation",
      motif:
        "Copie modifiée suspendue : dans Fichiers, la personne peut consulter le fichier source, pas le modifier. Le document peut être lu. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });

  test("une fiche sans restriction, dont la source est modifiable, est permise", () => {
    expect(decisionCopieModifiee(LIBRE, MODIFIABLE).copie).toBe("permise");
  });

  test("par la porte du lot aussi : les octets lus, puis les droits", async () => {
    const { decision } = await verifierAvantCopieModifiee(fiche(), {
      droits: CONSULTATION,
    });
    expect(decision.cause).toBe("source-en-consultation");
  });

  test("restreinte ET en consultation : les droits sur la source se disent d'abord", async () => {
    const { decision } = await verifierAvantCopieModifiee(
      fiche({ document: FICHE_READ_ONLY }),
      { droits: CONSULTATION },
    );
    expect(decision.cause).toBe("source-en-consultation");
    const seule = await verifierAvantCopieModifiee(
      fiche({ document: FICHE_READ_ONLY }),
      { droits: MODIFIABLE },
    );
    expect(seule.decision.cause).toBe("restriction-active");
  });
});

describe("les droits indéterminés suspendent aussi", () => {
  test("chaque cause, pour chaque service, suspend avec un motif qui nomme le service", () => {
    for (const service of SERVICES_SOURCE)
      for (const cause of CAUSES_DROITS_INDETERMINES) {
        const decision = decisionCopieModifiee(LIBRE, {
          etat: "indetermine",
          service,
          cause,
        });
        expect({
          service,
          cause,
          copie: decision.copie,
          pourquoi: decision.cause,
        }).toEqual({
          service,
          cause,
          copie: "suspendue",
          pourquoi: "droits-source-indetermines",
        });
      }
  });

  test("Microsoft 365 : Graph ne dit pas les droits d'une personne, la copie est suspendue", () => {
    expect(decisionCopieModifiee(LIBRE, DROITS_MICROSOFT_365)).toEqual({
      copie: "suspendue",
      cause: "droits-source-indetermines",
      motif:
        "Copie modifiée suspendue : Microsoft 365 ne dit pas si la personne peut modifier le fichier source. Le document peut être lu. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });

  test("un fichier illisible ne se dit pas lisible dans le motif", () => {
    expect(
      decisionCopieModifiee({ ok: false, reason: "malformed" }, CONSULTATION)
        .motif,
    ).toBe(
      "Copie modifiée suspendue : dans Fichiers, la personne peut consulter le fichier source, pas le modifier. Rien n'est modifié, et aucun droit n'est élargi.",
    );
  });
});

describe("ce que Fichiers dit (abilities.update)", () => {
  test.each([
    [{ type: "file", abilities: { update: true } }, { etat: "modifiable" }],
    [
      { type: "file", abilities: { update: false, retrieve: true } },
      { etat: "consultation-seule", raison: "role" },
    ],
    [
      { type: "file", abilities: { retrieve: true } },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    [
      { type: "file", abilities: { update: "true" } },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    [{ type: "file" }, { etat: "indetermine", cause: "reponse-illisible" }],
    [
      { type: "folder", abilities: { update: true } },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    [null, { etat: "indetermine", cause: "reponse-illisible" }],
    [[], { etat: "indetermine", cause: "reponse-illisible" }],
  ] as const)("%j", (element, attendu) => {
    expect(droitsFichiers(element)).toEqual({
      ...attendu,
      service: "fichiers",
    } as DroitsSource);
  });
});

describe("ce que Google Drive dit (canModifyContent, restriction de contenu)", () => {
  test.each([
    [{ capabilities: { canModifyContent: true } }, { etat: "modifiable" }],
    [
      { capabilities: { canModifyContent: false } },
      { etat: "consultation-seule", raison: "role" },
    ],
    [
      {
        capabilities: { canModifyContent: true },
        contentRestrictions: [{ readOnly: true }],
      },
      { etat: "consultation-seule", raison: "restriction-de-contenu" },
    ],
    [
      {
        capabilities: { canModifyContent: true },
        contentRestrictions: [{ readOnly: false }],
      },
      { etat: "modifiable" },
    ],
    [
      {
        capabilities: { canModifyContent: true },
        contentRestrictions: [{ readOnly: "oui" }],
      },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    [
      { capabilities: { canModifyContent: true }, contentRestrictions: {} },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    // `canEdit` seul ne suffit pas : seul `canModifyContent` dit le contenu.
    [
      { capabilities: { canEdit: true } },
      { etat: "indetermine", cause: "reponse-illisible" },
    ],
    [{}, { etat: "indetermine", cause: "reponse-illisible" }],
    [null, { etat: "indetermine", cause: "reponse-illisible" }],
  ] as const)("%j", (fichier, attendu) => {
    expect(droitsGoogleDrive(fichier)).toEqual({
      ...attendu,
      service: "google-drive",
    } as DroitsSource);
  });
});

describe("lireDroitsSourceFichiers, contre le faux Fichiers", () => {
  const MODIFIABLE_ID = "aaaaaaaa-1381-4111-8111-aaaaaaaaaaaa";
  const PARTAGE_ID = "cccccccc-1381-4111-8111-cccccccccccc";
  const DOSSIER_ID = "aaaaaaaa-1381-4222-8222-aaaaaaaaaaaa";
  const fake = startFakeLaSuiteDrive({
    items: [
      {
        id: MODIFIABLE_ID,
        title: "fiche-11.docx",
        type: "file",
        content: fiche(),
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: PARTAGE_ID,
        title: "fiche-12.docx",
        type: "file",
        content: fiche(),
        readers: ["bruno", "alice"],
        editors: ["bruno"],
      },
      {
        id: DOSSIER_ID,
        title: "Dossiers",
        type: "folder",
        readers: ["alice"],
        editors: ["alice"],
      },
    ],
  });
  const environment = fake.environment();
  const alice = () => ({
    url: fake.driveApiUrl,
    token: fake.issueAccessToken("alice"),
    actorId: "alice",
  });
  afterEach(() => fake.refuseWith(null));
  afterAll(() => fake.stop());

  test("un fichier qu'Alice peut modifier : modifiable", async () => {
    expect(
      await lireDroitsSourceFichiers(alice(), MODIFIABLE_ID, environment),
    ).toEqual({ etat: "modifiable", service: "fichiers" });
  });

  test("un fichier partagé avec Alice en lecture seule : consultation seule", async () => {
    expect(
      await lireDroitsSourceFichiers(alice(), PARTAGE_ID, environment),
    ).toEqual({
      etat: "consultation-seule",
      service: "fichiers",
      raison: "role",
    });
  });

  test("un dossier, un élément inconnu, un refus, un identifiant qui n'en est pas un : un doute", async () => {
    expect(
      (await lireDroitsSourceFichiers(alice(), DOSSIER_ID, environment)).etat,
    ).toBe("indetermine");
    expect(
      await lireDroitsSourceFichiers(
        alice(),
        "eeeeeeee-1381-4111-8111-eeeeeeeeeeee",
        environment,
      ),
    ).toEqual({
      etat: "indetermine",
      service: "fichiers",
      cause: "lecture-impossible",
    });
    fake.refuseWith({
      status: 403,
      body: { type: "client_error", errors: [] },
    });
    expect(
      (await lireDroitsSourceFichiers(alice(), MODIFIABLE_ID, environment))
        .etat,
    ).toBe("indetermine");
    fake.refuseWith(null);
    const avant = fake.requests.length;
    expect(
      await lireDroitsSourceFichiers(alice(), "../items", environment),
    ).toEqual({
      etat: "indetermine",
      service: "fichiers",
      cause: "lecture-impossible",
    });
    expect(fake.requests.length).toBe(avant);
  });

  test("une réponse qui parle d'un autre élément que celui demandé : un doute, même modifiable", async () => {
    fake.refuseWith({
      status: 200,
      body: {
        id: PARTAGE_ID,
        type: "file",
        abilities: { update: true },
      },
    });
    expect(
      await lireDroitsSourceFichiers(alice(), MODIFIABLE_ID, environment),
    ).toEqual({
      etat: "indetermine",
      service: "fichiers",
      cause: "reponse-illisible",
    });
  });

  test("une seule lecture, l'élément lui-même : rien n'est écrit chez Fichiers", async () => {
    const avant = fake.requests.length;
    await lireDroitsSourceFichiers(alice(), MODIFIABLE_ID, environment);
    const faites = fake.requests.slice(avant);
    expect(faites.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET /external_api/v1.0/items/${MODIFIABLE_ID}/`,
    ]);
  });
});

describe("lireDroitsSourceGoogleDrive, contre un Google Drive simulé", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const connection = {
    url: "https://www.googleapis.com/drive/v3",
    token: "jeton-de-test",
    actorId: "alice",
  };
  /** Un Drive qui répond par fichier, et garde les adresses demandées. */
  function drive(
    fichiers: Record<string, { status?: number; body?: unknown }>,
  ) {
    const demandes: URL[] = [];
    const options: (RequestInit | undefined)[] = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      demandes.push(url);
      options.push(init);
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      const answer = fichiers[id] ?? { status: 404, body: { error: {} } };
      return new Response(JSON.stringify(answer.body ?? {}), {
        status: answer.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return { demandes, options };
  }

  test("ne demande que les champs utiles, avec le jeton de la personne et sans suivre de redirection", async () => {
    const { demandes, options } = drive({
      f1: { body: { id: "f1", capabilities: { canModifyContent: true } } },
    });
    expect(await lireDroitsSourceGoogleDrive(connection, "f1")).toEqual({
      etat: "modifiable",
      service: "google-drive",
    });
    expect(demandes).toHaveLength(1);
    expect(demandes[0]?.searchParams.get("fields")).toBe(
      "id,mimeType,shortcutDetails(targetId),capabilities(canModifyContent),contentRestrictions(readOnly)",
    );
    expect(demandes[0]?.searchParams.get("supportsAllDrives")).toBe("true");
    expect(options[0]?.redirect).toBe("manual");
    expect(
      (options[0]?.headers as Record<string, string> | undefined)
        ?.authorization,
    ).toBe("Bearer jeton-de-test");
  });

  test("un fichier en lecture seule, ou à restriction de contenu : consultation seule", async () => {
    drive({
      f2: { body: { capabilities: { canModifyContent: false } } },
      f3: {
        body: {
          capabilities: { canModifyContent: false },
          contentRestrictions: [{ readOnly: true }],
        },
      },
    });
    expect((await lireDroitsSourceGoogleDrive(connection, "f2")).etat).toBe(
      "consultation-seule",
    );
    expect(await lireDroitsSourceGoogleDrive(connection, "f3")).toEqual({
      etat: "consultation-seule",
      service: "google-drive",
      raison: "restriction-de-contenu",
    });
  });

  test("un raccourci : ce sont les droits sur sa cible qui comptent ; un raccourci de raccourci laisse un doute", async () => {
    const SHORTCUT = "application/vnd.google-apps.shortcut";
    drive({
      r1: {
        body: {
          mimeType: SHORTCUT,
          shortcutDetails: { targetId: "cible" },
          capabilities: { canModifyContent: true },
        },
      },
      cible: { body: { capabilities: { canModifyContent: false } } },
      r2: { body: { mimeType: SHORTCUT, shortcutDetails: { targetId: "r1" } } },
      r3: { body: { mimeType: SHORTCUT } },
    });
    expect((await lireDroitsSourceGoogleDrive(connection, "r1")).etat).toBe(
      "consultation-seule",
    );
    expect((await lireDroitsSourceGoogleDrive(connection, "r2")).etat).toBe(
      "indetermine",
    );
    expect((await lireDroitsSourceGoogleDrive(connection, "r3")).etat).toBe(
      "indetermine",
    );
  });

  test("un raccourci dont la cible est refusée : un doute, pas les droits du raccourci", async () => {
    drive({
      r4: {
        body: {
          mimeType: "application/vnd.google-apps.shortcut",
          shortcutDetails: { targetId: "cible-refusee" },
          capabilities: { canModifyContent: true },
        },
      },
      "cible-refusee": { status: 403, body: { error: { message: "denied" } } },
    });
    expect(await lireDroitsSourceGoogleDrive(connection, "r4")).toEqual({
      etat: "indetermine",
      service: "google-drive",
      cause: "lecture-impossible",
    });
  });

  test("un refus, une redirection, un corps illisible : un doute", async () => {
    drive({
      refus: { status: 403, body: { error: { message: "denied" } } },
      ailleurs: { status: 302 },
    });
    expect(await lireDroitsSourceGoogleDrive(connection, "refus")).toEqual({
      etat: "indetermine",
      service: "google-drive",
      cause: "lecture-impossible",
    });
    expect(
      (await lireDroitsSourceGoogleDrive(connection, "ailleurs")).etat,
    ).toBe("indetermine");
    globalThis.fetch = (async () =>
      new Response("pas du JSON", { status: 200 })) as unknown as typeof fetch;
    expect(await lireDroitsSourceGoogleDrive(connection, "f1")).toEqual({
      etat: "indetermine",
      service: "google-drive",
      cause: "reponse-illisible",
    });
  });
});
