// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1401) : l'inventaire avant traitement d'un lot (`server/src/documents/inventaire-lot.ts`).
 * Le jeu de vingt fiches fictives, ses cinq pièges et sa fiche à vérifier (`fixtures/lot-fictif.ts`,
 * #1444) passe par le faux
 * Fichiers et le vrai connecteur (`support/lot-fictif-fichiers.ts`) ; les cas d'ordre et de table,
 * par des sources fabriquées comme le ferait un connecteur.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { type SourceLue, sourceLue } from "../src/documents/copie-modifiee";
import type { DroitsSource } from "../src/documents/droits-source";
import {
  type DecisionInventaire,
  type DemandeDeLot,
  inventaireAvantTraitement,
  MOTIFS_ECART,
  nomAffiche,
  recapitulatifTexte,
  texteComparable,
} from "../src/documents/inventaire-lot";
import type { OfficeExtraction } from "../src/documents/office-text";
import { empreinteDe } from "../src/documents/originaux-lot";
import {
  FICHE_IMAGE_EN_TETE,
  ficheDuLot,
  lotFictif,
  MENTION_FICTIVE,
  NOMBRE_DE_FICHES,
  nomDeFiche,
  numeroDeDossier,
  PIEGES,
} from "./fixtures/lot-fictif";
import { odt } from "./fixtures/office";
import {
  type EssaiDuLot,
  inventorierLeLotFictif,
} from "./support/lot-fictif-fichiers";

const MODIFIABLE: DroitsSource = { etat: "modifiable", service: "fichiers" };

/** Une source comme un connecteur la fabrique : ces octets, ces droits. */
const source = (
  octets: Uint8Array,
  droits: DroitsSource = MODIFIABLE,
): SourceLue =>
  sourceLue({
    service: droits.service,
    fichier: "fictif",
    droits,
    contenu: { ok: true, octets },
  });

const motifDe = (decision: DecisionInventaire | undefined) =>
  decision?.statut === "ecarte" ? decision.motif : decision?.statut;

describe("le jeu fictif de vingt fiches, par le faux Fichiers", () => {
  let essai: EssaiDuLot;
  beforeAll(async () => {
    essai = await inventorierLeLotFictif();
  });

  test("vingt décisions, une par document, dans l'ordre, sans doublon", () => {
    const noms = essai.inventaire.decisions.map((decision) => decision.nom);
    expect(noms).toEqual(
      Array.from({ length: NOMBRE_DE_FICHES }, (_, i) => nomDeFiche(i + 1)),
    );
    expect(new Set(noms).size).toBe(NOMBRE_DE_FICHES);
  });

  test("chacun des cinq pièges a son motif, les quinze autres sont à traiter avec leur numéro, dont une à vérifier", () => {
    const decisions = essai.inventaire.decisions;
    const de = (n: number) => decisions[n - 1];
    expect(motifDe(de(PIEGES.mentionDejaPresente))).toBe(
      "mention-deja-presente",
    );
    expect(motifDe(de(PIEGES.numeroManquant))).toBe("numero-manquant");
    expect(motifDe(de(PIEGES.doublon))).toBe("doublon");
    expect(motifDe(de(PIEGES.protegee))).toBe("copie-suspendue");
    expect(motifDe(de(PIEGES.formatNonPrisEnCharge))).toBe(
      "format-non-pris-en-charge",
    );
    const pieges = new Set<number>([
      PIEGES.mentionDejaPresente,
      PIEGES.numeroManquant,
      PIEGES.doublon,
      PIEGES.protegee,
      PIEGES.formatNonPrisEnCharge,
    ]);
    for (let n = 1; n <= NOMBRE_DE_FICHES; n++)
      if (!pieges.has(n))
        expect(de(n)).toStrictEqual({
          nom: nomDeFiche(n),
          fichier: expect.any(String),
          statut: "a-traiter",
          numero: numeroDeDossier(n),
          // La fiche à l'emblème en en-tête reste à traiter, avec son avertissement (#1444).
          ...(n === FICHE_IMAGE_EN_TETE
            ? {
                avertissement: {
                  motif: "image-en-tete-ou-pied",
                  lieux: ["en-tete"],
                  texte:
                    "Une image ou un objet, dans un en-tête de ce document, peut porter la mention, et son texte n'est pas lu.",
                },
              }
            : {}),
        });
    expect(essai.inventaire.recapitulatif).toEqual({
      total: 20,
      aTraiter: 15,
      ecartes: 5,
      aVerifier: 1,
      parMotif: {
        doublon: 1,
        "format-non-pris-en-charge": 1,
        "copie-suspendue": 1,
        "mention-deja-presente": 1,
        "mention-non-verifiable": 0,
        "numero-manquant": 1,
        "numero-ambigu": 0,
      },
    });
  });

  test("le motif de la fiche protégée dit la protection, celui du RTF le format", () => {
    const protegee = essai.inventaire.decisions[PIEGES.protegee - 1];
    const rtf = essai.inventaire.decisions[PIEGES.formatNonPrisEnCharge - 1];
    expect(protegee?.statut === "ecarte" && protegee.texte).toBe(
      "Écarté. Copie modifiée suspendue : ce document Word est protégé contre la modification (lecture seule imposée). Il peut être lu. Le document n'est pas modifié, et sa protection n'est pas retirée.",
    );
    expect(rtf?.statut === "ecarte" && rtf.texte).toBe(
      "Écarté : la copie modifiée n'est prise en charge que pour un document Word (.docx), et ce fichier n'en est pas un. Il n'est pas modifié.",
    );
  });

  test("rien n'est écrit : des lectures seulement, et les originaux relus sont intacts", () => {
    expect(essai.requetes.length).toBe(2 * NOMBRE_DE_FICHES);
    expect(essai.requetes.every((requete) => requete.method === "GET")).toBe(
      true,
    );
    expect(essai.originauxIntacts).toBe(true);
  });

  test("les vingt originaux, relus après l'inventaire, sont intacts pour le serveur (#1520)", () => {
    expect(essai.inventaire.originaux).toHaveLength(NOMBRE_DE_FICHES);
    expect(
      essai.inventaire.originaux.every((original) => original.empreinte),
    ).toBe(true);
    expect(essai.verification.recapitulatif).toEqual({
      total: NOMBRE_DE_FICHES,
      intacts: NOMBRE_DE_FICHES,
      modifies: 0,
      nonVerifies: 0,
    });
    expect(essai.verification.tousIntacts).toBe(true);
  });

  test("relancé, l'essai rend le même récapitulatif, mot pour mot", async () => {
    const encore = await inventorierLeLotFictif();
    expect(recapitulatifTexte(encore.inventaire)).toBe(
      recapitulatifTexte(essai.inventaire),
    );
    expect(recapitulatifTexte(essai.inventaire)).toEndWith(
      "20 documents : 15 à traiter (dont 1 à vérifier), 5 écartés. Aucun document n'a été modifié.",
    );
  });

  test("la fiche à l'emblème en en-tête : sa ligne renvoie à l'avertissement, que le récapitulatif répète à part (#1444)", () => {
    const lignes = recapitulatifTexte(essai.inventaire).split("\n");
    expect(lignes[FICHE_IMAGE_EN_TETE - 1]).toBe(
      "- fiche-07.docx : à traiter, dossier DOS-2026-0007, à vérifier (voir plus bas).",
    );
    expect(lignes.slice(NOMBRE_DE_FICHES)).toEqual([
      "",
      "À vérifier avant de valider :",
      "- fiche-07.docx : Une image ou un objet, dans un en-tête de ce document, peut porter la mention, et son texte n'est pas lu.",
      "",
      "20 documents : 15 à traiter (dont 1 à vérifier), 5 écartés. Aucun document n'a été modifié.",
    ]);
  });

  test("le jeu lui-même est reproductible, octet pour octet", () => {
    const a = lotFictif();
    const b = lotFictif();
    expect(a.fichiers.map((f) => f.octets)).toEqual(
      b.fichiers.map((f) => f.octets),
    );
    expect(a.table).toEqual(b.table);
  });
});

describe("l'ordre des vérifications quand un document cumule les pièges", () => {
  const demande = (
    documents: DemandeDeLot["documents"],
    table: DemandeDeLot["table"] = [],
  ): DemandeDeLot => ({ documents, table, mention: MENTION_FICTIVE });

  test("deux exemplaires d'une fiche protégée sont écartés chacun pour sa protection : aucun contenu n'est retenu", async () => {
    const protegee = ficheDuLot(1, { protegee: true });
    const { decisions } = await inventaireAvantTraitement(
      demande([
        { nom: "a.docx", source: source(protegee) },
        { nom: "b.docx", source: source(protegee) },
      ]),
    );
    expect(decisions.map(motifDe)).toEqual([
      "copie-suspendue",
      "copie-suspendue",
    ]);
  });

  test("protégée, avec la mention et sans numéro : la protection se dit d'abord", async () => {
    const { decisions } = await inventaireAvantTraitement(
      demande([
        {
          nom: "a.docx",
          source: source(ficheDuLot(1, { protegee: true, mention: true })),
        },
      ]),
    );
    expect(decisions.map(motifDe)).toEqual(["copie-suspendue"]);
  });

  test("une source en consultation seule est écartée avant la mention et la table", async () => {
    const { decisions } = await inventaireAvantTraitement(
      demande([
        {
          nom: "a.docx",
          source: source(ficheDuLot(1, { mention: true }), {
            etat: "consultation-seule",
            service: "fichiers",
            raison: "role",
          }),
        },
      ]),
    );
    expect(decisions[0]).toMatchObject({
      statut: "ecarte",
      motif: "copie-suspendue",
      texte:
        "Écarté. Copie modifiée suspendue : dans Fichiers, la personne peut consulter le fichier source, pas le modifier. Le document peut être lu. Rien n'est modifié, et aucun droit n'est élargi.",
    });
  });

  test("la mention déjà présente se dit avant le numéro manquant", async () => {
    const { decisions } = await inventaireAvantTraitement(
      demande([
        { nom: "a.docx", source: source(ficheDuLot(1, { mention: true })) },
      ]),
    );
    expect(decisions.map(motifDe)).toEqual(["mention-deja-presente"]);
  });

  test("un document OpenDocument : format non pris en charge, avec son format dans le motif", async () => {
    const { decisions } = await inventaireAvantTraitement(
      demande(
        [{ nom: "a.odt", source: source(odt("<text:p>Fiche</text:p>")) }],
        [{ document: "a.odt", numero: "DOS-1" }],
      ),
    );
    expect(decisions[0]).toMatchObject({
      motif: "format-non-pris-en-charge",
      texte: expect.stringContaining("document OpenDocument"),
    });
  });

  test("un contenu illisible n'a pas d'empreinte : il est écarté par la porte des copies", async () => {
    const illisible = sourceLue({
      service: "fichiers",
      fichier: "x",
      droits: MODIFIABLE,
      contenu: { ok: false, refus: "too-large" },
    });
    const { decisions } = await inventaireAvantTraitement(
      demande([
        { nom: "a.docx", source: illisible },
        { nom: "b.docx", source: illisible },
      ]),
    );
    expect(decisions.map(motifDe)).toEqual([
      "copie-suspendue",
      "copie-suspendue",
    ]);
  });
});

describe("la table et la mention", () => {
  const une = (nom: string, n: number) => ({
    nom,
    source: source(ficheDuLot(n)),
  });

  test("deux numéros pour un même nom, ou un nom porté par deux documents : numéro ambigu", async () => {
    const { decisions } = await inventaireAvantTraitement({
      documents: [une("a.docx", 1), une("b.docx", 2), une("b.docx", 3)],
      table: [
        { document: "a.docx", numero: "DOS-1" },
        { document: "a.docx", numero: "DOS-2" },
        { document: "b.docx", numero: "DOS-3" },
      ],
      mention: MENTION_FICTIVE,
    });
    expect(decisions.map(motifDe)).toEqual([
      "numero-ambigu",
      "numero-ambigu",
      "numero-ambigu",
    ]);
  });

  test("une ligne répétée avec le même numéro n'est pas une ambiguïté ; les espaces autour ne comptent pas", async () => {
    const { decisions } = await inventaireAvantTraitement({
      documents: [une("a.docx", 1)],
      table: [
        { document: "a.docx", numero: "DOS-1" },
        { document: " a.docx ", numero: " DOS-1 " },
      ],
      mention: MENTION_FICTIVE,
    });
    expect(decisions[0]).toMatchObject({
      statut: "a-traiter",
      numero: "DOS-1",
    });
  });

  test("une ligne sans numéro ne vaut pas un numéro", async () => {
    const { decisions } = await inventaireAvantTraitement({
      documents: [une("a.docx", 1)],
      table: [{ document: "a.docx", numero: "  " }],
      mention: MENTION_FICTIVE,
    });
    expect(motifDe(decisions[0])).toBe("numero-manquant");
  });

  test("un texte lu en partie ne prouve pas l'absence de la mention", async () => {
    const { decisions } = await inventaireAvantTraitement(
      {
        documents: [une("a.docx", 1)],
        table: [{ document: "a.docx", numero: "DOS-1" }],
        mention: MENTION_FICTIVE,
      },
      {
        extract: async (): Promise<OfficeExtraction> => ({
          ok: true,
          value: {
            text: "Fiche 01",
            format: "docx",
            truncated: { readPercent: 50 },
            restriction: { state: "none" },
            // Un texte de recherche complet et sans la mention : seule la coupe du texte lu décide.
            searchText: {
              complete: true,
              parts: {
                body: { accepted: "Fiche 01", original: "Fiche 01" },
                header: { accepted: "", original: "" },
                footer: { accepted: "", original: "" },
                comments: { accepted: "", original: "" },
                notes: { accepted: "", original: "" },
              },
              images: {
                body: false,
                header: false,
                footer: false,
                comments: false,
                notes: false,
              },
            },
          },
        }),
      },
    );
    expect(motifDe(decisions[0])).toBe("mention-non-verifiable");
  });

  test("la mention se reconnaît malgré l'apostrophe typographique et les espaces insécables", () => {
    expect(
      texteComparable("Ce projet est cofinancé par l’Union  européenne."),
    ).toBe("Ce projet est cofinancé par l'Union européenne.");
  });

  test("la mention se reconnaît malgré les guillemets, tirets et points de suspension que Word met à la place", async () => {
    const tapee = 'Programme "Europe numérique" - volet 2... cofinancé';
    const ecrites = [
      "Programme « Europe numérique » – volet 2… cofinancé",
      "Programme «\u00a0Europe numérique\u202f» — volet 2... cofinancé",
      "Programme “Europe numérique” - volet 2… cofinancé",
    ];
    for (const ecrite of ecrites)
      expect(texteComparable(ecrite)).toBe(texteComparable(tapee));
    // Et de bout en bout : la mention tapée simplement est trouvée dans le texte écrit par Word.
    const { decisions } = await inventaireAvantTraitement(
      {
        documents: [une("a.docx", 1)],
        table: [{ document: "a.docx", numero: "DOS-1" }],
        mention: tapee,
      },
      {
        extract: async (): Promise<OfficeExtraction> => ({
          ok: true,
          value: {
            text: `Fiche 01\n\n${ecrites[0]}.`,
            format: "docx",
            truncated: false,
            restriction: { state: "none" },
          },
        }),
      },
    );
    expect(motifDe(decisions[0])).toBe("mention-deja-presente");
  });

  test("une mention vide est refusée : elle se trouverait dans tout document", async () => {
    await expect(
      inventaireAvantTraitement({
        documents: [une("a.docx", 1)],
        table: [],
        mention: " \n ",
      }),
    ).rejects.toThrow("Le libellé de la mention est vide.");
  });

  test("chaque motif a sa place dans le récapitulatif, même à zéro", async () => {
    const { recapitulatif } = await inventaireAvantTraitement({
      documents: [],
      table: [],
      mention: MENTION_FICTIVE,
    });
    expect(Object.keys(recapitulatif.parMotif)).toEqual([...MOTIFS_ECART]);
    expect(recapitulatif.total).toBe(0);
    expect(recapitulatif.aVerifier).toBe(0);
  });

  test("le récapitulatif en texte : une ligne par document, puis les comptes", async () => {
    const inventaire = await inventaireAvantTraitement({
      documents: [une("a.docx", 1)],
      table: [{ document: "a.docx", numero: "DOS-1" }],
      mention: MENTION_FICTIVE,
    });
    expect(recapitulatifTexte(inventaire)).toBe(
      "- a.docx : à traiter, dossier DOS-1.\n\n1 document : 1 à traiter, 0 écarté. Aucun document n'a été modifié.",
    );
  });
});

describe("le jeu fictif n'est fait que de fiches inventées", () => {
  test("aucune fiche n'a de nom ou de numéro hors du schéma fictif", () => {
    const { fichiers, table } = lotFictif();
    expect(fichiers.every((f) => /^fiche-\d{2}\.(docx|rtf)$/.test(f.nom))).toBe(
      true,
    );
    expect(table.every((l) => /^DOS-2026-\d{4}$/.test(l.numero))).toBe(true);
  });
});

describe("suites de la revue : un même document, les noms, les causes", () => {
  test("le même document reçu deux fois est traité une fois, et le doublon nomme le premier", async () => {
    const octets = ficheDuLot(1);
    const { decisions, originaux } = await inventaireAvantTraitement({
      documents: [
        { nom: "a.docx", source: source(octets) },
        { nom: "a.docx", source: source(octets) },
      ],
      table: [{ document: "a.docx", numero: "DOS-1" }],
      mention: MENTION_FICTIVE,
    });
    // Le même fichier, reçu deux fois, est un seul original au relevé (#1528).
    expect(originaux).toEqual([
      {
        nom: "a.docx",
        service: "fichiers",
        fichier: "fictif",
        empreinte: empreinteDe(octets),
        sourceLiee: true,
      },
    ]);
    expect(decisions[0]).toMatchObject({
      statut: "a-traiter",
      numero: "DOS-1",
    });
    expect(decisions[1]).toMatchObject({
      statut: "ecarte",
      motif: "doublon",
      doublonDe: "a.docx",
      texte:
        "Écarté : ce document a le même contenu que « a.docx », déjà retenu pour le traitement. Il n'est traité qu'une fois.",
    });
  });

  test("un exemplaire écarté pour une raison propre à lui ne retient pas le contenu : le suivant est examiné", async () => {
    const octets = ficheDuLot(1);
    const lectureSeule: DroitsSource = {
      etat: "consultation-seule",
      service: "fichiers",
      raison: "role",
    };
    const inventaire = (premier: DroitsSource, second: DroitsSource) =>
      inventaireAvantTraitement({
        documents: [
          { nom: "a.docx", source: source(octets, premier) },
          { nom: "b.docx", source: source(octets, second) },
        ],
        table: [
          { document: "a.docx", numero: "DOS-1" },
          { document: "b.docx", numero: "DOS-2" },
        ],
        mention: MENTION_FICTIVE,
      });
    // Le premier en consultation seule : le second, modifiable, est traité.
    const { decisions: d1 } = await inventaire(lectureSeule, MODIFIABLE);
    expect(d1.map(motifDe)).toEqual(["copie-suspendue", "a-traiter"]);
    // Dans l'autre ordre : le premier est traité, le second est son doublon.
    const { decisions: d2 } = await inventaire(MODIFIABLE, lectureSeule);
    expect(d2.map(motifDe)).toEqual(["a-traiter", "doublon"]);
    // Le premier absent de la table : le second, qui y est, est traité.
    const { decisions: d3 } = await inventaireAvantTraitement({
      documents: [
        { nom: "a.docx", source: source(octets) },
        { nom: "b.docx", source: source(octets) },
      ],
      table: [{ document: "b.docx", numero: "DOS-2" }],
      mention: MENTION_FICTIVE,
    });
    expect(d3.map(motifDe)).toEqual(["numero-manquant", "a-traiter"]);
  });

  test("un nom en forme décomposée (Mac) retrouve sa ligne en forme composée", async () => {
    const nfd = "Délibération.docx".normalize("NFD");
    const nfc = "Délibération.docx".normalize("NFC");
    expect(nfd).not.toBe(nfc);
    const { decisions } = await inventaireAvantTraitement({
      documents: [{ nom: nfd, source: source(ficheDuLot(1)) }],
      table: [{ document: nfc, numero: "DOS-1" }],
      mention: MENTION_FICTIVE,
    });
    expect(decisions[0]).toMatchObject({
      statut: "a-traiter",
      numero: "DOS-1",
    });
  });

  test("un ancien format (ou un mot de passe) : format non pris en charge, avec sa phrase et sa cause", async () => {
    const { decisions } = await inventaireAvantTraitement(
      {
        documents: [{ nom: "a.doc", source: source(new Uint8Array([1])) }],
        table: [{ document: "a.doc", numero: "DOS-1" }],
        mention: MENTION_FICTIVE,
      },
      {
        extract: async (): Promise<OfficeExtraction> => ({
          ok: false,
          reason: "legacy",
        }),
      },
    );
    expect(decisions[0]).toEqual({
      nom: "a.doc",
      fichier: "fictif",
      statut: "ecarte",
      motif: "format-non-pris-en-charge",
      cause: "lecture-impossible",
      texte:
        "Écarté : la copie modifiée n'est prise en charge que pour un document Word (.docx), et ce fichier est dans un ancien format de Word ou d'Excel, ou protégé par un mot de passe. Il n'est pas modifié.",
    });
  });

  test("un écart de la porte des copies garde sa cause exacte", async () => {
    const { decisions } = await inventaireAvantTraitement({
      documents: [
        { nom: "a.docx", source: source(ficheDuLot(1, { protegee: true })) },
        {
          nom: "b.docx",
          source: source(ficheDuLot(2), {
            etat: "indetermine",
            service: "google-drive",
            cause: "lecture-impossible",
          }),
        },
      ],
      table: [],
      mention: MENTION_FICTIVE,
    });
    expect(
      decisions.map((d) => (d.statut === "ecarte" ? d.cause : null)),
    ).toEqual(["restriction-active", "droits-source-indetermines"]);
  });

  test("un nom avec un saut de ligne ne fabrique pas de ligne dans le récapitulatif", async () => {
    const inventaire = await inventaireAvantTraitement({
      documents: [
        {
          nom: "a.docx\n- b.docx : à traiter, dossier DOS-9.",
          source: source(ficheDuLot(1)),
        },
      ],
      table: [],
      mention: MENTION_FICTIVE,
    });
    const texte = recapitulatifTexte(inventaire);
    expect(texte.split("\n")).toHaveLength(3);
    expect(
      texte.startsWith(
        "- a.docx - b.docx : à traiter, dossier DOS-9. : Écarté",
      ),
    ).toBe(true);
    expect(nomAffiche("x\u2028y\tz")).toBe("x y z");
  });
});
