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
  /** Des relations de plus pour `word/document.xml`, telles quelles. */
  relationships?: string;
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
    kind: "styles" | "numbering" | "comments" | "footnotes" | "endnotes",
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
        data: `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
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
// OpenDocument.
// ---------------------------------------------------------------------------------------------

const ODF_NS = [
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"',
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"',
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"',
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"',
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"',
  'xmlns:dc="http://purl.org/dc/elements/1.1/"',
  'xmlns:xlink="http://www.w3.org/1999/xlink"',
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"',
  'xmlns:script="urn:oasis:names:tc:opendocument:xmlns:script:1.0"',
].join(" ");

export type OdtParts = {
  automaticStyles?: string;
  styles?: string;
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
        data: `${xmlHead}<office:document-styles ${ODF_NS} office:version="1.3"><office:styles>${parts.styles ?? ""}</office:styles></office:document-styles>`,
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
