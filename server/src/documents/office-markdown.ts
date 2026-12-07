// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : le texte d'un document Word (`.docx`) ou OpenDocument (`.odt`), en Markdown.
 *
 * Ne tourne que dans le processus enfant (`office-text-child.ts`), sur des octets venus de
 * l'extérieur ; les tests l'appellent directement. Rien ici ne touche au réseau ni au disque : une
 * archive en mémoire ({@link openZip}), quelques parties lues par leur nom, et du texte.
 *
 * CE QUI EST RENDU : les titres (`#`), les paragraphes, les listes (`-` ou `1.`, en retrait par
 * niveau), les tableaux (tableau Markdown, la première ligne en en-tête), le texte des zones de
 * texte. Les commentaires, les modifications suivies et les notes ne sont JAMAIS mêlés au texte :
 * le corps porte une marque à leur place (`[commentaire 1]`, `[modification 1]`, `[note 1]`), et
 * leur contenu suit le corps, chacun sous son titre, avec son auteur et sa date quand le document
 * les donne. Le corps ne contient donc ni ce que les modifications suivies ajoutent, ni ce qu'elles
 * retirent : la marque `[modification n]` en tient la place.
 *
 * CE QUI N'EST JAMAIS LU : les images, les objets incorporés ou liés (OLE), les macros
 * (`vbaProject.bin`, `Basic/`), les modèles, les en-têtes et pieds de page, les tables des matières
 * et index (qui répètent le texte), et toute relation vers l'extérieur (`TargetMode="External"`,
 * `xlink:href`) : seules les parties nommées ici sont décompressées, et aucune adresse n'est suivie.
 * Le texte masqué n'est pas lu, et la fin du texte dit combien de passages l'étaient : ce qu'une
 * personne ne voit pas à l'écran n'arrive pas au modèle. Masqué sur le passage lui-même
 * (`w:vanish`, `text:hidden-text`, `text:hidden-paragraph`, `text:is-hidden`), ou par un style :
 * côté Word, le style de caractère, de paragraphe ou de tableau, leurs styles de base, les styles
 * par défaut et `w:docDefaults` ; côté OpenDocument, `text:display="none"` dans le style d'un
 * paragraphe ou d'un passage, leurs parents et les styles par défaut, et une section masquée. Un
 * texte écrit en blanc ou en très petit n'est pas masqué au sens du format : il est lu.
 */

import { type Attributes, parseXml, type XmlHandler } from "./office-xml";
import {
  hasCompoundFileSignature,
  hasZipSignature,
  openZip,
  type ZipArchive,
  type ZipLimits,
  ZipRefusal,
} from "./zip-archive";

export type OfficeFormat = "docx" | "odt";

export type OfficeLimits = ZipLimits & {
  /** Caractères rendus au plus, commentaires, modifications et notes compris. */
  maxCharacters: number;
};

/** Ce que le lecteur refuse, de lui-même. */
export type OfficeChildRefusal =
  /** Ni un document Word ni un document OpenDocument texte. */
  | "not-office"
  /**
   * Un fichier composite d'OLE : l'ancien format binaire de Word ou d'Excel (`.doc`, `.xls`), ou un
   * document Office protégé par un mot de passe, qui prend la même enveloppe.
   */
  | "legacy"
  /** Un document OpenDocument protégé par un mot de passe, ou une entrée chiffrée. */
  | "encrypted"
  | "malformed"
  /** Trop gros une fois décompressé (bombe ZIP), ou trop d'entrées dans l'archive. */
  | "unzipped-too-large";

export type OfficeReading =
  | {
      ok: true;
      format: OfficeFormat;
      text: string;
      /**
       * `false` si tout a été lu. Sinon, la part du corps lue, en pour cent : 100 quand le corps
       * l'a été en entier et que ce sont les commentaires, les modifications ou les notes qui
       * manquent.
       */
      truncated: false | { readPercent: number };
    }
  | { ok: false; reason: OfficeChildRefusal };

// ---------------------------------------------------------------------------------------------
// Le texte rendu, borné.
// ---------------------------------------------------------------------------------------------

/** Un bloc de texte : un paragraphe, un titre, un élément de liste, un tableau. */
type Block = { text: string; list: boolean };

/** Où vont les blocs terminés : le document, une cellule, un commentaire, une note… */
type Sink = { add(block: Block): void };

