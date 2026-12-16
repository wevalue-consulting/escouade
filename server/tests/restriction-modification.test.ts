// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1077) : la restriction de modification d'un document Word, vérifiée avant toute copie
 * modifiée (`server/src/documents/restriction-modification.ts`, `copie-modifiee.ts`, et sa lecture
 * dans `office-markdown.ts`).
 *
 * Les documents sont fictifs et construits ici (`fixtures/office.ts`) : deux fiches jumelles, le même
 * corps et les mêmes styles, l'une modifiable et l'autre restreinte, puis chaque réglage de la norme
 * (ECMA-376, partie 1 : `w:documentProtection`, `w:writeProtection`, la lecture seule recommandée) et
 * chaque cas où l'on ne peut pas trancher. Les documents réels d'un client ne servent qu'à la preuve
 * du besoin #1059.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCX_MIME } from "@openbot/shared/attachments";
import { resolveAttachmentParts } from "../src/channels/attachment-parts";
import { forgetOfficeTexts } from "../src/channels/office-attachments";
import {
  type DecisionCopieModifiee,
  sourceLue,
  verifierAvantCopieModifiee as verifierAvecSource,
} from "../src/documents/copie-modifiee";
import type { DroitsSource } from "../src/documents/droits-source";
import {
  inventaireAvantTraitement,
  recapitulatifTexte,
} from "../src/documents/inventaire-lot";
import {
  type OfficeLimits,
  readOfficeDocument,
} from "../src/documents/office-markdown";
import { officeToolResult } from "../src/documents/office-result";
import {
  createOfficeExtractor,
  extractOfficeText,
  OFFICE_LIMITS,
  type OfficeExtraction,
  type OfficeExtractor,
  type OfficeRefusal,
  officeCutNote,
} from "../src/documents/office-text";
import {
  checkedRestriction,
  RESTRICTION_DOUBTS,
  RESTRICTION_KINDS,
  type RestrictionDoubt,
  type RestrictionKind,
  restrictionNote,
  type WordEditRestriction,
} from "../src/documents/restriction-modification";
import { openZip } from "../src/documents/zip-archive";
import {
  CUSTOM_PROPERTIES_RELATION,
  customProperties,
  customProperty,
  docx,
  FICHE_BODY,
  FICHE_READ_ONLY,
  fiche,
  ficheMarqueeFinale,
  ficheSettings,
  odt,
  WORD_STYLES,
  wp,
  xlsx,
} from "./fixtures/office";

afterEach(() => forgetOfficeTexts());

/**
 * #1381 : la décision demande aussi les droits sur la source. Ici, elle est modifiable : seule la
 * restriction que porte le fichier décide (#1077). Les droits ont leurs tests (`droits-source.test.ts`).
 */
const SOURCE_MODIFIABLE: DroitsSource = {
  etat: "modifiable",
  service: "fichiers",
};
/** #1400 : une source comme le connecteur la fabrique, modifiable, avec ces octets. */
const sourceModifiable = (octets: Uint8Array) =>
  sourceLue({
    service: "fichiers",
    fichier: "fiche-12",
    droits: SOURCE_MODIFIABLE,
    contenu: { ok: true, octets },
  });
/** La décision pour cette lecture, par la seule porte publique. */
const decisionCopieModifiee = async (lecture: OfficeExtraction) =>
  (
    await verifierAvecSource(sourceModifiable(new Uint8Array()), {
      extract: async () => lecture,
    })
  ).decision;
const verifierAvantCopieModifiee = (
  octets: Uint8Array,
  options: { extract?: OfficeExtractor } = {},
) => verifierAvecSource(sourceModifiable(octets), options);

const LIMITS: OfficeLimits = {
  maxCharacters: OFFICE_LIMITS.maxCharacters,
  maxEntries: OFFICE_LIMITS.maxEntries,
  maxEntryBytes: OFFICE_LIMITS.maxEntryBytes,
  maxTotalBytes: OFFICE_LIMITS.maxTotalBytes,
};

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const child = (folder: "office-children" | "pdf-children", name: string) =>
  join(import.meta.dir, "fixtures", folder, `${name}.ts`);

/** La restriction lue dans le processus de test (le lecteur pur, sans enfant). */
function restrictionOf(
  bytes: Uint8Array,
  limits = LIMITS,
): WordEditRestriction | undefined {
  const read = readOfficeDocument(bytes, limits);
  if (!read.ok) throw new Error(`refusé : ${read.reason}`);
  return read.restriction;
}

/** Une fiche dont les paramètres portent `protection`. */
const withDocument = (document: string) => fiche({ document });
const withWrite = (write: string) => fiche({ write });

/** Une entrée dont les octets compressés ne se décompressent pas. */
const POISON = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

