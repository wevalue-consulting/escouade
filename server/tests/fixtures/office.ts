// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : des documents Word (`.docx`) et OpenDocument (`.odt`) construits en clair, pour
 * les tests de leur lecture. Aucun n'a de donnée réelle.
 *
 * Construits ici, octet par octet, selon les normes (ECMA-376 pour l'OOXML, OASIS ODF 1.3 pour
 * l'OpenDocument, APPNOTE de PKWARE pour l'archive) : chaque cas se lit dans le test qui l'emploie,
 * et chaque piège (une taille annoncée qui ment, une macro, une relation vers l'extérieur) est
 * écrit exprès. Les fichiers produits par de vrais logiciels sont à part, dans `fixtures/office/`.
 */
import { crc32, deflateRawSync } from "node:zlib";

const encoder = new TextEncoder();

export type ZipFile = {
  name: string;
  data: Uint8Array | string;
  /** 0 : stockée ; 8 : deflate (par défaut). */
  method?: 0 | 8;
  /** Drapeaux généraux ; le bit 0 dit l'entrée chiffrée. */
  flags?: number;
  /** Ce que l'en-tête annonce à la place de la vérité. */
  lie?: { uncompressedSize?: number; crc?: number };
  /** Les octets compressés à écrire tels quels, à la place de la compression des données. */
  raw?: Uint8Array;
};

type ZipOptions = {
  /** Écrit les tailles et positions dans les champs ZIP64, comme un écrivain qui le fait toujours. */
  zip64?: boolean;
  comment?: string;
};

function bytesOf(data: Uint8Array | string): Uint8Array {
  return typeof data === "string" ? encoder.encode(data) : data;
}

/** Une archive ZIP, entrée par entrée, telle que la décrit l'APPNOTE. */
export function zip(
  files: readonly ZipFile[],
  options: ZipOptions = {},
): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const data = bytesOf(file.data);
    const method = file.method ?? 8;
    const compressed =
      file.raw ?? (method === 8 ? new Uint8Array(deflateRawSync(data)) : data);
    const crc = file.lie?.crc ?? crc32(data) >>> 0;
    const size = file.lie?.uncompressedSize ?? data.length;
    const name = encoder.encode(file.name);
    const flags = (file.flags ?? 0) | 0x0800;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, flags, true);
    local.setUint16(8, method, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, compressed.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    locals.push(new Uint8Array(local.buffer), name, compressed);

    const extra = options.zip64 ? new DataView(new ArrayBuffer(28)) : null;
    if (extra) {
      extra.setUint16(0, 0x0001, true);
      extra.setUint16(2, 24, true);
      extra.setBigUint64(4, BigInt(size), true);
      extra.setBigUint64(12, BigInt(compressed.length), true);
      extra.setBigUint64(20, BigInt(offset), true);
    }
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 45, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, flags, true);
    central.setUint16(10, method, true);
    central.setUint16(14, 0x21, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, extra ? 0xffffffff : compressed.length, true);
    central.setUint32(24, extra ? 0xffffffff : size, true);
    central.setUint16(28, name.length, true);
    central.setUint16(30, extra ? extra.byteLength : 0, true);
    central.setUint32(42, extra ? 0xffffffff : offset, true);
    centrals.push(new Uint8Array(central.buffer), name);
    if (extra) centrals.push(new Uint8Array(extra.buffer));
    offset += 30 + name.length + compressed.length;
  }
  const directorySize = centrals.reduce(
    (total, part) => total + part.length,
    0,
  );
  const tail: Uint8Array[] = [];
  const comment = encoder.encode(options.comment ?? "");
  if (options.zip64) {
    const end64 = new DataView(new ArrayBuffer(56));
    end64.setUint32(0, 0x06064b50, true);
    end64.setBigUint64(4, 44n, true);
    end64.setUint16(12, 45, true);
    end64.setUint16(14, 45, true);
    end64.setBigUint64(24, BigInt(files.length), true);
    end64.setBigUint64(32, BigInt(files.length), true);
    end64.setBigUint64(40, BigInt(directorySize), true);
    end64.setBigUint64(48, BigInt(offset), true);
    const locator = new DataView(new ArrayBuffer(20));
    locator.setUint32(0, 0x07064b50, true);
    locator.setBigUint64(8, BigInt(offset + directorySize), true);
    locator.setUint32(16, 1, true);
    tail.push(new Uint8Array(end64.buffer), new Uint8Array(locator.buffer));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, options.zip64 ? 0xffff : files.length, true);
  end.setUint16(10, options.zip64 ? 0xffff : files.length, true);
  end.setUint32(12, options.zip64 ? 0xffffffff : directorySize, true);
  end.setUint32(16, options.zip64 ? 0xffffffff : offset, true);
  end.setUint16(20, comment.length, true);
  tail.push(new Uint8Array(end.buffer), comment);
  return Buffer.concat([...locals, ...centrals, ...tail]);
}

