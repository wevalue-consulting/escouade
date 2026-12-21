// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571, #1408, #1406, #1455, #1454) : des fichiers fictifs enregistrés par un vrai logiciel de bureautique,
 * lus par le vrai processus enfant. Les fixtures écrites par programme (`fixtures/office.ts`)
 * suivent les normes ; ceux-ci ont la forme qu'un logiciel leur donne (styles automatiques,
 * répétitions, extensions `loext:` et `calcext:`, vignette, réglages), celle des fichiers que les
 * agents joignent vraiment.
 *
 * Leur provenance, et la commande qui les refait : `fixtures/office/PROVENANCE.md`. Chacun est
 * vérifié deux fois : ce que le lecteur en rend, mot pour mot, et ce qu'il porte d'une personne ou
 * d'un poste (rien : aucun nom, aucun compte, aucun chemin local), car le dépôt est public et une
 * poussée ne se reprend pas.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FUSION_DESSUS, FUSION_GAUCHE } from "../src/documents/office-markdown";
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
 *     (`userName`) ;
 *   - le compte d'un auteur (`userId`, `providerId`), que Microsoft 365 pose avec un commentaire
 *     ou une modification suivie.
 * Chacun est vide, vaut « Escouade », ou vaut ce que Word, Excel et PowerPoint écrivent à la place
 * d'un nom quand « Supprimer les informations personnelles de ce fichier à l'enregistrement » est
 * coché : « Auteur » en français, « Author » en anglais, initiale « A ». Un `providerId` n'est admis
 * que vide ou « None », c'est-à-dire sans fournisseur de compte. Toute autre valeur fait échouer le
 * test, quel qu'en soit le nom.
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
  /\s(?:[\w.-]+:)?(author|initials|userName|userId|providerId)="([^"]*)"/g;
const NAMED_PERSONS =
  /<(?:[\w.-]+:)?(cmAuthor|author|person|userInfo)\b[^>]*?\s(name|displayName)="([^"]*)"/g;
const ALLOWED_PERSON = new Set(["", "Escouade", "Auteur", "Author"]);
const ALLOWED_INITIALS = new Set(["", "A"]);
const ALLOWED_PROVIDER = new Set(["", "None"]);
const allowed = (field: string, value: string) =>
  (/initials/i.test(field)
    ? ALLOWED_INITIALS
    : /providerId/i.test(field)
      ? ALLOWED_PROVIDER
      : ALLOWED_PERSON
  ).has(value);

/**
 * Ce qui ne doit apparaître nulle part dans les parties XML :
 *   - le renvoi d'un fil de commentaires à une personne (`personId`) ;
 *   - une personne de `word/people.xml` ou de `xl/persons/` ;
 *   - une étiquette de confidentialité ;
 *   - une propriété personnalisée (`docProps/custom.xml`, `meta:user-defined`) ;
 *   - un modèle désigné ;
 *   - un chemin local ou une adresse de partage.
 */
const FORBIDDEN = [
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

  test("le .odt : titres, listes, tableau à cellules fusionnées ; note, commentaire et modifications suivies marqués ; section masquée jamais lue ; en-tête et pied de page lus après le corps (#1767)", async () => {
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
          `| Budget révisé (montants fictifs) | ${FUSION_GAUCHE} | ${FUSION_GAUCHE} |`,
          "| --- | --- | --- |",
          "| Poste | Montant | Financeur |",
          "| Développement | 120 000,00 € | Union européenne et agence |",
          `| Accompagnement | 35 500,50 € | ${FUSION_DESSUS} |`,
        ].join("\n"),
        "Prochaine réunion du comité : le 6 janvier 2027.",
        "En-têtes et pieds de page :",
        "En-tête :",
        "Agence fictive des services numériques : comité de pilotage",
        "Pied de page :",
        "Document fictif, sans donnée réelle : page 1",
        "Commentaires du document :",
        "[commentaire 1] (Escouade, 2026-12-15) : À confirmer avec le service juridique fictif.",
        "Modifications suivies, ni acceptées ni refusées (ni le texte, ni les commentaires, ni les notes ne contiennent ce qu'elles ajoutent ou retirent : chaque marque en tient la place) :",
        "[modification 1] suppression (Escouade, 2026-12-15) : « trente »\n[modification 2] ajout (Escouade, 2026-12-15) : « vingt »",
        "Notes de bas de page :",
        "[note 1] Salle fictive du troisième étage.",
        "[Ce document contient 1 passage en texte masqué, qui n'a pas été lu.]",
      ].join("\n\n"),
    );
    // La section masquée est dans le fichier, et n'est pas lue. L'en-tête et le pied de page, dans
    // `styles.xml`, se lisent une fois chacun, après le corps (#1767).
    const content = entryText(real(ODT), "content.xml");
    expect(content).toContain("Passage masqué du brouillon");
    expect(content).toContain('text:display="none"');
    expect(text).not.toContain("Passage masqué");
    const styles = entryText(real(ODT), "styles.xml");
    expect(styles).toContain("Agence fictive des services numériques");
    expect(styles).toContain("<text:page-number");
    expect(text.match(/Agence fictive/g)).toHaveLength(1);
    expect(text.match(/Document fictif, sans donnée réelle/g)).toHaveLength(1);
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