/** Coupe sans séparer une paire de substitution UTF-16. */
function cutAt(text: string, length: number): string {
  if (length <= 0) return "";
  if (text.length <= length) return text;
  const sliced = text.slice(0, length);
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

/** Le texte rendu : jamais plus de `max` caractères. */
class Writer implements Sink {
  private text = "";
  private previous: Block | null = null;
  full = false;

  constructor(private readonly max: number) {}

  add(block: Block): void {
    if (this.full) return;
    const separator =
      this.previous === null
        ? ""
        : this.previous.list && block.list
          ? "\n"
          : "\n\n";
    this.previous = block;
    const piece = separator + block.text;
    const room = this.max - this.text.length;
    if (piece.length > room) {
      this.text += cutAt(piece, room);
      this.full = true;
      return;
    }
    this.text += piece;
  }

  /** Ce qu'il reste de place, pour qu'un tableau cesse de grossir quand il ne tiendra plus. */
  get room(): number {
    return this.max - this.text.length;
  }

  result(): string {
    return this.text;
  }
}

/** Un collecteur : les blocs d'une cellule, d'un commentaire, d'une note, d'une zone de texte. */
class Collector implements Sink {
  readonly blocks: Block[] = [];
  add(block: Block): void {
    this.blocks.push(block);
  }
  /** Sur une ligne : les blocs séparés par `separator`, les fins de ligne en espaces. */
  inline(separator = " / "): string {
    return this.blocks
      .map((block) => block.text.replace(/\s*\n\s*/g, " ").trim())
      .filter((text) => text !== "")
      .join(separator);
  }
}

// ---------------------------------------------------------------------------------------------
// Les tableaux.
// ---------------------------------------------------------------------------------------------

/** Colonnes d'une ligne au plus : au-delà, la répétition s'arrête (ODF répète des cellules vides). */
const MAX_COLUMNS = 256;
/** Lignes d'un tableau au plus, répétitions comprises. */
const MAX_ROWS = 100_000;

class Table {
  readonly rows: string[][] = [];
  row: string[] | null = null;
  /** Caractères retenus : un tableau qui ne tiendra plus dans le texte cesse de grossir. */
  private size = 0;
  private overflow = false;

  constructor(private readonly room: () => number) {}

  addCell(text: string, repeat = 1): void {
    if (!this.row) return;
    for (let i = 0; i < repeat && this.row.length < MAX_COLUMNS; i++)
      this.row.push(text);
  }

  endRow(repeat = 1): void {
    const row = this.row;
    this.row = null;
    if (!row || this.overflow) return;
    const rowSize = row.reduce((total, cell) => total + cell.length + 3, 2);
    for (let i = 0; i < repeat && this.rows.length < MAX_ROWS; i++) {
      this.rows.push(row);
      this.size += rowSize;
      // La ligne qui dépasse est gardée : le tableau rendu dépasse alors la place, et la coupe se dit.
      if (this.size > this.room() + 1_000) {
        this.overflow = true;
        return;
      }
    }
  }

  /** Le tableau en Markdown ; imbriqué dans une cellule, sur une ligne. */
  render(nested: boolean): string {
    // Les cellules vides en fin de ligne, puis les lignes vides en fin de tableau, ne disent rien.
    const rows = this.rows.map((row) => {
      let end = row.length;
      while (end > 0 && row[end - 1] === "") end--;
      return row.slice(0, end);
    });
    while (rows.length > 0 && rows[rows.length - 1].length === 0) rows.pop();
    if (rows.length === 0) return "";
    if (nested) return rows.map((row) => row.join(" | ")).join(" ; ");
    const width = Math.max(1, ...rows.map((row) => row.length));
    const line = (row: readonly string[]) =>
      `| ${Array.from({ length: width }, (_, i) => (row[i] ?? "").replace(/\|/g, "\\|")).join(" | ")} |`;
    return [
      line(rows[0]),
      `| ${Array.from({ length: width }, () => "---").join(" | ")} |`,
      ...rows.slice(1).map(line),
    ].join("\n");
  }
}

// ---------------------------------------------------------------------------------------------
// Ce qui suit le corps : commentaires, modifications suivies, notes.
// ---------------------------------------------------------------------------------------------

type ChangeKind = "insertion" | "deletion" | "move-from" | "move-to";

type Change = { kind: ChangeKind; author: string; date: string; text: string };

type Annotation = { author: string; date: string; text: string };

const CHANGE_LABEL: Record<ChangeKind, string> = {
  insertion: "ajout",
  deletion: "suppression",
  "move-from": "déplacement, ancien emplacement",
  "move-to": "déplacement, nouvel emplacement",
};

/** Le jour d'une date ISO 8601, ou rien. */
function dayOf(value: string | undefined): string {
  return (value ?? "").trim().match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "";
}

/** ` (Auteur, 2026-12-07)`, ou ce qu'on en a, ou rien. */
function byline(author: string, date: string): string {
  const parts = [author.trim(), date].filter((part) => part !== "");
  return parts.length > 0 ? ` (${parts.join(", ")})` : "";
}

type CommentSlot = { id: string; annotation?: Annotation };
type NoteSlot = { id: string; text?: string };

/** Ce que le corps a rencontré, numéroté dans l'ordre où il le rencontre. */
class Annexes {
  readonly comments: CommentSlot[] = [];
  readonly changes: Change[] = [];
  readonly footnotes: NoteSlot[] = [];
  readonly endnotes: NoteSlot[] = [];
  hidden = 0;
  private readonly commentNumbers = new Map<string, number>();

  /** La marque d'un commentaire, la première fois qu'on le rencontre ; rien ensuite. */
  commentMarker(id: string): string {
    if (this.commentNumbers.has(id)) return "";
    this.comments.push({ id });
    this.commentNumbers.set(id, this.comments.length);
    return `[commentaire ${this.comments.length}]`;
  }

  addChange(change: Change): string {
    this.changes.push(change);
    return `[modification ${this.changes.length}]`;
  }

  footnoteMarker(id: string): string {
    this.footnotes.push({ id });
    return `[note ${this.footnotes.length}]`;
  }

  endnoteMarker(id: string): string {
    this.endnotes.push({ id });
    return `[note de fin ${this.endnotes.length}]`;
  }

  /** Les annexes, après le corps, chacune sous son titre. */
  write(sink: Sink): void {
    if (this.comments.length > 0) {
      sink.add({ text: "Commentaires du document :", list: false });
      this.comments.forEach(({ annotation }, index) => {
        const by = byline(annotation?.author ?? "", annotation?.date ?? "");
        sink.add({
          text: `[commentaire ${index + 1}]${by} : ${annotation?.text || "(vide)"}`,
          list: true,
        });
      });
    }
    if (this.changes.length > 0) {
      sink.add({
        text: "Modifications suivies, ni acceptées ni refusées (le texte plus haut ne contient ni ce qu'elles ajoutent ni ce qu'elles retirent : chaque marque en tient la place) :",
        list: false,
      });
      this.changes.forEach((change, index) => {
        const by = byline(change.author, change.date);
        sink.add({
          text: `[modification ${index + 1}] ${CHANGE_LABEL[change.kind]}${by} : « ${change.text.trim()} »`,
          list: true,
        });
      });
    }
    const notes = (title: string, label: string, slots: NoteSlot[]) => {
      if (slots.length === 0) return;
      sink.add({ text: title, list: false });
      slots.forEach(({ text }, index) => {
        sink.add({
          text: `[${label} ${index + 1}] ${text || "(vide)"}`,
          list: true,
        });
      });
    };
    notes("Notes de bas de page :", "note", this.footnotes);
    notes("Notes de fin :", "note de fin", this.endnotes);
    if (this.hidden > 0) {
      const many = this.hidden > 1;
      sink.add({
        text: `[Ce document contient ${this.hidden} passage${many ? "s" : ""} en texte masqué, qui n'${many ? "ont" : "a"} pas été lu${many ? "s" : ""}.]`,
        list: false,
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Les paragraphes.
// ---------------------------------------------------------------------------------------------

type Paragraph = {
  text: string;
  /** Niveau de titre, de 1 à 6, ou 0. */
  heading: number;
  list: { level: number; ordered: boolean; continuation: boolean } | null;
  /** Les blocs nés dans ce paragraphe (zone de texte, cadre) : rendus juste après lui. */
  after: Collector;
  /** Où va ce paragraphe une fois terminé. */
  sink: Sink;
};

function renderParagraph(paragraph: Paragraph): Block | null {
  const text = paragraph.text
    .replace(/[ \t]+$/gm, "")
    .replace(/^\n+|\n+$/g, "");
  if (text.trim() === "") return null;
  if (paragraph.heading > 0) {
    const line = text.replace(/\s*\n\s*/g, " ").trim();
    return { text: `${"#".repeat(paragraph.heading)} ${line}`, list: false };
  }
  if (paragraph.list) {
    const { level, ordered, continuation } = paragraph.list;
    const indent = "  ".repeat(Math.min(level, 9));
    const marker = continuation ? "   " : ordered ? "1. " : "- ";
    return {
      text: `${indent}${marker}${text.replace(/\n/g, `\n${indent}   `)}`,
      list: true,
    };
  }
  return { text, list: false };
}

/** Termine un paragraphe : son bloc, puis ce qui est né dedans. */
function finishParagraph(paragraph: Paragraph): void {
  const block = renderParagraph(paragraph);
  if (block) paragraph.sink.add(block);
  for (const inner of paragraph.after.blocks) paragraph.sink.add(inner);
}

/** Le nom d'une partie dans l'archive, sans la barre de tête des noms OPC, à la casse près. */
function entryName(zip: ZipArchive, partName: string): string | null {
  const wanted = partName.replace(/^\/+/, "");
  if (zip.has(wanted)) return wanted;
  const lower = wanted.toLowerCase();
  return zip.names.find((name) => name.toLowerCase() === lower) ?? null;
}

/**
 * LA GARDE DES MACROS. Les seules entrées qu'un document fait lire : ses parties XML et leurs
 * relations (`.xml`, `.rels`). Une relation, un type de contenu ou un manifeste qui désignerait une
 * autre entrée (la macro `vbaProject.bin`, un objet OLE, une image, une police) ne la fait jamais
 * décompresser : elle est absente pour le lecteur. `mimetype`, lu à part, est la seule exception.
 */
function readXml(zip: ZipArchive, name: string): Uint8Array | null {
  if (!/\.(?:xml|rels)$/i.test(name)) return null;
  return zip.read(name);
}

const intAttribute = (value: string | undefined): number | undefined => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) ? parsed : undefined;
};

/** Ignore tout : pour lire une partie dont seuls quelques éléments comptent. */
const visit = (
  open: (name: string, attributes: Attributes) => void,
): XmlHandler => ({
  open,
  close() {},
  text() {},
});

// ---------------------------------------------------------------------------------------------
// Word (WordprocessingML).
// ---------------------------------------------------------------------------------------------

/** Le type de la partie principale d'un document Word, macros ou modèle compris. */
const WORD_MAIN_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml",
  "application/vnd.ms-word.document.macroEnabled.main+xml",
  "application/vnd.ms-word.template.macroEnabledTemplate.main+xml",
]);

/** Les éléments dont rien n'est lu, avec tout ce qu'ils contiennent. */
const WORD_SKIPPED: ReadonlySet<string> = new Set([
  "mc:Fallback",
  "w:instrText",
  "w:delInstrText",
  "w:sectPr",
  "w:tblPrChange",
  "w:tblGrid",
  "w:trPr",
  "w:tblPrEx",
  "w:rPrChange",
  "w:pPrChange",
  "w:sdtPr",
  "w:sdtEndPr",
  "w:customXmlPr",
  "w:fldData",
  "w:object",
]);

type WordStyle = {
  basedOn?: string;
  name?: string;
  outline?: number;
  numId?: string;
  ilvl?: number;
  /** Le style masque son texte : `w:vanish` dans ses propriétés de caractère. */
  hidden: boolean;
  /** Ses styles de base, ceux de ses homonymes compris (un identifiant écrit deux fois). */
  bases: string[];
};

/** Un style masqué, et ses styles de base : de quoi savoir si un passage est masqué. */
type HiddenStyle = { hidden: boolean; bases: readonly string[] };

/**
 * Les styles d'un document Word, par sorte : de quoi reconnaître un titre et une liste, et savoir
 * quel texte un style masque. `defaults` : le style que prend un paragraphe, un passage ou un
 * tableau qui n'en nomme aucun. `hiddenByDefault` : `w:docDefaults` masque tout le document.
 */
type WordStyles = {
  paragraph: Map<string, WordStyle>;
  character: Map<string, WordStyle>;
  table: Map<string, WordStyle>;
  defaults: { paragraph?: string; character?: string; table?: string };
  hiddenByDefault: boolean;
};

/*
 * LES BORNES DE LA RÉSOLUTION DES STYLES MASQUÉS. C'est le document qui choisit la longueur d'une
 * chaîne de styles, le nombre de fois qu'il écrit un même style et le nombre de ses noms de classe :
 * la lecture les borne. À chaque borne, le passage est tenu pour MASQUÉ, pour qu'en cas de doute le
 * texte ne soit pas lu.
 */
/** Styles parcourus pour un passage : sa chaîne de styles de base, boucles comprises. */
const STYLE_CHAIN_LIMIT = 64;
/** Styles de base d'un même style, toutes ses définitions réunies (un style écrit plusieurs fois). */
const STYLE_BASES_LIMIT = 8;
/** Noms de style d'un `text:class-names` OpenDocument. */
const CLASS_NAMES_LIMIT = 16;

/**
 * Un style ou ses styles de base masquent-ils leur texte ? Chaîne bornée, boucles comprises : arrêté
 * à la borne avec des styles encore à voir, le passage est tenu pour masqué.
 */
function styleHides(
  styles: ReadonlyMap<string, HiddenStyle>,
  id: string | undefined,
): boolean {
  if (id === undefined) return false;
  const seen = new Set<string>();
  const queue = [id];
  while (queue.length > 0 && seen.size < STYLE_CHAIN_LIMIT) {
    const at = queue.pop() ?? "";
    if (seen.has(at)) continue;
    seen.add(at);
    const style = styles.get(at);
    if (!style) continue;
    if (style.hidden) return true;
    for (const base of style.bases) queue.push(base);
  }
  return queue.some((at) => !seen.has(at));
}

/**
 * Ajoute un style de base à un style (`w:basedOn`, `style:parent-style-name`). Au-delà de la borne,
 * la base n'est pas gardée : le style est tenu pour masqué.
 */
function addStyleBase(
  style: { hidden: boolean; bases: string[] },
  base: string,
): void {
  if (style.bases.length < STYLE_BASES_LIMIT) style.bases.push(base);
  else style.hidden = true;
}

/**
 * Les styles : de quoi reconnaître un titre et une liste, et le masquage qu'ils portent.
 *
 * LE MASQUAGE D'UN STYLE NE SE LÈVE PAS DANS UN AUTRE STYLE. `w:vanish` est une propriété à bascule
 * (ECMA-376, 17.7.3) : Word la combine d'un niveau de style à l'autre au lieu de prendre la plus
 * proche. Ici, un passage est masqué dès que l'un de ses styles le masque, à quelque niveau que ce
 * soit ; seul `w:vanish w:val="0"` posé sur le passage lui-même le démasque. On peut ainsi masquer
 * un peu plus que Word (deux styles masqués qui s'annulent). Un style écrit deux fois garde le
 * masquage et les bases des deux. Aux bornes de la résolution (voir {@link STYLE_CHAIN_LIMIT}), le
 * passage est tenu pour masqué.
 */
function readWordStyles(bytes: Uint8Array | null): WordStyles {
  const styles: WordStyles = {
    paragraph: new Map(),
    character: new Map(),
    table: new Map(),
    defaults: {},
    hiddenByDefault: false,
  };
  if (!bytes) return styles;
  let current: WordStyle | null = null;
  // Où l'on est : `w:vanish` ne compte que dans un `w:rPr` (pas celui de la marque de paragraphe,
  // dans `w:pPr`), et jamais dans `w:rPrChange`, qui garde l'ancienne mise en forme d'une
  // modification suivie. Des compteurs, pas un chemin : ils ne se perdent pas dans un XML profond.
  const open = { rPr: 0, pPr: 0, change: 0, defaults: 0, rPrDefault: 0 };
  const counted = new Map<string, keyof typeof open>([
    ["w:rPr", "rPr"],
    ["w:pPr", "pPr"],
    ["w:rPrChange", "change"],
    ["w:docDefaults", "defaults"],
    ["w:rPrDefault", "rPrDefault"],
  ]);
  parseXml(bytes, {
    open(name, attributes) {
      const counter = counted.get(name);
      if (counter) open[counter]++;
      if (name === "w:style") {
        const id = attributes["w:styleId"];
        const type = attributes["w:type"] ?? "paragraph";
        const map =
          type === "paragraph"
            ? styles.paragraph
            : type === "character"
              ? styles.character
              : type === "table"
                ? styles.table
                : null;
        current = null;
        if (!map || !id) return;
        const existing = map.get(id);
        current = existing ?? { hidden: false, bases: [] };
        if (!existing) map.set(id, current);
        const isDefault = attributes["w:default"];
        if (isDefault === "1" || isDefault === "true" || isDefault === "on")
          styles.defaults[type as keyof WordStyles["defaults"]] ??= id;
        return;
      }
      if (name === "w:vanish") {
        const value = attributes["w:val"];
        const on = value !== "0" && value !== "false" && value !== "off";
        if (!on || open.rPr === 0 || open.pPr > 0 || open.change > 0) return;
        if (current) current.hidden = true;
        else if (open.defaults > 0 && open.rPrDefault > 0)
          styles.hiddenByDefault = true;
        return;
      }
      if (!current) return;
      if (name === "w:basedOn") {
        const base = attributes["w:val"];
        current.basedOn ??= base;
        if (base !== undefined) addStyleBase(current, base);
      } else if (name === "w:name") current.name = attributes["w:val"];
      else if (name === "w:outlineLvl")
        current.outline = intAttribute(attributes["w:val"]);
      else if (name === "w:numId") current.numId = attributes["w:val"];
      else if (name === "w:ilvl")
        current.ilvl = intAttribute(attributes["w:val"]);
    },
    close(name) {
      const counter = counted.get(name);
      if (counter && open[counter] > 0) open[counter]--;
      if (name === "w:style") current = null;
    },
    text() {},
  });
  return styles;
}

/** Le niveau de titre d'un style (de 1 à 6), d'après son niveau de plan ou son nom. */
function styleHeading(
  styles: Map<string, WordStyle>,
  id: string | undefined,
): number {
  for (let hops = 0, at = id; at !== undefined && hops < 16; hops++) {
    const style = styles.get(at);
    if (!style) return 0;
    if (style.outline !== undefined)
      return style.outline >= 0 && style.outline < 9
        ? Math.min(style.outline + 1, 6)
        : 0;
    // Le nom d'un style intégré est écrit en anglais dans le fichier, quelle que soit la langue de
    // Word : « heading 1 », « Title ».
    const name = (style.name ?? "").toLowerCase();
    const heading = name.match(/^heading\s*([1-9])$/);
    if (heading) return Math.min(Number(heading[1]), 6);
    if (name === "title") return 1;
    at = style.basedOn;
  }
  return 0;
}

function styleNumbering(
  styles: Map<string, WordStyle>,
  id: string | undefined,
): { numId?: string; ilvl?: number } {
  for (let hops = 0, at = id; at !== undefined && hops < 16; hops++) {
    const style = styles.get(at);
    if (!style) return {};
    if (style.numId !== undefined)
      return { numId: style.numId, ilvl: style.ilvl };
    at = style.basedOn;
  }
  return {};
}

/** Les listes : pour chaque `numId` et chaque niveau, numérotée ou à puces. */
function readWordNumbering(
  bytes: Uint8Array | null,
): (numId: string, level: number) => boolean {
  const abstracts = new Map<string, Map<number, boolean>>();
  const nums = new Map<string, string>();
  if (bytes) {
    let abstract: Map<number, boolean> | null = null;
    let level: number | undefined;
    let num: string | null = null;
    parseXml(bytes, {
      open(name, attributes) {
        if (name === "w:abstractNum") {
          abstract = new Map();
          abstracts.set(attributes["w:abstractNumId"] ?? "", abstract);
        } else if (name === "w:lvl" && abstract) {
          level = intAttribute(attributes["w:ilvl"]);
        } else if (name === "w:numFmt" && abstract && level !== undefined) {
          const format = attributes["w:val"] ?? "bullet";
          abstract.set(level, format !== "bullet" && format !== "none");
        } else if (name === "w:num") {
          num = attributes["w:numId"] ?? null;
        } else if (name === "w:abstractNumId" && num !== null) {
          nums.set(num, attributes["w:val"] ?? "");
        }
      },
      close(name) {
        if (name === "w:abstractNum") abstract = null;
        else if (name === "w:lvl") level = undefined;
        else if (name === "w:num") num = null;
      },
      text() {},
    });
  }
  return (numId, level) =>
    abstracts.get(nums.get(numId) ?? "")?.get(level) ?? false;
}

/** Où vont les commentaires ou les notes d'une partie, une fois lus. */
type WordContainer = {
  element: "w:comment" | "w:footnote" | "w:endnote";
  found: Map<string, Annotation>;
};

type WordParagraph = Paragraph & {
  style?: string;
  numId?: string;
  ilvl?: number;
  outline?: number;
};

/**
 * Le corps d'un document Word, ou une partie faite de paragraphes (commentaires, notes). Un seul
 * passage, au fil de l'eau : chaque paragraphe est rendu dès qu'il se ferme.
 */
class WordReader implements XmlHandler {
  private skip = 0;
  private readonly paragraphs: WordParagraph[] = [];
  private readonly sinks: Sink[];
  private readonly tables: Table[] = [];
  private readonly cells: {
    collector: Collector;
    span: number;
    continued: boolean;
  }[] = [];
  /** Les modifications suivies ouvertes : leur texte va à la modification, pas au corps. */
  private readonly changes: Change[] = [];
  private inPPr = 0;
  private inRPr = 0;
  private inTcPr = 0;
  private inTblPr = 0;
  /**
   * Le passage en cours : son masquage direct (`w:vanish` sur lui, dans un sens ou dans l'autre), son
   * style de caractère, et s'il est masqué, décidé à son premier texte (ses propriétés le précèdent).
   */
  private run: {
    direct?: boolean;
    style?: string;
    hidden?: boolean;
    counted: boolean;
  } | null = null;
  /** Le style de chaque tableau ouvert, du plus extérieur au plus intérieur. */
  private readonly tableStyles: (string | undefined)[] = [];
  private inText = false;
  /** Les marques nées hors d'un paragraphe (un commentaire ouvert entre deux), pour le suivant. */
  private pending = "";
  private container: {
    id: string;
    annotation: Annotation;
    collector: Collector;
  } | null = null;

  constructor(
    top: Sink,
    private readonly styles: WordStyles,
    private readonly ordered: (numId: string, level: number) => boolean,
    private readonly annexes: Annexes,
    private readonly room: () => number,
    private readonly part: WordContainer | null,
  ) {
    this.sinks = [top];
  }

  private get sink(): Sink {
    return this.sinks[this.sinks.length - 1];
  }

  private append(text: string): void {
    const change = this.changes.at(-1);
    if (change) {
      change.text += text;
      return;
    }
    const paragraph = this.paragraphs.at(-1);
    if (paragraph) paragraph.text += text;
  }

  /** Une marque dans le corps ; dans le texte de la modification qui l'entoure s'il y en a une. */
  private mark(marker: string): void {
    if (marker === "") return;
    const change = this.changes.at(-1);
    const paragraph = this.paragraphs.at(-1);
    if (change) change.text += marker;
    else if (paragraph) paragraph.text += marker;
    else this.pending += marker;
  }

  private inRunText(): boolean {
    return this.run !== null && !this.runHidden();
  }

  /**
   * Le passage en cours est-il masqué ? Par lui-même d'abord : `w:vanish` posé sur lui décide, dans
   * un sens comme dans l'autre. Sinon, dès qu'un style le masque (voir {@link readWordStyles}) :
   * son style de caractère, celui de son paragraphe, celui d'un tableau qui le contient, chacun avec
   * ses styles de base ou le style par défaut de sa sorte, et `w:docDefaults`.
   */
  private runHidden(): boolean {
    const run = this.run;
    if (!run) return false;
    if (run.hidden !== undefined) return run.hidden;
    const { styles } = this;
    run.hidden =
      run.direct ??
      (styles.hiddenByDefault ||
        styleHides(styles.character, run.style ?? styles.defaults.character) ||
        styleHides(
          styles.paragraph,
          this.paragraphs.at(-1)?.style ?? styles.defaults.paragraph,
        ) ||
        this.tableStyles.some((style) =>
          styleHides(styles.table, style ?? styles.defaults.table),
        ));
    return run.hidden;
  }

  open(name: string, attributes: Attributes): void {
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    if (WORD_SKIPPED.has(name)) {
      this.skip = 1;
      return;
    }
    if (this.inPPr > 0) {
      // Les propriétés de la marque de paragraphe (`w:rPr`, avec ses `w:ins` et `w:del`, qui ne portent
      // pas de texte) sont sautées en entier. Sautées AVANT de compter : `skip` rend lui-même leur
      // fermeture, et les compter aussi laissait `inPPr` ouvert, ce qui perdait le paragraphe.
      if (name === "w:rPr") {
        this.skip = 1;
        return;
      }
      this.inPPr++;
      const paragraph = this.paragraphs.at(-1);
      // Dans les propriétés du paragraphe : son style, sa liste, son niveau de plan. Rien d'autre.
      if (!paragraph) return;
      if (name === "w:pStyle") paragraph.style = attributes["w:val"];
      else if (name === "w:numId") paragraph.numId = attributes["w:val"];
      else if (name === "w:ilvl")
        paragraph.ilvl = intAttribute(attributes["w:val"]);
      else if (name === "w:outlineLvl")
        paragraph.outline = intAttribute(attributes["w:val"]);
      return;
    }
    if (this.inRPr > 0) {
      this.inRPr++;
      const value = attributes["w:val"];
      const off = value === "0" || value === "false" || value === "off";
      if (name === "w:vanish" && this.run) this.run.direct = !off;
      else if (name === "w:rStyle" && this.run) this.run.style = value;
      return;
    }
    if (this.inTcPr > 0) {
      this.inTcPr++;
      const cell = this.cells.at(-1);
      if (!cell) return;
      if (name === "w:gridSpan")
        cell.span = Math.min(
          Math.max(1, intAttribute(attributes["w:val"]) ?? 1),
          MAX_COLUMNS,
        );
      else if (name === "w:vMerge")
        cell.continued = (attributes["w:val"] ?? "continue") === "continue";
      return;
    }
    if (this.inTblPr > 0) {
      this.inTblPr++;
      if (name === "w:tblStyle" && this.tableStyles.length > 0)
        this.tableStyles[this.tableStyles.length - 1] = attributes["w:val"];
      return;
    }
    switch (name) {
      case "w:comment":
      case "w:footnote":
      case "w:endnote": {
        if (this.part?.element !== name) return;
        const type = attributes["w:type"];
        // Les séparateurs de notes que Word écrit d'office ne sont pas des notes.
        if (type !== undefined && type !== "normal") {
          this.skip = 1;
          return;
        }
        const collector = new Collector();
        this.container = {
          id: attributes["w:id"] ?? "",
          annotation: {
            author: attributes["w:author"] ?? "",
            date: dayOf(attributes["w:date"]),
            text: "",
          },
          collector,
        };
        this.sinks.push(collector);
        return;
      }
      case "w:p": {
        const after = new Collector();
        this.paragraphs.push({
          text: this.pending,
          heading: 0,
          list: null,
          after,
          sink: this.sink,
        });
        this.pending = "";
        this.sinks.push(after);
        return;
      }
      case "w:pPr":
        this.inPPr = 1;
        return;
      case "w:r":
        this.run = { counted: false };
        return;
      case "w:rPr":
        if (this.run) this.inRPr = 1;
        else this.skip = 1;
        return;
      case "w:t":
      case "w:delText":
        this.inText = true;
        return;
      case "w:tab":
      case "w:ptab":
        if (this.inRunText()) this.append("\t");
        return;
      case "w:br":
      case "w:cr":
        if (this.inRunText()) this.append("\n");
        return;
      case "w:noBreakHyphen":
        if (this.inRunText()) this.append("-");
        return;
      case "w:ins":
      case "w:moveTo":
      case "w:del":
      case "w:moveFrom": {
        if (this.part) {
          // Dans un commentaire ou une note : le texte ajouté se lit, le texte retiré non.
          if (name === "w:del" || name === "w:moveFrom") this.skip = 1;
          return;
        }
        const change: Change = {
          kind:
            name === "w:ins"
              ? "insertion"
              : name === "w:del"
                ? "deletion"
                : name === "w:moveTo"
                  ? "move-to"
                  : "move-from",
          author: attributes["w:author"] ?? "",
          date: dayOf(attributes["w:date"]),
          text: "",
        };
        this.mark(this.annexes.addChange(change));
        this.changes.push(change);
        return;
      }
      case "w:commentRangeStart":
      case "w:commentReference":
        if (!this.part)
          this.mark(this.annexes.commentMarker(attributes["w:id"] ?? ""));
        return;
      case "w:footnoteReference":
        if (!this.part)
          this.mark(this.annexes.footnoteMarker(attributes["w:id"] ?? ""));
        return;
      case "w:endnoteReference":
        if (!this.part)
          this.mark(this.annexes.endnoteMarker(attributes["w:id"] ?? ""));
        return;
      case "w:tbl":
        this.tables.push(new Table(this.room));
        this.tableStyles.push(undefined);
        return;
      case "w:tblPr":
        if (this.tableStyles.length > 0) this.inTblPr = 1;
        else this.skip = 1;
        return;
      case "w:tr": {
        const table = this.tables.at(-1);
        if (table) table.row = [];
        return;
      }
      case "w:tc": {
        const collector = new Collector();
        this.cells.push({ collector, span: 1, continued: false });
        this.sinks.push(collector);
        return;
      }
      case "w:tcPr":
        this.inTcPr = 1;
        return;
      default:
        return;
    }
  }

  text(text: string): void {
    if (this.skip > 0 || !this.inText || !this.run) return;
    if (this.runHidden()) {
      if (!this.run.counted && text.trim() !== "") {
        this.run.counted = true;
        this.annexes.hidden++;
      }
      return;
    }
    this.append(text);
  }

  close(name: string): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (this.inPPr > 0) {
      this.inPPr--;
      return;
    }
    if (this.inRPr > 0) {
      this.inRPr--;
      return;
    }
    if (this.inTcPr > 0) {
      this.inTcPr--;
      return;
    }
    if (this.inTblPr > 0) {
      this.inTblPr--;
      return;
    }
    switch (name) {
      case "w:comment":
      case "w:footnote":
      case "w:endnote": {
        const container = this.container;
        if (this.part?.element !== name || !container) return;
        this.sinks.pop();
        container.annotation.text = container.collector.inline();
        this.part.found.set(container.id, container.annotation);
        this.container = null;
        return;
      }
      case "w:p": {
        const paragraph = this.paragraphs.pop();
        this.sinks.pop();
        if (!paragraph) return;
        this.shape(paragraph);
        finishParagraph(paragraph);
        return;
      }
      case "w:r":
        this.run = null;
        return;
      case "w:t":
      case "w:delText":
        this.inText = false;
        return;
      case "w:ins":
      case "w:moveTo":
      case "w:del":
      case "w:moveFrom":
        if (!this.part) this.changes.pop();
        return;
      case "w:tc": {
        const cell = this.cells.pop();
        this.sinks.pop();
        const table = this.tables.at(-1);
        if (!cell || !table) return;
        // Une cellule fusionnée verticalement avec celle du dessus est laissée vide.
        table.addCell(cell.continued ? "" : cell.collector.inline("<br>"));
        table.addCell("", cell.span - 1);
        return;
      }
      case "w:tr":
        this.tables.at(-1)?.endRow();
        return;
      case "w:tbl": {
        const table = this.tables.pop();
        this.tableStyles.pop();
        if (!table) return;
        const text = table.render(this.cells.length > 0);
        if (text !== "") this.sink.add({ text, list: false });
        return;
      }
      default:
        return;
    }
  }

  /** Le titre ou la liste d'un paragraphe Word, d'après ses propriétés et son style. */
  private shape(paragraph: WordParagraph): void {
    const outline = paragraph.outline;
    paragraph.heading =
      outline !== undefined && outline >= 0 && outline < 9
        ? Math.min(outline + 1, 6)
        : styleHeading(this.styles.paragraph, paragraph.style);
    if (paragraph.heading > 0) return;
    const fromStyle = styleNumbering(this.styles.paragraph, paragraph.style);
    const numId = paragraph.numId ?? fromStyle.numId;
    if (numId === undefined || numId === "0") return;
    const raw = paragraph.ilvl ?? fromStyle.ilvl ?? 0;
    const level = raw >= 0 ? Math.min(raw, 8) : 0;
    paragraph.list = {
      level,
      ordered: this.ordered(numId, level),
      continuation: false,
    };
  }
}

/** Une cible relative à un dossier de l'archive, ramenée à un nom d'entrée. */
function resolvePart(folder: string, target: string): string {
  const path = target.startsWith("/") ? target.slice(1) : folder + target;
  const parts: string[] = [];
  for (const piece of path.split("/")) {
    if (piece === "" || piece === ".") continue;
    if (piece === "..") parts.pop();
    else parts.push(piece);
  }
  return parts.join("/");
}

/**
 * Les relations internes d'une partie : le nom d'entrée de chaque type (styles, commentaires…).
 * Une relation vers l'extérieur (modèle distant, image ou objet liés) n'est jamais retenue.
 */
function readRelationships(
  zip: ZipArchive,
  partName: string,
): Map<string, string> {
  const slash = partName.lastIndexOf("/");
  const folder = slash < 0 ? "" : partName.slice(0, slash + 1);
  const file = partName.slice(slash + 1);
  const relsName = entryName(zip, `${folder}_rels/${file}.rels`);
  const byType = new Map<string, string>();
  if (!relsName) return byType;
  parseXml(
    readXml(zip, relsName) ?? new Uint8Array(),
    visit((name, attributes) => {
      if (name !== "pr:Relationship") return;
      if ((attributes.TargetMode ?? "").toLowerCase() === "external") return;
      const type = (attributes.Type ?? "").split("/").at(-1) ?? "";
      const target = attributes.Target ?? "";
      if (type === "" || target === "" || byType.has(type)) return;
      byType.set(type, resolvePart(folder, target));
    }),
  );
  return byType;
}

/** La partie principale d'un document Word, d'après `[Content_Types].xml`, ou null. */
function wordMainPart(zip: ZipArchive): string | null {
  const typesName = entryName(zip, "[Content_Types].xml");
  if (!typesName) return null;
  let main: string | null = null;
  parseXml(
    readXml(zip, typesName) ?? new Uint8Array(),
    visit((name, attributes) => {
      if (name !== "ct:Override" || main !== null) return;
      if (WORD_MAIN_TYPES.has((attributes.ContentType ?? "").trim()))
        main = attributes.PartName ?? null;
    }),
  );
  return main === null ? null : entryName(zip, main);
}

/**
 * Lit une partie avec `reader`, tant que le texte a de la place ; rend la part lue, en pour cent,
 * si la place a manqué en route.
 */
function readPart(
  bytes: Uint8Array,
  reader: XmlHandler,
  writer: Writer,
): number | null {
  let progress: () => number = () => 1;
  let readPercent: number | null = null;
  const stopped = () => {
    readPercent ??= Math.floor(progress() * 100);
  };
  parseXml(
    bytes,
    {
      open: (name, attributes) => {
        if (writer.full) stopped();
        else reader.open(name, attributes);
      },
      close: (name) => {
        if (writer.full) stopped();
        else reader.close(name);
      },
      text: (text) => {
        if (!writer.full) reader.text(text);
      },
    },
    (current) => {
      progress = current;
    },
  );
  if (!writer.full) return null;
  return Math.min(readPercent ?? 99, 99);
}

function readWord(
  zip: ZipArchive,
  mainName: string,
  writer: Writer,
): number | null {
  const relations = readRelationships(zip, mainName);
  const part = (type: string): Uint8Array | null => {
    const name = relations.get(type);
    const entry = name ? entryName(zip, name) : null;
    return entry ? readXml(zip, entry) : null;
  };
  const styles = readWordStyles(part("styles"));
  const ordered = readWordNumbering(part("numbering"));
  const annexes = new Annexes();
  const room = () => writer.room;

  const body = readXml(zip, mainName);
  if (!body) throw new ZipRefusal("malformed");
  const cut = readPart(
    body,
    new WordReader(writer, styles, ordered, annexes, room, null),
    writer,
  );
  if (cut !== null) return cut;

  const fill = (
    type: string,
    element: WordContainer["element"],
    slots: { id: string; annotation?: Annotation; text?: string }[],
  ) => {
    if (slots.length === 0) return;
    const found = new Map<string, Annotation>();
    const bytes = part(type);
    if (bytes) {
      parseXml(
        bytes,
        new WordReader(new Collector(), styles, ordered, annexes, room, {
          element,
          found,
        }),
      );
    }
    for (const slot of slots) {
      const annotation = found.get(slot.id);
      if (element === "w:comment") slot.annotation = annotation;
      else slot.text = annotation?.text;
    }
  };
  fill("comments", "w:comment", annexes.comments);
  fill("footnotes", "w:footnote", annexes.footnotes);
  fill("endnotes", "w:endnote", annexes.endnotes);
  annexes.write(writer);
  return writer.full ? 100 : null;
}

// ---------------------------------------------------------------------------------------------
// OpenDocument texte (ODF).
// ---------------------------------------------------------------------------------------------

const ODT_MIMETYPES: ReadonlySet<string> = new Set([
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.text-template",
]);

/** Les éléments dont rien n'est lu : index générés, formulaires, déclarations, objets, scripts. */
const ODT_SKIPPED: ReadonlySet<string> = new Set([
  "text:table-of-content",
  "text:alphabetical-index",
  "text:illustration-index",
  "text:table-index",
  "text:object-index",
  "text:user-index",
  "text:bibliography",
  "text:sequence-decls",
  "text:variable-decls",
  "text:user-field-decls",
  "text:dde-connection-decls",
  "text:note-citation",
  "text:section-source",
  "office:forms",
  "office:event-listeners",
  "office:scripts",
  "draw:image",
  "draw:object",
  "draw:object-ole",
  "draw:plugin",
  "table:table-columns",
  "table:table-column",
  "table:table-column-group",
  "table:table-header-columns",
  "table:table-source",
]);

/** Les styles de liste : pour chaque style et chaque niveau (à partir de 1), numérotée ou non. */
type ListStyles = Map<string, Map<number, boolean>>;

/**
 * Les styles d'un document OpenDocument dont la lecture a besoin : les styles de liste, et le
 * masquage que portent les styles de paragraphe et de texte (`text:display` autre que `true` dans
 * `style:text-properties`), avec leur style parent. `hiddenDefaults` : les sortes dont le style par
 * défaut masque son texte. Un nom écrit deux fois (dans `styles.xml` puis dans `content.xml`)
 * garde le masquage et les parents des deux. Aux bornes de la résolution (voir
 * {@link STYLE_CHAIN_LIMIT}), le passage est tenu pour masqué.
 */
type OdtStyles = {
  list: ListStyles;
  paragraph: Map<string, HiddenStyle & { bases: string[] }>;
  text: Map<string, HiddenStyle & { bases: string[] }>;
  hiddenDefaults: Set<string>;
};

function newOdtStyles(): OdtStyles {
  return {
    list: new Map(),
    paragraph: new Map(),
    text: new Map(),
    hiddenDefaults: new Set(),
  };
}

/** `text:display` masque le texte : `none`, ou `condition` (la condition n'est jamais évaluée). */
function odfDisplayHides(value: string | undefined): boolean {
  return value === "none" || value === "condition";
}

function odtStylesHandler(styles: OdtStyles): XmlHandler {
  let list: Map<number, boolean> | null = null;
  let style: (HiddenStyle & { hidden: boolean; bases: string[] }) | null = null;
  let defaultFamily: string | null = null;
  return {
    open(name, attributes) {
      if (name === "text:list-style") {
        list = new Map();
        styles.list.set(attributes["style:name"] ?? "", list);
        return;
      }
      if (name === "style:style") {
        const family = attributes["style:family"];
        const map =
          family === "paragraph"
            ? styles.paragraph
            : family === "text"
              ? styles.text
              : null;
        const id = attributes["style:name"];
        style = null;
        if (!map || id === undefined) return;
        const existing = map.get(id);
        style = existing ?? { hidden: false, bases: [] };
        if (!existing) map.set(id, style);
        const parent = attributes["style:parent-style-name"];
        if (parent !== undefined) addStyleBase(style, parent);
        return;
      }
      if (name === "style:default-style") {
        defaultFamily = attributes["style:family"] ?? null;
        return;
      }
      if (name === "style:text-properties" && list === null) {
        if (!odfDisplayHides(attributes["text:display"])) return;
        if (style) style.hidden = true;
        else if (defaultFamily !== null)
          styles.hiddenDefaults.add(defaultFamily);
        return;
      }
      if (!list) return;
      const level = intAttribute(attributes["text:level"]) ?? 1;
      if (name === "text:list-level-style-number") list.set(level, true);
      else if (
        name === "text:list-level-style-bullet" ||
        name === "text:list-level-style-image"
      )
        list.set(level, false);
    },
    close(name) {
      if (name === "text:list-style") list = null;
      else if (name === "style:style") style = null;
      else if (name === "style:default-style") defaultFamily = null;
    },
    text() {},
  };
}

/** Une région de modifications suivies, d'après `text:tracked-changes`. */
type Region = {
  change: Change;
  /** Une modification de mise en forme n'a pas de texte : ni marque ni annexe. */
  format: boolean;
  marked: boolean;
};

/** La lecture d'une région, dans `text:tracked-changes`. */
type RegionState = {
  region: Region;
  depth: number;
  info: number;
  field: "author" | "date" | null;
  date: string;
  paragraph: string | null;
};

/** Répétitions d'une ligne ou d'une cellule d'un tableau ODF, bornées. */
function repeatOf(value: string | undefined): number {
  const count = intAttribute(value) ?? 1;
  return count > 1 ? Math.min(count, MAX_ROWS) : 1;
}

class OdtReader implements XmlHandler {
  private skip = 0;
  private readonly paragraphs: Paragraph[] = [];
  private readonly sinks: Sink[];
  private readonly tables: Table[] = [];
  private readonly cells: { collector: Collector; repeat: number }[] = [];
  private readonly rowRepeats: number[] = [];
  private readonly lists: { style: string; level: number; started: boolean }[] =
    [];
  private styleSection: { handler: XmlHandler; depth: number } | null = null;
  private readonly regions = new Map<string, Region>();
  private region: RegionState | null = null;
  /** Les insertions ouvertes dans le corps : leur texte va à la modification, pas au corps. */
  private readonly inserting: Region[] = [];
  private readonly notes: { collector: Collector; slot: NoteSlot }[] = [];
  private annotation: {
    collector: Collector;
    slot: CommentSlot;
    author: string;
    date: string;
    field: "author" | "date" | null;
  } | null = null;
  private inBody = false;

  constructor(
    top: Sink,
    private readonly annexes: Annexes,
    private readonly room: () => number,
    private readonly styles: OdtStyles,
  ) {
    this.sinks = [top];
  }

  /**
   * Un paragraphe ou un passage masqué par son style, ses styles parents ou le style par défaut :
   * `text:display="none"` dans ses propriétés de texte, la forme que la norme donne au texte masqué.
   */
  private styleHides(name: string, attributes: Attributes): boolean {
    const { styles } = this;
    if (name === "text:p" || name === "text:h") {
      return (
        styles.hiddenDefaults.has("paragraph") ||
        styles.hiddenDefaults.has("text") ||
        styleHides(styles.paragraph, attributes["text:style-name"]) ||
        styleHides(styles.paragraph, attributes["text:cond-style-name"])
      );
    }
    const classes = (attributes["text:class-names"] ?? "")
      .split(/\s+/)
      .filter((style) => style !== "");
    // Plus de noms que la borne : le passage est tenu pour masqué, sans les lire.
    if (classes.length > CLASS_NAMES_LIMIT) return true;
    return [attributes["text:style-name"], ...classes].some(
      (style) => style && styleHides(styles.text, style),
    );
  }

  private get sink(): Sink {
    return this.sinks[this.sinks.length - 1];
  }

  private append(text: string): void {
    const inserting = this.inserting.at(-1);
    if (inserting) {
      inserting.change.text += text;
      return;
    }
    const annotation = this.annotation;
    if (annotation?.field) {
      annotation[annotation.field] += text;
      return;
    }
    const paragraph = this.paragraphs.at(-1);
    if (paragraph) paragraph.text += text;
  }

  private mark(marker: string): void {
    const paragraph = this.paragraphs.at(-1);
    if (marker !== "" && paragraph && this.inserting.length === 0)
      paragraph.text += marker;
  }

  private markRegion(region: Region): void {
    if (region.marked) return;
    region.marked = true;
    this.mark(this.annexes.addChange(region.change));
  }

  open(name: string, attributes: Attributes): void {
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    // Les styles automatiques de `content.xml`, avant le corps : ceux des listes, et le masquage.
    if (this.styleSection) {
      this.styleSection.depth++;
      this.styleSection.handler.open(name, attributes);
      return;
    }
    if (name === "office:automatic-styles" || name === "office:styles") {
      this.styleSection = {
        handler: odtStylesHandler(this.styles),
        depth: 1,
      };
      return;
    }
    if (name === "office:text") {
      this.inBody = true;
      return;
    }
    if (!this.inBody) return;
    if (this.region) {
      this.openInRegion(name);
      return;
    }
    if (ODT_SKIPPED.has(name)) {
      this.skip = 1;
      return;
    }
    switch (name) {
      case "text:changed-region": {
        const region: Region = {
          change: { kind: "insertion", author: "", date: "", text: "" },
          format: false,
          marked: false,
        };
        this.regions.set(
          attributes["text:id"] ?? attributes["xml:id"] ?? "",
          region,
        );
        this.region = {
          region,
          depth: 1,
          info: 0,
          field: null,
          date: "",
          paragraph: null,
        };
        return;
      }
      case "text:hidden-text":
      case "text:hidden-paragraph":
        this.annexes.hidden++;
        this.skip = 1;
        return;
      case "text:section":
        if (odfDisplayHides(attributes["text:display"])) {
          this.annexes.hidden++;
          this.skip = 1;
        }
        return;
      case "text:span":
      case "text:a":
        if (this.styleHides(name, attributes)) {
          this.annexes.hidden++;
          this.skip = 1;
        }
        return;
      case "text:h":
      case "text:p": {
        if (
          attributes["text:is-hidden"] === "true" ||
          this.styleHides(name, attributes)
        ) {
          this.annexes.hidden++;
          this.skip = 1;
          return;
        }
        const heading =
          name === "text:h"
            ? Math.min(
                Math.max(
                  intAttribute(attributes["text:outline-level"]) ?? 1,
                  1,
                ),
                6,
              )
            : 0;
        const list = this.lists.at(-1);
        let shape: Paragraph["list"] = null;
        if (list && heading === 0) {
          const ordered =
            this.styles.list.get(list.style)?.get(list.level + 1) ?? false;
          shape = { level: list.level, ordered, continuation: list.started };
          list.started = true;
        }
        const after = new Collector();
        this.paragraphs.push({
          text: "",
          heading,
          list: shape,
          after,
          sink: this.sink,
        });
        this.sinks.push(after);
        return;
      }
      case "text:list": {
        const outer = this.lists.at(-1);
        this.lists.push({
          style: attributes["text:style-name"] ?? outer?.style ?? "",
          level: outer ? Math.min(outer.level + 1, 9) : 0,
          started: false,
        });
        return;
      }
      case "text:list-item":
      case "text:list-header": {
        const list = this.lists.at(-1);
        // Un en-tête de liste n'a pas de puce : ses paragraphes sont des suites.
        if (list) list.started = name === "text:list-header";
        return;
      }
      case "text:s": {
        const count = intAttribute(attributes["text:c"]) ?? 1;
        this.append(" ".repeat(count > 0 ? Math.min(count, 100) : 1));
        return;
      }
      case "text:tab":
        this.append("\t");
        return;
      case "text:line-break":
        this.append("\n");
        return;
      case "text:note": {
        const endnote = attributes["text:note-class"] === "endnote";
        const id = attributes["text:id"] ?? "";
        this.mark(
          endnote
            ? this.annexes.endnoteMarker(id)
            : this.annexes.footnoteMarker(id),
        );
        const slots = endnote ? this.annexes.endnotes : this.annexes.footnotes;
        this.notes.push({
          collector: new Collector(),
          slot: slots[slots.length - 1],
        });
        return;
      }
      case "text:note-body": {
        const note = this.notes.at(-1);
        if (note) this.sinks.push(note.collector);
        return;
      }
      case "office:annotation": {
        this.mark(
          this.annexes.commentMarker(`odt-${this.annexes.comments.length}`),
        );
        const collector = new Collector();
        this.annotation = {
          collector,
          slot: this.annexes.comments[this.annexes.comments.length - 1],
          author: "",
          date: "",
          field: null,
        };
        this.sinks.push(collector);
        return;
      }
      case "dc:creator":
        if (this.annotation) this.annotation.field = "author";
        return;
      case "dc:date":
        if (this.annotation) this.annotation.field = "date";
        return;
      case "text:change": {
        const region = this.regions.get(attributes["text:change-id"] ?? "");
        if (region && !region.format) this.markRegion(region);
        return;
      }
      case "text:change-start": {
        const region = this.regions.get(attributes["text:change-id"] ?? "");
        if (!region || region.format) return;
        this.markRegion(region);
        if (region.change.kind === "insertion") this.inserting.push(region);
        return;
      }
      case "text:change-end": {
        const region = this.regions.get(attributes["text:change-id"] ?? "");
        const at = region ? this.inserting.lastIndexOf(region) : -1;
        if (at >= 0) this.inserting.splice(at, 1);
        return;
      }
      case "table:table":
        this.tables.push(new Table(this.room));
        return;
      case "table:table-row": {
        const table = this.tables.at(-1);
        if (table) table.row = [];
        this.rowRepeats.push(
          repeatOf(attributes["table:number-rows-repeated"]),
        );
        return;
      }
      case "table:table-cell":
      case "table:covered-table-cell": {
        const collector = new Collector();
        this.cells.push({
          collector,
          repeat: repeatOf(attributes["table:number-columns-repeated"]),
        });
        this.sinks.push(collector);
        return;
      }
      default:
        return;
    }
  }

  /** Dans `text:changed-region` : le genre, l'auteur, la date, et le texte retiré. */
  private openInRegion(name: string): void {
    const state = this.region;
    if (!state) return;
    state.depth++;
    if (state.info > 0) {
      state.info++;
      state.field =
        name === "dc:creator" ? "author" : name === "dc:date" ? "date" : null;
      return;
    }
    if (name === "text:insertion") state.region.change.kind = "insertion";
    else if (name === "text:deletion") state.region.change.kind = "deletion";
    else if (name === "text:format-change") state.region.format = true;
    else if (name === "office:change-info") state.info = 1;
    else if (name === "text:p" || name === "text:h") state.paragraph = "";
    else if (name === "text:s" && state.paragraph !== null)
      state.paragraph += " ";
    else if (name === "text:tab" && state.paragraph !== null)
      state.paragraph += "\t";
  }

  text(text: string): void {
    if (this.skip > 0 || this.styleSection) return;
    const state = this.region;
    if (state) {
      if (state.info > 0) {
        if (state.field === "author") state.region.change.author += text;
        else if (state.field === "date") state.date += text;
      } else if (state.paragraph !== null) {
        state.paragraph += text;
      }
      return;
    }
    if (this.inBody) this.append(text);
  }

  close(name: string): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (this.styleSection) {
      this.styleSection.depth--;
      if (this.styleSection.depth === 0) this.styleSection = null;
      else this.styleSection.handler.close(name);
      return;
    }
    if (name === "office:text") {
      this.inBody = false;
      return;
    }
    if (!this.inBody) return;
    const state = this.region;
    if (state) {
      state.depth--;
      if (state.info > 0) {
        state.info--;
        state.field = null;
        if (state.info === 0) state.region.change.date = dayOf(state.date);
      } else if (
        (name === "text:p" || name === "text:h") &&
        state.paragraph !== null
      ) {
        const piece = state.paragraph.trim();
        const change = state.region.change;
        if (piece !== "")
          change.text += change.text === "" ? piece : ` / ${piece}`;
        state.paragraph = null;
      }
      if (state.depth === 0) {
        state.region.change.author = state.region.change.author.trim();
        this.region = null;
      }
      return;
    }
    switch (name) {
      case "text:h":
      case "text:p": {
        const paragraph = this.paragraphs.pop();
        this.sinks.pop();
        if (!paragraph) return;
        const inserting = this.inserting.at(-1);
        if (inserting && inserting.change.text !== "")
          inserting.change.text += " / ";
        finishParagraph(paragraph);
        return;
      }
      case "text:list":
        this.lists.pop();
        return;
      case "text:note-body":
        if (this.notes.length > 0) this.sinks.pop();
        return;
      case "text:note": {
        const note = this.notes.pop();
        if (note?.slot) note.slot.text = note.collector.inline();
        return;
      }
      case "office:annotation": {
        const annotation = this.annotation;
        if (!annotation) return;
        this.sinks.pop();
        if (annotation.slot) {
          annotation.slot.annotation = {
            author: annotation.author.trim(),
            date: dayOf(annotation.date),
            text: annotation.collector.inline(),
          };
        }
        this.annotation = null;
        return;
      }
      case "dc:creator":
      case "dc:date":
        if (this.annotation) this.annotation.field = null;
        return;
      case "table:table-cell":
      case "table:covered-table-cell": {
        const cell = this.cells.pop();
        this.sinks.pop();
        const table = this.tables.at(-1);
        if (cell && table)
          table.addCell(cell.collector.inline("<br>"), cell.repeat);
        return;
      }
      case "table:table-row":
        this.tables.at(-1)?.endRow(this.rowRepeats.pop() ?? 1);
        return;
      case "table:table": {
        const table = this.tables.pop();
        if (!table) return;
        const text = table.render(this.cells.length > 0);
        if (text !== "") this.sink.add({ text, list: false });
        return;
      }
      default:
        return;
    }
  }

  /**
   * Après le corps : le texte des insertions perd le « / » d'une fin de paragraphe, et une région
   * que le corps n'a jamais désignée est tout de même dite.
   */
  finish(): void {
    for (const region of this.regions.values()) {
      region.change.text = region.change.text
        .replace(/(?:\s*\/\s*)+$/, "")
        .trim();
      if (!region.format && !region.marked) {
        region.marked = true;
        this.annexes.addChange(region.change);
      }
    }
  }
}