// ---------------------------------------------------------------------------------------------
// Word.
// ---------------------------------------------------------------------------------------------

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const DOCX_MAIN =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

export type DocxParts = {
  styles?: string;
  numbering?: string;
  comments?: string;
  footnotes?: string;
  endnotes?: string;
  /** Escouade (#1077) : le contenu de `w:settings`, la partie de paramètres, reliée au document. */
  settings?: string;
  /** Des relations de plus pour `word/document.xml`, telles quelles. */
  relationships?: string;
  /** Escouade (#1719) : des relations de plus à la racine du paquet (`_rels/.rels`), telles quelles. */
  packageRelationships?: string;
  /** Des entrées de plus, telles quelles. */
  files?: ZipFile[];
  /** Des surcharges de plus dans `[Content_Types].xml`. */
  overrides?: string;
  /** Le type de la partie principale (un document à macros, un tableur…). */
  mainType?: string;
  /** Les espaces de noms déclarés sur la racine ; `w` et `r` par défaut. */
  rootNamespaces?: string;
  /** Le nom de l'élément racine, préfixe compris. */
  root?: string;
  zip?: ZipOptions;
};

const xmlHead = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** Une partie faite de paragraphes Word (commentaires, notes), avec ses espaces de noms. */
function wordPart(root: string, inner: string): string {
  return `${xmlHead}<w:${root} xmlns:w="${W}" xmlns:r="${R}">${inner}</w:${root}>`;
}

/** Un document Word, dont `body` est le contenu de `w:body`. */
export function docx(body: string, parts: DocxParts = {}): Uint8Array {
  const relationships: string[] = [];
  const overrides: string[] = [
    `<Override PartName="/word/document.xml" ContentType="${parts.mainType ?? DOCX_MAIN}"/>`,
  ];
  const files: ZipFile[] = [];
  const add = (
    kind:
      | "styles"
      | "numbering"
      | "comments"
      | "footnotes"
      | "endnotes"
      | "settings",
    root: string,
    contentType: string,
  ) => {
    const inner = parts[kind];
    if (inner === undefined) return;
    files.push({ name: `word/${kind}.xml`, data: wordPart(root, inner) });
    relationships.push(
      `<Relationship Id="rId${kind}" Type="${REL}/${kind}" Target="${kind}.xml"/>`,
    );
    overrides.push(
      `<Override PartName="/word/${kind}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${contentType}+xml"/>`,
    );
  };
  add("styles", "styles", "styles");
  add("numbering", "numbering", "numbering");
  add("comments", "comments", "comments");
  add("footnotes", "footnotes", "footnotes");
  add("endnotes", "endnotes", "endnotes");
  add("settings", "settings", "settings");
  const root = parts.root ?? "w:document";
  const namespaces = parts.rootNamespaces ?? `xmlns:w="${W}" xmlns:r="${R}"`;
  const prefix = root.includes(":") ? `${root.split(":")[0]}:` : "";
  return zip(
    [
      {
        name: "[Content_Types].xml",
        data: `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}${parts.overrides ?? ""}</Types>`,
      },
      {
        name: "_rels/.rels",
        data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>${parts.packageRelationships ?? ""}</Relationships>`,
      },
      {
        name: "word/document.xml",
        data: `${xmlHead}<${root} ${namespaces}><${prefix}body>${body}</${prefix}body></${root}>`,
      },
      {
        name: "word/_rels/document.xml.rels",
        data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join("")}${parts.relationships ?? ""}</Relationships>`,
      },
      ...files,
      ...(parts.files ?? []),
    ],
    parts.zip,
  );
}