/*
 * Microsoft Word 16 et Excel 16 pour Mac (#1406). Le contenu de départ a été enregistré en `.docx` et
 * `.xlsx` par LibreOffice 26.8.3.1, depuis une source en OpenDocument plat, gardée hors du dépôt. La
 * session de pilotage a ensuite ouvert chaque fichier dans Word ou dans Excel, avec l'accord de
 * Félix. Elle a ajouté, par le dictionnaire AppleScript de l'application, un commentaire et une
 * modification suivie dans Word, et une note dans Excel. Puis elle a enregistré en local, avec
 * « Supprimer les informations personnelles de ce fichier à l'enregistrement ». Word et Excel ont
 * réécrit le paquet : les parties, les propriétés, les espaces de noms et les identifiants sont les
 * leurs. Il ne reste de LibreOffice que le nom de la palette du thème et une extension `loext` du
 * classeur. Voir `fixtures/office/PROVENANCE.md`.
 */
describe("Word et Excel : un .docx et un .xlsx enregistrés par Word et Excel 16 pour Mac (#1406)", () => {
  const DOCX = "note-service-word.docx";
  const XLSX = "budget-excel.xlsx";

  test("leur docProps/app.xml nomme Word et Excel 16, et leur paquet porte des marques qu'un fichier écrit par programme n'a pas", () => {
    const word = real(DOCX);
    const excel = real(XLSX);
    const wordApp = entryText(word, "docProps/app.xml");
    expect(wordApp).toContain(
      "<Application>Microsoft Office Word</Application>",
    );
    expect(wordApp).toContain("<AppVersion>16.0000</AppVersion>");
    const excelApp = entryText(excel, "docProps/app.xml");
    expect(excelApp).toContain(
      "<Application>Microsoft Macintosh Excel</Application>",
    );
    expect(excelApp).toMatch(/<AppVersion>16\.\d{4}<\/AppVersion>/);
    // Le modèle de python-docx (`docs/guide/exemples/deliberation/*.docx`) se dit lui aussi
    // « Microsoft Macintosh Word », en 14.0000, et ne déclare que w14 et wp14. Word 16 déclare les
    // espaces de noms de ses versions récentes, jusqu'à w16du.
    expect(entryText(word, "word/document.xml")).toMatch(
      /mc:Ignorable="w14 w15 w16se w16cid w16 w16cex w16sdtdh w16sdtfl w16du wp14"/,
    );
    expect(entryText(excel, "xl/workbook.xml")).toContain(
      '<fileVersion appName="xl"',
    );
    // La case « Supprimer les informations personnelles… » était cochée à l'enregistrement.
    expect(entryText(word, "word/settings.xml")).toContain(
      "<w:removePersonalInformation/>",
    );
    expect(entryText(excel, "xl/workbook.xml")).toContain(
      '<workbookPr filterPrivacy="1"/>',
    );
    expect([...entries(word).keys()].sort()).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "docProps/app.xml",
        "docProps/core.xml",
        "word/_rels/document.xml.rels",
        "word/comments.xml",
        "word/commentsExtended.xml",
        "word/commentsExtensible.xml",
        "word/commentsIds.xml",
        "word/document.xml",
        "word/endnotes.xml",
        "word/fontTable.xml",
        "word/footer1.xml",
        "word/footnotes.xml",
        "word/header1.xml",
        "word/numbering.xml",
        "word/settings.xml",
        "word/styles.xml",
        "word/theme/theme1.xml",
        "word/webSettings.xml",
      ].sort(),
    );
    expect([...entries(excel).keys()].sort()).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "docProps/app.xml",
        "docProps/core.xml",
        "xl/_rels/workbook.xml.rels",
        "xl/calcChain.xml",
        "xl/comments1.xml",
        "xl/drawings/vmlDrawing1.vml",
        "xl/sharedStrings.xml",
        "xl/styles.xml",
        "xl/theme/theme1.xml",
        "xl/workbook.xml",
        "xl/worksheets/_rels/sheet1.xml.rels",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
      ].sort(),
    );
  });

  test("le .docx : titres, listes, tableau à cellules fusionnées, zone de texte ; note, commentaire et modification suivie marqués ; en-tête et pied de page lus après le corps (#1767)", async () => {
    const text = await textOf(real(DOCX));
    expect(text).toBe(
      [
        "# Note de service : lancement du projet Passerelle",
        "Le projet fictif Passerelle reçoit un cofinancement fictif de l'Union européenne[note 1]. Cette note en fixe le calendrier et les responsabilités.",
        "## Objectifs du projet",
        [
          "- Ouvrir un guichet numérique unique pour les demandes de subvention.",
          "- Réduire le délai moyen d'instruction de trente à [modification 1][modification 2] jours.",
          "- Publier chaque décision en données ouvertes.",
        ].join("\n"),
        "## Étapes",
        [
          "1. Cadrage avec les services instructeurs, avant le 31 janvier 2027.",
          "1. [commentaire 1]Marché de développement, notifié au printemps 2027.",
          "1. Mise en service du guichet, à l'automne 2027.",
        ].join("\n"),
        "## Budget prévisionnel",
        [
          `| Budget prévisionnel du projet Passerelle (montants fictifs) | ${FUSION_GAUCHE} | ${FUSION_GAUCHE} |`,
          "| --- | --- | --- |",
          "| Poste | Montant | Financeur |",
          "| Développement | 120 000,00 € | Union européenne (60 %) et agence (40 %) |",
          `| Accompagnement | 35 500,50 € | ${FUSION_DESSUS} |`,
        ].join("\n"),
        "La direction des projets fictive suit l'avancement et rend compte au comité.",
        "À retenir : le comité de pilotage fictif se réunit chaque premier mardi du mois.",
        "En-têtes et pieds de page :",
        "En-tête :",
        "Agence fictive des services numériques — note interne",
        "Pied de page :",
        "Document fictif, sans donnée réelle — page 1",
        "Commentaires du document :",
        "[commentaire 1] (Auteur, 2026-12-15) : Date à confirmer avec le service des marchés (fictif).",
        "Modifications suivies, ni acceptées ni refusées (ni le texte, ni les commentaires, ni les notes ne contiennent ce qu'elles ajoutent ou retirent : chaque marque en tient la place) :",
        "[modification 1] suppression (Auteur, 2026-12-15) : « quinze »\n[modification 2] ajout (Auteur, 2026-12-15) : « dix »",
        "Notes de bas de page :",
        "[note 1] Programme fictif « Europe numérique des territoires », appel à projets n° 2027-FICT-042.",
      ].join("\n\n"),
    );
    // La zone de texte est écrite deux fois (DrawingML et son repli VML) : elle n'est lue qu'une
    // fois. L'en-tête et le pied de page (avec le dernier résultat de son champ PAGE) se lisent une
    // fois chacun, après le corps (#1767).
    const document = entryText(real(DOCX), "word/document.xml");
    expect(document.match(/<w:txbxContent/g)).toHaveLength(2);
    expect(text.match(/À retenir/g)).toHaveLength(1);
    expect(entryText(real(DOCX), "word/header1.xml")).toContain(
      "Agence fictive des services numériques",
    );
    expect(entryText(real(DOCX), "word/footer1.xml")).toContain("PAGE");
    expect(text.match(/Agence fictive/g)).toHaveLength(1);
    expect(text.match(/Document fictif, sans donnée réelle/g)).toHaveLength(1);
  });

  test("le .xlsx : chaque valeur avec sa feuille et sa cellule, la valeur enregistrée de chaque formule, la feuille masquée dite, les fusions et le commentaire", async () => {
    const text = await textOf(real(XLSX));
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
          "Budget!D3 = 72000 (formule : =C3*Paramètres!$B$2)",
          "Budget!A4 = « Accompagnement »",
          "Budget!B4 = 2027-03-01",
          "Budget!C4 = 35500.5",
          "Budget!D4 = 21300.3 (formule : =C4*Paramètres!$B$2)",
          "Budget!A5 = « Communication »",
          "Budget!B5 = 2027-06-30",
          "Budget!C5 = 4250.75",
          "Budget!D5 = 2550.45 (formule : =C5*Paramètres!$B$2)",
          "Budget!A6 = « Total »",
          "Budget!C6 = 159751.25 (formule : =SUM(C3:C5))",
          "Budget!D6 = 95850.75 (formule : =SUM(D3:D5))",
        ].join("\n"),
        "Cellules fusionnées (la valeur est dans la première) : A1:D1, A6:B6.",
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
        "[commentaire 1] Budget!C4 (Auteur) : Montant à confirmer par le service financier (fictif).",
      ].join("\n\n"),
    );
    // La valeur rendue d'une formule est celle qu'Excel a enregistrée.
    expect(entryText(real(XLSX), "xl/worksheets/sheet1.xml")).toMatch(
      /<c r="C6"[^>]*><f>SUM\(C3:C5\)<\/f><v>159751\.25<\/v><\/c>/,
    );
    expect(entryText(real(XLSX), "xl/workbook.xml")).toMatch(
      /<sheet name="Paramètres" sheetId="2" state="hidden"/,
    );
  });

  test("aucune propriété ne porte de nom de personne, de compte ni de chemin local", () => {
    for (const name of [DOCX, XLSX]) {
      const report = identityOf(real(name));
      expect({ name, refused: report.refused }).toEqual({ name, refused: [] });
    }
    // Le test n'est pas vide : chaque champ qui nommerait une personne a été lu, et ne la nomme pas.
    const word = identityOf(real(DOCX)).checked;
    expect(word).toContain("docProps/core.xml dc:creator");
    expect(word).toContain("docProps/core.xml cp:lastModifiedBy");
    expect(word).toContain("docProps/app.xml Company");
    expect(
      word.filter((field) => field === "word/document.xml @author"),
    ).toHaveLength(2);
    expect(word).toContain("word/comments.xml @author");
    expect(word).toContain("word/comments.xml @initials");
    const excel = identityOf(real(XLSX)).checked;
    expect(excel).toContain("docProps/core.xml dc:creator");
    expect(excel).toContain("xl/comments1.xml author");
  });
});

