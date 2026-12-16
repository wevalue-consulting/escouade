// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : lire le XML d'un document Word ou OpenDocument, élément par élément, avec des
 * noms qui ne dépendent pas des préfixes que l'auteur a choisis.
 *
 * ANALYSEUR : htmlparser2 10.1.0 (MIT), en mode XML, déjà dans l'arbre du serveur par `mailparser`,
 * qui l'épingle à cette version. Un analyseur au fil de l'eau, en JavaScript, sans arbre en mémoire :
 *  - il ne traite AUCUNE déclaration de type de document. Une entité déclarée dans un DOCTYPE
 *    (`<!ENTITY a "…">`) n'est jamais développée : `&a;` reste tel quel. Pas d'expansion en chaîne
 *    (« billion laughs »), pas d'entité externe (XXE), donc rien à aller chercher ;
 *  - il ne décode que les cinq entités de XML et les références numériques ;
 *  - il ne lève pas sur un XML mal formé : il rend ce qu'il peut, et les ouvertures et fermetures
 *    qu'il annonce restent appariées.
 * Écartés : `fast-xml-parser` 5.11.0 (présent par `@better-auth/sso`), touché par deux avis ouverts
 * (GHSA-7cfw-w2rf-f3jc, GHSA-474x-hrwr-fgx4, temps quadratique) et qui développe les entités d'un
 * DOCTYPE ; `@xmldom/xmldom` 0.9.12, un arbre DOM entier en mémoire, et quinze avis en 2026 sur les
 * versions précédentes. Aucun avis n'est publié pour htmlparser2 ni pour `entities`, sa seule
 * dépendance utilisée ici (base GitHub Advisory, interrogée le 7 décembre 2026).
 *
 * LES ESPACES DE NOMS. Un document peut nommer ses préfixes comme il veut : `<w:p>` chez Word, mais
 * `<x:p xmlns:x="…/wordprocessingml/2006/main">` est le même élément. Chaque nom est ramené ici à un
 * préfixe fixe, d'après l'adresse de son espace de noms ({@link NAMESPACES}) : le lecteur ne compare
 * que ces noms-là. Un espace inconnu donne `?:nom`, que personne ne lit.
 */

import { Parser } from "htmlparser2";

/** Les espaces de noms lus, et le préfixe fixe que chacun prend. */
const NAMESPACES: Readonly<Record<string, string>> = {
  // WordprocessingML, transitionnel et strict.
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.openxmlformats.org/package/2006/relationships": "pr",
  "http://schemas.openxmlformats.org/package/2006/content-types": "ct",
  // Escouade (#1719) : les propriétés personnalisées du paquet, où Word écrit « Marqué comme final ».
  "http://schemas.openxmlformats.org/officeDocument/2006/custom-properties":
    "cup",
  "http://purl.oclc.org/ooxml/officeDocument/customProperties": "cup",
  "http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes": "vt",
  "http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes": "vt",
  // Escouade (#571, tableur) : SpreadsheetML, et l'attribut `r:id` d'une feuille du classeur.
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "x",
  "http://purl.oclc.org/ooxml/spreadsheetml/main": "x",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  // Escouade (#1407) : PresentationML, le texte de DrawingML (`a:p`, `a:t`, `a:tbl`), et les
  // commentaires « modernes » de PowerPoint (2018).
  "http://schemas.openxmlformats.org/presentationml/2006/main": "p",
  "http://purl.oclc.org/ooxml/presentationml/main": "p",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://schemas.microsoft.com/office/powerpoint/2018/8/main": "p188",
  // OpenDocument.
  "urn:oasis:names:tc:opendocument:xmlns:office:1.0": "office",
  "urn:oasis:names:tc:opendocument:xmlns:text:1.0": "text",
  "urn:oasis:names:tc:opendocument:xmlns:table:1.0": "table",
  "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0": "draw",
  "urn:oasis:names:tc:opendocument:xmlns:style:1.0": "style",
  "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0": "manifest",
  // Escouade (#1407) : les présentations OpenDocument, et les commentaires qu'y écrit LibreOffice.
  "urn:oasis:names:tc:opendocument:xmlns:presentation:1.0": "presentation",
  "http://openoffice.org/2009/office": "officeooo",
  // Escouade (#1454) : l'extension où LibreOffice écrit qu'une forme est masquée
  // (`drawooo:display`), dans Impress comme dans Writer.
  "http://openoffice.org/2010/draw": "drawooo",
  // Escouade (#571, tableur) : les formats de nombre d'un classeur (`;;;`, qui ne montre rien).
  "urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0": "number",
  "http://purl.org/dc/elements/1.1/": "dc",
  "http://www.w3.org/XML/1998/namespace": "xml",
};

export type Attributes = Readonly<Record<string, string>>;

/** Ce que reçoit celui qui lit un document : des noms ramenés à leur préfixe fixe. */
export interface XmlHandler {
  open(name: string, attributes: Attributes): void;
  close(name: string): void;
  text(text: string): void;
}

/**
 * Le texte d'une partie. UTF-8 par défaut, comme l'écrivent Word et LibreOffice ; UTF-16 si une
 * marque d'ordre le dit, ce que la norme permet.
 */
function decode(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

type Scope = ReadonlyMap<string, string>;

const BASE_SCOPE: Scope = new Map([
  ["xml", "http://www.w3.org/XML/1998/namespace"],
]);

/** `préfixe:nom` d'après l'espace de noms ; un attribut sans préfixe n'a pas d'espace de noms. */
function canonical(qualified: string, scope: Scope, element: boolean): string {
  const colon = qualified.indexOf(":");
  const prefix = colon < 0 ? "" : qualified.slice(0, colon);
  const local = colon < 0 ? qualified : qualified.slice(colon + 1);
  if (prefix === "" && !element) return local;
  const uri = scope.get(prefix);
  if (uri === undefined) return prefix === "" ? local : `?:${local}`;
  const fixed = NAMESPACES[uri];
  return fixed === undefined ? `?:${local}` : `${fixed}:${local}`;
}

/**
 * Lit une partie XML d'un bout à l'autre et la passe à `handler`. Rend une fonction qui dit où en
 * est la lecture (de 0 à 1), pour qu'un lecteur arrêté en route puisse dire jusqu'où il est allé.
 */
export function parseXml(
  bytes: Uint8Array,
  handler: XmlHandler,
  onProgress?: (progress: () => number) => void,
): void {
  const source = decode(bytes);
  const scopes: Scope[] = [];
  const parser = new Parser(
    {
      onopentag(rawName, rawAttributes) {
        const outer = scopes.at(-1) ?? BASE_SCOPE;
        let scope: Map<string, string> | null = null;
        for (const [key, value] of Object.entries(rawAttributes)) {
          if (key === "xmlns" || key.startsWith("xmlns:")) {
            scope ??= new Map(outer);
            scope.set(key === "xmlns" ? "" : key.slice(6), value);
          }
        }
        const current = scope ?? outer;
        scopes.push(current);
        const attributes: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawAttributes)) {
          if (key === "xmlns" || key.startsWith("xmlns:")) continue;
          attributes[canonical(key, current, false)] = value;
        }
        handler.open(canonical(rawName, current, true), attributes);
      },
      onclosetag(rawName) {
        const current = scopes.pop() ?? BASE_SCOPE;
        handler.close(canonical(rawName, current, true));
      },
      ontext(text) {
        handler.text(text);
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  onProgress?.(() =>
    source.length === 0 ? 1 : Math.min(1, parser.startIndex / source.length),
  );
  parser.write(source);
  parser.end();
}