/** Un paragraphe Word simple. */
export const wp = (text: string, properties = ""): string =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/**
 * Escouade (#1444) : un paragraphe qui ne porte qu'une image en ligne (DrawingML), comme Word écrit un
 * logo collé. `embed` est la relation de sa partie vers l'image, `descr` son texte de remplacement.
 */
export const wordImage = (embed: string, descr = ""): string =>
  `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="1800000" cy="600000"/><wp:docPr id="1" name="Image 1" descr="${descr}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="image.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${embed}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1800000" cy="600000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

/** Des styles de titres et de listes comme Word les écrit, noms anglais et identifiants français. */
export const WORD_STYLES = `
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Titre2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Titre"><w:name w:val="Title"/></w:style>
<w:style w:type="paragraph" w:styleId="Listepuces"><w:name w:val="List Bullet"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>`;

export const WORD_NUMBERING = `
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>`;

// ---------------------------------------------------------------------------------------------
// Escouade (#1077) : deux fiches Word jumelles, l'une modifiable, l'autre restreinte.
// ---------------------------------------------------------------------------------------------

/**
 * Le corps d'une fiche fictive d'un lot : un titre, un tableau, un paragraphe. Les deux fiches
 * jumelles le partagent, avec leurs styles : elles s'affichent à l'identique, et seule leur partie
 * de paramètres diffère. Aucune donnée réelle.
 */
export const FICHE_BODY = [
  '<w:p><w:pPr><w:pStyle w:val="Titre1"/></w:pPr><w:r><w:t xml:space="preserve">Fiche 12 : subvention de fonctionnement</w:t></w:r></w:p>',
  "<w:tbl><w:tblPr/><w:tblGrid/>",
  "<w:tr><w:tc><w:p><w:r><w:t>Dossier</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Montant</w:t></w:r></w:p></w:tc></w:tr>",
  "<w:tr><w:tc><w:p><w:r><w:t>DOS-2026-0012</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>4 500 €</w:t></w:r></w:p></w:tc></w:tr>",
  "</w:tbl>",
  wp(
    "L'association fictive des jardins partagés demande le renouvellement de sa subvention.",
  ),
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>',
].join("");

/**
 * Les paramètres qu'écrit Word pour un document ordinaire, dans l'ordre du schéma : la protection,
 * quand il y en a une, se place entre `w:zoom` et `w:defaultTabStop` (`w:writeProtection`, elle, en
 * tête). Un ordre respecté laisse Word ouvrir la fiche sans la dire abîmée.
 */
export function ficheSettings(
  protection: { document?: string; write?: string } = {},
): string {
  return [
    protection.write ?? "",
    '<w:zoom w:percent="100"/>',
    '<w:proofState w:spelling="clean" w:grammar="clean"/>',
    protection.document ?? "",
    '<w:defaultTabStop w:val="708"/>',
    '<w:characterSpacingControl w:val="doNotCompress"/>',
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>',
  ].join("");
}

/** La restriction de la fiche protégée : lecture seule imposée, sans mot de passe. */
export const FICHE_READ_ONLY =
  '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>';

/** Une fiche jumelle : le même corps et les mêmes styles, et les paramètres donnés. */
export function fiche(
  protection: { document?: string; write?: string } = {},
): Uint8Array {
  return docx(FICHE_BODY, {
    styles: WORD_STYLES,
    settings: ficheSettings(protection),
  });
}

/** Escouade (#1719) : la relation du paquet vers ses propriétés personnalisées, comme Word l'écrit. */
export const CUSTOM_PROPERTIES_RELATION =
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>';

/**
 * Escouade (#1719) : les propriétés personnalisées qu'écrit Word, avec `properties` dedans
 * (`customProperty` en fait une).
 */
export const customProperties = (properties: string): string =>
  `${xmlHead}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${properties}</Properties>`;

/** Une propriété personnalisée, comme Word l'écrit ; `value` est son élément de valeur (`vt:…`). */
export const customProperty = (name: string, value: string, pid = 2): string =>
  `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${pid}" name="${name}">${value}</property>`;

