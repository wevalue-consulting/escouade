// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1785, spec 25 §1, « Les états ») : les dates de l'API Légifrance, le choix d'une version,
 * et la table qui en tire un résultat. Seul « en vigueur » laisse un visa tel quel : chaque ligne
 * d'ici qui n'y mène pas est une citation qu'une personne relira.
 */
import { describe, expect, test } from "bun:test";
import {
  dateLue,
  enFrancais,
  etatDuLibelle,
  jourDeParis,
  jourReel,
  type Position,
  verdict,
  versionDatee,
  versionPour,
} from "../src/plugins/legifrance-etats";

describe("les dates de l'API", () => {
  test("ses trois écritures donnent le même jour, avant 1970 compris", () => {
    for (const valeur of [
      1_475_280_000_000,
      "2016-10-01T00:00:00.000+0000",
      "2016-10-01T00:00:00Z",
      "2016-10-01",
    ])
      expect(dateLue(valeur)).toEqual({ jour: "2016-10-01" });
    expect(dateLue(Date.parse("1804-03-21T00:00:00Z"))).toEqual({
      jour: "1804-03-21",
    });
  });

  test("« sans fin » et « date non fixée » ne sont pas des jours", () => {
    for (const valeur of [32_472_144_000_000, "2999-01-01"])
      expect(dateLue(valeur)).toEqual({ jour: null, borne: "sans-fin" });
    expect(dateLue("2222-02-22T00:00:00.000+0000")).toEqual({
      jour: null,
      borne: "non-fixee",
    });
  });

  test("toute autre valeur : aucun jour", () => {
    for (const valeur of [
      null,
      undefined,
      "",
      "01/10/2016",
      "2016-02-30",
      "2016-10",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      9e15,
      {},
    ])
      expect(dateLue(valeur)).toEqual({ jour: null });
    expect(jourReel("2024-02-29")).toBe(true);
    expect(jourReel("2026-02-29")).toBe(false);
  });

  test("en français, et le jour de Paris", () => {
    expect(enFrancais("2016-10-01")).toBe("1er octobre 2016");
    expect(enFrancais("2026-12-21")).toBe("21 décembre 2026");
    expect(jourDeParis(new Date("2026-07-01T22:00:00Z"))).toBe("2026-07-02");
    expect(jourDeParis(new Date("2026-12-31T22:59:59Z"))).toBe("2026-12-31");
    expect(jourDeParis(new Date("2026-12-31T23:00:00Z"))).toBe("2027-01-01");
  });
});

const version = (
  id: string,
  etat: string | null,
  debut?: string,
  fin?: string,
) => versionDatee(id, { etat, dateDebut: debut, dateFin: fin ?? "2999-01-01" });

describe("la version qui vaut à une date", () => {
  const versions = [
    version("v3", "VIGUEUR", "2020-01-01"),
    version("v1", "MODIFIE", "2000-01-01", "2010-01-01"),
    version("mort-né", "MODIFIE_MORT_NE", "2010-01-01", "2009-06-01"),
    version("v2", "MODIFIE", "2010-01-01", "2020-01-01"),
  ];
  test.each<[string, string, Position]>([
    ["1999-12-31", "v1", "avant"],
    ["2000-01-01", "v1", "couvre"],
    ["2009-12-31", "v1", "couvre"],
    ["2010-01-01", "v2", "couvre"],
    ["2020-01-01", "v3", "couvre"],
    ["2030-01-01", "v3", "couvre"],
  ])("au %s : %s (%s)", (date, id, position) => {
    const choix = versionPour(versions, date);
    expect(choix?.version.id).toBe(id);
    expect(choix?.position).toBe(position);
  });

  test("après la dernière, sans date, plusieurs, aucune", () => {
    const abrogee = version("a", "ABROGE", "2000-01-01", "2010-01-01");
    expect(versionPour([abrogee], "2010-01-01")?.position).toBe("apres");
    expect(versionPour([version("s", "VIGUEUR")], "2010-01-01")?.position).toBe(
      "sans-date",
    );
    expect(
      versionPour(
        [
          version("x", "VIGUEUR", "2000-01-01"),
          version("y", "VIGUEUR", "2005-01-01"),
        ],
        "2010-01-01",
      )?.position,
    ).toBe("plusieurs");
    expect(versionPour([], "2010-01-01")).toBeNull();
    // Une version qui n'a jamais valu un jour n'est ni la première, ni la dernière.
    const mortNee = version("m", "MODIFIE_MORT_NE", "2010-01-01", "2009-06-01");
    const suivante = version("n", "MODIFIE", "2015-01-01", "2016-01-01");
    const precedente = version("p", "ABROGE", "2000-01-01", "2005-01-01");
    expect(versionPour([mortNee, suivante], "2000-01-01")?.version.id).toBe(
      "n",
    );
    expect(versionPour([mortNee, precedente], "2012-01-01")?.version.id).toBe(
      "p",
    );
    // Un trou entre deux versions : la dernière commencée avant la date, jamais la suivante.
    const trou = versionPour(
      [
        version("t1", "MODIFIE", "2000-01-01", "2005-01-01"),
        version("t2", "VIGUEUR", "2015-01-01"),
      ],
      "2010-01-01",
    );
    expect([trou?.version.id, trou?.position]).toEqual(["t1", "apres"]);
  });
});

