// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1520) : le relevé des originaux d'un lot et leur revérification
 * (`server/src/documents/originaux-lot.ts`). Le jeu fictif de vingt fiches, relu par le faux
 * Fichiers et le vrai connecteur, est dans `inventaire-lot.test.ts` ; ici, chaque règle, sur des
 * sources fabriquées comme le ferait un connecteur.
 */
import { describe, expect, test } from "bun:test";
import {
  contenuGarde,
  type SourceLue,
  sourceLue,
} from "../src/documents/copie-modifiee";
import type { DroitsSource } from "../src/documents/droits-source";
import {
  empreinteDe,
  type OriginalReleve,
  releverOriginaux,
  verificationOriginauxTexte,
  verifierOriginaux,
} from "../src/documents/originaux-lot";

const MODIFIABLE: DroitsSource = { etat: "modifiable", service: "fichiers" };

const octets = (texte: string) => new TextEncoder().encode(texte);

/** Une source comme un connecteur la fabrique : ce fichier, ces octets. */
const lue = (fichier: string, contenu: Uint8Array | null): SourceLue =>
  sourceLue({
    service: "fichiers",
    fichier,
    droits: MODIFIABLE,
    contenu:
      contenu === null
        ? { ok: false, refus: "failed" }
        : { ok: true, octets: contenu },
  });

const releve = (
  ...originaux: [nom: string, fichier: string, contenu: Uint8Array | null][]
): OriginalReleve[] =>
  releverOriginaux(
    originaux.map(([nom, fichier, contenu]) => ({
      nom,
      source: lue(fichier, contenu),
    })),
  );