describe("deux fiches jumelles, l'une modifiable et l'autre restreinte", () => {
  const modifiable = fiche();
  const restreinte = fiche({ document: FICHE_READ_ONLY });

  test("elles s'affichent à l'identique : même corps, mêmes styles, seule la partie de paramètres diffère", async () => {
    const left = openZip(modifiable, LIMITS);
    const right = openZip(restreinte, LIMITS);
    expect(left.names).toEqual(right.names);
    const differ = left.names.filter(
      (name) =>
        sha256(left.read(name) ?? new Uint8Array()) !==
        sha256(right.read(name) ?? new Uint8Array()),
    );
    expect(differ).toEqual(["word/settings.xml"]);
    const a = await extractOfficeText(modifiable);
    const b = await extractOfficeText(restreinte);
    if (!a.ok || !b.ok) throw new Error("refusé");
    expect(a.value.text).toBe(b.value.text);
    expect(a.value.text).toContain("# Fiche 12 : subvention de fonctionnement");
    expect(a.value.text).toContain("| DOS-2026-0012 | 4 500 € |");
    // La lecture reste permise : la restriction ne retire rien au texte.
    expect(a.value.restriction).toEqual({ state: "none" });
    expect(b.value.restriction).toEqual({
      state: "active",
      kinds: ["read-only"],
    });
  });

  test("la modifiable permet sa copie modifiée, la restreinte la suspend avec un motif lisible", async () => {
    const permise = await verifierAvantCopieModifiee(modifiable);
    const suspendue = await verifierAvantCopieModifiee(restreinte);
    expect(permise.decision).toEqual({
      copie: "permise",
      cause: "aucune-restriction",
      motif:
        "Copie modifiée permise : ce document Word ne déclare aucune restriction de modification.",
    });
    expect(suspendue.decision).toEqual({
      copie: "suspendue",
      cause: "restriction-active",
      motif:
        "Copie modifiée suspendue : ce document Word est protégé contre la modification (lecture seule imposée). Il peut être lu. Le document n'est pas modifié, et sa protection n'est pas retirée.",
    });
    // Le texte de la restreinte est rendu avec la décision : la lecture reste utile.
    expect(suspendue.lecture.ok && suspendue.lecture.value.text).toContain(
      "DOS-2026-0012",
    );
  });

  test("le modèle qui lit la restreinte apprend sa restriction, hors de l'enveloppe ; la modifiable n'a pas de note", async () => {
    const a = await extractOfficeText(modifiable);
    const b = await extractOfficeText(restreinte);
    if (!a.ok || !b.ok) throw new Error("refusé");
    expect(officeCutNote(a.value)).toBe("");
    const note = officeCutNote(b.value);
    expect(note).toBe(
      "[Ce document Word porte une restriction de modification : lecture seule imposée. Il peut être lu et cité. Une version modifiée doit respecter cette restriction : si une demande la dépasse, dites-le, et proposez d'en demander une version modifiable à son auteur. Sa protection n'est jamais retirée.]",
    );
  });

  test("la vérification ne touche pas aux originaux", async () => {
    const before = [sha256(modifiable), sha256(restreinte)];
    await verifierAvantCopieModifiee(modifiable);
    await verifierAvantCopieModifiee(restreinte);
    expect([sha256(modifiable), sha256(restreinte)]).toEqual(before);
  });
});

describe("la protection du document (w:documentProtection)", () => {
  test.each([
    ['w:edit="readOnly" w:enforcement="1"', ["read-only"]],
    ['w:edit="readOnly" w:enforcement="true"', ["read-only"]],
    ['w:edit="readOnly" w:enforcement="on"', ["read-only"]],
    ['w:edit="comments" w:enforcement="1"', ["comments"]],
    ['w:edit="trackedChanges" w:enforcement="1"', ["tracked-changes"]],
    ['w:edit="forms" w:enforcement="1"', ["forms"]],
    ['w:formatting="1" w:enforcement="1"', ["formatting"]],
    [
      'w:edit="readOnly" w:formatting="1" w:enforcement="1"',
      ["read-only", "formatting"],
    ],
    // Une empreinte de mot de passe ne change rien à l'état : seule sa présence se lit ailleurs.
    [
      'w:edit="readOnly" w:enforcement="1" w:cryptProviderType="rsaAES" w:cryptAlgorithmClass="hash" w:cryptAlgorithmType="typeAny" w:cryptAlgorithmSid="14" w:cryptSpinCount="100000" w:hash="ZmFjdGljZQ==" w:salt="c2VsIGZhY3RpY2U="',
      ["read-only"],
    ],
  ])("appliquée : %s", (attributes, kinds) => {
    expect(
      restrictionOf(withDocument(`<w:documentProtection ${attributes}/>`)),
    ).toEqual({ state: "active", kinds: kinds as RestrictionKind[] });
  });

  test.each([
    'w:edit="readOnly" w:enforcement="0"',
    'w:edit="readOnly" w:enforcement="false"',
    'w:edit="readOnly" w:enforcement="off"',
    'w:edit="comments" w:formatting="1" w:enforcement="0"',
    'w:edit="none" w:enforcement="1"',
    'w:edit="none"',
  ])("explicitement inactive : %s", (attributes) => {
    expect(
      restrictionOf(withDocument(`<w:documentProtection ${attributes}/>`)),
    ).toEqual({ state: "inactive" });
  });

  test.each([
    ['w:edit="readOnly"', "enforcement-missing"],
    ['w:formatting="1"', "enforcement-missing"],
    ["", "enforcement-missing"],
    ['w:enforcement="1"', "edit-missing"],
    ['w:edit="readOnly" w:enforcement="yes"', "value-unknown"],
    ['w:edit="lectureSeule" w:enforcement="1"', "value-unknown"],
    [
      'w:edit="readOnly" w:formatting="peut-être" w:enforcement="1"',
      "value-unknown",
    ],
    // ST_OnOff tient compte de la casse : « TRUE » n'est pas une valeur de la norme.
    ['w:edit="readOnly" w:enforcement="TRUE"', "value-unknown"],
    // Même une protection dite inactive : la valeur inventée l'emporte, faute de savoir la lire.
    ['w:edit="inventé" w:enforcement="0"', "value-unknown"],
  ])("indéterminée : %s", (attributes, doubt) => {
    expect(
      restrictionOf(withDocument(`<w:documentProtection ${attributes}/>`)),
    ).toEqual({ state: "unknown", doubt: doubt as RestrictionDoubt });
  });
});

