// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { lireAccesDocs } from "../src/plugins/lasuite-docs";
import {
  accesDesDestinataires,
  accesLeMoinsSur,
  adresseComparable,
  type LectureAccesDocs,
} from "../src/plugins/lasuite-docs-acces";
import { startFakeLaSuite } from "./support/fake-lasuite";

/**
 * #1151. L'accès des destinataires d'un courriel à un document Docs qu'il cite. « aucun » seulement
 * quand Docs le dit sans doute possible ; tout ce qui n'est pas sûr reste « inconnu ».
 */

const ALICE = "alice@service.example";
const BRUNO = "bruno@service.example";
const ZOE = "Zoé Martin <zoe@service.example>";

const proprietaire = (acces: unknown): LectureAccesDocs => ({
  moi: ALICE,
  document: {
    computed_link_reach: "restricted",
    user_role: "owner",
    nb_accesses_ancestors: Array.isArray(acces) ? acces.length : 3,
  },
  acces,
});
const utilisateur = (email: string | null, role = "reader") => ({
  user: email === null ? null : { id: email, email, full_name: "X" },
  team: "",
  role,
});

describe("l'accès de chaque destinataire à un document Docs", () => {
  test("un document privé à son seul propriétaire n'est lisible d'aucun destinataire, même sans liste des accès", () => {
    const lu = accesDesDestinataires(
      {
        moi: ALICE,
        document: {
          computed_link_reach: "restricted",
          user_role: "owner",
          nb_accesses_ancestors: 1,
        },
        acces: null,
      },
      [BRUNO, ZOE, ALICE.toUpperCase()],
    );
    expect([...lu]).toEqual([
      [BRUNO, "aucun"],
      [ZOE, "aucun"],
      [ALICE.toUpperCase(), "confirme"],
    ]);
  });

  test("la propriétaire voit tous les accès : un destinataire nommé est confirmé, un autre n'a aucun accès", () => {
    const lu = accesDesDestinataires(
      proprietaire([
        utilisateur(ALICE, "owner"),
        utilisateur("BRUNO@service.example"),
      ]),
      [BRUNO, ZOE],
    );
    expect(lu.get(BRUNO)).toBe("confirme");
    expect(lu.get(ZOE)).toBe("aucun");
  });

  test("un accès d'équipe ou sans adresse lisible laisse les autres destinataires inconnus", () => {
    for (const autre of [
      { user: null, team: "comite", role: "reader" },
      utilisateur(null),
    ]) {
      const lu = accesDesDestinataires(
        proprietaire([utilisateur(ALICE, "owner"), utilisateur(BRUNO), autre]),
        [BRUNO, ZOE],
      );
      expect(lu.get(BRUNO)).toBe("confirme");
      expect(lu.get(ZOE)).toBe("inconnu");
    }
  });

  test("une lectrice ne voit pas toute la liste : un absent reste inconnu, pas refusé", () => {
    const lu = accesDesDestinataires(
      {
        moi: ALICE,
        document: {
          computed_link_reach: "restricted",
          user_role: "reader",
          nb_accesses_ancestors: 4,
        },
        acces: [utilisateur("chef@service.example", "owner")],
      },
      [BRUNO, "chef@service.example"],
    );
    expect(lu.get(BRUNO)).toBe("inconnu");
    expect(lu.get("chef@service.example")).toBe("confirme");
  });

  test("sans liste des accès (fermée à l'API externe), plusieurs accès laissent l'accès inconnu", () => {
    const lu = accesDesDestinataires(proprietaire(null), [BRUNO]);
    expect(lu.get(BRUNO)).toBe("inconnu");
  });

  test("un lien public confirme tout le monde, un lien ouvert aux personnes connectées ne confirme personne", () => {
    const base = proprietaire([utilisateur(ALICE, "owner")]);
    const publique = accesDesDestinataires(
      {
        ...base,
        document: { ...base.document, computed_link_reach: "public" },
      },
      [BRUNO, ZOE],
    );
    expect([...publique.values()]).toEqual(["confirme", "confirme"]);
    const connectes = accesDesDestinataires(
      {
        ...base,
        document: { ...base.document, computed_link_reach: "authenticated" },
      },
      [BRUNO],
    );
    expect(connectes.get(BRUNO)).toBe("inconnu");
  });

  test("un document illisible, un rôle absent ou une adresse mal formée ne disent rien", () => {
    expect(
      accesDesDestinataires({ moi: ALICE, document: null, acces: null }, [
        BRUNO,
      ]).get(BRUNO),
    ).toBe("inconnu");
    expect(
      accesDesDestinataires(
        {
          moi: ALICE,
          document: {
            computed_link_reach: "restricted",
            nb_accesses_ancestors: 1,
          },
          acces: null,
        },
        [BRUNO, ALICE],
      ),
    ).toEqual(
      new Map([
        [BRUNO, "inconnu"],
        [ALICE, "inconnu"],
      ]),
    );
    expect(
      accesDesDestinataires(proprietaire([utilisateur(ALICE, "owner")]), [
        "pas une adresse",
      ]).get("pas une adresse"),
    ).toBe("inconnu");
  });

  test("l'accès de la personne ne compte que pour sa propre adresse", () => {
    const lu = accesDesDestinataires(
      {
        moi: ALICE,
        document: {
          computed_link_reach: "restricted",
          user_role: "editor",
          nb_accesses_ancestors: 2,
        },
        acces: null,
      },
      [ALICE, BRUNO],
    );
    expect(lu.get(ALICE)).toBe("confirme");
    expect(lu.get(BRUNO)).toBe("inconnu");
  });
});