/** Le résultat pour une version, à une date. */
const resultat = (
  etat: string | null,
  debut: string | undefined,
  fin: string | undefined,
  date: string,
) => {
  const choix = versionPour([version("v", etat, debut, fin)], date);
  if (!choix) throw new Error("aucune version");
  return verdict(choix.version, choix.position, "2026-12-21");
};

describe("la table des états, dans son ordre", () => {
  /** Les états que la spec range en « à vérifier », quelles que soient leurs dates. */
  const A_VERIFIER: [string | null, string][] = [
    ["VIGUEUR_DIFF", "vigueur différée"],
    ["TRANSFERE", "transféré"],
    ["ANNULE", "annulé"],
    ["PERIME", "périmé"],
    ["DISJOINT", "disjoint"],
    ["SUBSTITUE", "substitué"],
    ["REMPLACE", "remplacé"],
    ["MODIFIE_MORT_NE", "modifié mort-né"],
    ["DENONCE", "dénoncé"],
    ["INITIALE", "version initiale"],
    ["SANS_ETAT", "sans état juridique"],
    ["VIGUEUR_ETEN", "vigueur étendue"],
    ["VIGUEUR_NON_ETEN", "vigueur non étendue"],
    // Cités par pylegifrance, absents du Swagger 2.4.2 : inconnus de la table.
    ["VIGUEUR_AVEC_TERME", "état inconnu"],
    ["VIGUEUR_DIFFEREE", "état inconnu"],
    ["constructor", "état inconnu"],
    [null, "état non donné par Légifrance"],
  ];
  test.each(A_VERIFIER)(
    "%s : à vérifier, son état dit en clair",
    (etat, mot) => {
      for (const [debut, fin] of [
        ["2000-01-01", undefined],
        ["2000-01-01", "2030-01-01"],
        ["2000-01-01", "2010-01-01"],
        [undefined, undefined],
      ])
        expect(resultat(etat, debut, fin, "2020-01-01")).toEqual({
          resultat: "a-verifier",
          detail: mot,
        });
    },
  );

  test("en vigueur : les dates couvrent la date, et l'état dit ce qui suit", () => {
    const au = (etat: string, fin?: string) =>
      resultat(etat, "2000-01-01", fin, "2020-01-01");
    expect(au("VIGUEUR")).toEqual({ resultat: "en-vigueur" });
    expect(au("VIGUEUR", "2030-01-01")).toEqual({ resultat: "en-vigueur" });
    expect(au("ABROGE_DIFF", "2030-01-01")).toEqual({
      resultat: "en-vigueur",
      detail: "cette version prend fin le 1er janvier 2030",
    });
    // R4451-39 du code du travail : dit modifié avant de l'être. Une date à venir n'est pas passée.
    for (const etat of ["MODIFIE", "ABROGE"])
      expect(resultat(etat, "2018-07-01", "2027-07-01", "2026-12-21")).toEqual({
        resultat: "en-vigueur",
        detail: "cette version prend fin le 1er juillet 2027",
      });
    expect(
      resultat("ABROGE", "2018-07-01", "2027-07-01", "2028-01-01"),
    ).toEqual({
      resultat: "pas-en-vigueur",
      detail: "abrogation le 1er juillet 2027",
    });
    expect(au("ABROGE_DIFF")).toEqual({
      resultat: "en-vigueur",
      detail: "cette version prendra fin, sans date fixée",
    });
    expect(au("MODIFIE", "2021-03-04")).toEqual({
      resultat: "en-vigueur",
      detail: "modifié depuis le 4 mars 2021",
    });
    expect(au("ABROGE", "2021-03-04")).toEqual({
      resultat: "en-vigueur",
      detail: "abrogé depuis le 4 mars 2021",
    });
  });

  test("abrogé ou modifié sans date de fin : l'API se contredit, à vérifier", () => {
    for (const [etat, mot] of [
      ["ABROGE", "abrogé"],
      ["MODIFIE", "modifié"],
    ] as const)
      expect(resultat(etat, "2000-01-01", undefined, "2020-01-01")).toEqual({
        resultat: "a-verifier",
        detail: `${mot}, sans date de fin`,
      });
  });

  test("pas en vigueur : avant la première version, ou après une abrogation", () => {
    for (const etat of ["VIGUEUR", "MODIFIE", "ABROGE", "ABROGE_DIFF"])
      expect(resultat(etat, "2000-01-01", "2030-01-01", "1999-12-31")).toEqual({
        resultat: "pas-en-vigueur",
        detail: "pas encore en vigueur, première version le 1er janvier 2000",
      });
    expect(
      resultat("VIGUEUR_DIFF", "2028-01-01", undefined, "2026-12-21"),
    ).toEqual({
      resultat: "pas-en-vigueur",
      detail: "pas encore en vigueur, première version le 1er janvier 2028",
    });
    // Transféré ou annulé avant d'avoir valu : ce n'est pas « pas encore ».
    expect(
      resultat("ANNULE", "2028-01-01", "2030-01-01", "2026-12-21").resultat,
    ).toBe("a-verifier");
    expect(
      resultat("ABROGE", "2000-01-01", "2024-03-03", "2024-03-03"),
    ).toEqual({ resultat: "pas-en-vigueur", detail: "abrogé le 3 mars 2024" });
  });

  test("après la dernière version, sans abrogation dite : à vérifier", () => {
    for (const etat of ["VIGUEUR", "MODIFIE", "ABROGE_DIFF"])
      expect(resultat(etat, "2000-01-01", "2010-01-01", "2020-01-01")).toEqual({
        resultat: "a-verifier",
        detail: "dernière version connue jusqu'au 1er janvier 2010",
      });
  });

  test("sans date, ou plusieurs versions à la fois : à vérifier", () => {
    expect(resultat("VIGUEUR", undefined, undefined, "2020-01-01")).toEqual({
      resultat: "a-verifier",
      detail: "dates absentes ou contradictoires",
    });
    expect(verdict(version("v", "VIGUEUR", "2000-01-01"), "plusieurs")).toEqual(
      {
        resultat: "a-verifier",
        detail: "plusieurs versions couvrent cette date",
      },
    );
  });

  test("le libellé d'un texte entier redonne son état ; un autre, rien", () => {
    expect(etatDuLibelle("Vigueur")).toBe("VIGUEUR");
    expect(etatDuLibelle("Abrogé")).toBe("ABROGE");
    expect(etatDuLibelle("Modifié")).toBe("MODIFIE");
    expect(etatDuLibelle("Vigueur avec terme")).toBe("ABROGE_DIFF");
    for (const autre of ["En cours", "", null, 3])
      expect(etatDuLibelle(autre)).toBeNull();
  });
});