/** Un document OpenDocument chiffré déclare `manifest:encryption-data` dans son manifeste. */
function odtEncrypted(zip: ZipArchive): boolean {
  const manifest = entryName(zip, "META-INF/manifest.xml");
  if (!manifest) return false;
  let encrypted = false;
  parseXml(
    readXml(zip, manifest) ?? new Uint8Array(),
    visit((name) => {
      if (name === "manifest:encryption-data") encrypted = true;
    }),
  );
  return encrypted;
}

function readOdt(zip: ZipArchive, writer: Writer): number | null {
  const styles = newOdtStyles();
  const stylesName = entryName(zip, "styles.xml");
  const stylesBytes = stylesName ? readXml(zip, stylesName) : null;
  if (stylesBytes) parseXml(stylesBytes, odtStylesHandler(styles));
  const contentName = entryName(zip, "content.xml");
  const content = contentName ? readXml(zip, contentName) : null;
  if (!content) throw new ZipRefusal("malformed");
  const annexes = new Annexes();
  const reader = new OdtReader(writer, annexes, () => writer.room, styles);
  const cut = readPart(content, reader, writer);
  if (cut !== null) return cut;
  reader.finish();
  annexes.write(writer);
  return writer.full ? 100 : null;
}

// ---------------------------------------------------------------------------------------------
// La porte.
// ---------------------------------------------------------------------------------------------