/*
 * Microsoft PowerPoint 16 pour Mac (#1455). LibreOffice Impress 26.8.3.1 a d'abord enregistré le
 * contenu en `.pptx`, depuis une source en OpenDocument plat gardée hors du dépôt. La session de
 * pilotage a ensuite ouvert le fichier dans PowerPoint, avec l'accord de Félix, et y a ajouté un
 * commentaire moderne et sa réponse. PowerPoint a réécrit le paquet, sauf le nom de la palette du
 * thème. PowerPoint pour Mac n'a
 * pas l'option « Supprimer les informations personnelles » : l'auteur a donc été anonymisé à la
 * main après l'enregistrement, dans `ppt/authors.xml` et `cp:lastModifiedBy` seulement. Voir
 * `fixtures/office/PROVENANCE.md`.
 */
describe("PowerPoint : un .pptx enregistré par PowerPoint 16 pour Mac, avec un commentaire moderne et sa réponse (#1455)", () => {
  const PPTX = "presentation-powerpoint.pptx";

  test("son docProps/app.xml nomme PowerPoint 16, et ses commentaires sont ceux qu'écrit PowerPoint : la réponse avant le texte", () => {
    const bytes = real(PPTX);
    const app = entryText(bytes, "docProps/app.xml");
    expect(app).toContain(
      "<Application>Microsoft Macintosh PowerPoint</Application>",
    );
    expect(app).toContain("<AppVersion>16.0000</AppVersion>");
    // L'ordre du schéma [MS-PPTX] que #1407 a dû suivre : la liste des réponses vient avant le
    // texte du commentaire. PowerPoint l'écrit bien ainsi.
    expect(entryText(bytes, "ppt/comments/modernComment_101_0.xml")).toMatch(
      /<p188:cm [^>]*><pc:sldMkLst[\s\S]*<\/pc:sldMkLst><p188:replyLst><p188:reply [\s\S]*<\/p188:replyLst><p188:txBody>/,
    );
    expect(
      [...entries(bytes).keys()].filter(
        (name) =>
          name.startsWith("ppt/comments/") || name === "ppt/authors.xml",
      ),
    ).toEqual(["ppt/comments/modernComment_101_0.xml", "ppt/authors.xml"]);
  });

  test("le .pptx : chaque diapositive, ses notes, le commentaire et sa réponse marqués ; la diapositive masquée lue et dite", async () => {
    expect(await textOf(real(PPTX))).toBe(
      [
        "## Diapositive 1 sur 4",
        "Projet fictif Passerelle",
        "Comité de pilotage fictif du 2 décembre 2026",
        "Notes de l'orateur : Rappeler que le projet et ses chiffres sont fictifs.",
        "## Diapositive 2 sur 4",
        "Objectifs du projet",
        [
          "- Ouvrir un guichet numérique unique.",
          "- Réduire le délai d'instruction de trente à quinze jours.",
          "- Publier chaque décision en données ouvertes.",
        ].join("\n"),
        "Notes de l'orateur : Insister sur le délai d'instruction.",
        "Commentaires sur la diapositive 2 :",
        [
          "[commentaire 1] (Auteur, 2026-12-15) : Le délai de quinze jours est-il tenable dès 2027 ? (commentaire fictif)",
          "[commentaire 2] réponse (Auteur, 2026-12-15) : Oui, si le guichet ouvre avant l'été 2027. (réponse fictive)",
        ].join("\n"),
        "## Diapositive 3 sur 4",
        "Budget prévisionnel",
        [
          "| Poste | Montant |",
          "| --- | --- |",
          "| Développement | 120 000,00 € |",
          "| Accompagnement | 35 500,50 € |",
        ].join("\n"),
        "Notes de l'orateur : Les montants sont fictifs et arrondis.",
        "## Diapositive 4 sur 4 (diapositive masquée)",
        "Diapositive masquée : brouillon",
        "Brouillon fictif, masqué à la projection.",
      ].join("\n\n"),
    );
    expect(entryText(real(PPTX), "ppt/slides/slide4.xml")).toContain(
      'show="0"',
    );
  });

  test("aucune propriété ne porte de nom de personne, de compte ni de chemin local", () => {
    const report = identityOf(real(PPTX));
    expect(report.refused).toEqual([]);
    // Le test n'est pas vide : l'auteur des commentaires, son compte et le dernier à avoir modifié
    // le fichier ont été lus. Ils valent « Auteur », « None » et rien.
    expect(report.checked).toContain("ppt/authors.xml author@name");
    expect(report.checked).toContain("ppt/authors.xml @initials");
    expect(report.checked).toContain("ppt/authors.xml @userId");
    expect(report.checked).toContain("ppt/authors.xml @providerId");
    expect(report.checked).toContain("docProps/core.xml cp:lastModifiedBy");
    expect(report.checked).toContain("docProps/core.xml dc:creator");
  });
});