describe("la protection en écriture et la lecture seule recommandée (w:writeProtection)", () => {
  test.each([
    [
      'w:algorithmName="SHA-512" w:hashValue="ZmFjdGljZQ==" w:saltValue="c2Vs" w:spinCount="100000"',
      ["write-password"],
    ],
    [
      'w:cryptProviderType="rsaAES" w:hash="ZmFjdGljZQ==" w:salt="c2Vs"',
      ["write-password"],
    ],
    // Ni mot de passe ni recommandation : la norme fait quand même demander un mot de passe.
    ["", ["write-password"]],
    ['w:recommended="1"', ["read-only-recommended"]],
    ['w:recommended="true"', ["read-only-recommended"]],
    [
      'w:recommended="1" w:algorithmName="SHA-512" w:hashValue="ZmFjdGljZQ==" w:saltValue="c2Vs" w:spinCount="100000"',
      ["write-password", "read-only-recommended"],
    ],
    ['w:recommended="0" w:hashValue="ZmFjdGljZQ=="', ["write-password"]],
  ])("active : %s", (attributes, kinds) => {
    expect(
      restrictionOf(withWrite(`<w:writeProtection ${attributes}/>`)),
    ).toEqual({ state: "active", kinds: kinds as RestrictionKind[] });
  });

  test("explicitement inactive : recommandation fausse, sans mot de passe", () => {
    expect(
      restrictionOf(withWrite('<w:writeProtection w:recommended="0"/>')),
    ).toEqual({ state: "inactive" });
  });

  test("indéterminée : une recommandation hors de la norme", () => {
    expect(
      restrictionOf(
        withWrite('<w:writeProtection w:recommended="peut-être"/>'),
      ),
    ).toEqual({ state: "unknown", doubt: "value-unknown" });
  });
});

describe("plusieurs protections, et l'ordre de ce qui l'emporte", () => {
  test("une restriction active l'emporte sur une protection inactive, et les sortes se réunissent", () => {
    expect(
      restrictionOf(
        fiche({
          write: '<w:writeProtection w:recommended="1"/>',
          document:
            '<w:documentProtection w:edit="readOnly" w:enforcement="0"/>',
        }),
      ),
    ).toEqual({ state: "active", kinds: ["read-only-recommended"] });
    expect(
      restrictionOf(
        fiche({
          write: '<w:writeProtection w:recommended="1"/>',
          document:
            '<w:documentProtection w:edit="comments" w:enforcement="1"/>',
        }),
      ),
    ).toEqual({
      state: "active",
      kinds: ["comments", "read-only-recommended"],
    });
  });

  test("deux protections du document, même inactives, laissent un doute", () => {
    expect(
      restrictionOf(
        withDocument(
          '<w:documentProtection w:edit="readOnly" w:enforcement="0"/><w:documentProtection w:edit="none"/>',
        ),
      ),
    ).toEqual({ state: "unknown", doubt: "protection-duplicated" });
  });

  test("un doute l'emporte sur une protection inactive", () => {
    expect(
      restrictionOf(
        fiche({
          write: '<w:writeProtection w:recommended="0"/>',
          document: '<w:documentProtection w:edit="readOnly"/>',
        }),
      ),
    ).toEqual({ state: "unknown", doubt: "enforcement-missing" });
  });
});