/** Lit un document Word ou OpenDocument texte. Ne lève jamais : un refus est rendu comme tel. */
export function readOfficeDocument(
  bytes: Uint8Array,
  limits: OfficeLimits,
): OfficeReading {
  if (hasCompoundFileSignature(bytes)) return { ok: false, reason: "legacy" };
  if (!hasZipSignature(bytes)) return { ok: false, reason: "not-office" };
  try {
    const zip = openZip(bytes, limits);
    const writer = new Writer(limits.maxCharacters);
    let format: OfficeFormat;
    let cut: number | null;
    if (zip.has("mimetype")) {
      const declared = new TextDecoder()
        .decode(zip.read("mimetype") ?? new Uint8Array())
        .trim();
      if (!ODT_MIMETYPES.has(declared))
        return { ok: false, reason: "not-office" };
      if (odtEncrypted(zip)) return { ok: false, reason: "encrypted" };
      format = "odt";
      cut = readOdt(zip, writer);
    } else {
      const main = wordMainPart(zip);
      if (main === null) return { ok: false, reason: "not-office" };
      format = "docx";
      cut = readWord(zip, main, writer);
    }
    return {
      ok: true,
      format,
      text: writer.result(),
      truncated: cut === null ? false : { readPercent: Math.max(0, cut) },
    };
  } catch (error) {
    if (error instanceof ZipRefusal) {
      const reason: OfficeChildRefusal =
        error.reason === "too-large"
          ? "unzipped-too-large"
          : error.reason === "encrypted"
            ? "encrypted"
            : "malformed";
      return { ok: false, reason };
    }
    return { ok: false, reason: "malformed" };
  }
}