/*
 * LibreOffice Impress 26.8.3.1 (#1454) : le contenu est écrit à la main en OpenDocument plat
 * (`fixtures/office/sources/presentation-libreoffice.fodp`). LibreOffice le charge ensuite sans
 * interface, avec un profil neuf. Une macro Python (`sources/presentation-libreoffice.py`), lancée par
 * LibreOffice lui-même, rend invisible la forme « Forme masquée… » par son API (`Visible`), affiche
 * un en-tête sur chaque page de notes, puis enregistre en `.odp`. C'est donc LibreOffice qui écrit
 * le masquage : `drawooo:display="none"`, son extension, et non `draw:display`. Le lecteur ne le
 * lisait pas avant #1454. Voir `fixtures/office/PROVENANCE.md`.
 */
describe("LibreOffice Impress : un .odp enregistré par Impress, avec une forme qu'il masque lui-même (#1454)", () => {
  const ODP = "presentation-libreoffice.odp";

  test("son meta:generator nomme LibreOffice, et la forme masquée l'est par l'extension de LibreOffice", () => {
    const bytes = real(ODP);
    expect(entryText(bytes, "meta.xml")).toMatch(
      /<meta:generator>LibreOffice\/26\.8\.3\.1\$MacOSX_AARCH64 LibreOffice_project\/[0-9a-f]{40}<\/meta:generator>/,
    );
    const content = entryText(bytes, "content.xml");
    expect(content).toContain(
      'xmlns:drawooo="http://openoffice.org/2010/draw"',
    );
    expect(content.match(/drawooo:display="none"/g)).toHaveLength(1);
    expect(content).not.toMatch(/\sdraw:display=/);
    expect(content).toContain("Forme masquée fictive");
    // Ce que le lecteur ne lit pas, et qui est bien dans le fichier : l'en-tête des pages de notes
    // (Impress n'en met que là), le pied de page et la date, déclarés dans `content.xml` ; leurs
    // cadres et celui du numéro sont dans les pages maîtresses.
    expect(content).toContain(
      '<presentation:header-decl presentation:name="hdr1">En-tête fictif des notes du comité</presentation:header-decl>',
    );
    expect(content.match(/presentation:use-header-name="hdr1"/g)).toHaveLength(
      4,
    );
    expect(content).toContain("Pied de page fictif, sans donnée réelle");
    expect(content).toContain("<presentation:date-time-decl");
    const styles = entryText(bytes, "styles.xml");
    for (const role of ["header", "footer", "date-time", "page-number"])
      expect(styles).toContain(`presentation:class="${role}"`);
    expect([...entries(bytes).keys()].sort()).toEqual(
      [
        "Configurations2/",
        "META-INF/manifest.xml",
        "Pictures/TablePreview1.svm",
        "Thumbnails/thumbnail.png",
        "content.xml",
        "meta.xml",
        "mimetype",
        "settings.xml",
        "styles.xml",
      ].sort(),
    );
  });

  test("le .odp : chaque diapositive avec son titre, ses notes et son commentaire ; la diapositive masquée lue et dite ; la forme masquée, l'en-tête, le pied de page, la date et le numéro jamais lus", async () => {
    const text = await textOf(real(ODP));
    expect(text).toBe(
      [
        "## Diapositive 1 sur 4",
        "### Comité de pilotage fictif",
        "- Séance fictive du 2 décembre 2026.\n- Projet fictif Passerelle.",
        "Notes de l'orateur : Accueillir les membres fictifs du comité.",
        "## Diapositive 2 sur 4",
        "### Décisions",
        "- Le guichet numérique ouvre à l'automne 2027.\n- Le délai d'instruction passe à quinze jours.",
        "Notes de l'orateur : Rappeler que les décisions sont fictives.",
        "Commentaires sur la diapositive 2 :",
        "[commentaire 1] (Escouade, 2026-12-15) : Confirmer la date d'ouverture avec le service fictif.",
        "## Diapositive 3 sur 4",
        "### Budget révisé",
        [
          "| Poste | Montant |",
          "| --- | --- |",
          "| Développement | 120 000,00 € |",
          "| Accompagnement | 35 500,50 € |",
        ].join("\n"),
        "## Diapositive 4 sur 4 (diapositive masquée)",
        "### Diapositive masquée : brouillon",
        "- Brouillon fictif, masqué à la projection.\n- À relire avant la séance suivante.",
        "[Cette présentation contient 1 forme masquée, qui n'a pas été lue.]",
      ].join("\n\n"),
    );
    expect(text).not.toContain("Forme masquée fictive");
    expect(text).not.toContain("En-tête fictif");
    expect(text).not.toContain("Pied de page fictif");
    expect(text).not.toContain("15/12/2026");
  });

  test("aucune propriété ne porte de nom de personne, de compte, d'imprimante ni de chemin local", () => {
    const bytes = real(ODP);
    const report = identityOf(bytes);
    expect(report.refused).toEqual([]);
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
    // Un compte local : un vrai nom dans userId, sans fournisseur. « None » est admis pour
    // providerId, jamais pour faire passer le nom.
    expect(
      refused(
        "ppt/authors.xml",
        '<p188:author id="{1}" name="Auteur" initials="A" userId="Prénom Nom" providerId="None"/>',
      ),
    ).toEqual(["ppt/authors.xml @userId = Prénom Nom"]);
  });

  test("les valeurs neutres (Word et Excel case cochée, l'auteur anonymisé de PowerPoint, « Escouade ») : rien n'est refusé", () => {
    expect(
      refused(
        "parties.xml",
        [
          '<w:comment w:id="1" w:author="Auteur" w:initials="A">',
          "<authors><author>Author</author></authors>",
          '<p:cmAuthor id="1" name="Auteur" initials="A"/>',
          '<p188:author id="{1}" name="Auteur" initials="A" userId="Auteur" providerId="None"/>',
          "<dc:creator>Escouade</dc:creator><cp:lastModifiedBy></cp:lastModifiedBy>",
        ].join(""),
      ),
    ).toEqual([]);
  });
});