describe("la partie de paramètres : où elle est, et quand on ne peut pas la lire", () => {
  test("pas de paramètres du tout : aucune protection, comme le dit la norme", () => {
    expect(restrictionOf(docx(wp("x")))).toEqual({ state: "none" });
  });

  test("des paramètres sans protection : aucune", () => {
    expect(restrictionOf(fiche())).toEqual({ state: "none" });
  });

  test("les préfixes que l'auteur a choisis ne changent rien, et l'espace de noms strict se lit aussi", () => {
    const prefixed = docx(wp("x"), {
      settings: `<x:documentProtection xmlns:x="${W}" x:edit="readOnly" x:enforcement="1"/>`,
    });
    expect(restrictionOf(prefixed)).toEqual({
      state: "active",
      kinds: ["read-only"],
    });
    const strict = docx(wp("x"), {
      relationships: `<Relationship Id="rIdS" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/settings" Target="reglages.xml"/>`,
      files: [
        {
          name: "word/reglages.xml",
          data: '<s:settings xmlns:s="http://purl.oclc.org/ooxml/wordprocessingml/main"><s:documentProtection s:edit="forms" s:enforcement="true"/></s:settings>',
        },
      ],
    });
    expect(restrictionOf(strict)).toEqual({
      state: "active",
      kinds: ["forms"],
    });
  });

  test("une racine dans un autre espace de noms : ses protections ne se reconnaîtraient pas, doute", () => {
    const impostor = docx(wp("x"), {
      relationships: `<Relationship Id="rIdS" Type="${REL}/settings" Target="settings.xml"/>`,
      files: [
        {
          name: "word/settings.xml",
          data: '<w:settings xmlns:w="urn:autre"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>',
        },
      ],
    });
    expect(restrictionOf(impostor)).toEqual({
      state: "unknown",
      doubt: "settings-unreadable",
    });
  });

  test("une relation vers une partie absente, ou vers une entrée qui n'est pas du XML : doute", () => {
    const missing = docx(wp("x"), {
      relationships: `<Relationship Id="rIdS" Type="${REL}/settings" Target="settings.xml"/>`,
    });
    expect(restrictionOf(missing)).toEqual({
      state: "unknown",
      doubt: "settings-missing",
    });
    const binary = docx(wp("x"), {
      relationships: `<Relationship Id="rIdS" Type="${REL}/settings" Target="settings.bin"/>`,
      files: [{ name: "word/settings.bin", data: "<w:settings/>" }],
    });
    expect(restrictionOf(binary)).toEqual({
      state: "unknown",
      doubt: "settings-unreadable",
    });
  });

  test("deux relations de paramètres : doute", () => {
    const twice = docx(wp("x"), {
      settings: "",
      relationships: `<Relationship Id="rIdT" Type="${REL}/settings" Target="settings.xml"/>`,
    });
    expect(restrictionOf(twice)).toEqual({
      state: "unknown",
      doubt: "settings-duplicated",
    });
  });

  test("des paramètres que rien ne relie au document : doute, un autre logiciel pourrait les lire", () => {
    const orphan = docx(wp("x"), {
      files: [
        {
          name: "word/settings.xml",
          data: `<w:settings xmlns:w="${W}"><w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>`,
        },
      ],
    });
    expect(restrictionOf(orphan)).toEqual({
      state: "unknown",
      doubt: "settings-unlinked",
    });
  });

  test("une relation déclarée externe n'est jamais suivie : la protection n'est pas cherchée ailleurs", () => {
    const external = docx(wp("x"), {
      relationships: `<Relationship Id="rIdS" Type="${REL}/settings" Target="https://exemple.invalid/settings.xml" TargetMode="External"/>`,
    });
    expect(restrictionOf(external)).toEqual({ state: "none" });
  });

  test("une partie de paramètres abîmée : doute, et le texte reste lu", () => {
    const poisoned = docx(FICHE_BODY, {
      styles: WORD_STYLES,
      relationships: `<Relationship Id="rIdS" Type="${REL}/settings" Target="settings.xml"/>`,
      files: [{ name: "word/settings.xml", data: "", raw: POISON }],
    });
    const read = readOfficeDocument(poisoned, LIMITS);
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(read.text).toContain("DOS-2026-0012");
    expect(read.restriction).toEqual({
      state: "unknown",
      doubt: "settings-unreadable",
    });
  });

  test("les mêmes bornes que le reste du document : des paramètres qui dépassent le budget de décompression laissent un doute, pas une absence", () => {
    // Des paramètres gonflés de révisions (`w:rsid`), comme en écrit Word, au-delà du budget qui
    // reste après le texte. La protection est bien là : elle n'est pas lue, et ne vaut pas absence.
    const padding = Array.from(
      { length: 4_000 },
      (_, index) =>
        `<w:rsid w:val="00${index.toString(16).padStart(6, "0")}"/>`,
    ).join("");
    const bulky = fiche({
      document: `${FICHE_READ_ONLY}<w:rsids>${padding}</w:rsids>`,
    });
    const tight: OfficeLimits = { ...LIMITS, maxTotalBytes: 30_000 };
    const read = readOfficeDocument(bulky, tight);
    if (!read.ok) throw new Error(`refusé : ${read.reason}`);
    expect(read.text).toContain("DOS-2026-0012");
    expect(read.restriction).toEqual({
      state: "unknown",
      doubt: "settings-unreadable",
    });
    // Le même budget suffit à la fiche sans ses révisions : c'est bien la borne qui a joué.
    expect(restrictionOf(fiche({ document: FICHE_READ_ONLY }), tight)).toEqual({
      state: "active",
      kinds: ["read-only"],
    });
  });

  test("seul un document Word a cet état : un OpenDocument ou un classeur ne le porte pas", () => {
    const text = readOfficeDocument(odt("<text:p>x</text:p>"), LIMITS);
    const sheet = readOfficeDocument(
      xlsx([
        {
          name: "Feuille",
          rows: '<row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row>',
        },
      ]),
      LIMITS,
    );
    expect(text.ok && "restriction" in text).toBe(false);
    expect(sheet.ok && "restriction" in sheet).toBe(false);
  });
});

describe("ce que le serveur croit de l'enfant", () => {
  test("une restriction absente, inventée ou glissée en texte devient un doute, jamais « aucune » ; le texte reste lu", async () => {
    const extract = createOfficeExtractor(
      { maxCharacters: 1_000 },
      child("office-children", "liar"),
    );
    for (const lie of [
      "restrictionMissing",
      "restrictionState",
      "restrictionKind",
      "restrictionKindsEmpty",
      "restrictionDoubt",
    ]) {
      const read = await extract(
        new TextEncoder().encode(`PK\u0003\u0004lie:${lie}`),
      );
      expect({
        lie,
        text: read.ok && read.value.text,
        restriction: read.ok && read.value.restriction,
      }).toEqual({
        lie,
        text: "x",
        restriction: { state: "unknown", doubt: "unverified" },
      });
      expect((await decisionCopieModifiee(read)).copie).toBe("suspendue");
    }
  });

  test("une restriction annoncée pour un classeur n'est pas reprise : le format décide", async () => {
    const extract = createOfficeExtractor(
      { maxCharacters: 1_000 },
      child("office-children", "liar"),
    );
    const read = await extract(
      new TextEncoder().encode("PK\u0003\u0004lie:restrictionOnSheet"),
    );
    if (!read.ok) throw new Error("refusé");
    expect(read.value.restriction).toBeUndefined();
    expect((await decisionCopieModifiee(read)).cause).toBe(
      "format-non-verifie",
    );
  });

  test("checkedRestriction : seuls des codes connus passent, rangés dans l'ordre et sans doublon", () => {
    expect(
      checkedRestriction({
        state: "active",
        kinds: ["read-only-recommended", "read-only"],
        extra: "ignoré",
      }),
    ).toEqual({
      state: "active",
      kinds: ["read-only", "read-only-recommended"],
    });
    expect(
      checkedRestriction({
        state: "active",
        kinds: ["read-only", "read-only"],
      }),
    ).toEqual({ state: "unknown", doubt: "unverified" });
    for (const value of [null, undefined, "none", 1, [], { state: "none " }])
      expect(checkedRestriction(value)).toEqual({
        state: "unknown",
        doubt: "unverified",
      });
    for (const doubt of RESTRICTION_DOUBTS)
      expect(checkedRestriction({ state: "unknown", doubt })).toEqual({
        state: "unknown",
        doubt,
      });
  });
});

