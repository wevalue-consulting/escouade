// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1381) : les droits de la personne sur le fichier source, lus dans le service où il est
 * rangé, avant toute copie modifiée (`server/src/documents/droits-source.ts`, la décision de
 * `copie-modifiee.ts`, `lireSourceFichiers` et `lireSourceGoogleDrive`), et le lien entre ces droits
 * et le contenu du même fichier (#1400).
 *
 * Fichiers passe par son faux serveur (`support/fake-lasuite-drive.ts`), Google Drive par un `fetch`
 * simulé, comme dans `google-drive-rest.test.ts`. Les documents sont les fiches fictives de #1077.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { MAX_OFFICE_BYTES } from "@openbot/shared/attachments";
import {
  type SourceLue,
  sourceLue,
  sourceMicrosoft365,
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
import { lireSourceGoogleDrive } from "../src/plugins/google-drive-rest";
import { lireSourceFichiers } from "../src/plugins/lasuite-drive";
import { FICHE_READ_ONLY, fiche } from "./fixtures/office";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import {
  arreteALaLimite,
  telechargementCompte,
} from "./support/telechargement-compte";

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

/** Une source comme un connecteur la fabrique : ces droits, ces octets, du même fichier. */
const source = (octets: Uint8Array, droits: DroitsSource): SourceLue =>
  sourceLue({
    service: droits.service,
    fichier: "fiche-12",
    droits,
    contenu: { ok: true, octets },
  });

/** La décision pour ces droits et cette lecture, par la seule porte publique. */
const decisionCopieModifiee = async (
  lecture: OfficeExtraction,
  droits: DroitsSource,
) =>
  (
    await verifierAvantCopieModifiee(source(new Uint8Array(), droits), {
      extract: async () => lecture,
    })
  ).decision;

describe("la décision tient compte des droits sur la source", () => {
  test("une fiche sans restriction, dont la source n'est qu'en consultation, est suspendue", async () => {
    expect(await decisionCopieModifiee(LIBRE, CONSULTATION)).toEqual({
      copie: "suspendue",
      cause: "source-en-consultation",
      motif:
        "Copie modifiée suspendue : dans Fichiers, la personne peut consulter le fichier source, pas le modifier. Le document peut être lu. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });

  test("une fiche sans restriction, dont la source est modifiable, est permise", async () => {
    expect((await decisionCopieModifiee(LIBRE, MODIFIABLE)).copie).toBe(
      "permise",
    );
  });

  test("par la porte du lot aussi : les octets lus, puis les droits", async () => {
    const { decision } = await verifierAvantCopieModifiee(
      source(fiche(), CONSULTATION),
    );
    expect(decision.cause).toBe("source-en-consultation");
  });

  test("restreinte ET en consultation : les droits sur la source se disent d'abord", async () => {
    const { decision } = await verifierAvantCopieModifiee(
      source(fiche({ document: FICHE_READ_ONLY }), CONSULTATION),
    );
    expect(decision.cause).toBe("source-en-consultation");
    const seule = await verifierAvantCopieModifiee(
      source(fiche({ document: FICHE_READ_ONLY }), MODIFIABLE),
    );
    expect(seule.decision.cause).toBe("restriction-active");
  });
});

describe("les droits indéterminés suspendent aussi", () => {
  test("chaque cause, pour chaque service, suspend avec un motif qui nomme le service", async () => {
    for (const service of SERVICES_SOURCE)
      for (const cause of CAUSES_DROITS_INDETERMINES) {
        const decision = await decisionCopieModifiee(LIBRE, {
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

  test("Microsoft 365 : Graph ne dit pas les droits d'une personne, la copie est suspendue", async () => {
    expect(await decisionCopieModifiee(LIBRE, DROITS_MICROSOFT_365)).toEqual({
      copie: "suspendue",
      cause: "droits-source-indetermines",
      motif:
        "Copie modifiée suspendue : Microsoft 365 ne dit pas si la personne peut modifier le fichier source. Le document peut être lu. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });

  test("un fichier illisible ne se dit pas lisible dans le motif", async () => {
    expect(
      (
        await decisionCopieModifiee(
          { ok: false, reason: "malformed" },
          CONSULTATION,
        )
      ).motif,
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

describe("lireSourceFichiers, contre le faux Fichiers", () => {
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
  afterEach(() => {
    fake.refuseWith(null);
    fake.setContentByToken(true);
  });
  afterAll(() => fake.stop());
  /** Les droits que la source lue porte. */
  const lireDroitsSourceFichiers = async (
    ...args: Parameters<typeof lireSourceFichiers>
  ) => (await lireSourceFichiers(...args)).droits;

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

  test("une lecture de l'élément, puis de son contenu, le même : rien n'est écrit chez Fichiers", async () => {
    const avant = fake.requests.length;
    const lue = await lireSourceFichiers(alice(), MODIFIABLE_ID, environment);
    const faites = fake.requests.slice(avant);
    expect(faites.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET /external_api/v1.0/items/${MODIFIABLE_ID}/`,
      `GET /media/item/${MODIFIABLE_ID}/fiche-11.docx`,
    ]);
    expect(lue.fichier).toBe(MODIFIABLE_ID);
    expect(lue.contenu).toEqual({ ok: true, octets: fiche() });
  });

  test("droits et contenu du même élément : la décision les prend ensemble", async () => {
    const modifiable = await verifierAvantCopieModifiee(
      await lireSourceFichiers(alice(), MODIFIABLE_ID, environment),
    );
    expect(modifiable.decision.cause).toBe("aucune-restriction");
    expect(modifiable.lecture.ok).toBe(true);
    const partage = await verifierAvantCopieModifiee(
      await lireSourceFichiers(alice(), PARTAGE_ID, environment),
    );
    expect(partage.decision.cause).toBe("source-en-consultation");
    expect(partage.decision.motif).toContain("Le document peut être lu.");
  });

  test("un contenu que Fichiers ne sert pas : la copie est suspendue, même modifiable", async () => {
    fake.setContentByToken(false);
    const lue = await lireSourceFichiers(alice(), MODIFIABLE_ID, environment);
    expect(lue.droits.etat).toBe("modifiable");
    expect(lue.contenu).toEqual({ ok: false, refus: "failed" });
    expect((await verifierAvantCopieModifiee(lue)).decision.cause).toBe(
      "lecture-impossible",
    );
  });

  test("les droits d'un fichier ne passent pas avec le contenu d'un autre", async () => {
    const modifiable = await lireSourceFichiers(
      alice(),
      MODIFIABLE_ID,
      environment,
    );
    const partage = await lireSourceFichiers(alice(), PARTAGE_ID, environment);
    // Les droits du fichier qu'Alice peut modifier, avec le contenu de celui qu'elle peut seulement
    // consulter : un objet recopié, que le connecteur n'a pas fabriqué.
    const melange = { ...modifiable, contenu: partage.contenu } as SourceLue;
    const recopie = { ...modifiable } as SourceLue;
    for (const forgee of [melange, recopie]) {
      const { decision, lecture } = await verifierAvantCopieModifiee(forgee);
      expect(decision).toEqual({
        copie: "suspendue",
        cause: "droits-source-indetermines",
        motif:
          "Copie modifiée suspendue : les droits sur le fichier source et son contenu n'ont pas été lus ensemble par le connecteur de son service. Rien n'est modifié, et aucun droit n'est élargi.",
      });
      expect(lecture.ok).toBe(false);
    }
    // La source fabriquée par le connecteur, elle, ne se modifie pas.
    expect(Object.isFrozen(modifiable)).toBe(true);
  });
});

describe("une source lue ne se modifie pas après coup", () => {
  const ID = "aaaaaaaa-1400-4111-8111-aaaaaaaaaaaa";
  const PARTAGE = "cccccccc-1400-4111-8111-cccccccccccc";
  const fake = startFakeLaSuiteDrive({
    items: [
      {
        id: ID,
        title: "fiche-21.docx",
        type: "file",
        content: fiche(),
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: PARTAGE,
        title: "fiche-22.docx",
        type: "file",
        content: fiche(),
        readers: ["bruno", "alice"],
        editors: ["bruno"],
      },
    ],
  });
  const environment = fake.environment();
  const alice = () => ({
    url: fake.driveApiUrl,
    token: fake.issueAccessToken("alice"),
    actorId: "alice",
  });
  afterAll(() => fake.stop());

  test("ses octets changés en place ne changent pas la décision : elle lit sa propre copie", async () => {
    const lue = await lireSourceFichiers(alice(), ID, environment);
    if (!lue.contenu.ok) throw new Error("contenu attendu");
    lue.contenu.octets.fill(0);
    const { decision, lecture } = await verifierAvantCopieModifiee(lue);
    expect(decision.cause).toBe("aucune-restriction");
    expect(lecture.ok).toBe(true);
  });

  test("la vérification rend les octets vérifiés, et eux seuls servent à la copie", async () => {
    const lue = await lireSourceFichiers(alice(), ID, environment);
    if (!lue.contenu.ok) throw new Error("contenu attendu");
    // Réécrits en place après la lecture : la vérification rend quand même les octets lus.
    lue.contenu.octets.fill(0);
    const premiere = await verifierAvantCopieModifiee(lue);
    expect(premiere.decision.copie).toBe("permise");
    expect(premiere.octets).toEqual(fiche());
    // Une copie neuve à chaque vérification : la réécrire ne change pas la suivante.
    premiere.octets?.fill(0);
    expect((await verifierAvantCopieModifiee(lue)).octets).toEqual(fiche());
    // Une copie suspendue ne rend aucun octet.
    const partage = await lireSourceFichiers(alice(), PARTAGE, environment);
    expect((await verifierAvantCopieModifiee(partage)).octets).toBeNull();
    expect(
      (await verifierAvantCopieModifiee({ ...lue } as SourceLue)).octets,
    ).toBeNull();
  });

  test("ses droits et son contenu sont figés, jusque dans leurs champs", async () => {
    const partage = await lireSourceFichiers(alice(), PARTAGE, environment);
    const modifiable = await lireSourceFichiers(alice(), ID, environment);
    expect(() => Object.assign(partage.droits, { etat: "modifiable" })).toThrow(
      TypeError,
    );
    expect(() =>
      Object.assign(partage.contenu, { octets: new Uint8Array() }),
    ).toThrow(TypeError);
    expect((await verifierAvantCopieModifiee(partage)).decision.cause).toBe(
      "source-en-consultation",
    );
    expect((await verifierAvantCopieModifiee(modifiable)).decision.cause).toBe(
      "aucune-restriction",
    );
  });
});

describe("le contenu de Fichiers : bornes et adresse", () => {
  const GROS = "dddddddd-1400-4111-8111-dddddddddddd";
  const PETIT = "eeeeeeee-1400-4111-8111-eeeeeeeeeeee";
  const fake = startFakeLaSuiteDrive({
    items: [
      {
        id: GROS,
        title: "gros.docx",
        type: "file",
        readers: ["alice"],
        editors: ["alice"],
        streamedBytes: MAX_OFFICE_BYTES * 6,
      },
      {
        id: PETIT,
        title: "fiche-23.docx",
        type: "file",
        content: fiche(),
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
  afterEach(() => {
    fake.mediaRedirectsTo(null);
    fake.contentOn(null);
  });
  afterAll(() => fake.stop());

  test("au-delà de la limite d'un document, le téléchargement s'arrête et la copie est suspendue", async () => {
    const { rendu: lue, telechargement } = await telechargementCompte(() =>
      lireSourceFichiers(alice(), GROS, environment),
    );
    expect(lue.contenu).toEqual({ ok: false, refus: "too-large" });
    // Le client s'arrête à la limite, comme pour `read_file` : il ne demande pas les 48 Mo.
    arreteALaLimite(telechargement, MAX_OFFICE_BYTES);
    expect((await verifierAvantCopieModifiee(lue)).decision.cause).toBe(
      "lecture-impossible",
    );
  });

  test("une redirection du contenu n'est pas suivie", async () => {
    fake.mediaRedirectsTo(fake.elsewhereOrigin);
    const ailleurs = fake.elsewhereRequests.length;
    const lue = await lireSourceFichiers(alice(), PETIT, environment);
    expect(lue.droits.etat).toBe("modifiable");
    expect(lue.contenu).toEqual({ ok: false, refus: "failed" });
    // Suivie, la redirection aurait atteint l'autre serveur, qui répond : il n'a rien reçu.
    expect(fake.elsewhereRequests.length).toBe(ailleurs);
  });

  test("une adresse du contenu sur une autre origine n'est pas appelée, et le jeton n'y part pas", async () => {
    // Un serveur qui répond : appelé, il garderait la requête.
    fake.contentOn(fake.elsewhereOrigin);
    const ailleurs = fake.elsewhereRequests.length;
    const avant = fake.requests.length;
    const lue = await lireSourceFichiers(alice(), PETIT, environment);
    expect(lue.contenu).toEqual({ ok: false, refus: "failed" });
    expect(fake.elsewhereRequests.length).toBe(ailleurs);
    expect(fake.requests.slice(avant).map((requete) => requete.path)).toEqual([
      `/external_api/v1.0/items/${PETIT}/`,
    ]);
  });

  test("une adresse du contenu qui nomme un autre élément de Fichiers n'est pas suivie", async () => {
    // L'élément PETIT, modifiable, annonce comme contenu celui de GROS : sur la bonne origine, mais
    // pas le sien. Suivie, elle donnerait les droits de l'un avec le contenu de l'autre.
    fake.refuseWith({
      status: 200,
      body: {
        id: PETIT,
        type: "file",
        abilities: { update: true },
        url: `${new URL(fake.driveApiUrl).origin}/media/item/${GROS}/gros.docx`,
      },
    });
    const avant = fake.requests.length;
    const lue = await lireSourceFichiers(alice(), PETIT, environment);
    fake.refuseWith(null);
    expect(lue.droits.etat).toBe("modifiable");
    expect(lue.contenu).toEqual({ ok: false, refus: "failed" });
    expect(fake.requests.slice(avant).map((requete) => requete.path)).toEqual([
      `/external_api/v1.0/items/${PETIT}/`,
    ]);
  });
});

describe("Microsoft 365 : rien n'est lu", () => {
  test("la source n'a ni droits vérifiés ni contenu, et la copie est suspendue", async () => {
    const lue = sourceMicrosoft365("01ABCDEF");
    expect(lue.droits).toEqual(DROITS_MICROSOFT_365);
    expect(lue.contenu.ok).toBe(false);
    expect((await verifierAvantCopieModifiee(lue)).decision).toEqual({
      copie: "suspendue",
      cause: "droits-source-indetermines",
      motif:
        "Copie modifiée suspendue : Microsoft 365 ne dit pas si la personne peut modifier le fichier source. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });
});

describe("lireSourceGoogleDrive, contre un Google Drive simulé", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const connection = {
    url: "https://www.googleapis.com/drive/v3",
    token: "jeton-de-test",
    actorId: "alice",
  };
  /**
   * Un Drive qui répond par fichier, et garde les adresses demandées. `media` est ce que rend le
   * contenu (`alt=media`) ; sans lui, le contenu répond 404.
   */
  function drive(
    fichiers: Record<
      string,
      {
        status?: number;
        body?: unknown;
        media?: { status?: number; octets?: Uint8Array };
      }
    >,
  ) {
    const demandes: URL[] = [];
    const options: (RequestInit | undefined)[] = [];
    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      demandes.push(url);
      options.push(init);
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      if (url.searchParams.get("alt") === "media") {
        const media = fichiers[id]?.media ?? { status: 404 };
        return new Response(new Uint8Array(media.octets ?? new Uint8Array()), {
          status: media.status ?? 200,
        });
      }
      const answer = fichiers[id] ?? { status: 404, body: { error: {} } };
      return new Response(JSON.stringify(answer.body ?? {}), {
        status: answer.status ?? 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    return { demandes, options };
  }
  /** Les droits que la source lue porte. */
  const lireDroitsSourceGoogleDrive = async (
    ...args: Parameters<typeof lireSourceGoogleDrive>
  ) => (await lireSourceGoogleDrive(...args)).droits;

  test("ne demande que les champs utiles, avec le jeton de la personne et sans suivre de redirection", async () => {
    const { demandes, options } = drive({
      f1: { body: { id: "f1", capabilities: { canModifyContent: true } } },
    });
    expect(await lireDroitsSourceGoogleDrive(connection, "f1")).toEqual({
      etat: "modifiable",
      service: "google-drive",
    });
    expect(demandes).toHaveLength(2);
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

  test("le contenu lu est celui du fichier dont les droits viennent d'être lus", async () => {
    const octets = fiche();
    const { demandes } = drive({
      f1: {
        body: { id: "f1", capabilities: { canModifyContent: true } },
        media: { octets },
      },
    });
    const lue = await lireSourceGoogleDrive(connection, "f1");
    expect(lue.fichier).toBe("f1");
    expect(lue.contenu).toEqual({ ok: true, octets });
    expect(
      demandes.map((url) => [url.pathname, url.searchParams.get("alt")]),
    ).toEqual([
      ["/drive/v3/files/f1", null],
      ["/drive/v3/files/f1", "media"],
    ]);
    expect((await verifierAvantCopieModifiee(lue)).decision.cause).toBe(
      "aucune-restriction",
    );
  });

  test("un raccourci : les droits et le contenu de la même cible", async () => {
    const octets = fiche();
    const { demandes } = drive({
      r1: {
        body: {
          mimeType: "application/vnd.google-apps.shortcut",
          shortcutDetails: { targetId: "cible" },
          capabilities: { canModifyContent: true },
        },
        media: { octets: new Uint8Array([1, 2, 3]) },
      },
      cible: {
        body: { capabilities: { canModifyContent: true } },
        media: { octets },
      },
    });
    const lue = await lireSourceGoogleDrive(connection, "r1");
    expect(lue.fichier).toBe("cible");
    expect(lue.contenu).toEqual({ ok: true, octets });
    expect(
      demandes.map((url) => [url.pathname, url.searchParams.get("alt")]),
    ).toEqual([
      ["/drive/v3/files/r1", null],
      ["/drive/v3/files/cible", null],
      ["/drive/v3/files/cible", "media"],
    ]);
  });

  test("un contenu refusé, ou un document natif de Google : la copie est suspendue", async () => {
    const { demandes } = drive({
      ferme: {
        body: { capabilities: { canModifyContent: true } },
        media: { status: 403 },
      },
      natif: {
        body: {
          mimeType: "application/vnd.google-apps.document",
          capabilities: { canModifyContent: true },
        },
      },
    });
    const ferme = await lireSourceGoogleDrive(connection, "ferme");
    expect(ferme.contenu).toEqual({ ok: false, refus: "failed" });
    expect((await verifierAvantCopieModifiee(ferme)).decision.cause).toBe(
      "lecture-impossible",
    );
    const avant = demandes.length;
    const natif = await lireSourceGoogleDrive(connection, "natif");
    expect(natif.contenu).toEqual({ ok: false, refus: "not-office" });
    // Rien n'est téléchargé : il n'y a pas d'original.
    expect(
      demandes.slice(avant).map((url) => url.searchParams.get("alt")),
    ).toEqual([null]);
  });

  test("au-delà de la limite d'un document, le contenu est refusé", async () => {
    drive({
      gros: {
        body: { capabilities: { canModifyContent: true } },
        media: { octets: new Uint8Array(MAX_OFFICE_BYTES + 1) },
      },
    });
    const lue = await lireSourceGoogleDrive(connection, "gros");
    expect(lue.contenu).toEqual({ ok: false, refus: "too-large" });
    expect((await verifierAvantCopieModifiee(lue)).decision.cause).toBe(
      "lecture-impossible",
    );
  });

  test("une redirection du contenu n'est pas suivie", async () => {
    const { options } = drive({
      f1: {
        body: { capabilities: { canModifyContent: true } },
        media: { status: 302 },
      },
    });
    const lue = await lireSourceGoogleDrive(connection, "f1");
    expect(lue.contenu).toEqual({ ok: false, refus: "failed" });
    expect(options.at(-1)?.redirect).toBe("manual");
  });
});

describe("seuls les connecteurs fabriquent une source lue", () => {
  test("aucun autre module du serveur n'appelle `sourceLue`, et la décision brute n'est pas exportée", async () => {
    const racine = new URL("../src/", import.meta.url).pathname;
    const fabriquent: string[] = [];
    for await (const chemin of new Bun.Glob("**/*.ts").scan(racine)) {
      // Le code seul, sans les commentaires : un import renommé (`sourceLue as …`) compte aussi.
      const code = (await Bun.file(`${racine}${chemin}`).text()).replace(
        /\/\*[\s\S]*?\*\/|(^|[^:"'`\\])\/\/[^\n]*/g,
        "$1",
      );
      if (/\bsourceLue\b/.test(code)) fabriquent.push(chemin);
    }
    expect(fabriquent.sort()).toEqual([
      "documents/copie-modifiee.ts",
      "plugins/google-drive-rest.ts",
      "plugins/lasuite-drive.ts",
    ]);
    const copie = await Bun.file(`${racine}documents/copie-modifiee.ts`).text();
    expect(copie).not.toMatch(/export\s+function\s+decisionCopieModifiee/);
  });
});