describe("le relevé des originaux", () => {
  test("une empreinte SHA-256 et une taille par original lisible, dans l'ordre reçu", () => {
    const r = releve(
      ["a.docx", "id-a", octets("abc")],
      ["b.docx", "id-b", null],
    );
    expect(r).toEqual([
      {
        nom: "a.docx",
        service: "fichiers",
        fichier: "id-a",
        empreinte: {
          // SHA-256 de « abc » (FIPS 180-2, exemple B.1).
          sha256:
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
          taille: 3,
        },
        sourceLiee: true,
      },
      {
        nom: "b.docx",
        service: "fichiers",
        fichier: "id-b",
        empreinte: null,
        sourceLiee: true,
      },
    ]);
  });

  test("l'empreinte vient des octets lus, pas du tableau que l'appelant garde", () => {
    const contenu = octets("original");
    const r = releve(["a.docx", "id-a", contenu]);
    contenu[0] = 0;
    expect(r[0]?.empreinte).toEqual(empreinteDe(octets("original")));
  });

  test("le tableau rendu par la source, modifié après la lecture, ne change ni le relevé ni le verdict (#1528)", () => {
    const source = lue("id-a", octets("original"));
    if (!source.contenu.ok) throw new Error("source illisible");
    // L'appelant réécrit en place les octets que la source lui rend, avant le relevé…
    source.contenu.octets.set(octets("modifie!"));
    const r = releverOriginaux([{ nom: "a.docx", source }]);
    expect(r[0]?.empreinte).toEqual(empreinteDe(octets("original")));
    // … puis ceux d'une relecture, avant la revérification : seuls comptent les octets lus.
    const relue = lue("id-a", octets("original"));
    if (!relue.contenu.ok) throw new Error("source illisible");
    relue.contenu.octets.set(octets("modifie!"));
    expect(verifierOriginaux(r, [relue]).originaux[0]?.etat).toBe("intact");
    // Et dans l'autre sens : une relecture changée dans son service, maquillée après coup.
    const changee = lue("id-a", octets("modifie!"));
    if (!changee.contenu.ok) throw new Error("source illisible");
    changee.contenu.octets.set(octets("original"));
    expect(verifierOriginaux(r, [changee]).originaux[0]?.etat).toBe("modifie");
  });

  test("le contenu gardé se rend en copie neuve : la modifier ne change pas ce qui a été lu (#1528)", () => {
    const source = lue("id-a", octets("original"));
    const r = releve(["a.docx", "id-a", octets("original")]);
    const rendu = contenuGarde(source);
    if (rendu === null || !rendu.ok) throw new Error("contenu non gardé");
    rendu.octets.set(octets("modifie!"));
    expect(contenuGarde(source)).toEqual({
      ok: true,
      octets: octets("original"),
    });
    expect(verifierOriginaux(r, [source]).originaux[0]?.etat).toBe("intact");
  });

  test("une source de même forme, qui ne vient pas d'un connecteur, est non vérifiée (#1528)", () => {
    const horsConnecteur = (fichier: string, texte: string) =>
      Object.freeze({
        service: "fichiers",
        fichier,
        droits: MODIFIABLE,
        contenu: { ok: true, octets: octets(texte) },
      }) as unknown as SourceLue;
    // Au relevé.
    const r = releverOriginaux([
      { nom: "a.docx", source: horsConnecteur("id-a", "abc") },
    ]);
    expect(r[0]).toMatchObject({ empreinte: null, sourceLiee: false });
    const v = verifierOriginaux(r, [lue("id-a", octets("abc"))]);
    expect(v.originaux[0]).toMatchObject({
      etat: "non-verifie",
      raison: "source-non-liee",
    });
    expect(v.tousIntacts).toBe(false);
    // À la relecture : ni intacte, ni modifiée, quels que soient ses octets.
    const releveLie = releve(["a.docx", "id-a", octets("abc")]);
    for (const texte of ["abc", "xyz"]) {
      const w = verifierOriginaux(releveLie, [horsConnecteur("id-a", texte)]);
      expect(w.originaux[0]).toMatchObject({
        etat: "non-verifie",
        raison: "source-non-liee",
      });
    }
    // À côté d'une relecture par le connecteur, identique : pas intact non plus.
    expect(
      verifierOriginaux(releveLie, [
        lue("id-a", octets("abc")),
        horsConnecteur("id-a", "abc"),
      ]).originaux[0],
    ).toMatchObject({ etat: "non-verifie", raison: "source-non-liee" });
    // Un exemplaire lié et un autre hors connecteur, au relevé : non lié.
    expect(
      releverOriginaux([
        { nom: "a.docx", source: lue("id-a", octets("abc")) },
        { nom: "a.docx", source: horsConnecteur("id-a", "abc") },
      ])[0],
    ).toMatchObject({ empreinte: null, sourceLiee: false });
  });

  test("un même fichier reçu deux fois est un seul original au relevé et au bilan (#1528)", () => {
    const r = releve(
      ["a.docx", "id-a", octets("abc")],
      ["b.docx", "id-b", octets("def")],
      ["a (copie).docx", "id-a", octets("abc")],
    );
    expect(r.map((o) => [o.nom, o.fichier])).toEqual([
      ["a.docx", "id-a"],
      ["b.docx", "id-b"],
    ]);
    expect(r[0]?.empreinte).toEqual(empreinteDe(octets("abc")));
    const v = verifierOriginaux(r, [
      lue("id-a", octets("abc")),
      lue("id-b", octets("def")),
    ]);
    expect(v.recapitulatif).toEqual({
      total: 2,
      intacts: 2,
      modifies: 0,
      nonVerifies: 0,
    });
    expect(verificationOriginauxTexte(v)).toEndWith(
      "2 originaux : 2 intacts, 0 modifié, 0 non vérifié.",
    );
    // Le même identifiant dans un autre service reste un autre original.
    const ailleurs = releverOriginaux([
      { nom: "a.docx", source: lue("id-a", octets("abc")) },
      {
        nom: "a.docx",
        source: sourceLue({
          service: "google-drive",
          fichier: "id-a",
          droits: { etat: "modifiable", service: "google-drive" },
          contenu: { ok: true, octets: octets("abc") },
        }),
      },
    ]);
    expect(ailleurs).toHaveLength(2);
  });

  test("reçu deux fois avec deux contenus, ou une fois illisible : pas d'empreinte au relevé (#1528)", () => {
    for (const second of [octets("xyz"), null]) {
      const r = releve(
        ["a.docx", "id-a", octets("abc")],
        ["a.docx", "id-a", second],
      );
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ empreinte: null, sourceLiee: true });
      expect(
        verifierOriginaux(r, [lue("id-a", octets("abc"))]).originaux[0],
      ).toMatchObject({ etat: "non-verifie", raison: "sans-empreinte" });
    }
  });
});