/**
 * Escouade (#1719) : une fiche jumelle « marquée comme final » par Word (Fichier > Informations >
 * Protéger le document) : le même corps, les mêmes styles et les mêmes paramètres, sans protection,
 * et la propriété `_MarkAsFinal` dans les propriétés personnalisées du paquet. `custom` remplace le
 * contenu de `docProps/custom.xml`.
 */
export function ficheMarqueeFinale(
  custom = customProperties(
    customProperty("_MarkAsFinal", "<vt:bool>true</vt:bool>"),
  ),
  packageRelationships = CUSTOM_PROPERTIES_RELATION,
): Uint8Array {
  return docx(FICHE_BODY, {
    styles: WORD_STYLES,
    settings: ficheSettings(),
    packageRelationships,
    overrides:
      '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>',
    files: [{ name: "docProps/custom.xml", data: custom }],
  });
}

// ---------------------------------------------------------------------------------------------
// OpenDocument.
// ---------------------------------------------------------------------------------------------

const ODF_NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"',
  // Escouade (#1407) : les présentations, et les commentaires qu'y écrit LibreOffice.
  'xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"',
  'xmlns:officeooo="http://openoffice.org/2009/office"',
].join(" ");

export type OdtParts = {
  automaticStyles?: string;
  styles?: string;
  /** Escouade (#1767) : le contenu de `office:master-styles` (les pages maîtresses, leurs en-têtes). */
  masterStyles?: string;
  /** Les entrées du manifeste en plus de celles d'office. */
  manifest?: string;
  files?: ZipFile[];
  /** Le contenu de `mimetype`. */
  mimetype?: string;
  zip?: ZipOptions;
};

