// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571, #1408) : des fichiers fictifs enregistrés par un vrai logiciel de bureautique,
 * lus par le vrai processus enfant. Les fixtures écrites par programme (`fixtures/office.ts`)
 * suivent les normes ; ceux-ci ont la forme qu'un logiciel leur donne (styles automatiques,
 * répétitions, extensions `loext:` et `calcext:`, vignette, réglages), celle des fichiers que les
 * agents joignent vraiment.
 *
 * Leur provenance, et la commande qui les refait : `fixtures/office/PROVENANCE.md`. Chacun est
 * vérifié deux fois : ce que le lecteur en rend, mot pour mot, et ce qu'il porte d'une personne ou
 * d'un poste (rien : aucun nom, aucun compte, aucun chemin local), car le dépôt est public et une
 * poussée ne se reprend pas.
 *
 * Les fichiers de Word et d'Excel (#1406) prendront place ici, sous les mêmes vérifications.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractOfficeText } from "../src/documents/office-text";
import { openZip } from "../src/documents/zip-archive";

const real = (name: string) =>
  new Uint8Array(
    readFileSync(join(import.meta.dir, "fixtures", "office", name)),
  );

async function textOf(bytes: Uint8Array): Promise<string> {
  const read = await extractOfficeText(bytes);
  if (!read.ok) throw new Error(`refusé : ${read.reason}`);
  return read.value.text;
}

const LIMITS = {
  maxEntries: 100,
  maxEntryBytes: 4 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
};

function entries(bytes: Uint8Array): Map<string, Uint8Array> {
  const archive = openZip(bytes, LIMITS);
  const out = new Map<string, Uint8Array>();
  for (const name of archive.names) {
    const data = archive.read(name);
    if (data) out.set(name, data);
  }
  return out;
}

function entryText(bytes: Uint8Array, name: string): string {
  const data = entries(bytes).get(name);
  if (!data) throw new Error(`entrée absente : ${name}`);
  return new TextDecoder().decode(data);
}

/**
 * Les champs qui nomment une personne, en OpenDocument comme en Office Open XML :
 *   - l'auteur du document, le dernier à l'avoir modifié, l'organisation et le responsable ;
 *   - l'auteur d'un commentaire, avec ses initiales : `w:author` et `w:initials` de Word,
 *     `<author>` d'une note d'Excel, `name` des auteurs de PowerPoint (`p:cmAuthor`,
 *     `p188:author`) ;
 *   - l'auteur d'une modification suivie, la personne d'un fil de commentaires (`w15:person`,
 *     `person` d'Excel, avec son `displayName`), et celle qui réserve un classeur en écriture
 *     (`userName`).
 * Chacun est vide, vaut « Escouade », ou vaut ce que Word, Excel et PowerPoint écrivent à la place
 * d'un nom quand « Supprimer les informations personnelles de ce fichier à l'enregistrement » est
 * coché : « Auteur » en français, « Author » en anglais, initiale « A ». Toute autre valeur fait
 * échouer le test, quel qu'en soit le nom.
 */
const PERSON_ELEMENTS = [
  "dc:creator",
  "meta:initial-creator",
  "meta:printed-by",
  "meta:creator-initials",
  "text:author-name",
  "text:author-initials",
  "cp:lastModifiedBy",
  "Company",
  "Manager",
  "author",
];
const PERSON_ATTRIBUTES =
  /\s(?:[\w.-]+:)?(author|initials|userName)="([^"]*)"/g;
const NAMED_PERSONS =
  /<(?:[\w.-]+:)?(cmAuthor|author|person|userInfo)\b[^>]*?\s(name|displayName)="([^"]*)"/g;
const ALLOWED_PERSON = new Set(["", "Escouade", "Auteur", "Author"]);
const ALLOWED_INITIALS = new Set(["", "A"]);
const allowed = (field: string, value: string) =>
  (/initials/i.test(field) ? ALLOWED_INITIALS : ALLOWED_PERSON).has(value);

/**
 * Ce qui ne doit apparaître nulle part dans les parties XML :
 *   - un identifiant de compte (Microsoft 365 le pose avec un commentaire ou une modification
 *     suivie) ;
 *   - une personne de `word/people.xml` ou de `xl/persons/` ;
 *   - une étiquette de confidentialité ;
 *   - une propriété personnalisée (`docProps/custom.xml`, `meta:user-defined`) ;
 *   - un modèle désigné ;
 *   - un chemin local ou une adresse de partage.
 */