test("plusieurs documents : la réponse la moins sûre l'emporte", () => {
  const adresses = [ALICE, BRUNO, ZOE];
  const premier = new Map([
    [ALICE, "confirme" as const],
    [BRUNO, "confirme" as const],
    [ZOE, "inconnu" as const],
  ]);
  const second = new Map([
    [ALICE, "confirme" as const],
    [BRUNO, "aucun" as const],
    [ZOE, "confirme" as const],
  ]);
  expect([...accesLeMoinsSur([premier, second], adresses)]).toEqual([
    [ALICE, "confirme"],
    [BRUNO, "aucun"],
    [ZOE, "inconnu"],
  ]);
  expect(accesLeMoinsSur([], [ALICE]).get(ALICE)).toBe("inconnu");
});

test("une adresse se compare sans le nom, la casse ni les espaces", () => {
  expect(adresseComparable(" Zoé Martin <ZOE@Service.example> ")).toBe(
    "zoe@service.example",
  );
  expect(adresseComparable("zoe@service.example")).toBe("zoe@service.example");
  expect(adresseComparable("zoe")).toBeNull();
  expect(adresseComparable(42)).toBeNull();
});

/*
 * Contre le faux Docs, comme Docs v6.1.1 : `users/me`, `documents/{id}/`, et la liste des accès,
 * fermée à l'API externe par défaut. Aucune écriture.
 */
describe("lu dans Docs avec le jeton de la personne", () => {
  const PRIVE = "11111111-1111-4111-8111-111111111111";
  const PARTAGE = "22222222-2222-4222-8222-222222222222";
  const ENFANT = "33333333-3333-4333-8333-333333333333";
  const PUBLIC = "44444444-4444-4444-8444-444444444444";
  const fake = startFakeLaSuite({
    documents: [
      {
        id: PRIVE,
        title: "Compte rendu privé",
        content: "x",
        readers: ["alice"],
        editors: ["alice"],
      },
      {
        id: PARTAGE,
        title: "Comptes rendus",
        content: "x",
        readers: ["alice", "bruno", "zoe"],
        editors: ["alice", "bruno"],
      },
      {
        id: ENFANT,
        title: "Comité du 14",
        content: "x",
        readers: ["alice"],
        editors: ["alice"],
        parentId: PARTAGE,
      },
      {
        id: PUBLIC,
        title: "Ordre du jour",
        content: "x",
        readers: ["alice"],
        editors: ["alice"],
        linkReach: "public",
      },
    ],
    emails: {
      alice: ALICE,
      bruno: BRUNO,
      zoe: "zoe@service.example",
    },
  });
  const environment = fake.environment();
  const connexion = (personne = "alice") => ({
    url: fake.docsApiUrl,
    token: fake.issueAccessToken(personne),
  });
  const ines = "ines@service.example";
  afterAll(() => {
    fake.stop();
    expect(fake.forbiddenRequests).toEqual([]);
  });

  test("liste fermée : un document privé à sa propriétaire n'est lisible d'aucun destinataire, un partage reste inconnu", async () => {
    fake.setDocumentAccessOpen(false);
    const prive = await lireAccesDocs(
      connexion(),
      [PRIVE],
      [ines, ALICE],
      environment,
    );
    expect([...prive]).toEqual([
      [ines, "aucun"],
      [ALICE, "confirme"],
    ]);
    const partage = await lireAccesDocs(
      connexion(),
      [ENFANT],
      [BRUNO, ines],
      environment,
    );
    expect([...partage.values()]).toEqual(["inconnu", "inconnu"]);
    expect(
      fake.requests
        .filter((r) => r.method !== "GET")
        .map((r) => `${r.method} ${r.path}`),
    ).toEqual([]);
  });

  test("liste ouverte : la propriétaire voit les accès hérités du parent, et un absent n'a aucun accès", async () => {
    fake.setDocumentAccessOpen(true);
    try {
      const lu = await lireAccesDocs(
        connexion(),
        [ENFANT],
        [`Bruno <${BRUNO.toUpperCase()}>`, "zoe@service.example", ines],
        environment,
      );
      expect([...lu.values()]).toEqual(["confirme", "confirme", "aucun"]);
      // Bruno, rédacteur du parent, ne voit pas les adresses : il ne peut rien exclure.
      const vuParBruno = await lireAccesDocs(
        connexion("bruno"),
        [PARTAGE],
        [ines, ALICE],
        environment,
      );
      expect([...vuParBruno.values()]).toEqual(["inconnu", "inconnu"]);
    } finally {
      fake.setDocumentAccessOpen(false);
    }
  });

  test("plusieurs documents, un public : chaque destinataire garde la réponse la moins sûre", async () => {
    const lu = await lireAccesDocs(
      connexion(),
      [PUBLIC, PRIVE, PUBLIC],
      [ines],
      environment,
    );
    expect(lu.get(ines)).toBe("aucun");
    expect(
      (await lireAccesDocs(connexion(), [PUBLIC], [ines], environment)).get(
        ines,
      ),
    ).toBe("confirme");
  });

  test("un document illisible, un identifiant mal formé ou un jeton refusé laissent l'accès inconnu", async () => {
    for (const [lecteur, id] of [
      ["bruno", PRIVE],
      ["alice", "../users/me"],
      ["alice", "55555555-5555-4555-8555-555555555555"],
    ] as const) {
      const lu = await lireAccesDocs(
        connexion(lecteur),
        [id],
        [ines],
        environment,
      );
      expect(lu.get(ines)).toBe("inconnu");
    }
    const refuse = await lireAccesDocs(
      { url: fake.docsApiUrl, token: "jeton-inconnu" },
      [PRIVE],
      [ines],
      environment,
    );
    expect(refuse.get(ines)).toBe("inconnu");
  });
});