/** Un document OpenDocument texte, dont `body` est le contenu de `office:text`. */
export function odt(body: string, parts: OdtParts = {}): Uint8Array {
  const mimetype = parts.mimetype ?? "application/vnd.oasis.opendocument.text";
  return zip(
    [
      // La norme veut `mimetype` en premier et stocké, sans compression.
      { name: "mimetype", data: mimetype, method: 0 },
      {
        name: "META-INF/manifest.xml",
        data: `${xmlHead}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>${parts.manifest ?? ""}</manifest:manifest>`,
      },
      {
        name: "content.xml",
        data: `${xmlHead}<office:document-content ${ODF_NS} office:version="1.3"><office:automatic-styles>${parts.automaticStyles ?? ""}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
      },
      {
        name: "styles.xml",
        data: `${xmlHead}<office:document-styles ${ODF_NS} office:version="1.3"><office:styles>${parts.styles ?? ""}</office:styles>${parts.masterStyles === undefined ? "" : `<office:master-styles>${parts.masterStyles}</office:master-styles>`}</office:document-styles>`,
      },
      ...(parts.files ?? []),
    ],
    parts.zip,
  );
}

/** Un style de liste numérotée au premier niveau, à puces au second. */
export const ODT_LIST_STYLES = `
<text:list-style style:name="L1"><text:list-level-style-number text:level="1" style:num-format="1"/><text:list-level-style-bullet text:level="2" text:bullet-char="•"/></text:list-style>
<text:list-style style:name="L2"><text:list-level-style-bullet text:level="1" text:bullet-char="•"/></text:list-style>`;

// ---------------------------------------------------------------------------------------------
// Escouade (#571, tableur) : les classeurs Excel et OpenDocument.
// ---------------------------------------------------------------------------------------------

const X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const XLSX_MAIN =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";

/** Une feuille d'un classeur Excel : son nom, ses lignes (`x:row`), et ce qui l'accompagne. */
export type XlsxSheet = {
  name: string;
  /** Le contenu de `sheetData`, tel quel. */
  rows?: string;
  state?: "hidden" | "veryHidden";
  /** Le contenu de `cols`, tel quel. */
  cols?: string;
  merges?: string[];
  comments?: Array<{ ref: string; author: string; text: string }>;
  /** Une autre sorte de feuille, désignée par ce type de relation, et dont la partie est `raw`. */
  kind?: { type: string; raw: Uint8Array };
  /** Les octets compressés de la feuille, à la place de son XML. */
  raw?: Uint8Array;
  /** Escouade (#2200) : ce qui suit les cellules et les fusions, tel quel (`headerFooter`). */
  end?: string;
};

export type XlsxParts = {
  /** Les chaînes partagées, dans l'ordre (`t="s"` renvoie à leur rang). */
  strings?: string[];
  /** Le contenu de `styleSheet`, tel quel. */
  styles?: string;
  date1904?: boolean;
  /** Des liens vers d'autres classeurs : leur partie (jamais lue) et leur cible externe. */
  externalLinks?: Array<{ raw: Uint8Array; target: string }>;
  files?: ZipFile[];
  overrides?: string;
  mainType?: string;
  /** Le type du classeur est déclaré par défaut pour les XML, sans surcharge pour le classeur. */
  mainByDefault?: boolean;
  /** Le contenu de la liste des relations à la racine du paquet. */
  rootRelationships?: string;
  relationships?: string;
};

const xmlEscape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");

/** Un classeur Excel, feuille par feuille. */
export function xlsx(
  sheets: readonly XlsxSheet[],
  parts: XlsxParts = {},
): Uint8Array {
  const files: ZipFile[] = [];
  const bookRels: string[] = [];
  const sheetEntries: string[] = [];
  for (const [position, sheet] of sheets.entries()) {
    const n = position + 1;
    const id = `rIdS${n}`;
    const state = sheet.state ? ` state="${sheet.state}"` : "";
    sheetEntries.push(
      `<sheet name="${xmlEscape(sheet.name)}" sheetId="${n}"${state} r:id="${id}"/>`,
    );
    if (sheet.kind) {
      bookRels.push(
        `<Relationship Id="${id}" Type="${sheet.kind.type}" Target="other/sheet${n}.xml"/>`,
      );
      files.push({
        name: `xl/other/sheet${n}.xml`,
        data: "x",
        raw: sheet.kind.raw,
      });
      continue;
    }
    bookRels.push(
      `<Relationship Id="${id}" Type="${REL}/worksheet" Target="worksheets/sheet${n}.xml"/>`,
    );
    const cols = sheet.cols ? `<cols>${sheet.cols}</cols>` : "";
    const merges = sheet.merges?.length
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>`
      : "";
    files.push({
      name: `xl/worksheets/sheet${n}.xml`,
      data: `${xmlHead}<worksheet xmlns="${X}" xmlns:r="${R}">${cols}<sheetData>${sheet.rows ?? ""}</sheetData>${merges}${sheet.end ?? ""}</worksheet>`,
      ...(sheet.raw ? { raw: sheet.raw } : {}),
    });
    if (sheet.comments?.length) {
      const authors = [
        ...new Set(sheet.comments.map((comment) => comment.author)),
      ];
      files.push({
        name: `xl/comments${n}.xml`,
        data: `${xmlHead}<comments xmlns="${X}"><authors>${authors.map((author) => `<author>${xmlEscape(author)}</author>`).join("")}</authors><commentList>${sheet.comments.map((comment) => `<comment ref="${comment.ref}" authorId="${authors.indexOf(comment.author)}"><text><r><t>${xmlEscape(comment.text)}</t></r></text></comment>`).join("")}</commentList></comments>`,
      });
      files.push({
        name: `xl/worksheets/_rels/sheet${n}.xml.rels`,
        data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdC" Type="${REL}/comments" Target="../comments${n}.xml"/></Relationships>`,
      });
    }
  }
  if (parts.strings) {
    bookRels.push(
      `<Relationship Id="rIdStrings" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`,
    );
    files.push({
      name: "xl/sharedStrings.xml",
      data: `${xmlHead}<sst xmlns="${X}" count="${parts.strings.length}">${parts.strings.map((text) => `<si><t xml:space="preserve">${xmlEscape(text)}</t></si>`).join("")}</sst>`,
    });
  }
  if (parts.styles) {
    bookRels.push(
      `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/>`,
    );
    files.push({
      name: "xl/styles.xml",
      data: `${xmlHead}<styleSheet xmlns="${X}">${parts.styles}</styleSheet>`,
    });
  }
  const externals: string[] = [];
  for (const [position, link] of (parts.externalLinks ?? []).entries()) {
    const n = position + 1;
    bookRels.push(
      `<Relationship Id="rIdX${n}" Type="${REL}/externalLink" Target="externalLinks/externalLink${n}.xml"/>`,
    );
    files.push({
      name: `xl/externalLinks/externalLink${n}.xml`,
      data: "x",
      raw: link.raw,
    });
    files.push({
      name: `xl/externalLinks/_rels/externalLink${n}.xml.rels`,
      data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/externalLinkPath" Target="${xmlEscape(link.target)}" TargetMode="External"/></Relationships>`,
    });
    externals.push(`<externalReference r:id="rIdX${n}"/>`);
  }
  const mainType = parts.mainType ?? XLSX_MAIN;
  const declaration = parts.mainByDefault
    ? `<Default Extension="xml" ContentType="${mainType}"/>`
    : `<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mainType}"/>`;
  const rootRelationships =
    parts.rootRelationships ??
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`;
  const workbookPr = parts.date1904 ? '<workbookPr date1904="1"/>' : "";
  const references = externals.length
    ? `<externalReferences>${externals.join("")}</externalReferences>`
    : "";
  return zip([
    {
      name: "[Content_Types].xml",
      data: `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${declaration}${parts.overrides ?? ""}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rootRelationships}</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `${xmlHead}<workbook xmlns="${X}" xmlns:r="${R}">${workbookPr}<sheets>${sheetEntries.join("")}</sheets>${references}</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${bookRels.join("")}${parts.relationships ?? ""}</Relationships>`,
    },
    ...files,
    ...(parts.files ?? []),
  ]);
}