const FORBIDDEN = [
  /userId=/i,
  /providerId=/i,
  /personId=/i,
  /<(?:[\w.-]+:)?person[\s>/]/,
  /MSIP_Label/i,
  /<(?:[\w.-]+:)?property\b[^>]*\bfmtid=/,
  /<meta:user-defined/,
  /<meta:template/,
  /file:/i,
  /\/Users\//,
  /\/home\//,
  /\/private\//,
  /\/var\/folders\//,
  /[A-Za-z]:\\/,
  /\\\\/,
  /onedrive/i,
  /sharepoint/i,
];

type IdentityReport = { checked: string[]; refused: string[] };

/**
 * La vérification d'identité, sur des parties déjà décompressées : ce qu'elle a lu (`checked`, qui
 * prouve qu'elle n'est pas vide) et ce qu'elle refuse (`refused`, vide pour un fichier propre).
 */
function identityOfParts(parts: Map<string, string>): IdentityReport {
  const checked: string[] = [];
  const refused: string[] = [];
  for (const [name, xml] of parts) {
    for (const element of PERSON_ELEMENTS) {
      const pattern = new RegExp(
        `<${element}(?:\\s[^>]*)?>([^<]*)</${element}>`,
        "g",
      );
      for (const match of xml.matchAll(pattern)) {
        checked.push(`${name} ${element}`);
        if (!allowed(element, match[1] ?? ""))
          refused.push(`${name} ${element} = ${match[1]}`);
      }
    }
    for (const match of xml.matchAll(PERSON_ATTRIBUTES)) {
      checked.push(`${name} @${match[1]}`);
      if (!allowed(match[1] ?? "", match[2] ?? ""))
        refused.push(`${name} @${match[1]} = ${match[2]}`);
    }
    for (const match of xml.matchAll(NAMED_PERSONS)) {
      checked.push(`${name} ${match[1]}@${match[2]}`);
      if (!allowed(match[2] ?? "", match[3] ?? ""))
        refused.push(`${name} ${match[1]}@${match[2]} = ${match[3]}`);
    }
    for (const forbidden of FORBIDDEN) {
      if (forbidden.test(xml)) refused.push(`${name} contient ${forbidden}`);
    }
  }
  return { checked, refused };
}

/** Toutes les parties XML d'une archive, relations et dessins VML compris, passées à {@link identityOfParts}. */
function identityOf(bytes: Uint8Array): IdentityReport {
  const parts = new Map<string, string>();
  for (const [name, data] of entries(bytes)) {
    if (/\.(xml|rdf|rels|vml)$/.test(name))
      parts.set(name, new TextDecoder().decode(data));
  }
  return identityOfParts(parts);
}

/** Les morceaux d'une image PNG, par leur type : un texte (`tEXt`, `iTXt`, `zTXt`) ou des `eXIf` diraient d'où elle vient. */
function pngChunks(data: Uint8Array): string[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const types: string[] = [];
  for (let at = 8; at + 8 <= data.length; ) {
    const length = view.getUint32(at);
    types.push(String.fromCharCode(...data.subarray(at + 4, at + 8)));
    at += 12 + length;
  }
  return types;
}

/** Les réglages d'impression de LibreOffice : vides, sinon ils nomment l'imprimante du poste. */
function printerSettings(settings: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ["PrinterName", "PrinterSetup"]) {
    const match = settings.match(
      new RegExp(
        `<config:config-item config:name="${name}"[^>]*?(?:/>|>([^<]*)</config:config-item>)`,
      ),
    );
    out[name] = match ? (match[1] ?? "") : "(absent)";
  }
  return out;
}

/*
 * LibreOffice 26.8.3.1 (macOS, arm64) : le contenu est écrit à la main en OpenDocument plat
 * (`fixtures/office/sources/*.fodt` et `*.fods`), puis enregistré par LibreOffice sans interface,
 * avec un profil neuf et vide :
 *
 *   soffice -env:UserInstallation=file:///<dossier vide> --headless \
 *     --convert-to odt:writer8 sources/compte-rendu-libreoffice.fodt
 *   soffice -env:UserInstallation=file:///<dossier vide> --headless \
 *     --convert-to ods:calc8 sources/budget-libreoffice.fods
 *
 * LibreOffice relit le document et réécrit tout le paquet : styles, réglages, manifeste, vignette,
 * `office:version="1.4"` et son `meta:generator`. Le texte, le commentaire, les modifications
 * suivies, la section masquée, les valeurs et les formules viennent de la source : ils n'ont pas été
 * saisis dans la fenêtre de Writer ou de Calc.
 */