describe("la décision avant une copie modifiée", () => {
  const ok = (restriction: WordEditRestriction): OfficeExtraction => ({
    ok: true,
    value: { text: "x", format: "docx", truncated: false, restriction },
  });

  test("permise seulement sans restriction ou avec une protection explicitement inactive", async () => {
    expect((await decisionCopieModifiee(ok({ state: "none" }))).copie).toBe(
      "permise",
    );
    expect(await decisionCopieModifiee(ok({ state: "inactive" }))).toEqual({
      copie: "permise",
      cause: "restriction-inactive",
      motif:
        "Copie modifiée permise : ce document Word déclare une restriction de modification, explicitement inactive.",
    });
    for (const kind of RESTRICTION_KINDS)
      expect(
        (await decisionCopieModifiee(ok({ state: "active", kinds: [kind] })))
          .copie,
      ).toBe("suspendue");
    for (const doubt of RESTRICTION_DOUBTS)
      expect(
        await decisionCopieModifiee(ok({ state: "unknown", doubt })),
      ).toEqual({
        copie: "suspendue",
        cause: "restriction-indeterminee",
        motif: expect.stringContaining(
          "Copie modifiée suspendue : la restriction de modification de ce document Word n'a pas pu être vérifiée (",
        ),
      });
  });

  test("un document Word lu sans restriction (lecteur injecté, lecture gardée d'avant) laisse un doute", async () => {
    expect(
      await decisionCopieModifiee({
        ok: true,
        value: { text: "x", format: "docx", truncated: false },
      }),
    ).toEqual({
      copie: "suspendue",
      cause: "restriction-indeterminee",
      motif:
        "Copie modifiée suspendue : la restriction de modification de ce document Word n'a pas pu être vérifiée (la réponse du lecteur n'a pas pu être revérifiée). Il peut être lu. Rien n'en est modifié tant qu'elle ne l'est pas.",
    });
  });

  test("le motif dit chaque restriction active, en français", async () => {
    expect(
      (
        await decisionCopieModifiee(
          ok({
            state: "active",
            kinds: ["comments", "formatting", "write-password"],
          }),
        )
      ).motif,
    ).toBe(
      "Copie modifiée suspendue : ce document Word est protégé contre la modification (seuls les commentaires y sont permis, sa mise en forme est limitée aux styles permis et un mot de passe est demandé pour le modifier). Il peut être lu. Le document n'est pas modifié, et sa protection n'est pas retirée.",
    );
    expect(
      (
        await decisionCopieModifiee(
          ok({ state: "unknown", doubt: "enforcement-missing" }),
        )
      ).motif,
    ).toBe(
      "Copie modifiée suspendue : la restriction de modification de ce document Word n'a pas pu être vérifiée (sa protection ne dit pas si elle est appliquée). Il peut être lu. Rien n'en est modifié tant qu'elle ne l'est pas.",
    );
  });

  test("tout refus de lecture suspend : une vérification qui n'a pas eu lieu ne vaut pas absence de restriction", async () => {
    const reasons: OfficeRefusal[] = [
      "too-large",
      "not-office",
      "legacy",
      "encrypted",
      "unzipped-too-large",
      "malformed",
      "timeout",
      "memory",
      "busy",
      "failed",
      "unconfined",
    ];
    for (const reason of reasons) {
      const decision = await decisionCopieModifiee({ ok: false, reason });
      expect({ reason, copie: decision.copie, cause: decision.cause }).toEqual({
        reason,
        copie: "suspendue",
        cause: "lecture-impossible",
      });
      expect(decision.motif).toStartWith(
        "Copie modifiée suspendue : le fichier n'a pas pu être lu, donc sa restriction de modification n'a pas pu être vérifiée (",
      );
    }
  });

  test("un OpenDocument ou un classeur suspend : leur restriction n'est pas vérifiée", async () => {
    const texte = await verifierAvantCopieModifiee(odt("<text:p>x</text:p>"));
    expect(texte.decision).toEqual({
      copie: "suspendue",
      cause: "format-non-verifie",
      motif:
        "Copie modifiée suspendue : la restriction de modification n'est vérifiée que pour un document Word (.docx), et ce fichier est un document OpenDocument. Ce document peut être lu ; sa copie modifiée reste à préparer à la main.",
    });
    const classeur = await decisionCopieModifiee({
      ok: true,
      value: { text: "x", format: "xlsx", truncated: false },
    });
    expect(classeur.motif).toContain(
      "ce fichier est un classeur Excel. Ce classeur peut être lu",
    );
  });
});