describe("la revérification des originaux", () => {
  test("relu à l'identique : intact", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", octets("abc")),
    ]);
    expect(v.originaux.map((o) => o.etat)).toEqual(["intact"]);
    expect(v.tousIntacts).toBe(true);
  });

  test("un octet changé : modifié", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", octets("abd")),
    ]);
    expect(v.originaux.map((o) => o.etat)).toEqual(["modifie"]);
    expect(v.tousIntacts).toBe(false);
  });

  test("un octet ajouté à la fin : modifié", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", octets("abc\n")),
    ]);
    expect(v.originaux.map((o) => o.etat)).toEqual(["modifie"]);
  });

  test("absent de la relecture : non vérifié, jamais intact", () => {
    const v = verifierOriginaux(
      releve(
        ["a.docx", "id-a", octets("abc")],
        ["b.docx", "id-b", octets("def")],
      ),
      [lue("id-a", octets("abc"))],
    );
    expect(v.originaux[1]).toMatchObject({
      etat: "non-verifie",
      raison: "non-relu",
    });
    expect(v.recapitulatif).toEqual({
      total: 2,
      intacts: 1,
      modifies: 0,
      nonVerifies: 1,
    });
    expect(v.tousIntacts).toBe(false);
  });

  test("illisible à la relecture : non vérifié, jamais intact", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", null),
    ]);
    expect(v.originaux[0]).toMatchObject({
      etat: "non-verifie",
      raison: "illisible",
    });
    expect(v.tousIntacts).toBe(false);
  });

  test("sans empreinte au relevé : non vérifié, même relu lisible", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", null]), [
      lue("id-a", octets("abc")),
    ]);
    expect(v.originaux[0]).toMatchObject({
      etat: "non-verifie",
      raison: "sans-empreinte",
    });
    expect(v.tousIntacts).toBe(false);
  });

  test("un original se retrouve par son service et son identifiant, pas par son nom ni sa place", () => {
    // Deux originaux de même nom, relus dans l'autre ordre : chacun retrouve le sien.
    const v = verifierOriginaux(
      releve(
        ["fiche.docx", "id-1", octets("un")],
        ["fiche.docx", "id-2", octets("deux")],
      ),
      [lue("id-2", octets("deux")), lue("id-1", octets("un"))],
    );
    expect(v.originaux.map((o) => o.etat)).toEqual(["intact", "intact"]);
    // Le même identifiant dans un autre service n'est pas le même original.
    const ailleurs = sourceLue({
      service: "google-drive",
      fichier: "id-1",
      droits: { etat: "modifiable", service: "google-drive" },
      contenu: { ok: true, octets: octets("un") },
    });
    const w = verifierOriginaux(releve(["fiche.docx", "id-1", octets("un")]), [
      ailleurs,
    ]);
    expect(w.originaux[0]).toMatchObject({
      etat: "non-verifie",
      raison: "non-relu",
    });
  });

  test("relu deux fois : intact seulement si les deux relectures le sont", () => {
    const r = releve(["a.docx", "id-a", octets("abc")]);
    const dEtat = (...relus: SourceLue[]) =>
      verifierOriginaux(r, relus).originaux[0]?.etat;
    expect(dEtat(lue("id-a", octets("abc")), lue("id-a", octets("abc")))).toBe(
      "intact",
    );
    expect(dEtat(lue("id-a", octets("abc")), lue("id-a", octets("xyz")))).toBe(
      "modifie",
    );
    expect(dEtat(lue("id-a", null), lue("id-a", octets("xyz")))).toBe(
      "modifie",
    );
    expect(dEtat(lue("id-a", octets("abc")), lue("id-a", null))).toBe(
      "non-verifie",
    );
  });

  test("un relevé vide ne dit pas les originaux intacts", () => {
    expect(
      verifierOriginaux([], [lue("id-a", octets("abc"))]).tousIntacts,
    ).toBe(false);
  });

  test("une source relue hors du relevé est ignorée", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", octets("abc")),
      lue("id-z", octets("zzz")),
    ]);
    expect(v.recapitulatif.total).toBe(1);
    expect(v.tousIntacts).toBe(true);
  });
});

describe("le bilan en français", () => {
  test("une ligne par original, puis les comptes, sans rien du contenu", () => {
    const v = verifierOriginaux(
      releve(
        ["a.docx", "id-a", octets("secret-a")],
        ["b\n.docx", "id-b", octets("secret-b")],
        ["c.docx", "id-c", octets("secret-c")],
        ["d.docx", "id-d", null],
      ),
      [
        lue("id-a", octets("secret-a")),
        lue("id-b", octets("secret-B")),
        lue("id-c", null),
      ],
    );
    const texte = verificationOriginauxTexte(v);
    expect(texte.split("\n")).toEqual([
      "- a.docx : intact : relu, il a le même contenu qu'au relevé.",
      "- b .docx : modifié : relu, son contenu n'est plus celui du relevé.",
      "- c.docx : non vérifié : il n'a pas pu être relu, donc son contenu n'a pas pu être comparé.",
      "- d.docx : non vérifié : son contenu n'avait pas pu être relevé, donc rien ne dit quel il était.",
      "",
      "4 originaux : 1 intact, 1 modifié, 2 non vérifiés.",
    ]);
    expect(texte).not.toContain("secret");
  });

  test("au singulier", () => {
    const v = verifierOriginaux(releve(["a.docx", "id-a", octets("abc")]), [
      lue("id-a", octets("abc")),
    ]);
    expect(verificationOriginauxTexte(v)).toEndWith(
      "1 original : 1 intact, 0 modifié, 0 non vérifié.",
    );
  });
});