describe("LibreOffice : un .odt et un .ods enregistrés par Writer et Calc (#1408)", () => {
  const ODT = "compte-rendu-libreoffice.odt";
  const ODS = "budget-libreoffice.ods";

  test("leur meta:generator nomme LibreOffice, et leur paquet est celui qu'il écrit", () => {
    for (const name of [ODT, ODS]) {
      const bytes = real(name);
      expect(entryText(bytes, "meta.xml")).toMatch(
        /<meta:generator>LibreOffice\/26\.8\.3\.1\$MacOSX_AARCH64 LibreOffice_project\/[0-9a-f]{40}<\/meta:generator>/,
      );
      expect([...entries(bytes).keys()].sort()).toEqual(
        [
          "Configurations2/",
          "META-INF/manifest.xml",
          "Thumbnails/thumbnail.png",
          "content.xml",
          "manifest.rdf",
          "meta.xml",
          "mimetype",
          "settings.xml",
          "styles.xml",
        ].sort(),
      );
    }
    // Ce que nos fixtures n'écrivent pas : les extensions de LibreOffice et la version 1.4 d'ODF.
    expect(entryText(real(ODT), "content.xml")).toContain("loext:");
    expect(entryText(real(ODS), "content.xml")).toContain("calcext:");
    expect(entryText(real(ODT), "content.xml")).toContain(
      'office:version="1.4"',
    );
  });

  test("le .odt : titres, listes, tableau à cellules fusionnées ; note, commentaire et modifications suivies marqués ; section masquée, en-tête et pied de page jamais lus", async () => {
    const text = await textOf(real(ODT));
    expect(text).toBe(
      [
        "# Comité de pilotage fictif du projet Passerelle",
        "Le comité s'est réuni le 2 décembre 2026 dans les locaux fictifs de l'agence[note 1]. Il [commentaire 1]valide le budget révisé.",
        "## Décisions",
        "- Le guichet numérique ouvre à l'automne 2027.\n- Le délai d'instruction passe de [modification 1][modification 2] à quinze jours.",
        "## Prochaines étapes",
        "1. Rédiger le cahier des charges.\n1. Consulter les services instructeurs.",
        [
          "| Budget révisé (montants fictifs) |  |  |",
          "| --- | --- | --- |",
          "| Poste | Montant | Financeur |",
          "| Développement | 120 000,00 € | Union européenne et agence |",
          "| Accompagnement | 35 500,50 € |  |",
        ].join("\n"),
        "Prochaine réunion du comité : le 6 janvier 2027.",
        "Commentaires du document :",
        "[commentaire 1] (Escouade, 2026-12-15) : À confirmer avec le service juridique fictif.",
        "Modifications suivies, ni acceptées ni refusées (le texte plus haut ne contient ni ce qu'elles ajoutent ni ce qu'elles retirent : chaque marque en tient la place) :",
        "[modification 1] suppression (Escouade, 2026-12-15) : « trente »\n[modification 2] ajout (Escouade, 2026-12-15) : « vingt »",
        "Notes de bas de page :",
        "[note 1] Salle fictive du troisième étage.",
        "[Ce document contient 1 passage en texte masqué, qui n'a pas été lu.]",
      ].join("\n\n"),
    );
    // La section masquée est dans le fichier, et n'est pas lue ; l'en-tête et le pied de page non
    // plus (ils ne vont pas au modèle, voir l'en-tête de `office-markdown.ts`).
    const content = entryText(real(ODT), "content.xml");
    expect(content).toContain("Passage masqué du brouillon");
    expect(content).toContain('text:display="none"');
    expect(text).not.toContain("Passage masqué");
    const styles = entryText(real(ODT), "styles.xml");
    expect(styles).toContain("Agence fictive des services numériques");
    expect(styles).toContain("<text:page-number");
    expect(text).not.toContain("Agence fictive");
    expect(text).not.toContain("Document fictif, sans donnée réelle");
  });

  test("le .ods : chaque valeur avec sa feuille et sa cellule, la valeur enregistrée de chaque formule, la feuille et la ligne masquées dites, les fusions et le commentaire", async () => {
    const text = await textOf(real(ODS));
    expect(text).toBe(
      [
        "Feuilles masquées, lues : « Paramètres ». Chacune de leurs valeurs est dite « (feuille masquée) ».",
        "## Feuille 1 sur 2 : « Budget »",
        [
          "Budget!A1 = « Projet fictif Passerelle : budget 2027 »",
          "Budget!A2 = « Poste »",
          "Budget!B2 = « Date d'engagement »",
          "Budget!C2 = « Montant (€) »",
          "Budget!D2 = « Part UE (€) »",
          "Budget!A3 = « Développement »",
          "Budget!B3 = 2027-01-15",
          "Budget!C3 = 120000",
          "Budget!D3 = 72000 (formule : =[.C3]*[$Paramètres.$B$2])",
          "Budget!A4 = « Accompagnement »",
          "Budget!B4 = 2027-03-01",
          "Budget!C4 = 35500.5",
          "Budget!D4 = 21300.3 (formule : =[.C4]*[$Paramètres.$B$2])",
          "Budget!A5 = « Communication »",
          "Budget!B5 = 2027-06-30",
          "Budget!C5 = 4250.75",
          "Budget!D5 = 2550.45 (formule : =[.C5]*[$Paramètres.$B$2])",
          "Budget!A6 (masquée) = « Provision (ligne masquée) »",
          "Budget!B6 (masquée) = 2027-09-01",
          "Budget!C6 (masquée) = 1000",
          "Budget!D6 (masquée) = 600 (formule : =[.C6]*[$Paramètres.$B$2])",
          "Budget!A7 = « Total »",
          "Budget!C7 = 160751.25 (formule : =SUM([.C3:.C6]))",
          "Budget!D7 = 96450.75 (formule : =SUM([.D3:.D6]))",
        ].join("\n"),
        "Cellules fusionnées (la valeur est dans la première) : A1:D1, A7:B7.",
        "## Feuille 2 sur 2 : « Paramètres » (feuille masquée)",
        [
          "Paramètres!A1 (feuille masquée) = « Paramètre »",
          "Paramètres!B1 (feuille masquée) = « Valeur »",
          "Paramètres!A2 (feuille masquée) = « Taux de cofinancement UE »",
          "Paramètres!B2 (feuille masquée) = 0.6 (60 %)",
          "Paramètres!A3 (feuille masquée) = « Plafond fictif par poste »",
          "Paramètres!B3 (feuille masquée) = 100000",
        ].join("\n"),
        "Commentaires du classeur :",
        "[commentaire 1] Budget!C3 (Escouade, 2026-12-15) : Montant fictif, arrondi au millier.",
      ].join("\n\n"),
    );
    // La valeur rendue d'une formule est celle que LibreOffice a enregistrée, et la ligne 6 est bien
    // masquée dans le fichier, pas seulement dans notre lecture.
    const content = entryText(real(ODS), "content.xml");
    expect(content).toMatch(
      /table:formula="of:=SUM\(\[\.C3:\.C6\]\)" office:value-type="float" office:value="160751\.25"/,
    );
    expect(content).toContain('table:visibility="collapse"');
    expect(content).toContain('table:display="false"');
  });

  test("aucune propriété ne porte de nom de personne, de compte, d'imprimante ni de chemin local", () => {
    for (const name of [ODT, ODS]) {
      const bytes = real(name);
      const report = identityOf(bytes);
      expect({ name, refused: report.refused }).toEqual({ name, refused: [] });
      // Le test n'est pas vide : l'auteur du document (et, dans le .odt, celui du commentaire et
      // des deux modifications suivies) a bien été lu, et vaut « Escouade ».
      expect(report.checked).toContain("meta.xml dc:creator");
      expect(report.checked).toContain("meta.xml meta:initial-creator");
      expect(report.checked).toContain("content.xml dc:creator");
      expect(printerSettings(entryText(bytes, "settings.xml"))).toEqual({
        PrinterName: "",
        PrinterSetup: "",
      });
      const thumbnail = entries(bytes).get("Thumbnails/thumbnail.png");
      if (!thumbnail) throw new Error("vignette absente");
      expect(
        pngChunks(thumbnail).filter(
          (type) => !["IHDR", "PLTE", "pHYs", "IDAT", "IEND"].includes(type),
        ),
      ).toEqual([]);
    }
    expect(
      identityOf(real(ODT)).checked.filter(
        (field) => field === "content.xml dc:creator",
      ),
    ).toHaveLength(3);
  });
});