describe("la note du modèle", () => {
  test("vide sans restriction active : un doute ne charge pas chaque lecture d'une note", () => {
    expect(restrictionNote({ state: "none" })).toBe("");
    expect(restrictionNote({ state: "inactive" })).toBe("");
    expect(restrictionNote({ state: "unknown", doubt: "edit-missing" })).toBe(
      "",
    );
  });

  test("après la note de coupe, quand le document est aussi coupé", async () => {
    const long = fiche({ document: FICHE_READ_ONLY });
    const read = await createOfficeExtractor({ maxCharacters: 20 })(long);
    if (!read.ok) throw new Error("refusé");
    const note = officeCutNote(read.value, { maxCharacters: 20 });
    const [cut, rights] = note.split("\n\n");
    expect(cut).toStartWith("[Document coupé : limite de 20 caractères");
    expect(rights).toStartWith(
      "[Ce document Word porte une restriction de modification : lecture seule imposée.",
    );
  });
});

describe("un document protégé lu par un connecteur", () => {
  test("la restriction suit le texte dans la note, hors du texte que l'enveloppe recevra", async () => {
    const result = await officeToolResult({
      response: new Response(
        new Uint8Array(fiche({ document: FICHE_READ_ONLY })),
      ),
      head: "fiche-12.docx",
      name: "fiche-12.docx",
      reader: "personne-1",
      source: "Fichiers",
      claimsSpreadsheet: false,
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("DOS-2026-0012");
    expect(result.text).not.toContain("restriction de modification");
    expect(result.note).toStartWith(
      "[Ce document Word porte une restriction de modification : lecture seule imposée.",
    );
  });

  test("un document protégé sans texte se dit toujours sans texte", async () => {
    const result = await officeToolResult({
      response: new Response(
        new Uint8Array(docx("<w:p/>", { settings: FICHE_READ_ONLY })),
      ),
      head: "vide.docx",
      name: "vide.docx",
      reader: "personne-1",
      source: "Fichiers",
      claimsSpreadsheet: false,
    });
    expect(result.text).toContain("Ce document ne contient aucun texte.");
    expect(result.note).toContain("lecture seule imposée");
  });
});

describe("un document protégé joint à la conversation", () => {
  test("vide, il dit quand même sa restriction, après la phrase qui dit qu'il est vide", async () => {
    const id = randomUUID();
    const [part] = (await resolveAttachmentParts(
      [
        {
          type: "document",
          source: {
            type: "url",
            value: `/api/attachments/${id}`,
            mimeType: DOCX_MIME,
          },
          metadata: { attachmentId: id, filename: "vide.docx" },
        },
      ],
      async () => ({
        mimeType: DOCX_MIME,
        name: "vide.docx",
        bytes: Buffer.from(docx("<w:p/>", { settings: FICHE_READ_ONLY })),
      }),
      "fail",
    )) as Array<{ type: string; text: string }>;
    expect(part.text).toStartWith(
      "Document Word joint « vide.docx » : il ne contient aucun texte.\n\n[Ce document Word porte une restriction de modification : lecture seule imposée.",
    );
  });
});

describe("interruption et reprise", () => {
  /**
   * Le traitement par lot n'existe pas encore (#1059, spec 20) : ce test joue ce qu'il fera de la
   * vérification, fichier par fichier, avec une copie écrite à côté des originaux quand elle est
   * permise. Il prouve ce qui revient à la vérification : une vérification interrompue suspend,
   * une reprise redécide sur les mêmes octets, la fiche protégée n'a jamais de copie modifiée et les
   * originaux restent identiques.
   */
  test(
    "après une vérification tuée en route, puis une passe arrêtée entre deux fiches, la reprise donne les mêmes décisions qu'une passe d'un trait",
    async () => {
      const dossier = mkdtempSync(join(tmpdir(), "escouade-1077-"));
      try {
        const originaux = {
          "fiche-11.docx": fiche(),
          "fiche-12.docx": fiche({ document: FICHE_READ_ONLY }),
        };
        for (const [nom, octets] of Object.entries(originaux))
          writeFileSync(join(dossier, nom), octets);
        const empreintes = () =>
          Object.keys(originaux).map((nom) =>
            sha256(readFileSync(join(dossier, nom))),
          );
        const avant = empreintes();
        const copies = new Set<string>();
        const bilan = new Map<string, DecisionCopieModifiee>();

        const passe = async (
          extract: typeof extractOfficeText,
          arretApres = Number.POSITIVE_INFINITY,
        ) => {
          let traites = 0;
          for (const nom of Object.keys(originaux)) {
            // Une copie déjà préparée ne se refait pas ; une suspension se revérifie.
            if (bilan.get(nom)?.copie === "permise") continue;
            if (traites >= arretApres) return;
            traites++;
            const { decision } = await verifierAvantCopieModifiee(
              readFileSync(join(dossier, nom)),
              { extract },
            );
            bilan.set(nom, decision);
            if (decision.copie === "permise") {
              const copie = join(dossier, `${nom}.copie`);
              writeFileSync(copie, readFileSync(join(dossier, nom)));
              copies.add(nom);
            }
          }
        };

        // 1. La vérification elle-même est interrompue : l'enfant ne répond pas et il est tué.
        await passe(
          createOfficeExtractor(
            { timeoutMs: 300 },
            child("pdf-children", "silent"),
          ),
        );
        expect([...bilan.values()].map((d) => [d.copie, d.cause])).toEqual([
          ["suspendue", "lecture-impossible"],
          ["suspendue", "lecture-impossible"],
        ]);
        expect(copies.size).toBe(0);

        // 2. Une passe arrêtée après la première fiche.
        await passe(extractOfficeText, 1);
        expect(bilan.get("fiche-11.docx")?.copie).toBe("permise");
        expect(bilan.get("fiche-12.docx")?.cause).toBe("lecture-impossible");

        // 3. La reprise.
        await passe(extractOfficeText);

        // Une passe d'un trait, sans interruption, sur les mêmes originaux.
        const dUnTrait = await Promise.all(
          Object.keys(originaux).map(
            async (nom): Promise<[string, DecisionCopieModifiee]> => [
              nom,
              (
                await verifierAvantCopieModifiee(
                  readFileSync(join(dossier, nom)),
                )
              ).decision,
            ],
          ),
        );
        expect([...bilan.entries()]).toEqual(dUnTrait);
        expect(bilan.size).toBe(2);
        expect([...copies]).toEqual(["fiche-11.docx"]);
        expect(bilan.get("fiche-12.docx")).toEqual({
          copie: "suspendue",
          cause: "restriction-active",
          motif: expect.stringContaining("lecture seule imposée"),
        });
        expect(empreintes()).toEqual(avant);
      } finally {
        rmSync(dossier, { recursive: true, force: true });
      }
    },
    { timeout: 15_000 },
  );
});

describe("« Marqué comme final » (#1719)", () => {
  const vrai = customProperty("_MarkAsFinal", "<vt:bool>true</vt:bool>");
  const avec = (properties: string) =>
    ficheMarqueeFinale(customProperties(properties));
  const active: WordEditRestriction = {
    state: "active",
    kinds: ["marked-final"],
  };
  const illisibles: WordEditRestriction = {
    state: "unknown",
    doubt: "custom-properties-unreadable",
  };

  test("une fiche marquée comme final porte une restriction active ; sa jumelle non marquée aucune", () => {
    expect(restrictionOf(ficheMarqueeFinale())).toEqual(active);
    expect(restrictionOf(fiche())).toEqual({ state: "none" });
  });

  test("lue par le lecteur isolé, elle se lit comme sa jumelle, et dit sa restriction", async () => {
    const marquee = await extractOfficeText(ficheMarqueeFinale());
    const jumelle = await extractOfficeText(fiche());
    if (!marquee.ok || !jumelle.ok) throw new Error("lecture refusée");
    expect(marquee.value.text).toBe(jumelle.value.text);
    expect(marquee.value.restriction).toEqual(active);
    expect(jumelle.value.restriction).toEqual({ state: "none" });
  });

  test.each([
    ["<vt:bool>true</vt:bool>"],
    ["<vt:bool>1</vt:bool>"],
    ["<vt:bool> true </vt:bool>"],
  ])("vraie : %s", (value) => {
    expect(restrictionOf(avec(customProperty("_MarkAsFinal", value)))).toEqual(
      active,
    );
  });

  test.each([["<vt:bool>false</vt:bool>"], ["<vt:bool>0</vt:bool>"]])(
    "explicitement inactive : %s",
    (value) => {
      expect(
        restrictionOf(avec(customProperty("_MarkAsFinal", value))),
      ).toEqual({ state: "inactive" });
    },
  );

  test.each([
    ["<vt:bool>TRUE</vt:bool>"],
    ["<vt:bool>oui</vt:bool>"],
    ["<vt:bool></vt:bool>"],
    ["<vt:lpwstr>true</vt:lpwstr>"],
    [""],
  ])(
    "indéterminée : une valeur hors de la norme ou d'un autre type, %s",
    (value) => {
      expect(
        restrictionOf(avec(customProperty("_MarkAsFinal", value))),
      ).toEqual({ state: "unknown", doubt: "value-unknown" });
    },
  );

  test("d'autres propriétés, sans _MarkAsFinal : aucune restriction ; un nom voisin ne compte pas", () => {
    expect(
      restrictionOf(
        avec(
          customProperty("Service", "<vt:lpwstr>fictif</vt:lpwstr>") +
            customProperty("_markasfinal", "<vt:bool>true</vt:bool>", 3) +
            customProperty("MarkAsFinal", "<vt:bool>true</vt:bool>", 4),
        ),
      ),
    ).toEqual({ state: "none" });
  });

  test("deux _MarkAsFinal : une vraie l'emporte ; deux fausses laissent un doute", () => {
    const faux = (pid: number) =>
      customProperty("_MarkAsFinal", "<vt:bool>false</vt:bool>", pid);
    expect(
      restrictionOf(
        avec(
          faux(2) +
            customProperty("_MarkAsFinal", "<vt:bool>true</vt:bool>", 3),
        ),
      ),
    ).toEqual(active);
    expect(restrictionOf(avec(faux(2) + faux(3)))).toEqual({
      state: "unknown",
      doubt: "protection-duplicated",
    });
  });

  test("les préfixes choisis ne changent rien, et l'espace de noms strict se lit aussi", () => {
    expect(
      restrictionOf(
        ficheMarqueeFinale(
          '<?xml version="1.0"?><cp:Properties xmlns:cp="http://purl.oclc.org/ooxml/officeDocument/customProperties" xmlns:t="http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes"><cp:property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="_MarkAsFinal"><t:bool>true</t:bool></cp:property></cp:Properties>',
          '<Relationship Id="rId4" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/customProperties" Target="/docProps/custom.xml"/>',
        ),
      ),
    ).toEqual(active);
  });

  test("une racine d'un autre espace de noms : doute, _MarkAsFinal ne s'y reconnaîtrait pas", () => {
    expect(
      restrictionOf(
        ficheMarqueeFinale(
          `<?xml version="1.0"?><Properties xmlns="urn:fictif:proprietes" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${vrai}</Properties>`,
        ),
      ),
    ).toEqual(illisibles);
  });

  test("une relation vers une partie absente, deux relations, une partie abîmée : doute, et le texte reste lu", () => {
    const absente = docx(FICHE_BODY, {
      styles: WORD_STYLES,
      settings: ficheSettings(),
      packageRelationships: CUSTOM_PROPERTIES_RELATION,
    });
    expect(restrictionOf(absente)).toEqual(illisibles);
    expect(
      restrictionOf(
        ficheMarqueeFinale(
          customProperties(""),
          CUSTOM_PROPERTIES_RELATION +
            CUSTOM_PROPERTIES_RELATION.replace("rId4", "rId5"),
        ),
      ),
    ).toEqual(illisibles);
    const abimee = docx(FICHE_BODY, {
      styles: WORD_STYLES,
      settings: ficheSettings(),
      packageRelationships: CUSTOM_PROPERTIES_RELATION,
      files: [{ name: "docProps/custom.xml", data: "", raw: POISON }],
    });
    const lue = readOfficeDocument(abimee, LIMITS);
    if (!lue.ok) throw new Error(`refusé : ${lue.reason}`);
    expect(lue.restriction).toEqual(illisibles);
    expect(lue.text).toContain("Fiche 12 : subvention de fonctionnement");
  });

  test("des propriétés que rien ne relie, ou reliées en externe, qui portent un _MarkAsFinal non faux : doute, un autre outil pourrait les lire (#1077)", () => {
    const nonReliees: WordEditRestriction = {
      state: "unknown",
      doubt: "custom-properties-unlinked",
    };
    const externe = CUSTOM_PROPERTIES_RELATION.replace(
      "/>",
      ' TargetMode="External"/>',
    );
    for (const relation of ["", externe]) {
      expect(restrictionOf(ficheMarqueeFinale(undefined, relation))).toEqual(
        nonReliees,
      );
      expect(
        restrictionOf(
          ficheMarqueeFinale(
            customProperties(
              customProperty("_MarkAsFinal", "<vt:bool>oui</vt:bool>"),
            ),
            relation,
          ),
        ),
      ).toEqual(nonReliees);
    }
  });

  test("des propriétés que rien ne relie, sans _MarkAsFinal ou avec un _MarkAsFinal faux : aucune restriction, un document ordinaire n'est pas écarté", () => {
    for (const properties of [
      customProperty("Service", "<vt:lpwstr>fictif</vt:lpwstr>"),
      customProperty("_MarkAsFinal", "<vt:bool>false</vt:bool>"),
    ])
      expect(
        restrictionOf(ficheMarqueeFinale(customProperties(properties), "")),
      ).toEqual({ state: "none" });
  });

  test("avec une protection des paramètres, les deux restrictions se réunissent", () => {
    const deux = docx(FICHE_BODY, {
      styles: WORD_STYLES,
      settings: ficheSettings({ document: FICHE_READ_ONLY }),
      packageRelationships: CUSTOM_PROPERTIES_RELATION,
      files: [{ name: "docProps/custom.xml", data: customProperties(vrai) }],
    });
    expect(restrictionOf(deux)).toEqual({
      state: "active",
      kinds: ["read-only", "marked-final"],
    });
  });

  test("la copie modifiée est suspendue avec un motif lisible, et la note le dit au modèle ; la jumelle reste permise", async () => {
    const { decision } = await verifierAvantCopieModifiee(ficheMarqueeFinale());
    expect(decision).toEqual({
      copie: "suspendue",
      cause: "restriction-active",
      motif:
        "Copie modifiée suspendue : ce document Word est protégé contre la modification (son auteur l'a marqué comme final). Il peut être lu. Le document n'est pas modifié, et sa protection n'est pas retirée.",
    });
    expect(restrictionNote(active)).toContain(
      "Ce document Word porte une restriction de modification : son auteur l'a marqué comme final.",
    );
    expect((await verifierAvantCopieModifiee(fiche())).decision.copie).toBe(
      "permise",
    );
  });

  test("l'inventaire du lot écarte la fiche marquée, et garde sa jumelle à traiter", async () => {
    const inventaire = await inventaireAvantTraitement({
      documents: [
        { nom: "fiche-11.docx", source: sourceModifiable(fiche()) },
        {
          nom: "fiche-12.docx",
          source: sourceModifiable(ficheMarqueeFinale()),
        },
      ],
      table: [
        { document: "fiche-11.docx", numero: "DOS-2026-0011" },
        { document: "fiche-12.docx", numero: "DOS-2026-0012" },
      ],
      mention: "Ce projet est cofinancé par l'Union européenne.",
    });
    expect(
      inventaire.decisions.map((decision) => [decision.nom, decision.statut]),
    ).toEqual([
      ["fiche-11.docx", "a-traiter"],
      ["fiche-12.docx", "ecarte"],
    ]);
    const ecartee = inventaire.decisions[1];
    expect(ecartee?.statut === "ecarte" ? ecartee.motif : undefined).toBe(
      "copie-suspendue",
    );
    expect(recapitulatifTexte(inventaire)).toContain(
      "- fiche-12.docx : Écarté. Copie modifiée suspendue : ce document Word est protégé contre la modification (son auteur l'a marqué comme final).",
    );
  });
});