/** Une ligne Excel : `cells` est le contenu de `x:row`. */
export const xrow = (r: number, cells: string, attributes = ""): string =>
  `<row r="${r}"${attributes ? ` ${attributes}` : ""}>${cells}</row>`;

export type OdsParts = {
  automaticStyles?: string;
  manifest?: string;
  files?: ZipFile[];
  mimetype?: string;
};

/** Un classeur OpenDocument, dont `body` est le contenu de `office:spreadsheet`. */
export function ods(body: string, parts: OdsParts = {}): Uint8Array {
  const mimetype =
    parts.mimetype ?? "application/vnd.oasis.opendocument.spreadsheet";
  return zip([
    { name: "mimetype", data: mimetype, method: 0 },
    {
      name: "META-INF/manifest.xml",
      data: `${xmlHead}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>${parts.manifest ?? ""}</manifest:manifest>`,
    },
    {
      name: "content.xml",
      data: `${xmlHead}<office:document-content ${ODF_NS} office:version="1.3"><office:automatic-styles>${parts.automaticStyles ?? ""}</office:automatic-styles><office:body><office:spreadsheet>${body}</office:spreadsheet></office:body></office:document-content>`,
    },
    ...(parts.files ?? []),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Escouade (#1407) : les présentations PowerPoint et OpenDocument.
// ---------------------------------------------------------------------------------------------

const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P188 = "http://schemas.microsoft.com/office/powerpoint/2018/8/main";
const MS_REL = "http://schemas.microsoft.com/office/2018/10/relationships";
const PPTX_MAIN =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const PPTX_NS = `xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"`;

export type PptxSlide = {
  /** Les formes de la diapositive : le contenu de `p:spTree`, après son en-tête de groupe. */
  shapes: string;
  /** Des attributs de `p:sld`, tels quels (`show="0"` : la diapositive est masquée). */
  attributes?: string;
  /** Les formes de sa page de notes. */
  notes?: string;
  /** Le contenu de `p:cmLst` : ses commentaires d'avant 2018. */
  comments?: string;
  /** Le contenu de `p188:cmLst` : ses commentaires « modernes ». */
  modernComments?: string;
  /** Des relations de plus pour la diapositive, telles quelles. */
  relationships?: string;
  /** Les octets de la diapositive à écrire tels quels (une partie qu'on ne doit jamais ouvrir). */
  raw?: Uint8Array;
};

export type PptxParts = {
  /** L'ordre de `p:sldIdLst`, en rangs de `slides` à partir de 0 ; par défaut, celui de `slides`. */
  order?: number[];
  /** Le contenu de `p:cmAuthorLst`. */
  commentAuthors?: string;
  /** Le contenu de `p188:authorLst`. */
  authors?: string;
  /** Des relations de plus pour `ppt/presentation.xml`, telles quelles. */
  relationships?: string;
  files?: ZipFile[];
  /** Des surcharges de plus dans `[Content_Types].xml`. */
  overrides?: string;
  /** Le type de la partie principale (un diaporama, un modèle, une présentation à macros…). */
  mainType?: string;
};

/** Un paragraphe de DrawingML, avec ses propriétés (`<a:pPr …/>`) telles quelles. */
export const ap = (text: string, properties = ""): string =>
  `<a:p>${properties}<a:r><a:rPr lang="fr-FR" dirty="0"/><a:t>${text}</a:t></a:r></a:p>`;

/**
 * Une forme de diapositive avec son texte. `placeholder` : sa zone réservée (`title`, `body`, `ftr`…),
 * `"obj"` pour une zone de contenu sans type, comme PowerPoint l'écrit ; `hidden` : masquée dans le
 * volet de sélection.
 */
export function psp(
  paragraphs: string,
  options: { placeholder?: string; hidden?: boolean; name?: string } = {},
): string {
  const { placeholder, hidden, name = "Zone" } = options;
  const ph =
    placeholder === undefined
      ? ""
      : placeholder === "obj"
        ? '<p:ph idx="1"/>'
        : `<p:ph type="${placeholder}"/>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${name}"${hidden ? ' hidden="1"' : ""}/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

/** Un tableau de DrawingML dans son cadre ; chaque cellule est un texte, ou un `a:tc` déjà écrit. */
export function ptable(rows: readonly (readonly string[])[]): string {
  const cell = (text: string) =>
    text.startsWith("<a:tc")
      ? text
      : `<a:tc><a:txBody><a:bodyPr/>${ap(text)}</a:txBody></a:tc>`;
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Tableau"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid/>${rows.map((row) => `<a:tr h="370840">${row.map(cell).join("")}</a:tr>`).join("")}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

/** Une présentation PowerPoint, une diapositive par entrée de `slides`. */
export function pptx(
  slides: readonly PptxSlide[],
  parts: PptxParts = {},
): Uint8Array {
  const order = parts.order ?? slides.map((_, index) => index);
  const files: ZipFile[] = [];
  const presentationRelations: string[] = [];
  slides.forEach((slide, index) => {
    const n = index + 1;
    presentationRelations.push(
      `<Relationship Id="rIdS${n}" Type="${REL}/slide" Target="slides/slide${n}.xml"/>`,
    );
    const slideRelations: string[] = [];
    if (slide.notes !== undefined) {
      slideRelations.push(
        `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`,
      );
      files.push({
        name: `ppt/notesSlides/notesSlide${n}.xml`,
        data: `${xmlHead}<p:notes ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${slide.notes}</p:spTree></p:cSld></p:notes>`,
      });
    }
    if (slide.comments !== undefined) {
      slideRelations.push(
        `<Relationship Id="rIdC" Type="${REL}/comments" Target="../comments/comment${n}.xml"/>`,
      );
      files.push({
        name: `ppt/comments/comment${n}.xml`,
        data: `${xmlHead}<p:cmLst ${PPTX_NS}>${slide.comments}</p:cmLst>`,
      });
    }
    if (slide.modernComments !== undefined) {
      slideRelations.push(
        `<Relationship Id="rIdM" Type="${MS_REL}/comments" Target="../comments/modernComment_${n}.xml"/>`,
      );
      files.push({
        name: `ppt/comments/modernComment_${n}.xml`,
        data: `${xmlHead}<p188:cmLst xmlns:p188="${P188}" xmlns:a="${A}">${slide.modernComments}</p188:cmLst>`,
      });
    }
    files.push(
      slide.raw
        ? { name: `ppt/slides/slide${n}.xml`, data: "x", raw: slide.raw }
        : {
            name: `ppt/slides/slide${n}.xml`,
            data: `${xmlHead}<p:sld ${PPTX_NS}${slide.attributes ? ` ${slide.attributes}` : ""}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${slide.shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
          },
      {
        name: `ppt/slides/_rels/slide${n}.xml.rels`,
        data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${slideRelations.join("")}${slide.relationships ?? ""}</Relationships>`,
      },
    );
  });
  if (parts.commentAuthors !== undefined) {
    presentationRelations.push(
      `<Relationship Id="rIdCA" Type="${REL}/commentAuthors" Target="commentAuthors.xml"/>`,
    );
    files.push({
      name: "ppt/commentAuthors.xml",
      data: `${xmlHead}<p:cmAuthorLst ${PPTX_NS}>${parts.commentAuthors}</p:cmAuthorLst>`,
    });
  }
  if (parts.authors !== undefined) {
    presentationRelations.push(
      `<Relationship Id="rIdAU" Type="${MS_REL}/authors" Target="authors.xml"/>`,
    );
    files.push({
      name: "ppt/authors.xml",
      data: `${xmlHead}<p188:authorLst xmlns:p188="${P188}">${parts.authors}</p188:authorLst>`,
    });
  }
  return zip([
    {
      name: "[Content_Types].xml",
      data: `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="${parts.mainType ?? PPTX_MAIN}"/>${parts.overrides ?? ""}</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    },
    {
      name: "ppt/presentation.xml",
      data: `${xmlHead}<p:presentation ${PPTX_NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst>${order.map((index, k) => `<p:sldId id="${256 + k}" r:id="rIdS${index + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdMaster" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>${presentationRelations.join("")}${parts.relationships ?? ""}</Relationships>`,
    },
    ...files,
    ...(parts.files ?? []),
  ]);
}

export type OdpParts = {
  automaticStyles?: string;
  styles?: string;
  manifest?: string;
  files?: ZipFile[];
  mimetype?: string;
};

/** Une présentation OpenDocument, dont `body` est le contenu de `office:presentation`. */
export function odp(body: string, parts: OdpParts = {}): Uint8Array {
  const mimetype =
    parts.mimetype ?? "application/vnd.oasis.opendocument.presentation";
  return zip([
    { name: "mimetype", data: mimetype, method: 0 },
    {
      name: "META-INF/manifest.xml",
      data: `${xmlHead}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mimetype}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>${parts.manifest ?? ""}</manifest:manifest>`,
    },
    {
      name: "content.xml",
      data: `${xmlHead}<office:document-content ${ODF_NS} office:version="1.3"><office:automatic-styles>${parts.automaticStyles ?? ""}</office:automatic-styles><office:body><office:presentation>${body}</office:presentation></office:body></office:document-content>`,
    },
    {
      name: "styles.xml",
      data: `${xmlHead}<office:document-styles ${ODF_NS} office:version="1.3"><office:styles>${parts.styles ?? ""}</office:styles></office:document-styles>`,
    },
    ...(parts.files ?? []),
  ]);
}

/** Un cadre de texte d'une page OpenDocument, avec son rôle (`title`, `outline`, `footer`…). */
export function odpFrame(
  content: string,
  role?: string,
  attributes = "",
): string {
  return `<draw:frame${role ? ` presentation:class="${role}"` : ""}${attributes ? ` ${attributes}` : ""} svg:width="20cm" svg:height="3cm"><draw:text-box>${content}</draw:text-box></draw:frame>`;
}