describe("la vérification d'identité se vérifie elle-même", () => {
  const refused = (name: string, xml: string) =>
    identityOfParts(new Map([[name, xml]])).refused;

  test("LibreOffice avec un profil habituel : un auteur nommé, un modèle par son chemin, une propriété personnalisée", () => {
    const meta = entryText(real("compte-rendu-libreoffice.odt"), "meta.xml")
      .replace(
        "<dc:creator>Escouade</dc:creator>",
        "<dc:creator>Prénom Nom</dc:creator>",
      )
      .replace(
        "</office:meta>",
        '<meta:template xlink:href="file:///Users/quelquun/modele.ott"/><meta:user-defined meta:name="Service">Juridique</meta:user-defined></office:meta>',
      );
    const report = refused("meta.xml", meta);
    expect(report).toContain("meta.xml dc:creator = Prénom Nom");
    expect(report.some((line) => line.includes("/file:/i"))).toBe(true);
    expect(report.some((line) => line.includes("\\/Users\\/"))).toBe(true);
    expect(report.some((line) => line.includes("meta:user-defined"))).toBe(
      true,
    );
  });

  test("Word sans « Supprimer les informations personnelles » : le compte, le nom sur les commentaires et les modifications, une propriété personnalisée", () => {
    expect(
      refused(
        "word/people.xml",
        '<w15:person w15:author="Prénom Nom"><w15:presenceInfo w15:providerId="AD" w15:userId="S::a@b"/></w15:person>',
      ),
    ).toHaveLength(4);
    expect(
      refused(
        "word/comments.xml",
        '<w:comment w:id="1" w:author="Prénom Nom" w:initials="PN">',
      ),
    ).toEqual([
      "word/comments.xml @author = Prénom Nom",
      "word/comments.xml @initials = PN",
    ]);
    expect(
      refused(
        "word/document.xml",
        '<w:ins w:id="2" w:author="Prénom Nom" w:date="2026-12-15T09:00:00Z">',
      ),
    ).toEqual(["word/document.xml @author = Prénom Nom"]);
    expect(
      refused(
        "docProps/custom.xml",
        '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Service"><vt:lpwstr>Juridique</vt:lpwstr></property>',
      ),
    ).toHaveLength(1);
  });

  test("Excel sans la case : l'auteur d'une note, la personne d'un fil, la réservation, le chemin du classeur", () => {
    expect(
      refused(
        "xl/comments1.xml",
        "<authors><author>Prénom Nom</author></authors>",
      ),
    ).toEqual(["xl/comments1.xml author = Prénom Nom"]);
    expect(
      refused(
        "xl/persons/person.xml",
        '<person displayName="Prénom Nom" id="{1}" userId="a@b" providerId="AD"/>',
      ),
    ).toHaveLength(4);
    expect(
      refused(
        "xl/persons/person.xml",
        '<person displayName="Prénom Nom" id="{1}"/>',
      ),
    ).toContain("xl/persons/person.xml person@displayName = Prénom Nom");
    expect(
      refused(
        "xl/threadedComments/threadedComment1.xml",
        '<threadedComment ref="C4" personId="{1}">',
      ),
    ).toHaveLength(1);
    expect(
      refused("xl/workbook.xml", '<fileSharing userName="Prénom Nom"/>'),
    ).toEqual(["xl/workbook.xml @userName = Prénom Nom"]);
    expect(
      refused(
        "xl/workbook.xml",
        '<x15ac:absPath url="/Users/quelquun/Documents/"/>',
      ),
    ).toHaveLength(1);
  });

  test("PowerPoint sans la case : les auteurs des commentaires, anciens et modernes", () => {
    expect(
      refused(
        "ppt/commentAuthors.xml",
        '<p:cmAuthor id="1" name="Prénom Nom" initials="PN" lastIdx="1" clrIdx="0"/>',
      ),
    ).toEqual([
      "ppt/commentAuthors.xml @initials = PN",
      "ppt/commentAuthors.xml cmAuthor@name = Prénom Nom",
    ]);
    expect(
      refused(
        "ppt/authors.xml",
        '<p188:author id="{1}" name="Prénom Nom" initials="PN" userId="a@b" providerId="AD"/>',
      ),
    ).toHaveLength(4);
  });

  test("ce que Word, Excel et PowerPoint écrivent case cochée, et « Escouade » : rien n'est refusé", () => {
    expect(
      refused(
        "parties.xml",
        [
          '<w:comment w:id="1" w:author="Auteur" w:initials="A">',
          "<authors><author>Author</author></authors>",
          '<p:cmAuthor id="1" name="Auteur" initials="A"/>',
          "<dc:creator>Escouade</dc:creator><cp:lastModifiedBy></cp:lastModifiedBy>",
        ].join(""),
      ),
    ).toEqual([]);
  });
});
