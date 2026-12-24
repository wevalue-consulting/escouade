// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : le texte d'un document Word (`.docx`) ou OpenDocument (`.odt`), en Markdown, et
 * les valeurs d'un classeur Excel (`.xlsx`) ou OpenDocument (`.ods`), chacune avec sa feuille et sa
 * cellule (voir « Les classeurs », plus bas). Escouade (#1407) : le texte d'une présentation
 * PowerPoint (`.pptx`) ou OpenDocument (`.odp`), diapositive par diapositive, avec ses notes de
 * l'orateur et ses commentaires (voir « Les présentations », plus bas).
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
 * retirent : la marque `[modification n]` en tient la place. Il en va de même dans le texte d'un
 * commentaire ou d'une note : une modification suivie y porte sa marque, et rejoint la même liste
 * (#1766).
 *
 * CE QUI N'EST JAMAIS LU : les images, les objets incorporés ou liés (OLE), les macros
 * (`vbaProject.bin`, `Basic/`), les modèles, les tables des matières et index (qui répètent le
 * texte), et toute relation vers l'extérieur (`TargetMode="External"`, `xlink:href`) : seules les
 * parties nommées ici sont décompressées, et aucune adresse n'est suivie.
 *
 * LES EN-TÊTES ET PIEDS DE PAGE (#1767) se lisent après le corps, sous leur titre (« En-têtes et
 * pieds de page : »), chaque texte distinct une fois ({@link writeMargins}) : ceux de chaque section
 * d'un document Word, de première page et de pages paires compris, et ceux des pages maîtresses d'un
 * document OpenDocument (`styles.xml`) que la page montre. Leurs modifications suivies, commentaires
 * et notes portent leur marque et rejoignent les listes du corps. Le texte de recherche de
 * l'inventaire d'un lot les lit aussi, à part ({@link WordSearchText}, #1434).
 * Le texte masqué n'est pas lu pour le modèle (le texte de recherche, lui, le lit), et la fin du
 * texte dit combien de passages l'étaient : ce qu'une personne ne voit pas à l'écran n'arrive pas
 * au modèle. Masqué sur le passage lui-même
 * (`w:vanish`, `text:hidden-text`, `text:hidden-paragraph`, `text:is-hidden`), ou par un style :
 * côté Word, le style de caractère, de paragraphe ou de tableau, leurs styles de base, les styles
 * par défaut et `w:docDefaults` ; côté OpenDocument, `text:display="none"` dans le style d'un
 * paragraphe ou d'un passage, leurs parents et les styles par défaut, et une section masquée. Un
 * texte écrit en blanc ou en très petit n'est pas masqué au sens du format : il est lu.
 *
 * LA RESTRICTION DE MODIFICATION D'UN DOCUMENT WORD (#1077). La partie de paramètres
 * (`word/settings.xml`, par la relation `settings`) est aussi lue, après le texte, sous les mêmes
 * bornes, pour ses seuls éléments `w:documentProtection` et `w:writeProtection` : rien n'en passe
 * dans le texte, la lecture rend un état codé (`restriction-modification.ts`). Aucune protection
 * n'est retirée ni contournée : l'empreinte d'un mot de passe n'est jamais lue pour elle-même, seule
 * sa présence compte. Un document OpenDocument ou un classeur n'a pas cet état. « Marqué comme
 * final » se lit à part, dans les propriétés personnalisées du paquet, pour sa seule propriété
 * `_MarkAsFinal` (#1719, `readMarkedFinal`).
 */

import { compoundFileRefusal } from "./fichier-composite";
import { type Attributes, parseXml, type XmlHandler } from "./office-xml";
import {
  RESTRICTION_KINDS,
  type RestrictionKind,
  type WordEditRestriction,
} from "./restriction-modification";
import {
  hasCompoundFileSignature,
  hasZipSignature,
  openZip,
  type ZipArchive,
  type ZipLimits,
  ZipRefusal,
} from "./zip-archive";

export type OfficeFormat = "docx" | "odt" | "xlsx" | "ods" | "pptx" | "odp";

export type OfficeLimits = ZipLimits & {
  /** Caractères rendus au plus, commentaires, modifications et notes compris. */
  maxCharacters: number;
};

/** Ce que le lecteur refuse, de lui-même. */
export type OfficeChildRefusal =
  /** Ni un document, ni un classeur, ni une présentation de Word, d'Excel, de PowerPoint ou OpenDocument. */
  | "not-office"
  /**
   * Un fichier composite d'OLE qui n'est pas un document Office chiffré : l'ancien format binaire
   * de Word, d'Excel ou de PowerPoint (`.doc`, `.xls`, `.ppt`).
   */
  | "legacy"
  /**
   * Un document protégé par un mot de passe : OpenDocument, Word, Excel ou PowerPoint (un fichier
   * composite qui porte un paquet chiffré, #1546), ou une entrée chiffrée.
   */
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
       * manquent. Pour un classeur, `sheet` dit en plus la feuille (son rang) et la cellule où la
       * lecture s'est arrêtée. Escouade (#658) : quand la place a manqué hors d'une cellule (entre
       * deux feuilles, dans les fusions d'une feuille), `next` dit à la place où reprendre : la
       * première feuille dont aucune valeur n'a été écrite.
       */
      truncated:
        | false
        | { readPercent: number; sheet?: SheetStop; next?: SheetStop };
      /**
       * Escouade (#658) : les feuilles de valeurs du classeur, quand la lecture partait d'une cellule
       * donnée (`start`). La note dit alors « feuille 2 sur 3 », ou qu'il n'y a pas de feuille 5.
       */
      sheets?: number;
      /**
       * Escouade (#1077) : la restriction de modification d'un document Word, toujours présente pour
       * un `.docx`, absente pour les autres formats (`restriction-modification.ts`).
       */
      restriction?: WordEditRestriction;
      /**
       * Escouade (#1434) : le texte de recherche d'un document Word ({@link WordSearchText}),
       * seulement quand il est demandé. Il ne s'ajoute jamais au texte rendu au modèle.
       */
      searchText?: WordSearchText;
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

/*
 * Escouade (#1475) : une cellule couverte par une fusion se dit, au lieu de rester vide. Le modèle
 * lisait « | Accompagnement | 35 500,50 € |  | » comme un financeur manquant, alors que la cellule
 * était fusionnée avec celle du dessus. Sa valeur n'est pas répétée : un montant répété se compterait
 * deux fois. La marque dit où est la valeur, comme la ligne des fusions d'un classeur.
 */
export const FUSION_DESSUS = "(fusionnée avec la cellule au-dessus)";
export const FUSION_GAUCHE = "(fusionnée avec la cellule de gauche)";
/** Une cellule couverte dont la fusion n'a pas été trouvée (un fichier mal formé). */
export const FUSION = "(cellule fusionnée)";

/** Une fusion d'OpenDocument : la ligne de sa première cellule, et combien de lignes elle couvre. */
type Fusion = { row: number; rows: number };

class Table {
  readonly rows: string[][] = [];
  row: string[] | null = null;
  /**
   * #1475 (OpenDocument) : pour chaque colonne, la fusion posée par la dernière cellule placée sur
   * elle. Une case par colonne, 256 au plus : jamais une liste qui grandit avec le fichier, que chaque
   * cellule couverte parcourrait (revue de la PR 1486 : 80 000 fusions lisaient en 17 s).
   */
  private readonly covers: (Fusion | undefined)[] = [];
  /** Caractères retenus : un tableau qui ne tiendra plus dans le texte cesse de grossir. */
  private size = 0;
  private overflow = false;

  constructor(private readonly room: () => number) {}

  addCell(text: string, repeat = 1): void {
    if (!this.row) return;
    for (let i = 0; i < repeat && this.row.length < MAX_COLUMNS; i++)
      this.row.push(text);
  }

  /**
   * #1475 (OpenDocument) : une cellule qui n'est pas couverte, et ses copies. Sur ses colonnes, elle
   * remplace la fusion d'une ligne plus haute ; si elle s'étend sur `columns` colonnes ou `rows`
   * lignes, sa fusion couvre ses colonnes, jusqu'à la dernière colonne lue.
   */
  addOdfCell(
    text: string,
    repeat: number,
    columns: number,
    rows: number,
  ): void {
    if (!this.row) return;
    const column = this.row.length;
    for (let i = 0; i < repeat && column + i < MAX_COLUMNS; i++)
      this.covers[column + i] = undefined;
    if (column < MAX_COLUMNS && (columns > 1 || rows > 1)) {
      const fusion: Fusion = { row: this.rows.length, rows: Math.max(1, rows) };
      const end = Math.min(column + Math.max(1, columns), MAX_COLUMNS);
      for (let c = column; c < end; c++) this.covers[c] = fusion;
    }
    this.addCell(text, repeat);
  }

  /**
   * #1475 (OpenDocument) : des cellules couvertes, chacune avec la marque de sa fusion. Une cellule
   * couverte sur la ligne de la fusion est à droite de sa première cellule ; plus bas, sous elle. Une
   * fusion qui a fini ses lignes ne couvre plus rien.
   */
  addCovered(repeat = 1): void {
    if (!this.row) return;
    const row = this.rows.length;
    for (let i = 0; i < repeat && this.row.length < MAX_COLUMNS; i++) {
      const fusion = this.covers[this.row.length];
      this.row.push(
        !fusion || fusion.row + fusion.rows <= row
          ? FUSION
          : fusion.row === row
            ? FUSION_GAUCHE
            : FUSION_DESSUS,
      );
    }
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
        text: "Modifications suivies, ni acceptées ni refusées (ni le texte, ni les commentaires, ni les notes ne contiennent ce qu'elles ajoutent ou retirent : chaque marque en tient la place) :",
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

/**
 * Escouade (#2007) : ajoute `text` à `target`, entre `~~` s'il est barré (la mise en forme « Barré »),
 * comme en Markdown. Lu sans rien dire, un passage barré, donc retiré ou annulé par la personne qui
 * l'a barré, passait pour valable : « ~~Alpha~~ Beta » se lisait « Alpha Beta ». Les espaces des bouts
 * restent dehors, et deux passages barrés qui se suivent n'en font qu'un : Word coupe une phrase en
 * plusieurs passages. Un `~~` écrit dans le document est échappé (`~\\~`) : seul le barré en porte.
 */
function withStrike(target: string, text: string, struck: boolean): string {
  if (text === "") return target;
  let written = text.includes("~~") ? text.replace(/~(?=~)/g, "~\\") : text;
  if (struck) {
    const core = written.trim();
    if (core !== "") {
      const from = written.indexOf(core);
      const after = written.slice(from + core.length);
      const inner = core.replace(/^~|~$/g, "\\~");
      // Ce qui précède finit-il par un passage barré, aux espaces près ? Il se prolonge.
      let end = target.length;
      while (end > 0 && (target[end - 1] === " " || target[end - 1] === "\t"))
        end--;
      if (target.endsWith("~~", end))
        return `${target.slice(0, end - 2)}${target.slice(end)}${written.slice(0, from)}${inner}~~${after}`;
      // Un `~` juste avant la marque ne doit pas s'y mêler.
      const before =
        from === 0 && target.endsWith("~")
          ? `${target.slice(0, -1)}\\~`
          : target;
      return `${before}${written.slice(0, from)}~~${inner}~~${after}`;
    }
  }
  if (written.startsWith("~") && target.endsWith("~")) written = `\\${written}`;
  return target + written;
}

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
  // `w:instrText` n'est pas lu non plus, mais `WordReader` en garde le début : il dit quel champ
  // s'ouvre (#1651, voir `GENERATED_FIELD`).
  "w:delInstrText",
  "w:sectPr",
  "w:tblPrChange",
  // Escouade (#1475, revue de la PR 1486) : les anciennes propriétés d'une cellule, gardées par une
  // modification suivie. Lues comme les actuelles, un ancien `w:hMerge` ou `w:vMerge` vidait la
  // cellule et y affirmait une fusion qui n'existe plus.
  "w:tcPrChange",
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

/*
 * Escouade (#1651) : les champs Word qui génèrent une table ou un index à partir du reste du
 * document : la table des matières et celle des illustrations (`TOC`), l'index (`INDEX`), la table
 * des références (`TOA`). Leur résultat répète des titres et des mots du texte, avec des numéros de
 * page figés à la dernière mise à jour de la table : il n'est pas lu, comme dans un document
 * OpenDocument (`ODT_SKIPPED`). Les autres champs (un lien, une date, une référence) se lisent.
 */
const GENERATED_FIELD = /^\s*(?:TOC|INDEX|TOA)(?![A-Z0-9_])/i;

/** Ce qu'on garde de l'instruction d'un champ : de quoi reconnaître son nom. */
const FIELD_INSTRUCTION_KEPT = 32;

/** Un champ Word ouvert : complexe (`w:fldChar`) ou simple (`w:fldSimple`). */
type WordField = {
  /** Son rang parmi les champs du corps, le même aux deux lectures (voir {@link WordFields}). */
  ordinal: number;
  /** Le conteneur où il s'est ouvert : il ne se ferme que dans celui-ci. */
  container: number;
  simple: boolean;
  /** Le début de son instruction. */
  instruction: string;
  /** Il en est à son résultat. */
  result: boolean;
  /** Son résultat est une table générée (`GENERATED_FIELD`). */
  generated: boolean;
  /** Lui et tous les champs qu'il contient se sont fermés là où ils s'étaient ouverts. */
  sound: boolean;
  /** Son résultat est tu : il compte dans `counts` de son conteneur. */
  counted: boolean;
};

/**
 * Les conteneurs du corps d'un document Word : un champ ne s'étend jamais au-delà de celui où il
 * s'est ouvert. Un champ encore ouvert à la fin de son conteneur est mal fermé.
 */
const WORD_FIELD_CONTAINERS: ReadonlySet<string> = new Set([
  "w:body",
  "w:sdtContent",
  "w:tc",
  "w:txbxContent",
]);

/*
 * Escouade (#1651, revue de la PR 1655) : les champs du corps d'un document Word. Taire une table
 * générée n'est sûr que si elle est bien fermée : un champ `TOC` sans fin, ou dont un `PAGEREF` n'a
 * pas la sienne (sa fin fermerait alors le `PAGEREF`), tairait toute la suite du document. Le corps
 * est donc vérifié d'abord, par une première lecture qui ne suit que les champs (`WordFieldCheck`) :
 * elle retient le rang des tables générées fermées dans leur conteneur, elles et tous les champs
 * qu'elles contiennent. La lecture du texte ne tait que celles-là. Une table mal fermée se lit,
 * comme avant : mieux vaut un sommaire lu qu'un document perdu. Les deux lectures suivent les champs
 * par cette même classe, et voient les mêmes éléments : les rangs concordent.
 */
class WordFields {
  private readonly open: WordField[] = [];
  /** Par conteneur ouvert, du plus extérieur au plus intérieur : ses tables tues encore ouvertes. */
  private readonly counts: number[] = [0];
  private ordinals = 0;
  /** À la première lecture : les rangs des tables générées bien fermées. */
  readonly sound = new Set<number>();

  /** `approved` : les tables que la lecture du texte peut taire ; `null` à la première lecture. */
  constructor(private readonly approved: ReadonlySet<number> | null) {}

  /** Le texte du conteneur en cours est-il dans une table tue ? */
  get suppressed(): boolean {
    return (this.counts.at(-1) ?? 0) > 0;
  }

  /**
   * Un élément s'ouvre. Rend `"instruction"` quand son texte est l'instruction du champ en cours,
   * `"skip"` quand rien de lui ne se lit, `null` sinon.
   */
  enter(name: string, attributes: Attributes): "instruction" | "skip" | null {
    if (WORD_FIELD_CONTAINERS.has(name)) {
      this.counts.push(0);
      return null;
    }
    switch (name) {
      case "w:instrText": {
        const field = this.open.at(-1);
        return field && !field.simple && !field.result ? "instruction" : "skip";
      }
      case "w:fldChar": {
        const type = attributes["w:fldCharType"];
        if (type === "begin") this.push(false, "");
        else if (type === "separate") {
          const field = this.open.at(-1);
          if (field && !field.simple && !field.result)
            this.startResult(field, field.instruction);
        } else if (type === "end") {
          // Une fin ne ferme qu'un champ complexe ouvert dans ce conteneur-ci.
          const field = this.open.at(-1);
          if (field && !field.simple && field.container === this.depth)
            this.close(field);
        }
        return null;
      }
      case "w:fldSimple": {
        const field = this.push(true, "");
        this.startResult(field, attributes["w:instr"] ?? "");
        return null;
      }
    }
    return null;
  }

  /** Un élément se ferme. */
  leave(name: string): void {
    if (WORD_FIELD_CONTAINERS.has(name)) {
      this.closeFrom(this.depth);
      if (this.counts.length > 1) this.counts.pop();
      return;
    }
    if (name !== "w:fldSimple") return;
    let index = this.open.length - 1;
    while (index >= 0 && !this.open[index].simple) index--;
    const field = this.open[index];
    if (!field || field.container !== this.depth) return;
    // Les champs ouverts dans le champ simple, et pas fermés, sont mal fermés.
    while (this.open.length > index + 1) this.dropTop();
    this.close(field);
  }

  /** Le texte de l'instruction du champ en cours, dont seul le début est gardé. */
  instruction(text: string): void {
    const field = this.open.at(-1);
    if (field && field.instruction.length < FIELD_INSTRUCTION_KEPT)
      field.instruction += text.slice(0, FIELD_INSTRUCTION_KEPT);
  }

  /** La fin du corps : ce qui reste ouvert est mal fermé. */
  finish(): void {
    while (this.open.length > 0) this.dropTop();
  }

  private get depth(): number {
    return this.counts.length - 1;
  }

  private push(simple: boolean, instruction: string): WordField {
    const field: WordField = {
      ordinal: this.ordinals++,
      container: this.depth,
      simple,
      instruction,
      result: false,
      generated: false,
      sound: true,
      counted: false,
    };
    this.open.push(field);
    return field;
  }

  private startResult(field: WordField, instruction: string): void {
    field.result = true;
    field.generated = GENERATED_FIELD.test(instruction);
    if (field.generated && this.approved?.has(field.ordinal)) {
      field.counted = true;
      this.counts[field.container]++;
    }
  }

  /** Ferme les champs ouverts dans ce conteneur ou plus bas : ils sont mal fermés. */
  private closeFrom(container: number): void {
    while ((this.open.at(-1)?.container ?? -1) >= container) this.dropTop();
  }

  private dropTop(): void {
    const field = this.open.at(-1);
    if (!field) return;
    field.sound = false;
    this.close(field);
  }

  private close(field: WordField): void {
    this.open.pop();
    if (field.counted) this.counts[field.container]--;
    if (!field.sound) {
      const parent = this.open.at(-1);
      if (parent) parent.sound = false;
    } else if (field.generated && this.approved === null)
      this.sound.add(field.ordinal);
  }
}

/** Les éléments de propriétés que `WordReader` lit à part, sans jamais y voir de champ. */
const WORD_PROPERTIES: ReadonlySet<string> = new Set([
  "w:pPr",
  "w:rPr",
  "w:tcPr",
  "w:tblPr",
]);

/**
 * #1651 : la première lecture du corps, qui ne suit que les champs ({@link WordFields}). Elle saute
 * ce que `WordReader` saute : les éléments de `WORD_SKIPPED`, les propriétés, et une instruction
 * hors d'un champ.
 */
class WordFieldCheck implements XmlHandler {
  private skip = 0;
  private inInstruction = false;

  constructor(readonly fields: WordFields) {}

  open(name: string, attributes: Attributes): void {
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    if (WORD_SKIPPED.has(name) || WORD_PROPERTIES.has(name)) {
      this.skip = 1;
      return;
    }
    const role = this.fields.enter(name, attributes);
    if (role === "skip") this.skip = 1;
    else if (role === "instruction") this.inInstruction = true;
  }

  close(name: string): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (name === "w:instrText") this.inInstruction = false;
    this.fields.leave(name);
  }

  text(text: string): void {
    if (this.skip === 0 && this.inInstruction) this.fields.instruction(text);
  }
}

/** Le corps a-t-il un champ ? Le nom d'un élément s'écrit toujours en clair, quel que soit son préfixe. */
function hasWordFields(bytes: Uint8Array): boolean {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return buffer.includes("fldChar") || buffer.includes("fldSimple");
}

/** Les tables générées du corps qu'il est sûr de taire (voir {@link WordFields}). */
function soundGeneratedFields(body: Uint8Array): ReadonlySet<number> {
  if (!hasWordFields(body)) return new Set();
  const fields = new WordFields(null);
  parseXml(body, new WordFieldCheck(fields));
  fields.finish();
  return fields.sound;
}

type WordStyle = {
  basedOn?: string;
  name?: string;
  outline?: number;
  numId?: string;
  ilvl?: number;
  /** Le style masque son texte : `w:vanish` dans ses propriétés de caractère. */
  hidden: boolean;
  /** Le style barre son texte, ou dit qu'il ne le barre pas ; absent, son style de base décide. */
  struck?: boolean;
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
      if (name === "w:strike" || name === "w:dstrike") {
        if (open.rPr > 0 && open.pPr === 0 && open.change === 0)
          current.struck = wordStrike(current.struck, attributes);
        return;
      }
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

/**
 * Escouade (#2007) : le barré après `w:strike` ou `w:dstrike` (double barré). Word écrit souvent les
 * deux, l'un vrai et l'autre faux : un seul suffit à barrer.
 */
function wordStrike(
  before: boolean | undefined,
  attributes: Attributes,
): boolean {
  const value = attributes["w:val"];
  const off = value === "0" || value === "false" || value === "off";
  return !off || before === true;
}

/** Un style, ou le premier de ses styles de base qui le dit, barre-t-il son texte ? (#2007) */
function styleStrikes(
  styles: ReadonlyMap<string, { struck?: boolean; bases: readonly string[] }>,
  id: string | undefined,
): boolean | undefined {
  for (let hops = 0, at = id; at !== undefined && hops < 16; hops++) {
    const style = styles.get(at);
    if (style?.struck !== undefined) return style.struck;
    at = style?.bases[0];
  }
  return undefined;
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
  /**
   * Escouade (#1766) : les identifiants que le corps cite. Seuls ceux-là sont lus, une fois chacun :
   * une modification suivie d'un commentaire ou d'une note que rien ne rend n'est pas listée.
   */
  cited: ReadonlySet<string>;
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
    /** #1475 : la suite d'une fusion horizontale à l'ancienne (`w:hMerge`), sans `w:gridSpan`. */
    joined: boolean;
  }[] = [];
  /** Les modifications suivies ouvertes : leur texte va à la modification, pas au corps. */
  private readonly changes: Change[] = [];
  /** #1651 : les modifications ouvertes dans une table tue, pas encore listées. */
  private readonly unlisted = new Set<Change>();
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
    /** Son barré direct (#2007) ; absent, ses styles décident. */
    struck?: boolean;
  } | null = null;
  /** Le style de chaque tableau ouvert, du plus extérieur au plus intérieur. */
  private readonly tableStyles: (string | undefined)[] = [];
  private inText = false;
  /** #1651 : l'instruction d'un champ, gardée par `fields`, jamais lue. */
  private inInstruction = false;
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
    /** #1651 : les champs de la partie ; seules les tables générées vérifiées y sont tues. */
    private readonly fields = new WordFields(new Set()),
  ) {
    this.sinks = [top];
  }

  private get sink(): Sink {
    return this.sinks[this.sinks.length - 1];
  }

  private append(text: string, struck = false): void {
    if (this.fields.suppressed) return;
    const target = this.listedChange() ?? this.paragraphs.at(-1);
    if (target) target.text = withStrike(target.text, text, struck);
  }

  /** Le passage en cours est-il barré ? Par lui-même, sinon par son style, puis celui du paragraphe. */
  private runStruck(): boolean {
    const { styles, run } = this;
    return (
      run?.struck ??
      styleStrikes(styles.character, run?.style ?? styles.defaults.character) ??
      styleStrikes(
        styles.paragraph,
        this.paragraphs.at(-1)?.style ?? styles.defaults.paragraph,
      ) ??
      false
    );
  }

  /** Une marque dans le corps ; dans le texte de la modification qui l'entoure s'il y en a une. */
  private mark(marker: string): void {
    if (marker === "") return;
    // #1651 : dans une table tue, la marque d'un commentaire ou d'une note va au paragraphe : le
    // texte d'une modification n'y est pas lu, et sa marque s'y perdrait.
    const change = this.fields.suppressed ? undefined : this.listedChange();
    this.markParagraph(change, marker);
  }

  private markParagraph(change: Change | undefined, marker: string): void {
    const paragraph = this.paragraphs.at(-1);
    if (change) change.text += marker;
    else if (paragraph) paragraph.text += marker;
    else this.pending += marker;
  }

  /**
   * #1651 (revue de la PR 1655) : la modification qui reçoit du texte ou une marque, hors d'une table
   * tue. Une modification ouverte dans la table n'y est pas listée ; si elle continue après la fin de
   * la table, elle l'est au premier texte qu'elle y reçoit, sa marque à cet endroit. Aucun texte lu
   * ne tombe ainsi dans une modification que rien ne rend.
   */
  private listedChange(): Change | undefined {
    const change = this.changes.at(-1);
    if (change && this.unlisted.delete(change))
      this.markParagraph(undefined, this.annexes.addChange(change));
    return change;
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
      else if ((name === "w:strike" || name === "w:dstrike") && this.run)
        this.run.struck = wordStrike(this.run.struck, attributes);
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
      else if (name === "w:hMerge")
        cell.joined = (attributes["w:val"] ?? "continue") === "continue";
      return;
    }
    if (this.inTblPr > 0) {
      this.inTblPr++;
      if (name === "w:tblStyle" && this.tableStyles.length > 0)
        this.tableStyles[this.tableStyles.length - 1] = attributes["w:val"];
      return;
    }
    // #1651 : les champs et leurs conteneurs. Une instruction n'est jamais lue comme du texte.
    const role = this.fields.enter(name, attributes);
    if (role === "skip") {
      this.skip = 1;
      return;
    }
    if (role === "instruction") {
      this.inInstruction = true;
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
        // #1766 : un commentaire ou une note que le corps ne cite pas, ou un second de même
        // identifiant, n'est pas lu : ses modifications suivies ne seraient listées pour rien.
        const id = attributes["w:id"] ?? "";
        if (!this.part.cited.has(id) || this.part.found.has(id)) {
          this.skip = 1;
          return;
        }
        const collector = new Collector();
        this.container = {
          id,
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
        if (this.inRunText()) this.append("-", this.runStruck());
        return;
      case "w:ins":
      case "w:moveTo":
      case "w:del":
      case "w:moveFrom": {
        // Escouade (#1766) : dans un commentaire ou une note, une modification suivie se dit comme
        // dans le corps : sa marque à sa place, son texte dans la liste. Le texte ajouté se lisait
        // dans la note et le texte retiré s'y perdait : la note était lue comme acceptée. Hors d'un
        // commentaire ou d'une note cités, rien d'elle n'est lu.
        if (this.part && !this.container) {
          this.skip = 1;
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
        // #1651 : une modification ouverte dans une table tue (Word suit la mise à jour d'une table
        // des matières) n'est pas listée : son texte, comme celui de la table, n'est pas lu. Elle
        // l'est si elle reçoit du texte après la table (`listedChange`).
        if (this.fields.suppressed) this.unlisted.add(change);
        else this.mark(this.annexes.addChange(change));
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
        this.cells.push({
          collector,
          span: 1,
          continued: false,
          joined: false,
        });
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
    if (this.skip > 0) return;
    if (this.inInstruction) {
      this.fields.instruction(text);
      return;
    }
    if (!this.inText || !this.run || this.fields.suppressed) return;
    if (this.runHidden()) {
      if (!this.run.counted && text.trim() !== "") {
        this.run.counted = true;
        this.annexes.hidden++;
      }
      return;
    }
    this.append(text, this.runStruck());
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
    this.fields.leave(name);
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
      case "w:instrText":
        this.inInstruction = false;
        return;
      case "w:ins":
      case "w:moveTo":
      case "w:del":
      case "w:moveFrom": {
        const change = this.changes.pop();
        if (change) this.unlisted.delete(change);
        return;
      }
      case "w:tc": {
        const cell = this.cells.pop();
        this.sinks.pop();
        const table = this.tables.at(-1);
        if (!cell || !table) return;
        /*
         * Escouade (#1475) : une cellule fusionnée verticalement avec celle du dessus, et les colonnes
         * qu'une cellule couvre à sa droite (`w:gridSpan`, ou `w:hMerge`, que Word lit encore), portent
         * la marque de leur fusion. Sur une ligne qui continue une fusion verticale, toutes ses colonnes
         * sont sous la fusion.
         */
        table.addCell(
          cell.continued
            ? FUSION_DESSUS
            : cell.joined
              ? FUSION_GAUCHE
              : cell.collector.inline("<br>"),
        );
        table.addCell(
          cell.continued ? FUSION_DESSUS : FUSION_GAUCHE,
          cell.span - 1,
        );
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

const OFFICE_DOCUMENT_RELATIONS = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
]);

/** Une relation interne d'une partie : son identifiant, son type (le dernier mot) et sa cible. */
type Relation = { id: string; type: string; target: string };

/**
 * Les relations internes d'une partie, dans l'ordre. Une relation vers l'extérieur (modèle
 * distant, image ou objet liés, classeur lié) n'est jamais retenue.
 */
function readRelations(zip: ZipArchive, partName: string): Relation[] {
  const slash = partName.lastIndexOf("/");
  const folder = slash < 0 ? "" : partName.slice(0, slash + 1);
  const file = partName.slice(slash + 1);
  const relsName = entryName(zip, `${folder}_rels/${file}.rels`);
  const relations: Relation[] = [];
  if (!relsName) return relations;
  parseXml(
    readXml(zip, relsName) ?? new Uint8Array(),
    visit((name, attributes) => {
      if (name !== "pr:Relationship") return;
      if ((attributes.TargetMode ?? "").toLowerCase() === "external") return;
      // À la racine du paquet (_rels/.rels), seule la partie principale nous intéresse.
      if (
        partName === "" &&
        (!OFFICE_DOCUMENT_RELATIONS.has(attributes.Type) ||
          (attributes.TargetMode ?? "Internal").toLowerCase() !== "internal")
      )
        return;
      const type = (attributes.Type ?? "").split("/").at(-1) ?? "";
      const target = attributes.Target ?? "";
      if (type === "" || target === "") return;
      relations.push({
        id: attributes.Id ?? "",
        type,
        target: resolvePart(folder, target),
      });
    }),
  );
  return relations;
}

/** Les relations internes d'une partie : le nom d'entrée de chaque type (styles, commentaires…). */
function readRelationships(
  zip: ZipArchive,
  partName: string,
): Map<string, string> {
  const byType = new Map<string, string>();
  for (const relation of readRelations(zip, partName)) {
    if (!byType.has(relation.type)) byType.set(relation.type, relation.target);
  }
  return byType;
}

/**
 * La relation officeDocument désigne la partie principale. Seul son Override compte, même
 * lorsqu'il exclut le type de classeur déclaré par défaut pour les XML (#659). Sans _rels/.rels,
 * on conserve la lecture des archives minimales par déclaration explicite uniquement.
 */
function mainPart(
  zip: ZipArchive,
): { name: string; format: "docx" | "xlsx" | "pptx" } | null {
  const typesName = entryName(zip, "[Content_Types].xml");
  if (!typesName) return null;
  let target: string | null = null;
  if (entryName(zip, "_rels/.rels")) {
    const roots = readRelations(zip, "");
    if (roots.length !== 1) return null;
    target = entryName(zip, roots[0].target);
    if (!target || !/\.xml$/i.test(target)) return null;
  }

  const wanted = target?.toLowerCase();
  // undefined : déclaration absente. Une déclaration vide ou en double ("") ne donne
  // aucun type valable et, pour Override, interdit de reprendre le type par défaut.
  let override: string | undefined;
  let xmlDefault: string | undefined;
  let word: string | undefined;
  let book: string | undefined;
  let deck: string | undefined;
  parseXml(
    readXml(zip, typesName) ?? new Uint8Array(),
    visit((name, attributes) => {
      const type = (attributes.ContentType ?? "").trim();
      if (
        name === "ct:Default" &&
        attributes.Extension?.toLowerCase() === "xml"
      ) {
        xmlDefault = xmlDefault === undefined ? type : "";
      }
      if (name !== "ct:Override" || !attributes.PartName) return;
      if (wanted === undefined) {
        if (WORD_MAIN_TYPES.has(type)) word ??= attributes.PartName;
        if (SHEET_MAIN_TYPES.has(type)) book ??= attributes.PartName;
        if (PRESENTATION_MAIN_TYPES.has(type)) deck ??= attributes.PartName;
      } else if (
        attributes.PartName.replace(/^\/+/, "").toLowerCase() === wanted
      ) {
        override = override === undefined ? type : "";
      }
    }),
  );

  if (target === null) {
    const document = word && entryName(zip, word);
    if (document) return { name: document, format: "docx" };
    const workbook = book && entryName(zip, book);
    if (workbook) return { name: workbook, format: "xlsx" };
    const presentation = deck && entryName(zip, deck);
    return presentation ? { name: presentation, format: "pptx" } : null;
  }
  if (WORD_MAIN_TYPES.has(override ?? ""))
    return { name: target, format: "docx" };
  // Escouade (#1407) : une présentation se reconnaît à son Override, jamais au type par défaut.
  if (PRESENTATION_MAIN_TYPES.has(override ?? ""))
    return { name: target, format: "pptx" };
  if (SHEET_MAIN_TYPES.has(override ?? xmlDefault ?? ""))
    return { name: target, format: "xlsx" };
  return null;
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

/**
 * Escouade (#1767) : un en-tête ou un pied de page d'un document Word ou OpenDocument. `render` lit
 * ses blocs ; ses marques (modification, commentaire, note) vont à `into`. Lu une première fois avec
 * des annexes jetables, pour reconnaître un texte déjà écrit, puis avec celles du document.
 */
type Margin = {
  kind: "header" | "footer";
  render: (into: Annexes, dry: boolean) => Block[];
};

const MARGINS_TITLE = "En-têtes et pieds de page :";
const MARGIN_LABEL = { header: "En-tête :", footer: "Pied de page :" } as const;

/**
 * Escouade (#1767) : les en-têtes, puis les pieds de page, sous leur titre, chaque texte distinct une
 * fois : un même en-tête répété d'une section à l'autre (première page, pages paires, sections) ne
 * s'écrit qu'une fois. Un en-tête vide n'écrit rien ; s'il est tout masqué, son texte masqué se compte
 * avec celui du corps. Une partie annoncée qu'on n'a pas pu lire se dit.
 */
function writeMargins(
  margins: readonly Margin[],
  unread: number,
  writer: Writer,
  annexes: Annexes,
): void {
  const seen = new Set<string>();
  let titled = false;
  const title = () => {
    if (!titled) writer.add({ text: MARGINS_TITLE, list: false });
    titled = true;
  };
  for (const kind of ["header", "footer"] as const) {
    for (const margin of margins) {
      if (margin.kind !== kind) continue;
      const dry = new Annexes();
      const text = margin
        .render(dry, true)
        .map((block) => block.text)
        .join("\n\n");
      const key = `${kind}\n${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      // Un en-tête tout masqué n'écrit rien, mais son texte masqué se compte, comme celui du corps.
      if (text.trim() === "") {
        annexes.hidden += dry.hidden;
        continue;
      }
      title();
      writer.add({ text: MARGIN_LABEL[kind], list: false });
      for (const block of margin.render(annexes, false)) writer.add(block);
    }
  }
  if (unread > 0) {
    title();
    writer.add({
      text:
        unread > 1
          ? `[${unread} en-têtes ou pieds de page de ce document n'ont pas pu être lus.]`
          : "[Un en-tête ou un pied de page de ce document n'a pas pu être lu.]",
      list: false,
    });
  }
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
    new WordReader(
      writer,
      styles,
      ordered,
      annexes,
      room,
      null,
      new WordFields(soundGeneratedFields(body)),
    ),
    writer,
  );
  if (cut !== null) return cut;

  // #1767 : les en-têtes et pieds de page, après le corps, avant les annexes : leurs modifications
  // suivies, leurs commentaires et leurs notes rejoignent les listes du corps.
  const margins: Margin[] = [];
  let unread = 0;
  for (const relation of readRelations(zip, mainName)) {
    if (relation.type !== "header" && relation.type !== "footer") continue;
    const name = entryName(zip, relation.target);
    let bytes: Uint8Array | null = null;
    try {
      bytes = name ? readXml(zip, name) : null;
    } catch {
      // La borne de décompression atteinte, une entrée abîmée : le corps, lui, a été lu.
    }
    if (bytes === null) {
      unread++;
      continue;
    }
    const xml = bytes;
    margins.push({
      kind: relation.type,
      render(into) {
        const collector = new Collector();
        parseXml(
          xml,
          new WordReader(
            collector,
            styles,
            ordered,
            into,
            room,
            null,
            new WordFields(soundGeneratedFields(xml)),
          ),
        );
        return collector.blocks;
      },
    });
  }
  writeMargins(margins, unread, writer, annexes);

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
          cited: new Set(slots.map((slot) => slot.id)),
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
// Word : le texte de recherche (#1434).
// ---------------------------------------------------------------------------------------------

/**
 * Escouade (#1434) : le texte d'un document Word où chercher une mention avant un traitement par
 * lot (`inventaire-lot.ts`). Il est lu à part, et seulement sur demande : le texte rendu au modèle
 * ne change pas, et celui-ci n'y va jamais. Il réunit, partie par partie pour dire où une mention a
 * été trouvée, le corps, TOUS les en-têtes et pieds de page (par défaut, de première page, des pages
 * paires, de chaque section), les commentaires et les notes, texte masqué compris, sans aucune
 * marque de commentaire, de note ou de modification : une mention coupée par l'une d'elles, ou
 * ajoutée en plusieurs morceaux, s'y lit d'un tenant. Le contenu de repli (`mc:Fallback`), qui
 * répète celui d'une zone de texte, n'est pas lu deux fois.
 *  - `accepted` : les modifications suivies acceptées (ajouts lus, retraits ôtés) ;
 *  - `original` : les mêmes refusées (ajouts ôtés, retraits lus) ;
 *  - `images` (#1444) : pour chaque partie, si elle porte une image ou un objet dont le texte ne se
 *    lit pas (`WORD_UNREAD_OBJECTS`), où qu'il soit, modification suivie ou contenu de repli
 *    compris. Seule sa présence est notée : rien de plus n'est décompressé, ni l'image ni ce
 *    qu'elle contient, et aucun texte n'en est tiré (pas de reconnaissance de caractères) ;
 *  - `complete` : faux si une vue dépasse la limite de caractères (toutes parties confondues), si
 *    une partie annoncée par une relation manque, ou si une partie ne se lit pas (la borne de
 *    décompression atteinte, par exemple). Une absence ne se prouve alors pas. La lecture du
 *    document, elle, reste valable : son texte et sa restriction ne dépendent pas de celle-ci.
 */
export const WORD_SEARCH_PARTS = [
  "body",
  "header",
  "footer",
  "comments",
  "notes",
] as const;
export type WordSearchPart = (typeof WORD_SEARCH_PARTS)[number];
export type WordSearchViews = { accepted: string; original: string };
export type WordSearchText = {
  complete: boolean;
  parts: Record<WordSearchPart, WordSearchViews>;
  images: Record<WordSearchPart, boolean>;
};

/**
 * Escouade (#1444) : les éléments dont le texte de recherche ne lit rien, alors qu'ils peuvent porter
 * une mention : une image ou une forme DrawingML (un logo, un graphique, un SmartArt, une zone de
 * dessin, une zone de texte aussi, dont le texte, lui, est lu), une forme VML (un filigrane, dont le
 * texte est un attribut), un objet incorporé (OLE), un contenu importé d'un autre fichier.
 */
const WORD_UNREAD_OBJECTS: ReadonlySet<string> = new Set([
  "w:drawing",
  "w:pict",
  "w:object",
  "w:altChunk",
]);

/** La partie de recherche de chaque type de relation du corps que le texte de recherche lit. */
const SEARCH_PART_OF: ReadonlyMap<string, WordSearchPart> = new Map([
  ["header", "header"],
  ["footer", "footer"],
  ["comments", "comments"],
  ["footnotes", "notes"],
  ["endnotes", "notes"],
]);

/** Où va un morceau de texte : dans les deux vues, ou dans l'une seulement. */
type SearchView = "both" | "accepted" | "original";

/** Le texte brut des parties Word, en deux vues, sans mise en forme ni marque. */
class WordSearchReader implements XmlHandler {
  readonly parts = Object.fromEntries(
    WORD_SEARCH_PARTS.map((part) => [part, { accepted: "", original: "" }]),
  ) as Record<WordSearchPart, WordSearchViews>;
  readonly images = Object.fromEntries(
    WORD_SEARCH_PARTS.map((part) => [part, false]),
  ) as Record<WordSearchPart, boolean>;
  part: WordSearchPart = "body";
  full = false;
  private acceptedLength = 0;
  private originalLength = 0;
  private inText: "text" | "deleted" | null = null;
  private added = 0;
  private removed = 0;
  private fallback = 0;

  constructor(private readonly maxCharacters: number) {}

  /** Ajoute à la partie en cours ; au-delà de la limite, la vue est coupée et la lecture s'arrête. */
  add(text: string, view: SearchView): void {
    if (this.full || this.fallback > 0) return;
    const views = this.parts[this.part];
    if (view !== "original") {
      const room = this.maxCharacters - this.acceptedLength;
      views.accepted += text.slice(0, room);
      this.acceptedLength += Math.min(text.length, room);
      if (text.length > room) this.full = true;
    }
    if (view !== "accepted") {
      const room = this.maxCharacters - this.originalLength;
      views.original += text.slice(0, room);
      this.originalLength += Math.min(text.length, room);
      if (text.length > room) this.full = true;
    }
  }

  /** Un ajout suivi n'est lu que dans la vue acceptée, un retrait que dans la vue d'origine. */
  private view(): SearchView {
    if (this.removed > 0) return "original";
    return this.added > 0 ? "accepted" : "both";
  }

  open(name: string): void {
    // Une image ou un objet est noté où qu'il soit, même au-delà de la limite de caractères.
    if (WORD_UNREAD_OBJECTS.has(name)) this.images[this.part] = true;
    switch (name) {
      case "w:t":
        this.inText = "text";
        return;
      case "w:delText":
        this.inText = "deleted";
        return;
      case "w:ins":
      case "w:moveTo":
        this.added++;
        return;
      case "w:del":
      case "w:moveFrom":
        this.removed++;
        return;
      case "mc:Fallback":
        this.fallback++;
        return;
      case "w:tab":
      case "w:ptab":
        this.add(" ", this.view());
        return;
      case "w:br":
      case "w:cr":
        this.add("\n", this.view());
        return;
      case "w:noBreakHyphen":
        this.add("-", this.view());
        return;
      default:
        return;
    }
  }

  close(name: string): void {
    switch (name) {
      case "w:t":
      case "w:delText":
        this.inText = null;
        return;
      case "w:ins":
      case "w:moveTo":
        this.added = Math.max(0, this.added - 1);
        return;
      case "w:del":
      case "w:moveFrom":
        this.removed = Math.max(0, this.removed - 1);
        return;
      case "mc:Fallback":
        this.fallback = Math.max(0, this.fallback - 1);
        return;
      case "w:p":
        this.add("\n", "both");
        return;
      default:
        return;
    }
  }

  text(text: string): void {
    if (this.inText === null) return;
    this.add(text, this.inText === "deleted" ? "original" : this.view());
  }
}

/**
 * Le texte de recherche du document Word dont `mainName` est le corps : le corps, puis chaque partie
 * qu'annonce une relation du corps (toutes, pas la première de chaque type), dans leur ordre.
 */
function readWordSearchText(
  zip: ZipArchive,
  mainName: string,
  maxCharacters: number,
): WordSearchText {
  const reader = new WordSearchReader(maxCharacters);
  let complete = true;
  const read = (part: WordSearchPart, name: string | null) => {
    const bytes = name === null ? null : readXml(zip, name);
    if (bytes === null) {
      complete = false;
      return;
    }
    reader.part = part;
    parseXml(bytes, reader);
    reader.add("\n", "both");
  };
  try {
    read("body", mainName);
    for (const relation of readRelations(zip, mainName)) {
      const part = SEARCH_PART_OF.get(relation.type);
      if (part !== undefined) read(part, entryName(zip, relation.target));
    }
  } catch {
    // Une partie au-delà de la borne de décompression, ou illisible : le texte de recherche est
    // incomplet, et la lecture du document reste valable, comme pour la restriction.
    complete = false;
  }
  return {
    complete: complete && !reader.full,
    parts: reader.parts,
    images: reader.images,
  };
}

// ---------------------------------------------------------------------------------------------
// Word : la restriction de modification (#1077).
// ---------------------------------------------------------------------------------------------

/** ST_OnOff d'ECMA-376 : les seules valeurs que la norme prévoit, en minuscules : « TRUE » n'en est pas une. */
const ON_OFF: ReadonlyMap<string, boolean> = new Map([
  ["true", true],
  ["on", true],
  ["1", true],
  ["false", false],
  ["off", false],
  ["0", false],
]);

/** Absent : `undefined` ; une valeur de la norme : vrai ou faux ; toute autre : `null`. */
function onOff(value: string | undefined): boolean | null | undefined {
  if (value === undefined) return undefined;
  return ON_OFF.get(value.trim()) ?? null;
}

/** ST_DocProtect : ce que `w:edit` restreint. « none » : rien. */
const EDIT_KINDS: ReadonlyMap<string, RestrictionKind | "none"> = new Map([
  ["none", "none"],
  ["readOnly", "read-only"],
  ["comments", "comments"],
  ["trackedChanges", "tracked-changes"],
  ["forms", "forms"],
]);

/** Une empreinte de mot de passe, sous l'un ou l'autre de ses noms (avant et depuis Office 2010). */
function hasPasswordHash(attributes: Attributes): boolean {
  return (
    attributes["w:hash"] !== undefined ||
    attributes["w:hashValue"] !== undefined
  );
}

/**
 * `w:documentProtection` : appliquée si `w:enforcement` est vrai (« ignorée, mais conservée,
 * sinon », dit la norme). Absent, `w:enforcement` laisse un doute dès que la protection restreint
 * quelque chose : le fichier ne dit pas explicitement qu'elle est inactive.
 */
function documentProtection(attributes: Attributes): WordEditRestriction {
  const edit = attributes["w:edit"];
  const editKind = edit === undefined ? undefined : EDIT_KINDS.get(edit.trim());
  const formatting = onOff(attributes["w:formatting"]);
  const enforcement = onOff(attributes["w:enforcement"]);
  if (editKind === undefined && edit !== undefined)
    return { state: "unknown", doubt: "value-unknown" };
  if (formatting === null || enforcement === null)
    return { state: "unknown", doubt: "value-unknown" };
  if (enforcement === false) return { state: "inactive" };
  const kinds: RestrictionKind[] = [];
  if (editKind !== undefined && editKind !== "none") kinds.push(editKind);
  if (formatting === true) kinds.push("formatting");
  if (kinds.length > 0)
    return enforcement === true
      ? { state: "active", kinds }
      : { state: "unknown", doubt: "enforcement-missing" };
  // Rien n'est restreint : explicitement si `w:edit` dit « none », sinon le fichier ne le dit pas.
  if (editKind === "none") return { state: "inactive" };
  return enforcement === true
    ? { state: "unknown", doubt: "edit-missing" }
    : { state: "unknown", doubt: "enforcement-missing" };
}

/**
 * `w:writeProtection`. La norme : une empreinte de mot de passe, ou aucun attribut, fait demander un
 * mot de passe pour sortir de la lecture seule ; `w:recommended` seul fait recommander la lecture
 * seule, que la personne peut refuser. La recommandation est tenue pour une restriction : c'est ce
 * que l'auteur a demandé, et une copie modifiée n'est pas préparée contre son avis.
 */
function writeProtection(attributes: Attributes): WordEditRestriction {
  const recommended = onOff(attributes["w:recommended"]);
  if (recommended === null) return { state: "unknown", doubt: "value-unknown" };
  const kinds: RestrictionKind[] = [];
  if (hasPasswordHash(attributes) || recommended === undefined)
    kinds.push("write-password");
  if (recommended === true) kinds.push("read-only-recommended");
  return kinds.length > 0 ? { state: "active", kinds } : { state: "inactive" };
}

/**
 * Plusieurs constats réunis : une restriction active l'emporte (elle suspend, et se dit), puis un
 * doute, puis une protection explicitement inactive, puis rien.
 */
function combineRestrictions(
  found: readonly WordEditRestriction[],
): WordEditRestriction {
  const kinds = new Set<RestrictionKind>();
  for (const one of found)
    if (one.state === "active") for (const kind of one.kinds) kinds.add(kind);
  if (kinds.size > 0)
    return {
      state: "active",
      kinds: RESTRICTION_KINDS.filter((kind) => kinds.has(kind)),
    };
  const doubt = found.find((one) => one.state === "unknown");
  if (doubt) return doubt;
  if (found.some((one) => one.state === "inactive"))
    return { state: "inactive" };
  return { state: "none" };
}

/**
 * La restriction de modification d'un document Word, lue dans sa partie de paramètres. Même
 * archive, mêmes bornes que le reste du document (`readXml`, et le budget de décompression de
 * l'archive) : lue APRÈS le texte, elle ne prend rien au budget de décompression d'une lecture qui
 * passait déjà. Le délai et la mémoire, eux, valent pour toute la lecture : des paramètres gonflés
 * qui les dépassent font refuser le document entier. Ne lève jamais : ce qui empêche de trancher
 * devient un doute, jamais une absence de restriction.
 */
function readWordRestriction(
  zip: ZipArchive,
  mainName: string,
): WordEditRestriction {
  try {
    const settings = readRelations(zip, mainName).filter(
      (relation) => relation.type === "settings",
    );
    if (settings.length > 1)
      return { state: "unknown", doubt: "settings-duplicated" };
    if (settings.length === 0) {
      // Word trouve ses paramètres par la relation. Une partie de paramètres que rien ne relie peut
      // porter une protection qu'un autre logiciel lirait : le doute suspend.
      const slash = mainName.lastIndexOf("/");
      const orphan = entryName(
        zip,
        `${mainName.slice(0, slash + 1)}settings.xml`,
      );
      return orphan
        ? { state: "unknown", doubt: "settings-unlinked" }
        : { state: "none" };
    }
    const name = entryName(zip, settings[0].target);
    if (!name) return { state: "unknown", doubt: "settings-missing" };
    const bytes = readXml(zip, name);
    if (!bytes) return { state: "unknown", doubt: "settings-unreadable" };
    let root = null as string | null;
    let documentProtections = 0;
    let writeProtections = 0;
    const found: WordEditRestriction[] = [];
    parseXml(
      bytes,
      visit((element, attributes) => {
        root ??= element;
        if (element === "w:documentProtection") {
          documentProtections++;
          found.push(documentProtection(attributes));
        } else if (element === "w:writeProtection") {
          writeProtections++;
          found.push(writeProtection(attributes));
        }
      }),
    );
    // Une racine qui n'est pas `w:settings` (un autre espace de noms derrière le préfixe `w:`) : les
    // protections qu'elle porte ne se reconnaîtraient pas, et leur absence ne prouverait rien.
    if (root !== "w:settings")
      return { state: "unknown", doubt: "settings-unreadable" };
    if (documentProtections > 1 || writeProtections > 1)
      found.push({ state: "unknown", doubt: "protection-duplicated" });
    return combineRestrictions(found);
  } catch {
    // Les bornes de l'archive (une bombe, le budget déjà pris par le texte), une entrée chiffrée ou
    // abîmée : le texte, lui, a été lu.
    return { state: "unknown", doubt: "settings-unreadable" };
  }
}

/** Escouade (#1719) : la relation du paquet vers ses propriétés personnalisées, transitionnelle et stricte. */
const CUSTOM_PROPERTIES_RELATIONS: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/customProperties",
]);

/** xsd:boolean, le type de `vt:bool` : les seules valeurs que la norme prévoit. */
const XSD_BOOLEAN: ReadonlyMap<string, boolean> = new Map([
  ["true", true],
  ["1", true],
  ["false", false],
  ["0", false],
]);

/**
 * Escouade (#1719) : « Marquer comme final » de Word. Word l'écrit dans les propriétés personnalisées
 * du paquet (`docProps/custom.xml`, trouvées par la relation `custom-properties` de `_rels/.rels`) :
 * la propriété `_MarkAsFinal`, de type `vt:bool`, vraie. Rien dans `word/settings.xml`. Lue après le
 * texte et les paramètres, sous les mêmes bornes (`readXml`). Une seule propriété compte, sous son
 * nom exact `_MarkAsFinal` (casse comprise) : pas les autres propriétés, ni le statut « Final » des
 * propriétés du document, que chacun peut remplir sans que Word en fasse rien.
 *  - aucune propriété `_MarkAsFinal`, ou aucune partie de propriétés : rien ;
 *  - fausse : explicitement inactive ;
 *  - vraie : la restriction active `marked-final` ;
 *  - deux relations, une relation vers une partie absente ou illisible, une racine d'un autre espace
 *    de noms : doute (`custom-properties-unreadable`) ; deux propriétés `_MarkAsFinal` : doute
 *    (`protection-duplicated`) ; une valeur hors de la norme ou d'un autre type : doute
 *    (`value-unknown`). Jamais « aucune restriction ».
 * Comme pour les paramètres (#1077), une partie que rien ne relie, ou reliée seulement en externe,
 * est cherchée par son nom habituel (`docProps/custom.xml`) : Word ne la lit pas, mais d'autres
 * outils la lisent par ce nom. Si elle porte un `_MarkAsFinal` qui n'est pas faux, c'est un doute
 * (`custom-properties-unlinked`) ; illisible ou d'un autre espace de noms, un doute aussi
 * (`custom-properties-unreadable`) ; sinon, rien : un document ordinaire n'est jamais écarté.
 */
function readMarkedFinal(zip: ZipArchive): WordEditRestriction {
  const unreadable: WordEditRestriction = {
    state: "unknown",
    doubt: "custom-properties-unreadable",
  };
  try {
    const rootRels = entryName(zip, "_rels/.rels");
    if (!rootRels) return { state: "none" };
    const targets: string[] = [];
    parseXml(
      readXml(zip, rootRels) ?? new Uint8Array(),
      visit((name, attributes) => {
        if (name !== "pr:Relationship") return;
        if (!CUSTOM_PROPERTIES_RELATIONS.has(attributes.Type ?? "")) return;
        // Une relation externe n'est jamais suivie (la garde de `readRelations`).
        if (attributes.TargetMode?.toLowerCase() === "external") return;
        targets.push(resolvePart("", attributes.Target ?? ""));
      }),
    );
    if (targets.length > 1) return unreadable;
    // Sans relation interne : les propriétés cherchées par leur nom habituel, que des outils lisent
    // sans passer par la relation (la règle des paramètres non reliés, #1077).
    const linked = targets.length === 1;
    const name = entryName(zip, linked ? targets[0] : "docProps/custom.xml");
    if (!linked && !name) return { state: "none" };
    const bytes = name ? readXml(zip, name) : null;
    if (!bytes) return unreadable;
    let root = null as string | null;
    let inMarkAsFinal = false;
    let valueElement = null as string | null;
    let value = "";
    const found: WordEditRestriction[] = [];
    parseXml(bytes, {
      open(element, attributes) {
        root ??= element;
        if (element === "cup:property" && attributes.name === "_MarkAsFinal") {
          inMarkAsFinal = true;
          valueElement = null;
          value = "";
        } else if (inMarkAsFinal) valueElement ??= element;
      },
      close(element) {
        if (element !== "cup:property" || !inMarkAsFinal) return;
        inMarkAsFinal = false;
        const final =
          valueElement === "vt:bool" ? XSD_BOOLEAN.get(value.trim()) : null;
        found.push(
          final === true
            ? { state: "active", kinds: ["marked-final"] }
            : final === false
              ? { state: "inactive" }
              : { state: "unknown", doubt: "value-unknown" },
        );
      },
      text(text) {
        if (inMarkAsFinal && valueElement === "vt:bool") value += text;
      },
    });
    // Une racine qui n'est pas celle des propriétés personnalisées : `_MarkAsFinal` ne s'y
    // reconnaîtrait pas, et son absence ne prouverait rien.
    if (root !== "cup:Properties") return unreadable;
    if (found.length > 1)
      found.push({ state: "unknown", doubt: "protection-duplicated" });
    const marked = combineRestrictions(found);
    // Non reliées, elles ne comptent que si elles portent un `_MarkAsFinal` qui n'est pas faux : un
    // doute, pour ne jamais écarter un document ordinaire ni passer outre une marque.
    if (!linked && marked.state !== "none" && marked.state !== "inactive")
      return { state: "unknown", doubt: "custom-properties-unlinked" };
    return linked ? marked : { state: "none" };
  } catch {
    // Les bornes de l'archive, une entrée chiffrée ou abîmée : le texte, lui, a été lu.
    return unreadable;
  }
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
  paragraph: Map<string, OdfTextStyle>;
  text: Map<string, OdfTextStyle>;
  hiddenDefaults: Set<string>;
};

/** `struck` : le style barre son texte, ou dit qu'il ne le barre pas (#2007). */
type OdfTextStyle = { hidden: boolean; bases: string[]; struck?: boolean };

/**
 * Escouade (#2007) : le barré d'un `style:text-properties`, `undefined` s'il n'en dit rien.
 * LibreOffice écrit les deux attributs, la norme en admet un seul.
 */
function odfStrike(attributes: Attributes): boolean | undefined {
  const written = [
    attributes["style:text-line-through-style"],
    attributes["style:text-line-through-type"],
  ].filter((value) => value !== undefined);
  return written.length === 0 ? undefined : !written.includes("none");
}

/** Un paragraphe ou un passage OpenDocument barré par son style, `undefined` s'il n'en dit rien (#2007). */
function odfStyleStrikes(
  styles: OdtStyles,
  name: string,
  attributes: Attributes,
): boolean | undefined {
  return styleStrikes(
    name === "text:p" || name === "text:h" ? styles.paragraph : styles.text,
    attributes["text:style-name"],
  );
}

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

/**
 * Un paragraphe (`text:p`, `text:h`) ou un passage (`text:span`, `text:a`) OpenDocument masqué par son
 * style, ses styles parents ou le style par défaut : `text:display="none"` dans ses propriétés de
 * texte, la forme que la norme donne au texte masqué. Pour un document comme pour un classeur.
 */
function odfStyleHides(
  styles: OdtStyles,
  name: string,
  attributes: Attributes,
): boolean {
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

function odtStylesHandler(styles: OdtStyles): XmlHandler {
  let list: Map<number, boolean> | null = null;
  let style: OdfTextStyle | null = null;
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
        if (style) style.struck = odfStrike(attributes) ?? style.struck;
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

/**
 * Escouade (#2008) : ce qu'un commentaire OpenDocument porte en plus de son auteur, de sa date et de
 * son texte : les initiales de l'auteur (`meta:creator-initials`, ou `loext:sender-initials` d'un
 * LibreOffice plus ancien) et la date en toutes lettres (`meta:date-string`). Lues comme du texte,
 * elles se collaient au document : « 500 euros », commenté par « F1 », devenait « F1500 euros ».
 * `?:` : l'espace de noms n'est pas de ceux que nomme `office-xml.ts`.
 */
const ODF_ANNOTATION_EXTRAS: ReadonlySet<string> = new Set([
  "?:creator-initials",
  "?:sender-initials",
  "?:date-string",
]);

/**
 * Ce qui sépare deux mots d'un passage supprimé, rendu par une espace. Sans le saut de ligne (#2008),
 * « Lot 12 », puis « 500 euros » à la ligne, se lisait « Lot 12500 euros ».
 */
const REMOVED_SPACES: ReadonlySet<string> = new Set([
  "text:s",
  "text:tab",
  "text:line-break",
]);

/** Ajoute `text` à la dernière ligne, s'il y en a une. */
function appendLast(lines: string[], text: string): void {
  if (lines.length > 0) lines[lines.length - 1] += text;
}

/** Une région de modifications suivies, d'après `text:tracked-changes`. */
type Region = {
  change: Change;
  /** Une modification de mise en forme n'a pas de texte : ni marque ni annexe. */
  format: boolean;
  marked: boolean;
  /** Les paragraphes retirés, avec les commentaires et les notes posés dedans, à leur place. */
  removed: (string | RemovedAside)[][];
};

/**
 * Escouade (#2008) : un commentaire (`note` vaut `null`) ou une note posés dans un passage supprimé.
 * LibreOffice les range dans la région, au milieu du texte retiré : ils en prenaient la place, et ce
 * texte se perdait.
 */
type RemovedAside = {
  note: "footnote" | "endnote" | null;
  id: string;
  author: string;
  date: string;
  lines: string[];
};

/** La lecture d'une région, dans `text:tracked-changes`. */
type RegionState = {
  region: Region;
  depth: number;
  info: number;
  field: "author" | "date" | null;
  date: string;
  paragraph: (string | RemovedAside)[] | null;
  /** Les paragraphes ouverts autour de celui-ci : il est dans un cadre de texte. */
  nested: number;
  /** Le commentaire ou la note ouverts dans le texte retiré : `skip` compte ce qui n'y est pas lu. */
  aside: {
    read: RemovedAside;
    depth: number;
    skip: number;
    field: "author" | "date" | null;
  } | null;
};

/** Répétitions d'une ligne ou d'une cellule d'un tableau ODF, bornées. */
function repeatOf(value: string | undefined): number {
  const count = intAttribute(value) ?? 1;
  return count > 1 ? Math.min(count, MAX_ROWS) : 1;
}

class OdtReader implements XmlHandler {
  private skip = 0;
  private readonly paragraphs: Paragraph[] = [];
  /** #2007 : pour chaque paragraphe ouvert, son barré, puis celui des passages ouverts en lui. */
  private readonly strikes: (boolean | undefined)[][] = [];
  private readonly sinks: Sink[];
  private readonly tables: Table[] = [];
  private readonly cells: {
    collector: Collector;
    repeat: number;
    /** #1475 : couverte par une fusion (`table:covered-table-cell`). */
    covered: boolean;
    /** #1475 : ce qu'elle couvre, pour une cellule qui commence une fusion. */
    columns: number;
    rows: number;
  }[] = [];
  private readonly rowRepeats: number[] = [];
  private readonly lists: { style: string; level: number; started: boolean }[] =
    [];
  private styleSection: { handler: XmlHandler; depth: number } | null = null;
  private region: RegionState | null = null;
  /**
   * Les insertions ouvertes : leur texte va à la modification, pas au corps. `aside` : les notes et
   * le commentaire déjà ouverts à leur début ({@link asides}).
   */
  private readonly inserting: { region: Region; aside: number }[] = [];
  private readonly notes: { collector: Collector; slot: NoteSlot }[] = [];
  private annotation: {
    collector: Collector;
    slot: CommentSlot;
    author: string;
    date: string;
    field: "author" | "date" | null;
  } | null = null;
  private inBody = false;

  /**
   * `body` : l'élément qui porte le texte, `office:text` pour un document ; `office:presentation`
   * pour le texte d'une présentation (#1407), que `OdpReader` lui confie diapositive par diapositive.
   */
  constructor(
    top: Sink,
    private readonly annexes: Annexes,
    private readonly room: () => number,
    private readonly styles: OdtStyles,
    private readonly body = "office:text",
    /**
     * Les régions de modifications suivies, déclarées dans `content.xml` : un en-tête ou un pied de
     * page (#1767), lu à part dans `styles.xml`, reçoit celles du corps.
     */
    readonly regions = new Map<string, Region>(),
  ) {
    this.sinks = [top];
  }

  /**
   * Un paragraphe ou un passage masqué par son style, ses styles parents ou le style par défaut :
   * `text:display="none"` dans ses propriétés de texte, la forme que la norme donne au texte masqué.
   */
  private styleHides(name: string, attributes: Attributes): boolean {
    return odfStyleHides(this.styles, name, attributes);
  }

  private get sink(): Sink {
    return this.sinks[this.sinks.length - 1];
  }

  /** Les notes et le commentaire ouverts : leur texte est à eux, pas au passage qui les porte. */
  private get asides(): number {
    return this.notes.length + (this.annotation ? 1 : 0);
  }

  /**
   * L'insertion qui reçoit le texte lu ici. Escouade (#2008) : un commentaire ou une note ouverts
   * DANS une insertion gardent leur texte ; il partait dans l'ajout, avec l'auteur et la date du
   * commentaire, et le commentaire était dit vide.
   */
  private get insertion(): Change | null {
    const inserting = this.inserting.at(-1);
    return inserting && inserting.aside === this.asides
      ? inserting.region.change
      : null;
  }

  private append(text: string, struck = false): void {
    const insertion = this.insertion;
    if (insertion) {
      insertion.text = withStrike(insertion.text, text, struck);
      return;
    }
    const annotation = this.annotation;
    if (annotation?.field) {
      annotation[annotation.field] += text;
      return;
    }
    const paragraph = this.paragraphs.at(-1);
    if (paragraph) paragraph.text = withStrike(paragraph.text, text, struck);
  }

  /** Le texte lu ici est-il barré ? Le passage le plus proche qui le dit décide (#2007). */
  private struck(): boolean {
    return this.strikes.at(-1)?.findLast((at) => at !== undefined) ?? false;
  }

  private mark(marker: string): void {
    if (marker !== "" && this.paragraphs.length > 0) this.append(marker);
  }

  private markRegion(region: Region): void {
    if (region.marked) return;
    region.marked = true;
    this.mark(this.annexes.addChange(region.change));
    // Les commentaires et les notes d'un passage supprimé ne se numérotent qu'ici : une région que
    // rien ne marque n'est pas listée, eux non plus.
    if (region.removed.length > 0)
      region.change.text = region.removed
        .map((paragraph) =>
          paragraph
            .map((piece) =>
              typeof piece === "string"
                ? withStrike("", piece, false)
                : this.markAside(piece),
            )
            .join("")
            .trim(),
        )
        .filter((text) => text !== "")
        .join(" / ");
  }

  /** La marque d'un commentaire ou d'une note d'un passage supprimé, dont le texte va à sa liste. */
  private markAside({ note, id, author, date, lines }: RemovedAside): string {
    const { annexes } = this;
    const text = lines
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .join(" / ");
    if (note === null) {
      const marker = annexes.commentMarker(`odt-${annexes.comments.length}`);
      const slot = annexes.comments.at(-1);
      if (slot)
        slot.annotation = { author: author.trim(), date: dayOf(date), text };
      return marker;
    }
    const marker =
      note === "endnote"
        ? annexes.endnoteMarker(id)
        : annexes.footnoteMarker(id);
    const slot = (note === "endnote" ? annexes.endnotes : annexes.footnotes).at(
      -1,
    );
    if (marker !== "" && slot) slot.text = text;
    return marker;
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
    if (name === this.body) {
      this.inBody = true;
      return;
    }
    if (!this.inBody) return;
    if (this.region) {
      this.openInRegion(name, attributes);
      return;
    }
    if (ODT_SKIPPED.has(name)) {
      this.skip = 1;
      return;
    }
    if (this.annotation && ODF_ANNOTATION_EXTRAS.has(name)) {
      this.skip = 1;
      return;
    }
    // Escouade (#1454) : une forme que Writer ne montre pas à l'écran (une forme ou une zone de
    // texte masquée, `drawooo:display`) n'est pas lue, et elle compte comme un passage masqué.
    if (name.startsWith("draw:") && isHiddenOdfShape(attributes)) {
      this.annexes.hidden++;
      this.skip = 1;
      return;
    }
    switch (name) {
      case "text:changed-region": {
        const region: Region = {
          change: { kind: "insertion", author: "", date: "", text: "" },
          format: false,
          marked: false,
          removed: [],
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
          nested: 0,
          aside: null,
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
          return;
        }
        this.strikes
          .at(-1)
          ?.push(odfStyleStrikes(this.styles, name, attributes));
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
        this.strikes.push([odfStyleStrikes(this.styles, name, attributes)]);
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
        if (region.change.kind === "insertion")
          this.inserting.push({ region, aside: this.asides });
        return;
      }
      case "text:change-end": {
        const region = this.regions.get(attributes["text:change-id"] ?? "");
        const at = this.inserting.findLastIndex(
          (inserting) => inserting.region === region,
        );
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
          covered: name === "table:covered-table-cell",
          columns:
            intAttribute(attributes["table:number-columns-spanned"]) ?? 1,
          rows: intAttribute(attributes["table:number-rows-spanned"]) ?? 1,
        });
        this.sinks.push(collector);
        return;
      }
      default:
        return;
    }
  }

  /** Dans `text:changed-region` : le genre, l'auteur, la date, et le texte retiré. */
  private openInRegion(name: string, attributes: Attributes): void {
    const state = this.region;
    if (!state) return;
    state.depth++;
    if (state.info > 0) {
      state.info++;
      state.field =
        name === "dc:creator" ? "author" : name === "dc:date" ? "date" : null;
      return;
    }
    const { aside } = state;
    if (aside) {
      aside.depth++;
      // Un commentaire posé dans une note n'est pas lu. Le numéro d'une note et les initiales d'un
      // commentaire précèdent son premier paragraphe : aucune ligne n'est ouverte pour les recevoir.
      if (aside.skip > 0 || name === "office:annotation") aside.skip++;
      else if (name === "dc:creator") aside.field = "author";
      else if (name === "dc:date") aside.field = "date";
      else if (name === "text:p" || name === "text:h")
        aside.read.lines.push("");
      else if (REMOVED_SPACES.has(name)) appendLast(aside.read.lines, " ");
      return;
    }
    if (
      state.paragraph !== null &&
      (name === "office:annotation" || name === "text:note")
    ) {
      const read: RemovedAside = {
        note:
          name === "office:annotation"
            ? null
            : attributes["text:note-class"] === "endnote"
              ? "endnote"
              : "footnote",
        id: attributes["text:id"] ?? "",
        author: "",
        date: "",
        lines: [],
      };
      state.paragraph.push(read);
      state.aside = { read, depth: 1, skip: 0, field: null };
      return;
    }
    if (name === "text:insertion") state.region.change.kind = "insertion";
    else if (name === "text:deletion") state.region.change.kind = "deletion";
    else if (name === "text:format-change") state.region.format = true;
    else if (name === "office:change-info") state.info = 1;
    else if (name === "text:p" || name === "text:h") {
      // Un paragraphe dans un autre (un cadre de texte) : ce qui le précède est gardé.
      if (state.paragraph) {
        state.region.removed.push(state.paragraph);
        state.nested++;
      }
      state.paragraph = [];
    } else if (REMOVED_SPACES.has(name)) state.paragraph?.push(" ");
  }

  text(text: string): void {
    if (this.skip > 0 || this.styleSection) return;
    const state = this.region;
    if (state) {
      if (state.info > 0) {
        if (state.field === "author") state.region.change.author += text;
        else if (state.field === "date") state.date += text;
      } else if (state.aside) {
        const { read, field, skip } = state.aside;
        if (skip > 0) return;
        if (field) read[field] += text;
        else appendLast(read.lines, text);
      } else state.paragraph?.push(text);
      return;
    }
    if (this.inBody) this.append(text, this.struck());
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
    if (name === this.body) {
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
      } else if (state.aside) {
        const { aside } = state;
        aside.depth--;
        if (aside.skip > 0) aside.skip--;
        else aside.field = null;
        if (aside.depth === 0) state.aside = null;
      } else if (
        (name === "text:p" || name === "text:h") &&
        state.paragraph !== null
      ) {
        state.region.removed.push(state.paragraph);
        state.paragraph = state.nested > 0 ? [] : null;
        if (state.nested > 0) state.nested--;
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
        this.strikes.pop();
        this.sinks.pop();
        if (!paragraph) return;
        const insertion = this.insertion;
        if (insertion && insertion.text !== "") insertion.text += " / ";
        finishParagraph(paragraph);
        return;
      }
      case "text:span":
      case "text:a":
        this.strikes.at(-1)?.pop();
        return;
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
        if (!cell || !table) return;
        const text = cell.collector.inline("<br>");
        /*
         * Escouade (#1475) : une cellule couverte par une fusion porte la marque de sa fusion. Une
         * cellule couverte qui garde un texte (LibreOffice peut le garder, sans le montrer) le garde,
         * comme avant.
         */
        if (cell.covered && text === "") {
          table.addCovered(cell.repeat);
          return;
        }
        if (cell.covered) table.addCell(text, cell.repeat);
        else table.addOdfCell(text, cell.repeat, cell.columns, cell.rows);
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
      // Le corps est fini : aucun paragraphe n'est ouvert, la marque n'est écrite nulle part.
      if (!region.format) this.markRegion(region);
      region.change.text = region.change.text
        .replace(/(?:\s*\/\s*)+$/, "")
        .trim();
    }
  }
}

/** Un événement de l'analyseur, gardé pour être rejoué. */
type XmlEvent =
  | { type: "open"; name: string; attributes: Attributes }
  | { type: "close"; name: string }
  | { type: "text"; text: string };

/** Les éléments d'une page maîtresse OpenDocument qui portent un en-tête ou un pied de page. */
const ODF_MARGINS: ReadonlyMap<string, Margin["kind"]> = new Map([
  ["style:header", "header"],
  ["style:header-left", "header"],
  ["style:header-first", "header"],
  ["style:footer", "footer"],
  ["style:footer-left", "footer"],
  ["style:footer-first", "footer"],
]);

/**
 * Escouade (#1767) : les en-têtes et pieds de page des pages maîtresses de `styles.xml`
 * (`office:master-styles`), chacun avec ses événements, dans l'ordre. Un en-tête que la page ne montre
 * pas (`style:display="false"`) n'est pas gardé.
 */
function odtMarginEvents(
  bytes: Uint8Array,
): { kind: Margin["kind"]; events: XmlEvent[] }[] {
  const margins: { kind: Margin["kind"]; events: XmlEvent[] }[] = [];
  let masterPage = 0;
  let current: XmlEvent[] | null = null;
  let depth = 0;
  parseXml(bytes, {
    open(name, attributes) {
      if (current) {
        depth++;
        current.push({ type: "open", name, attributes });
        return;
      }
      if (name === "style:master-page") {
        masterPage++;
        return;
      }
      const kind = ODF_MARGINS.get(name);
      if (masterPage === 0 || kind === undefined) return;
      if ((attributes["style:display"] ?? "").trim() === "false") return;
      current = [];
      depth = 0;
      margins.push({ kind, events: current });
    },
    close(name) {
      if (current) {
        if (depth === 0) {
          current = null;
          return;
        }
        depth--;
        current.push({ type: "close", name });
        return;
      }
      if (name === "style:master-page") masterPage--;
    },
    text(text) {
      current?.push({ type: "text", text });
    },
  });
  return margins;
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
  const room = () => writer.room;
  const reader = new OdtReader(writer, annexes, room, styles);
  const cut = readPart(content, reader, writer);
  if (cut !== null) return cut;
  // #1767 : les en-têtes et pieds de page des pages maîtresses, après le corps. Leurs modifications
  // suivies sont déclarées dans `content.xml` : ils reçoivent les régions du corps (une copie pour
  // la lecture jetable), avant que `finish` ne dise celles que rien n'a désignées.
  const margins: Margin[] = (
    stylesBytes ? odtMarginEvents(stylesBytes) : []
  ).map(({ kind, events }) => ({
    kind,
    render(into, dry) {
      const collector = new Collector();
      const regions = dry
        ? new Map(
            [...reader.regions].map(([id, region]) => [
              id,
              { ...region, change: { ...region.change } },
            ]),
          )
        : reader.regions;
      const margin = new OdtReader(
        collector,
        into,
        room,
        styles,
        "office:text",
        regions,
      );
      margin.open("office:text", {});
      for (const event of events) {
        if (event.type === "open") margin.open(event.name, event.attributes);
        else if (event.type === "close") margin.close(event.name);
        else margin.text(event.text);
      }
      margin.close("office:text");
      return collector.blocks;
    },
  }));
  writeMargins(margins, 0, writer, annexes);
  reader.finish();
  annexes.write(writer);
  return writer.full ? 100 : null;
}

// ---------------------------------------------------------------------------------------------
// Les classeurs : Excel (SpreadsheetML) et OpenDocument tableur (#571, seconde étape).
//
// CHAQUE VALEUR AVEC SA FEUILLE ET SA CELLULE, une par ligne (`Budget!C12 = 45000`), pour qu'un
// chiffre se cite et se retrouve. Une formule n'est JAMAIS évaluée : la valeur rendue est celle que
// le fichier a enregistrée, suivie de la formule telle qu'écrite. CE QUI EST MASQUÉ À L'ÉCRAN EST LU
// ET DIT : une feuille masquée est lue, chacune de ses valeurs dite « (feuille masquée) » ; une
// cellule d'une ligne ou d'une colonne masquée, ou d'un format qui ne montre rien (`;;;`), est lue
// et dite « (masquée) ». Des formules s'appuient sur ces valeurs, et tout arrive dans l'enveloppe des
// contenus non fiables. Les cellules fusionnées sont listées après les valeurs de leur feuille. Un lien
// vers un autre classeur n'est jamais suivi : le texte dit qu'il y en a. Une feuille de macros
// (Excel 4) ou de dialogue n'est jamais ouverte.
// ---------------------------------------------------------------------------------------------

/** Où la lecture d'un classeur s'est arrêtée, faute de place : le rang de la feuille et la cellule. */
export type SheetStop = { index: number; count: number; cell: string };

/**
 * Escouade (#658) : où commencer la lecture d'un classeur, pour en lire la suite. La feuille par son
 * rang (le même que celui des titres « Feuille 2 sur 3 » et de la note de coupe), puis la cellule.
 * Ce qui la précède dans l'ordre de lecture n'est pas écrit : les feuilles d'avant, les lignes
 * au-dessus d'elle, et les cellules à sa gauche sur sa ligne. Tout le reste est lu comme sans départ,
 * avec le même plafond, et les marques des cellules cachées restent les mêmes : ce qui les décide
 * (colonnes déclarées en tête de feuille, ligne, format) est lu, puisque la feuille de départ est
 * parcourue depuis son début.
 */
export type SheetStart = { index: number; row: number; column: number };

/** Ce que rend la lecture d'un classeur : la part lue (comme un document), et où elle s'est arrêtée. */
type SheetsResult = {
  cut: number | null;
  stop: SheetStop | null;
  /** Où reprendre quand la place a manqué hors d'une cellule (#658) : voir `SheetOutput.next`. */
  next: SheetStop | null;
  count: number;
};

/** Caractères au plus pour une liste de feuilles de l'en-tête ; au-delà, leur nombre (#658). */
const MAX_SHEET_LIST_CHARS = 1_000;

/**
 * Des noms de feuilles en liste, bornée : un classeur de 540 feuilles masquées remplissait l'en-tête,
 * et aucun départ n'atteignait plus une valeur (revue de la PR 674). Chaque valeur d'une feuille
 * masquée garde sa propre marque : la liste n'est qu'un avis.
 */
function sheetList(names: readonly string[]): string {
  const shown: string[] = [];
  let size = 0;
  for (const name of names) {
    const item = `« ${name} »`;
    if (shown.length > 0 && size + item.length > MAX_SHEET_LIST_CHARS) break;
    shown.push(item);
    size += item.length + 2;
  }
  const more = names.length - shown.length;
  return `${shown.join(", ")}${more === 0 ? "" : `, et ${more} autre${more > 1 ? "s" : ""}`}`;
}

/** Lignes et colonnes d'une feuille au plus (Excel, LibreOffice). */
const SHEET_MAX_ROWS = 1_048_576;
const SHEET_MAX_COLUMNS = 16_384;
/** Plages fusionnées listées par feuille au plus ; au-delà, leur nombre. */
const MAX_MERGES_LISTED = 200;

/** Le nom d'une colonne d'après son rang (1 : A, 27 : AA). */
function columnName(index: number): string {
  let name = "";
  let rest = index;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    name = String.fromCharCode(65 + digit) + name;
    rest = Math.floor((rest - 1) / 26);
  }
  return name;
}

/** Une référence de cellule (`C12`) lue : son rang de colonne et de ligne, ou null. */
function parseCell(reference: string): { column: number; row: number } | null {
  const found = reference
    .toUpperCase()
    .match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
  if (!found) return null;
  let column = 0;
  for (const letter of found[1] ?? "")
    column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(found[2]);
  if (column > SHEET_MAX_COLUMNS || row > SHEET_MAX_ROWS) return null;
  return { column, row };
}

/** Le nom d'une feuille sur une ligne, borné : il vient du fichier. */
function sheetName(raw: string): string {
  return cutAt(raw.replace(/\s+/g, " ").trim(), 100) || "sans nom";
}

/** Le nom d'une feuille dans une référence, entre apostrophes s'il le faut, comme Excel l'écrit. */
function sheetReference(name: string): string {
  return /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;
}

/**
 * Une valeur ou une formule sur une ligne, bornée. Coupée, elle le dit (#658) : sans la marque, une
 * valeur réduite à ses 2 000 premiers caractères passait pour entière, même relue à partir d'elle.
 */
function oneLineValue(text: string, max = 2_000): string {
  const line = text.replace(/\s*[\r\n]+\s*/g, " / ").trim();
  if (line.length <= max) return line;
  return `${cutAt(line, max)}… [valeur coupée : ${max} caractères sur ${line.length}]`;
}

/** Un nombre écrit dans un classeur : signe, partie entière, décimales, exposant. */
const NUMBER_TEXT = /^[+-]?(\d*)(?:\.(\d*))?(?:([eE])([+-]?)(\d+))?$/;

/** Les chiffres significatifs qu'Excel montre d'un nombre, et LibreOffice Calc de même. */
const SHOWN_DIGITS = 15;

/**
 * Escouade (#1374) : un nombre tel qu'Excel le montre, au plus 15 chiffres significatifs, suivi de
 * `after` (une unité, une lecture en pour cent).
 *
 * Excel enregistre un nombre décimal sur 17 chiffres : `2316758,05` saisi devient
 * `<v>2316758.0499999998</v>`, le nombre binaire le plus proche, et l'écran montre 2 316 758,05. Lu
 * tel quel, le collègue IA recopiait les 17 chiffres dans sa note. Le nombre est donc arrondi à
 * 15 chiffres, sans zéros inutiles, dans la forme où le fichier l'écrit (point décimal, exposant).
 * Un nombre de 15 chiffres significatifs ou moins, un entier écrit sans point ni exposant, et ce
 * qui n'est pas un nombre restent tels qu'écrits.
 *
 * La valeur enregistrée n'est jamais perdue. Quand les 15 chiffres désignent le même nombre binaire
 * qu'elle (`2316758.05` et `2316758.0499999998`), elle n'ajoute rien. Sinon (`0.1+0.2`, enregistré
 * `0.30000000000000004`, montré `0.3`), elle suit : « (valeur enregistrée : …) ».
 */
function shownNumber(raw: string, after = ""): string {
  const text = raw.trim();
  const parts = text.match(NUMBER_TEXT);
  if (!parts) return `${raw}${after}`;
  const [, whole = "", fraction, letter, plus = "", power] = parts;
  if (fraction === undefined && letter === undefined) return `${raw}${after}`;
  const significant = `${whole}${fraction ?? ""}`
    .replace(/^0+/, "")
    .replace(/0+$/, "");
  const value = Number(text);
  // Hors des nombres que la machine représente (`1E-400` tombe à 0, `1E+400` à l'infini) : tel
  // qu'écrit, pour ne pas le perdre.
  if (
    significant.length <= SHOWN_DIGITS ||
    !Number.isFinite(value) ||
    value === 0
  )
    return `${raw}${after}`;
  const [mantissa = "", exponent = "0"] = value
    .toExponential(SHOWN_DIGITS - 1)
    .split("e");
  const negative = mantissa.startsWith("-");
  const digits = mantissa.replace(/[-.]/g, "").replace(/0+$/, "") || "0";
  const scale = Number(exponent);
  let shown: string;
  if (letter !== undefined && power !== undefined) {
    const rest = digits.length > 1 ? `.${digits.slice(1)}` : "";
    const sign = scale < 0 ? "-" : plus === "+" ? "+" : "";
    shown = `${digits[0]}${rest}${letter}${sign}${Math.abs(scale)}`;
  } else if (scale >= 0) {
    const units = digits.slice(0, scale + 1).padEnd(scale + 1, "0");
    const decimals = digits.slice(scale + 1);
    shown = decimals ? `${units}.${decimals}` : units;
  } else {
    shown = `0.${"0".repeat(-scale - 1)}${digits}`;
  }
  shown = `${negative ? "-" : ""}${shown}`;
  return Number(shown) === value
    ? `${shown}${after}`
    : `${shown}${after} (valeur enregistrée : ${text})`;
}

/** Un nombre tel qu'Excel le montre, et sa lecture en pour cent quand son format le dit. */
function percentOf(raw: string): string {
  const value = Number(raw);
  if (!Number.isFinite(value)) return raw;
  return shownNumber(raw, ` (${Number((value * 100).toPrecision(12))} %)`);
}

/**
 * Une date d'Excel (un nombre de jours) en date ISO, sans fuseau. Le calendrier de 1900 compte un
 * 29 février 1900 qui n'a pas existé (le jour 60) : Excel le fait, et le fichier le garde.
 */
function excelDate(raw: string, date1904: boolean): string | null {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  const days = Math.floor(serial);
  const seconds = Math.round((serial - days) * 86_400);
  if (!date1904 && days === 60) return "1900-02-29";
  const base = date1904
    ? Date.UTC(1904, 0, 1)
    : days < 60
      ? Date.UTC(1899, 11, 31)
      : Date.UTC(1899, 11, 30);
  const iso = new Date(base + days * 86_400_000 + seconds * 1000).toISOString();
  const date = iso.slice(0, 10);
  const time = iso.slice(11, 19);
  if (days === 0 && !date1904) return time;
  return seconds === 0 ? date : `${date} ${time}`;
}

/**
 * Une durée d'Excel (un nombre de jours, `[h]:mm` et ses pareils) en heures, minutes et secondes :
 * `1.5` donne `36:00:00`, `-0.25` donne `-06:00:00`. Ni le calendrier du classeur ni la borne de
 * 24 heures n'y comptent : une durée n'est pas une date (#1774).
 */
function excelDuration(raw: string): string | null {
  const serial = Number(raw);
  if (!Number.isFinite(serial) || Math.abs(serial) > 2_958_465) return null;
  const total = Math.round(Math.abs(serial) * 86_400);
  return clockOf(serial < 0 && total > 0, total);
}

/** Des secondes en `hh:mm:ss`, les heures au-delà de 24 comprises, précédées du signe moins. */
function clockOf(negative: boolean, seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${negative ? "-" : ""}${pad(hours)}:${pad(minutes)}:${pad(seconds % 60)}`;
}

/**
 * Ce que dit le format d'une cellule Excel : une date (ou une heure), une durée, un pourcentage,
 * rien, ou que la cellule ne montre rien à l'écran (`hidden`).
 */
type CellFormat = "date" | "duration" | "percent" | "hidden" | null;

/** Ce que dit un format de nombre d'Excel : une date (ou une heure), une durée, un pourcentage, ou rien. */
function formatKind(code: string): CellFormat {
  // `;;;` : quatre sections vides. La cellule ne montre rien, quoi qu'elle contienne : c'est la façon
  // la plus courante de cacher une valeur sans masquer sa ligne. Elle est lue, et dite masquée.
  if (/^\s*;\s*;\s*;\s*$/.test(code)) return "hidden";
  const shown = code.replace(/"[^"]*"/g, "").replace(/\\./g, "");
  // `[h]`, `[mm]`, `[ss]` : le temps écoulé, qui passe 24 heures. Une durée, pas une date (#1774).
  if (/\[(?:h+|m+|s+)\]/i.test(shown)) return "duration";
  const bare = shown.replace(/\[[^\]]*\]/g, "").replace(/General/gi, "");
  if (/[ymdhs]/i.test(bare)) return "date";
  if (bare.includes("%")) return "percent";
  return null;
}

/**
 * Les formats intégrés d'Excel qui sont des dates ou des heures, la durée (`[h]:mm:ss`, le 46), et
 * ceux en pour cent.
 */
const BUILTIN_DATES: ReadonlySet<number> = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);
const BUILTIN_DURATION = 46;
const BUILTIN_PERCENTS: ReadonlySet<number> = new Set([9, 10]);

/**
 * Ce qui cache une cellule à l'écran : sa feuille masquée, ou sa ligne, sa colonne ou son format
 * (`;;;`). La feuille l'emporte : toute valeur d'une feuille masquée est dite comme telle.
 */
type CellMark = "(feuille masquée)" | "(masquée)" | null;

/** La marque d'une cellule : sa feuille masquée d'abord, puis ce qui la cache dans sa feuille. */
function cellMark(sheetHidden: boolean, hidden: boolean): CellMark {
  return sheetHidden ? "(feuille masquée)" : hidden ? "(masquée)" : null;
}

/** Une référence de cellule suivie de sa marque, s'il y en a une. */
function markedReference(reference: string, mark: CellMark): string {
  return mark === null ? reference : `${reference} ${mark}`;
}

/**
 * Une ligne de valeur : la cellule et ce qui la cache à l'écran, puis la valeur et la formule. La
 * marque suit la référence, avant la valeur : une ligne coupée par la place la garde (#647).
 */
function cellLine(
  reference: string,
  value: string,
  formula: string | null,
  mark: CellMark,
  /** Escouade (#2007) : la cellule est barrée ; dit à côté de sa référence, sa valeur reste intacte. */
  struck = false,
): string {
  const cell = struck ? "(barrée) " : "";
  const parts = [`${markedReference(reference, mark)} ${cell}= ${value}`];
  if (formula !== null) parts.push(`(formule : ${formula})`);
  return parts.join(" ");
}

/** Un commentaire d'une cellule, pour la liste qui suit les valeurs, avec la marque de sa feuille. */
type CellComment = {
  reference: string;
  mark: CellMark;
  author: string;
  date: string;
  text: string;
};

/** Les valeurs d'un classeur, bornées par le texte rendu, et où elles s'arrêtent. */
class SheetOutput {
  stop: SheetStop | null = null;
  readonly comments: CellComment[] = [];
  index = 0;
  /** Le rang de la dernière feuille dont toutes les valeurs ont été écrites (#658). */
  private valuesThrough = 0;

  constructor(
    private readonly writer: Writer,
    readonly count: number,
    private readonly start: SheetStart | null = null,
  ) {}

  get full(): boolean {
    return this.writer.full;
  }

  /** La feuille en cours précède la feuille de départ (#658) : rien n'en est écrit. */
  get skipping(): boolean {
    return this.start !== null && this.index < this.start.index;
  }

  /** La première ligne à écrire dans la feuille en cours : au-delà de la feuille si elle est sautée. */
  get firstRow(): number {
    if (this.start === null || this.index > this.start.index) return 1;
    return this.index === this.start.index
      ? this.start.row
      : SHEET_MAX_ROWS + 1;
  }

  /** La cellule précède le départ dans l'ordre de lecture : ligne par ligne, de gauche à droite. */
  private before(column: number, row: number): boolean {
    if (this.start === null || this.index > this.start.index) return false;
    if (this.index < this.start.index) return true;
    return (
      row < this.start.row ||
      (row === this.start.row && column < this.start.column)
    );
  }

  block(text: string): void {
    this.writer.add({ text, list: false });
  }

  /** Les valeurs de la feuille en cours sont toutes écrites : seules ses annexes peuvent suivre. */
  sheetDone(): void {
    this.valuesThrough = this.index;
  }

  /**
   * Escouade (#658) : où reprendre quand la place a manqué hors d'une cellule, entre deux feuilles
   * ou dans les fusions d'une feuille. C'est la première feuille dont aucune valeur n'a été écrite,
   * en A1, ou au départ demandé s'il tombe dans cette feuille. Null quand une cellule a été coupée
   * (`stop` dit alors où reprendre), ou quand toutes les feuilles ont été lues.
   */
  get next(): SheetStop | null {
    if (this.stop !== null) return null;
    const index = Math.max(this.valuesThrough + 1, this.start?.index ?? 1);
    if (index > this.count) return null;
    const cell =
      this.start !== null && index === this.start.index
        ? `${columnName(this.start.column)}${this.start.row}`
        : "A1";
    return { index, count: this.count, cell };
  }

  sheet(name: string, hidden: boolean): void {
    this.index++;
    if (this.skipping) return;
    this.block(
      `## Feuille ${this.index} sur ${this.count} : « ${name} »${hidden ? " (feuille masquée)" : ""}`,
    );
  }

  cell(column: number, row: number, line: string): void {
    if (this.writer.full || this.before(column, row)) return;
    this.writer.add({ text: line, list: true });
    if (this.writer.full && this.stop === null) {
      this.stop = {
        index: this.index,
        count: this.count,
        cell: `${columnName(column)}${row}`,
      };
    }
  }

  /** Le commentaire d'une cellule, gardé pour la liste s'il ne précède pas le départ. */
  comment(column: number, row: number, comment: CellComment): void {
    if (!this.before(column, row)) this.comments.push(comment);
  }

  /** Les cellules fusionnées d'une feuille, après ses valeurs. */
  merges(ranges: string[], total: number): void {
    if (total === 0 || this.skipping) return;
    const more =
      total > ranges.length ? `, et ${total - ranges.length} autres` : "";
    this.block(
      `Cellules fusionnées (la valeur est dans la première) : ${ranges.join(", ")}${more}.`,
    );
  }

  /** L'en-tête du classeur : ce qui n'a pas été lu, et pourquoi. */
  preamble(hidden: string[], unread: string[], links: number): void {
    const lines: string[] = [];
    if (hidden.length > 0) {
      lines.push(
        `Feuilles masquées, lues : ${sheetList(hidden)}. Chacune de leurs valeurs est dite « (feuille masquée) ».`,
      );
    }
    if (unread.length > 0) {
      lines.push(
        `Feuilles sans valeurs à lire (graphiques, macros, dialogues), non ouvertes : ${sheetList(unread)}.`,
      );
    }
    if (links > 0) {
      lines.push(
        `Ce classeur a des liens vers ${links === 1 ? "un autre fichier" : `${links} autres fichiers`} : ils n'ont pas été suivis, et les valeurs qui en viennent sont celles que le fichier a enregistrées.`,
      );
    }
    if (lines.length > 0) this.block(lines.join("\n"));
  }

  /** Les commentaires des cellules, après toutes les valeurs. */
  writeComments(): void {
    if (this.comments.length === 0 || this.writer.full) return;
    this.block("Commentaires du classeur :");
    let position = 0;
    for (const comment of this.comments) {
      position++;
      const by = byline(comment.author, dayOf(comment.date));
      this.writer.add({
        text: `[commentaire ${position}] ${markedReference(comment.reference, comment.mark)}${by} : ${oneLineValue(withStrike("", comment.text, false))}`,
        list: true,
      });
    }
  }
}

/** La part d'un classeur lue, en pour cent, quand la place a manqué dans la feuille `index`. */
function sheetPercent(
  index: number,
  count: number,
  partPercent: number,
): number {
  if (count <= 0) return 0;
  return Math.min(99, Math.floor(((index - 1) * 100 + partPercent) / count));
}

/**
 * Des colonnes d'une feuille (masquées, ou d'un format qui ne montre rien) : leurs plages, tant que
 * la feuille les déclare, puis un drapeau par colonne dès que ses lignes commencent. Une cellule se
 * vérifie ainsi en un accès : parcourir les déclarations à chaque cellule menait 400 000 colonnes
 * masquées et 2 000 cellules jusqu'au délai de lecture. Une colonne déclarée après les lignes, ce
 * que la norme ne permet pas, est ignorée.
 */
class ColumnFlags {
  private starts: Int32Array | null = null;
  private flags: Uint8Array | null = null;
  private frozen = false;

  add(first: number, last: number): void {
    if (this.frozen) return;
    const from = Math.max(1, first);
    const to = Math.min(last, SHEET_MAX_COLUMNS);
    if (from > to) return;
    this.starts ??= new Int32Array(SHEET_MAX_COLUMNS + 2);
    this.starts[from] = (this.starts[from] ?? 0) + 1;
    this.starts[to + 1] = (this.starts[to + 1] ?? 0) - 1;
  }

  /** Les lignes commencent : les plages deviennent un drapeau par colonne. */
  freeze(): void {
    if (this.frozen) return;
    this.frozen = true;
    const starts = this.starts;
    this.starts = null;
    if (!starts) return;
    const flags = new Uint8Array(SHEET_MAX_COLUMNS + 1);
    let open = 0;
    for (let column = 1; column <= SHEET_MAX_COLUMNS; column++) {
      open += starts[column] ?? 0;
      if (open > 0) flags[column] = 1;
    }
    this.flags = flags;
  }

  has(column: number): boolean {
    this.freeze();
    return this.flags !== null && this.flags[column] === 1;
  }
}

// --- Excel (SpreadsheetML) ---------------------------------------------------------------------

/** Le type de la partie principale d'un classeur Excel, macros ou modèle compris. */
const SHEET_MAIN_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
  "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
  "application/vnd.ms-excel.template.macroEnabled.main+xml",
]);

/**
 * Escouade (#1775) : le texte d'un classeur Excel, ses suites `_xHHHH_` décodées. Excel écrit ainsi
 * un caractère qu'un texte XML ne porte pas (norme OOXML, ST_Xstring) : le retour chariot d'un texte
 * collé depuis Windows devient `_x000D_`, une tabulation `_x0009_`, et un texte qui contient lui-même
 * `_x0041_` s'écrit `_x005F_x0041_`. Seule la forme exacte (quatre chiffres hexadécimaux entre `_x`
 * et `_`) est décodée, de gauche à droite, sans revenir sur ce qu'elle a rendu. Un retour à la ligne
 * reste ce qu'il est (la ligne d'une valeur le rend « / ») ; un autre caractère de contrôle devient
 * une espace. Une moitié de paire UTF-16 seule devient le caractère de remplacement au passage du
 * texte de l'enfant au serveur, comme celle qu'un fichier porterait directement.
 */
function decodeXstring(text: string): string {
  if (!text.includes("_x")) return text;
  return text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => {
    const code = Number.parseInt(hex, 16);
    return code < 0x20 && code !== 0x0a && code !== 0x0d
      ? " "
      : String.fromCharCode(code);
  });
}

/**
 * Escouade (#2007) : le texte d'une cellule, passage par passage. `struck` : le passage est barré, ne
 * l'est pas, ou n'en dit rien (`undefined`) et suit alors sa cellule ; `null` : ce que la lecture
 * ajoute entre deux paragraphes, qui ne compte pas.
 */
type CellPassage = { text: string; struck: boolean | null | undefined };

/**
 * Ce qui se lit du texte d'une cellule, et si elle est dite « (barrée) » : seulement quand tout son
 * texte l'est. Sinon, chaque passage barré est entre `~~`. Dans « ~~15 janvier~~ 20 janvier », dire
 * toute la cellule barrée ferait passer la nouvelle date pour annulée.
 */
function cellText(
  passages: readonly CellPassage[],
  cellStruck: boolean,
): { text: string; struck: boolean } {
  const counted = passages.filter(
    ({ text, struck }) => struck !== null && text.trim() !== "",
  );
  const all =
    counted.length > 0 && counted.every(({ struck }) => struck ?? cellStruck);
  // Seule la fin du texte compte pour y ajouter un passage : le début est mis de côté, sans le relire.
  const written: string[] = [];
  let text = "";
  for (const passage of passages) {
    text = withStrike(
      text,
      passage.text,
      !all && passage.struck !== null && (passage.struck ?? cellStruck),
    );
    if (text.length > 4_000) {
      written.push(text.slice(0, -1_000));
      text = text.slice(-1_000);
    }
  }
  return { text: written.join("") + text, struck: all };
}

/**
 * Ajoute un morceau de texte à ses passages. L'analyseur coupe un texte à chaque entité (`&amp;`) :
 * ses morceaux restent un seul passage.
 */
function addPassage(
  passages: CellPassage[],
  text: string,
  struck: boolean | undefined,
): void {
  const last = passages.at(-1);
  if (last && last.struck === struck) last.text += text;
  else passages.push({ text, struck });
}

/** Les passages d'un texte Excel, leurs suites `_xHHHH_` décodées (#1775). */
function decodePassages(passages: readonly CellPassage[]): CellPassage[] {
  return passages.map((passage) => ({
    text: decodeXstring(passage.text),
    struck: passage.struck,
  }));
}

/** Le texte des éléments `x:t` d'une partie, hors lecture phonétique (`x:rPh`), par élément `item`. */
function richTexts(bytes: Uint8Array | null, item: string): CellPassage[][] {
  const texts: CellPassage[][] = [];
  if (!bytes) return texts;
  let current: CellPassage[] | null = null;
  let struck: boolean | undefined;
  let inText = false;
  let phonetic = 0;
  parseXml(bytes, {
    open(name, attributes) {
      if (name === item) {
        current = [];
        struck = undefined;
      } else if (name === "x:r") struck = undefined;
      // Un passage qui a ses propriétés dit toute sa police : sans barré, il n'est pas barré.
      else if (name === "x:rPr") struck = false;
      else if (name === "x:strike") struck = !ooxmlFalse(attributes.val);
      else if (name === "x:rPh") phonetic++;
      else if (name === "x:t" && phonetic === 0) inText = true;
    },
    close(name) {
      if (name === item && current !== null) {
        texts.push(decodePassages(current));
        current = null;
      } else if (name === "x:rPh") phonetic--;
      else if (name === "x:t") inText = false;
    },
    text(text) {
      if (inText && current !== null) addPassage(current, text, struck);
    },
  });
  return texts;
}

/** Les formats des cellules d'un classeur : pour chaque style (`s`), date, pour cent, ou rien. */
function readXlsxStyles(bytes: Uint8Array | null): CellFormat[] {
  const kinds: CellFormat[] = [];
  if (!bytes) return kinds;
  const custom = new Map<number, string>();
  let inCellXfs = false;
  parseXml(bytes, {
    open(name, attributes) {
      if (name === "x:numFmt") {
        const id = intAttribute(attributes.numFmtId);
        if (id !== undefined) custom.set(id, attributes.formatCode ?? "");
      } else if (name === "x:cellXfs") inCellXfs = true;
      else if (name === "x:xf" && inCellXfs) {
        const id = intAttribute(attributes.numFmtId) ?? 0;
        const code = custom.get(id);
        kinds.push(
          code !== undefined
            ? formatKind(code)
            : BUILTIN_DATES.has(id)
              ? "date"
              : id === BUILTIN_DURATION
                ? "duration"
                : BUILTIN_PERCENTS.has(id)
                  ? "percent"
                  : null,
        );
      }
    },
    close(name) {
      if (name === "x:cellXfs") inCellXfs = false;
    },
    text() {},
  });
  return kinds;
}

/** Escouade (#2007) : pour chaque style de cellule (`s`), sa police barre-t-elle la cellule ? */
function readXlsxStrikes(bytes: Uint8Array | null): boolean[] {
  const cells: boolean[] = [];
  if (!bytes) return cells;
  const fonts: boolean[] = [];
  let inside = "";
  parseXml(bytes, {
    open(name, attributes) {
      if (name === "x:fonts" || name === "x:cellXfs") inside = name;
      else if (inside === "x:fonts" && name === "x:font") fonts.push(false);
      else if (inside === "x:fonts" && name === "x:strike")
        fonts[fonts.length - 1] = !ooxmlFalse(attributes.val);
      else if (inside === "x:cellXfs" && name === "x:xf")
        cells.push(fonts[intAttribute(attributes.fontId) ?? 0] ?? false);
    },
    close(name) {
      if (name === inside) inside = "";
    },
    text() {},
  });
  return cells;
}

/** Les commentaires d'une feuille Excel (`x:comment`), avec leur cellule et leur auteur. */
function readXlsxComments(
  bytes: Uint8Array | null,
  sheet: string,
  output: SheetOutput,
  sheetHidden: boolean,
): void {
  if (!bytes) return;
  const authors: string[] = [];
  let author: string[] | null = null;
  let comment: { ref: string; authorId: number; text: string[] } | null = null;
  let inText = false;
  let phonetic = 0;
  parseXml(bytes, {
    open(name, attributes) {
      if (name === "x:author") author = [];
      else if (name === "x:comment") {
        comment = {
          ref: attributes.ref ?? "",
          authorId: intAttribute(attributes.authorId) ?? -1,
          text: [],
        };
      } else if (name === "x:rPh") phonetic++;
      else if (name === "x:t" && phonetic === 0) inText = true;
    },
    close(name) {
      if (name === "x:author" && author !== null) {
        authors.push(decodeXstring(author.join("")));
        author = null;
      } else if (name === "x:comment" && comment !== null) {
        const cell = parseCell(comment.ref);
        if (cell) {
          output.comment(cell.column, cell.row, {
            reference: `${sheet}!${columnName(cell.column)}${cell.row}`,
            mark: cellMark(sheetHidden, false),
            author: sheetName(authors[comment.authorId] ?? ""),
            date: "",
            text: decodeXstring(comment.text.join("")),
          });
        }
        comment = null;
      } else if (name === "x:rPh") phonetic--;
      else if (name === "x:t") inText = false;
    },
    text(text) {
      if (author !== null) author.push(text);
      else if (inText && comment !== null) comment.text.push(text);
    },
  });
}

/** Une cellule Excel en cours de lecture. */
type XlsxCell = {
  column: number;
  type: string;
  style: number;
  value: string[] | null;
  formula: string[] | null;
  formulaShared: { si: string; master: boolean } | null;
  inline: CellPassage[] | null;
};

/** Une feuille Excel, cellule par cellule. */
class XlsxSheetReader implements XmlHandler {
  private row = 0;
  private column = 0;
  private rowHidden = false;
  private readonly hiddenColumns = new ColumnFlags();
  private cell: XlsxCell | null = null;
  private capture: string[] | null = null;
  /** Dans un `x:t` d'un texte écrit dans la cellule même, et si son passage est barré (#2007). */
  private inInline = false;
  private inlineStruck: boolean | undefined;
  /** Les textes partagés déjà composés, dans une cellule barrée ou non : beaucoup de cellules citent le même. */
  private readonly shown = new Map<string, ReturnType<typeof cellText>>();
  private phonetic = 0;
  private readonly shared = new Map<string, { formula: string; at: string }>();
  readonly merges: string[] = [];
  mergeCount = 0;

  constructor(
    private readonly output: SheetOutput,
    private readonly reference: string,
    private readonly strings: CellPassage[][],
    private readonly styles: CellFormat[],
    private readonly strikes: boolean[],
    private readonly date1904: boolean,
    private readonly sheetHidden: boolean,
  ) {}

  open(name: string, attributes: Attributes): void {
    switch (name) {
      case "x:col": {
        // Masquée, ou de largeur nulle : Excel ne la montre pas non plus.
        if (
          attributes.hidden === "1" ||
          attributes.hidden === "true" ||
          (attributes.width !== undefined && Number(attributes.width) === 0)
        ) {
          const min = intAttribute(attributes.min) ?? 0;
          const max = intAttribute(attributes.max) ?? min;
          if (min > 0) this.hiddenColumns.add(min, max);
        }
        return;
      }
      case "x:sheetData":
        this.hiddenColumns.freeze();
        return;
      case "x:row": {
        const declared = intAttribute(attributes.r);
        this.row =
          declared !== undefined &&
          declared > this.row &&
          declared <= SHEET_MAX_ROWS
            ? declared
            : this.row + 1;
        this.column = 0;
        this.rowHidden =
          attributes.hidden === "1" ||
          attributes.hidden === "true" ||
          (attributes.ht !== undefined && Number(attributes.ht) === 0);
        return;
      }
      case "x:c": {
        const at = parseCell(attributes.r ?? "");
        this.column =
          at && at.column > this.column ? at.column : this.column + 1;
        this.cell = {
          column: this.column,
          type: attributes.t ?? "n",
          style: intAttribute(attributes.s) ?? 0,
          value: null,
          formula: null,
          formulaShared: null,
          inline: null,
        };
        return;
      }
      case "x:v":
        if (this.cell) this.capture = this.cell.value = [];
        return;
      case "x:f":
        if (this.cell) {
          this.capture = this.cell.formula = [];
          if (attributes.t === "shared" && attributes.si !== undefined) {
            this.cell.formulaShared = {
              si: attributes.si,
              master: attributes.ref !== undefined,
            };
          }
        }
        return;
      case "x:is":
        if (this.cell) this.cell.inline = [];
        this.inlineStruck = undefined;
        return;
      case "x:r":
        this.inlineStruck = undefined;
        return;
      case "x:rPr":
        this.inlineStruck = false;
        return;
      case "x:strike":
        this.inlineStruck = !ooxmlFalse(attributes.val);
        return;
      case "x:rPh":
        this.phonetic++;
        return;
      case "x:t":
        if (this.cell?.inline && this.phonetic === 0) this.inInline = true;
        return;
      case "x:mergeCell": {
        this.mergeCount++;
        const range = (attributes.ref ?? "").toUpperCase();
        if (
          this.merges.length < MAX_MERGES_LISTED &&
          /^[A-Z]{1,3}[0-9]{1,7}:[A-Z]{1,3}[0-9]{1,7}$/.test(range)
        )
          this.merges.push(range);
        return;
      }
    }
  }

  close(name: string): void {
    switch (name) {
      case "x:v":
      case "x:f":
      case "x:t":
        this.capture = null;
        this.inInline = false;
        return;
      case "x:rPh":
        this.phonetic--;
        return;
      case "x:c":
        if (this.cell) this.emit(this.cell);
        this.cell = null;
        this.capture = null;
        return;
    }
  }

  text(text: string): void {
    if (this.inInline && this.cell?.inline)
      addPassage(this.cell.inline, text, this.inlineStruck);
    else this.capture?.push(text);
  }

  private hidden(column: number): boolean {
    return this.rowHidden || this.hiddenColumns.has(column);
  }

  private formulaOf(cell: XlsxCell): string | null {
    const written = cell.formula === null ? null : cell.formula.join("").trim();
    const at = `${columnName(cell.column)}${this.row}`;
    if (cell.formulaShared) {
      const { si, master } = cell.formulaShared;
      if (master && written) {
        this.shared.set(si, { formula: written, at });
        return `=${oneLineValue(written, 1_000)}`;
      }
      const origin = this.shared.get(si);
      // La provenance passe avant le texte, qui est celui de la cellule d'origine : une ligne coupée
      // dans la formule ne la donne pas pour celle de cette cellule (revue de la PR 649).
      if (origin)
        return `écrite en ${origin.at} et recopiée ici, ses références relatives se décalent de ${origin.at} à ${at} ; en ${origin.at} : =${oneLineValue(origin.formula, 1_000)}`;
      return "recopiée d'une autre cellule";
    }
    return written ? `=${oneLineValue(written, 1_000)}` : null;
  }

  private emit(cell: XlsxCell): void {
    if (this.output.full) return;
    const formula = this.formulaOf(cell);
    const raw = cell.value === null ? null : cell.value.join("");
    const kind = this.styles[cell.style] ?? null;
    let value: string | null = null;
    let struck = this.strikes[cell.style] ?? false;
    switch (cell.type) {
      case "s":
      case "inlineStr": {
        const passages =
          cell.type === "s"
            ? this.strings[intAttribute(raw ?? "") ?? -1]
            : cell.inline && decodePassages(cell.inline);
        if (!passages) break;
        const key = `${raw} ${struck}`;
        const shown =
          (cell.type === "s" ? this.shown.get(key) : undefined) ??
          cellText(passages, struck);
        if (cell.type === "s") this.shown.set(key, shown);
        value = `« ${oneLineValue(shown.text)} »`;
        struck = shown.struck;
        break;
      }
      case "str":
        value =
          raw === null
            ? null
            : `« ${oneLineValue(withStrike("", decodeXstring(raw), false))} »`;
        break;
      case "b":
        value = raw === null ? null : raw.trim() === "1" ? "VRAI" : "FAUX";
        break;
      case "e":
        value = raw === null ? null : `${oneLineValue(raw, 50)} (erreur)`;
        break;
      case "d":
        value = raw === null ? null : oneLineValue(raw, 50);
        break;
      default: {
        if (raw === null || raw.trim() === "") break;
        const number = oneLineValue(raw, 50);
        value =
          kind === "date"
            ? (excelDate(number, this.date1904) ?? shownNumber(number))
            : kind === "duration"
              ? (excelDuration(number) ?? shownNumber(number))
              : kind === "percent"
                ? percentOf(number)
                : shownNumber(number);
      }
    }
    if (value === null && formula === null) return;
    this.output.cell(
      cell.column,
      this.row,
      cellLine(
        `${this.reference}!${columnName(cell.column)}${this.row}`,
        value ?? "valeur non enregistrée",
        formula,
        cellMark(
          this.sheetHidden,
          this.hidden(cell.column) || kind === "hidden",
        ),
        struck,
      ),
    );
  }
}

function readXlsx(
  zip: ZipArchive,
  bookName: string,
  writer: Writer,
  start: SheetStart | null,
): SheetsResult {
  const relations = readRelations(zip, bookName);
  const byId = new Map(relations.map((relation) => [relation.id, relation]));
  const partOf = (target: string | undefined): Uint8Array | null => {
    const entry = target ? entryName(zip, target) : null;
    return entry ? readXml(zip, entry) : null;
  };
  const firstOfType = (type: string) =>
    relations.find((relation) => relation.type === type)?.target;

  const book = readXml(zip, bookName);
  if (!book) throw new ZipRefusal("malformed");
  type SheetEntry = { name: string; state: string; id: string };
  const sheets: SheetEntry[] = [];
  let date1904 = false;
  let links = 0;
  parseXml(
    book,
    visit((name, attributes) => {
      if (name === "x:sheet") {
        sheets.push({
          name: sheetName(attributes.name ?? ""),
          state: attributes.state ?? "visible",
          id: attributes["r:id"] ?? "",
        });
      } else if (name === "x:workbookPr") {
        date1904 =
          attributes.date1904 === "1" || attributes.date1904 === "true";
      } else if (name === "x:externalReference") links++;
    }),
  );

  // Une feuille de valeurs est lue, masquée ou non (`hidden`, `veryHidden`), dans l'ordre du
  // classeur ; masquée, elle est dite comme telle. Graphique, macros, dialogue : jamais ouverts.
  const hidden: string[] = [];
  const unread: string[] = [];
  const readable: Array<{ name: string; target: string; hidden: boolean }> = [];
  for (const sheet of sheets) {
    const relation = byId.get(sheet.id);
    if (relation?.type !== "worksheet") {
      unread.push(sheet.name);
      continue;
    }
    const hiddenSheet =
      sheet.state === "hidden" || sheet.state === "veryHidden";
    // Une feuille d'avant le départ (#658) n'est pas lue : l'en-tête ne la dit pas « lue ».
    if (hiddenSheet && readable.length + 1 >= (start?.index ?? 1))
      hidden.push(sheet.name);
    readable.push({
      name: sheet.name,
      target: relation.target,
      hidden: hiddenSheet,
    });
  }

  const output = new SheetOutput(writer, readable.length, start);
  const count = output.count;
  output.preamble(hidden, unread, links);
  const strings = richTexts(partOf(firstOfType("sharedStrings")), "x:si");
  const styles = readXlsxStyles(partOf(firstOfType("styles")));
  const strikes = readXlsxStrikes(partOf(firstOfType("styles")));

  for (const [done, sheet] of readable.entries()) {
    // La place a manqué entre deux feuilles (fusions, feuille illisible, en-tête) : les suivantes ne
    // sont pas lues, et la part rendue le dit (jamais « toutes les valeurs ont été lues »).
    if (writer.full)
      return {
        cut: sheetPercent(done + 1, output.count, 0),
        stop: null,
        next: output.next,
        count,
      };
    output.sheet(sheet.name, sheet.hidden);
    // Une feuille d'avant le départ (#658) n'est pas même ouverte.
    if (output.skipping) continue;
    const bytes = partOf(sheet.target);
    if (!bytes) {
      output.block("(feuille illisible : sa partie manque dans le fichier)");
      output.sheetDone();
      continue;
    }
    const reference = sheetReference(sheet.name);
    const reader = new XlsxSheetReader(
      output,
      reference,
      strings,
      styles,
      strikes,
      date1904,
      sheet.hidden,
    );
    const cut = readPart(bytes, reader, writer);
    if (cut !== null) {
      return {
        cut: sheetPercent(output.index, output.count, cut),
        stop: output.stop,
        next: output.next,
        count,
      };
    }
    output.sheetDone();
    const comments = readRelations(
      zip,
      entryName(zip, sheet.target) ?? sheet.target,
    ).find((relation) => relation.type === "comments");
    readXlsxComments(partOf(comments?.target), reference, output, sheet.hidden);
    output.merges(reader.merges, reader.mergeCount);
  }
  output.writeComments();
  return {
    cut: writer.full ? 100 : null,
    stop: output.stop,
    next: null,
    count,
  };
}

// --- OpenDocument tableur ----------------------------------------------------------------------

const ODS_MIMETYPES: ReadonlySet<string> = new Set([
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.spreadsheet-template",
]);

/** Ce qu'un classeur désigne hors de lui-même, jamais suivi : une feuille liée, une plage, DDE. */
const ODS_LINKS: ReadonlySet<string> = new Set([
  "table:table-source",
  "table:cell-range-source",
  "table:dde-link",
]);

/**
 * Les formats de nombre d'un classeur OpenDocument, pour reconnaître celui qui ne montre rien
 * (`;;;`, comme dans Excel) : un style de données qui n'a rien à afficher, et dont chaque style
 * appliqué sous condition (`style:map`) n'a rien à afficher non plus. Et les styles de cellule, qui
 * renvoient à un style de données, directement ou par leur parent.
 */
type OdsFormats = {
  data: Map<string, { shows: boolean; maps: string[] }>;
  cells: Map<string, OdsCellStyle>;
};

/** Un style de cellule : son format de nombre, son parent, et s'il barre la cellule (#2007). */
type OdsCellStyle = {
  data?: string;
  parent?: string;
  struck?: boolean;
  bases: string[];
};

/** Les sortes de styles de données (formats de nombre) d'OpenDocument. */
const ODS_DATA_STYLES: ReadonlySet<string> = new Set([
  "number:number-style",
  "number:currency-style",
  "number:percentage-style",
  "number:date-style",
  "number:time-style",
  "number:boolean-style",
  "number:text-style",
]);

/** Lit les formats de nombre et les styles de cellule d'une partie (`styles.xml`, `content.xml`). */
function odsFormatsHandler(formats: OdsFormats): XmlHandler {
  let data: { shows: boolean; maps: string[] } | null = null;
  let cell: OdsCellStyle | null = null;
  let inText = false;
  return {
    open(name, attributes) {
      if (ODS_DATA_STYLES.has(name)) {
        const id = attributes["style:name"];
        data = id === undefined ? null : (formats.data.get(id) ?? null);
        if (id !== undefined && data === null) {
          data = { shows: false, maps: [] };
          formats.data.set(id, data);
        }
        return;
      }
      if (
        name === "style:style" &&
        attributes["style:family"] === "table-cell"
      ) {
        const id = attributes["style:name"];
        if (id !== undefined) {
          const parent = attributes["style:parent-style-name"];
          cell = {
            data: attributes["style:data-style-name"],
            parent,
            bases: parent === undefined ? [] : [parent],
          };
          formats.cells.set(id, cell);
        }
        return;
      }
      if (name === "style:text-properties" && cell && !data) {
        cell.struck = odfStrike(attributes) ?? cell.struck;
        return;
      }
      if (!data) return;
      // Au-delà de huit conditions, les suivantes sont ignorées : le format peut alors être tenu
      // pour vide à tort, et la cellule dite masquée de trop, jamais de moins.
      if (name === "style:map") {
        const target = attributes["style:apply-style-name"];
        if (target !== undefined && data.maps.length < 8)
          data.maps.push(target);
      } else if (name === "number:text") inText = true;
      else if (name.startsWith("number:")) data.shows = true;
    },
    close(name) {
      if (ODS_DATA_STYLES.has(name)) data = null;
      else if (name === "style:style") cell = null;
      else if (name === "number:text") inText = false;
    },
    text(text) {
      if (data && inText && text.trim() !== "") data.shows = true;
    },
  };
}

/** Deux lecteurs d'une même partie, l'un après l'autre à chaque élément. */
function bothHandlers(first: XmlHandler, second: XmlHandler): XmlHandler {
  return {
    open(name, attributes) {
      first.open(name, attributes);
      second.open(name, attributes);
    },
    close(name) {
      first.close(name);
      second.close(name);
    },
    text(text) {
      first.text(text);
      second.text(text);
    },
  };
}

/**
 * Le style de cellule `name` a-t-il un format qui ne montre rien ? Chaîne de parents bornée : à la
 * borne, oui, comme pour les styles du texte (la cellule est dite masquée de trop, jamais de moins).
 */
function odsFormatHides(
  formats: OdsFormats,
  name: string | undefined,
): boolean {
  let at = name;
  for (let hops = 0; at !== undefined; hops++) {
    if (hops >= 16) return true;
    const style = formats.cells.get(at);
    if (!style) return false;
    if (style.data !== undefined) {
      const data = formats.data.get(style.data);
      if (!data || data.shows) return false;
      return data.maps.every(
        (target) => formats.data.get(target)?.shows === false,
      );
    }
    at = style.parent;
  }
  return false;
}

/**
 * Le premier passage sur un classeur OpenDocument : ses feuilles, celles qu'un style masque, ses
 * liens vers d'autres fichiers (comptés, jamais suivis), et les styles de texte de `content.xml`
 * (le masquage d'un passage, versé dans `styles`).
 */
function odsSheets(
  content: Uint8Array,
  styles: OdtStyles,
  formats: OdsFormats,
): { names: string[]; hidden: Set<number>; links: number } {
  const hiddenStyles = new Set<string>();
  const tables: Array<{ name: string; style: string }> = [];
  const textStyles = bothHandlers(
    odtStylesHandler(styles),
    odsFormatsHandler(formats),
  );
  let inStyles = 0;
  let links = 0;
  let style: string | null = null;
  let depth = 0;
  parseXml(content, {
    open(name, attributes) {
      if (name === "office:automatic-styles" || name === "office:styles")
        inStyles++;
      else if (inStyles > 0) textStyles.open(name, attributes);
      if (ODS_LINKS.has(name)) links++;
      if (name === "style:style" && attributes["style:family"] === "table")
        style = attributes["style:name"] ?? null;
      else if (name === "style:table-properties" && style !== null) {
        if (attributes["table:display"] === "false") hiddenStyles.add(style);
      } else if (name === "table:table") {
        // Une feuille d'une feuille n'existe pas : un `table:table` imbriqué (dans une forme) ne compte pas.
        if (depth === 0) {
          tables.push({
            name: sheetName(attributes["table:name"] ?? ""),
            style: attributes["table:style-name"] ?? "",
          });
        }
        depth++;
      }
    },
    close(name) {
      if (name === "office:automatic-styles" || name === "office:styles")
        inStyles--;
      else if (inStyles > 0) textStyles.close(name);
      if (name === "style:style") style = null;
      else if (name === "table:table") depth--;
    },
    text(text) {
      if (inStyles > 0) textStyles.text(text);
    },
  });
  const hidden = new Set<number>();
  for (const [position, table] of tables.entries()) {
    if (hiddenStyles.has(table.style)) hidden.add(position);
  }
  return { names: tables.map((table) => table.name), hidden, links };
}

/**
 * Une heure ou une durée ODF (`PT12H30M00S`) en `12:30:00`. Elle garde son signe (`-PT02H30M00S`,
 * un déficit, donne `-02:30:00`), et ses jours comptent dans ses heures (`P1DT12H00M00S` donne
 * `36:00:00`) (#1774).
 */
function odfTime(value: string): string {
  const found = value.match(/^(-?)P(?:(\d+)D)?T(\d+)H(\d+)M(\d+(?:\.\d+)?)S$/);
  if (!found) return oneLineValue(value, 50);
  const [, sign, days = "0", hours = "0", minutes = "0", seconds = "0"] = found;
  const total =
    (Number(days) * 24 + Number(hours)) * 3600 +
    Number(minutes) * 60 +
    Math.floor(Number(seconds));
  return clockOf(sign === "-" && total > 0, total);
}

/** Les éléments d'une cellule ODF dont le texte n'est pas sa valeur. */
const ODS_CELL_SKIPPED: ReadonlySet<string> = new Set([
  "draw:frame",
  "draw:object",
  "draw:object-ole",
  "draw:image",
  "text:note",
]);

/** D'une cellule couverte (`table:covered-table-cell`), le seul attribut lu : ses copies. */
function coveredCellAttributes(attributes: Attributes): Attributes {
  const repeat = attributes["table:number-columns-repeated"];
  return repeat === undefined
    ? {}
    : { "table:number-columns-repeated": repeat };
}

type OdsCell = {
  repeat: number;
  empty: boolean;
  /** Son propre style a-t-il un format qui ne montre rien ? `undefined` : elle n'a pas de style. */
  format: boolean | undefined;
  /** Son propre style la barre-t-il ? `undefined` : elle n'a pas de style (#2007). */
  struck: boolean | undefined;
  line: (reference: string, mark: CellMark, struck: boolean) => string;
};

/**
 * Les feuilles d'un classeur OpenDocument, cellule par cellule ; une feuille masquée est lue, et
 * chacune de ses valeurs dite « (feuille masquée) ».
 */
class OdsReader implements XmlHandler {
  private table = -1;
  private depth = 0;
  private sheetHidden = false;
  private sheetRef = "";
  private row = 0;
  private column = 0;
  private rowRepeat = 1;
  private rowHidden = false;
  private hiddenColumns = new ColumnFlags();
  /** Les colonnes dont le style par défaut des cellules ne montre rien (`;;;`). */
  private formatColumns = new ColumnFlags();
  /** Le style par défaut des cellules de la ligne ne montre rien. */
  private rowFormat = false;
  /** #2007 : les colonnes et la ligne que barre le style par défaut de leurs cellules. */
  private struckColumns = new ColumnFlags();
  private rowStruck: boolean | undefined;
  private readonly formatMemo = new Map<string, boolean>();
  private columnCursor = 0;
  private cells: OdsCell[] = [];
  private cellAttributes: Attributes | null = null;
  /** Le texte de la cellule, passage par passage (#2007), et si un paragraphe y est ouvert. */
  private passages: CellPassage[] = [];
  private inParagraph = false;
  /** #2007 : le barré du paragraphe, puis celui des passages ouverts en lui. */
  private strikes: (boolean | undefined)[] = [];
  private skip = 0;
  private annotation: {
    author: string[];
    date: string[];
    text: string[];
    field: string | null;
  } | null = null;
  private pendingComments: Array<{
    author: string;
    date: string;
    text: string;
  }> = [];
  private merges: string[] = [];
  private mergeCount = 0;
  /** Les passages en texte masqué dans les cellules, non lus. */
  hiddenText = 0;

  constructor(
    private readonly output: SheetOutput,
    private readonly hidden: Set<number>,
    private readonly names: string[],
    private readonly styles: OdtStyles,
    private readonly formats: OdsFormats,
  ) {}

  /** Le style de cellule `name` ne montre rien (`;;;`) ? Une fois par style. */
  private formatHides(name: string | undefined): boolean {
    if (name === undefined) return false;
    let hides = this.formatMemo.get(name);
    if (hides === undefined) {
      hides = odsFormatHides(this.formats, name);
      this.formatMemo.set(name, hides);
    }
    return hides;
  }

  /**
   * Le style de cellule `name` barre-t-il la cellule (#2007) ? Un style muet sur le barré dit une cellule
   * non barrée. `undefined` : pas de style ; celui de la ligne, puis de la colonne, décide.
   */
  private cellStrikes(name: string | undefined): boolean | undefined {
    if (name === undefined) return undefined;
    return styleStrikes(this.formats.cells, name) ?? false;
  }

  open(name: string, attributes: Attributes): void {
    if (name === "table:table") {
      this.depth++;
      if (this.depth > 1) return;
      this.table++;
      this.sheetHidden = this.hidden.has(this.table);
      const sheet = this.names[this.table] ?? "sans nom";
      this.sheetRef = sheetReference(sheet);
      this.row = 0;
      this.hiddenColumns = new ColumnFlags();
      this.formatColumns = new ColumnFlags();
      this.struckColumns = new ColumnFlags();
      this.columnCursor = 0;
      this.merges = [];
      this.mergeCount = 0;
      this.output.sheet(sheet, this.sheetHidden);
      return;
    }
    if (this.depth !== 1) return;
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    if (this.annotation) {
      if (ODF_ANNOTATION_EXTRAS.has(name)) this.skip = 1;
      else if (name === "dc:creator") this.annotation.field = "author";
      else if (name === "dc:date") this.annotation.field = "date";
      else if (name === "text:p" && this.annotation.text.length > 0)
        this.annotation.text.push(" / ");
      return;
    }
    // Escouade (#1454) : une forme ancrée dans une cellule, que Calc ne montre pas à l'écran
    // (`drawooo:display`, l'extension de LibreOffice, ou `draw:display`), n'est pas lue avec la
    // cellule, comme un texte masqué. Une forme de la feuille (`table:shapes`) n'est jamais lue.
    if (
      this.cellAttributes &&
      name.startsWith("draw:") &&
      isHiddenOdfShape(attributes)
    ) {
      this.hiddenText++;
      this.skip = 1;
      return;
    }
    switch (name) {
      case "table:table-source":
        // Une feuille liée à un autre fichier : comptée au premier passage, jamais suivie.
        this.skip = 1;
        return;
      case "text:hidden-text":
      case "text:hidden-paragraph":
        this.hiddenText++;
        this.skip = 1;
        return;
      case "text:span":
      case "text:a":
        if (odfStyleHides(this.styles, name, attributes)) {
          this.hiddenText++;
          this.skip = 1;
          return;
        }
        this.strikes.push(odfStyleStrikes(this.styles, name, attributes));
        return;
      case "table:table-column": {
        const repeat = Math.min(
          intAttribute(attributes["table:number-columns-repeated"]) ?? 1,
          SHEET_MAX_COLUMNS,
        );
        const first = this.columnCursor + 1;
        this.columnCursor += Math.max(1, repeat);
        if (
          attributes["table:visibility"] === "collapse" ||
          attributes["table:visibility"] === "filter"
        )
          this.hiddenColumns.add(first, this.columnCursor);
        if (this.formatHides(attributes["table:default-cell-style-name"]))
          this.formatColumns.add(first, this.columnCursor);
        if (this.cellStrikes(attributes["table:default-cell-style-name"]))
          this.struckColumns.add(first, this.columnCursor);
        return;
      }
      case "table:table-row":
        this.hiddenColumns.freeze();
        this.formatColumns.freeze();
        this.rowRepeat = Math.max(
          1,
          Math.min(
            intAttribute(attributes["table:number-rows-repeated"]) ?? 1,
            SHEET_MAX_ROWS,
          ),
        );
        this.rowHidden =
          attributes["table:visibility"] === "collapse" ||
          attributes["table:visibility"] === "filter";
        this.rowFormat = this.formatHides(
          attributes["table:default-cell-style-name"],
        );
        this.rowStruck = this.cellStrikes(
          attributes["table:default-cell-style-name"],
        );
        this.column = 0;
        this.cells = [];
        return;
      case "table:table-cell":
      case "table:covered-table-cell":
        // D'une cellule couverte par une fusion, seul compte le nombre de ses copies : LibreOffice
        // écrit ainsi toute fusion de trois colonnes ou plus, et l'ignorer décalerait la suite.
        this.cellAttributes =
          name === "table:table-cell"
            ? attributes
            : coveredCellAttributes(attributes);
        this.passages = [];
        this.pendingComments = [];
        this.recordMerge(attributes);
        return;
      case "office:annotation":
        this.annotation = { author: [], date: [], text: [], field: null };
        return;
      case "text:p":
      case "text:h":
        if (
          attributes["text:is-hidden"] === "true" ||
          odfStyleHides(this.styles, name, attributes)
        ) {
          this.hiddenText++;
          this.skip = 1;
          return;
        }
        this.strikes = [odfStyleStrikes(this.styles, name, attributes)];
        if (this.cellAttributes) {
          if (this.passages.length > 0)
            this.passages.push({ text: " / ", struck: null });
          this.inParagraph = true;
        }
        return;
      case "text:s":
        this.add(
          " ".repeat(Math.min(intAttribute(attributes["text:c"]) ?? 1, 100)),
        );
        return;
      case "text:tab":
        this.add("\t");
        return;
      case "text:line-break":
        this.add(" ");
        return;
    }
    if (ODS_CELL_SKIPPED.has(name)) this.skip = 1;
  }

  close(name: string): void {
    if (name === "table:table") {
      this.depth--;
      if (this.depth === 0) {
        this.output.sheetDone();
        this.output.merges(this.merges, this.mergeCount);
      }
      return;
    }
    if (this.depth !== 1) return;
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (this.annotation) {
      if (name === "office:annotation") {
        this.pendingComments.push({
          author: sheetName(this.annotation.author.join("")),
          date: this.annotation.date.join(""),
          text: this.annotation.text.join(""),
        });
        this.annotation = null;
      } else if (name === "dc:creator" || name === "dc:date")
        this.annotation.field = null;
      return;
    }
    switch (name) {
      case "text:p":
      case "text:h":
        this.inParagraph = false;
        return;
      case "text:span":
      case "text:a":
        this.strikes.pop();
        return;
      case "table:table-cell":
      case "table:covered-table-cell":
        this.finishCell();
        return;
      case "table:table-row":
        this.finishRow();
        return;
    }
  }

  text(text: string): void {
    if (this.depth !== 1 || this.skip > 0) return;
    if (this.annotation) {
      if (this.annotation.field === "author") this.annotation.author.push(text);
      else if (this.annotation.field === "date")
        this.annotation.date.push(text);
      else this.annotation.text.push(text);
      return;
    }
    this.add(
      text,
      this.strikes.findLast((at) => at !== undefined),
    );
  }

  /** Ajoute au paragraphe ouvert de la cellule, s'il y en a un. */
  private add(text: string, struck?: boolean): void {
    if (!this.inParagraph) return;
    addPassage(this.passages, text, struck);
  }

  private recordMerge(attributes: Attributes): void {
    const columns =
      intAttribute(attributes["table:number-columns-spanned"]) ?? 1;
    const rows = intAttribute(attributes["table:number-rows-spanned"]) ?? 1;
    if (columns <= 1 && rows <= 1) return;
    this.mergeCount++;
    if (this.merges.length >= MAX_MERGES_LISTED) return;
    const first = this.column + 1;
    const top = this.row + 1;
    const last = Math.min(first + columns - 1, SHEET_MAX_COLUMNS);
    const bottom = Math.min(top + rows - 1, SHEET_MAX_ROWS);
    this.merges.push(`${columnName(first)}${top}:${columnName(last)}${bottom}`);
  }

  private finishCell(): void {
    const attributes = this.cellAttributes ?? {};
    this.cellAttributes = null;
    const repeat = Math.max(
      1,
      Math.min(
        intAttribute(attributes["table:number-columns-repeated"]) ?? 1,
        SHEET_MAX_COLUMNS,
      ),
    );
    const text = this.passages.map((passage) => passage.text).join("");
    const type = attributes["office:value-type"] ?? "";
    const rawFormula = attributes["table:formula"];
    const formula = rawFormula
      ? oneLineValue(rawFormula.replace(/^(?:of|ooow|msoxl):/, ""), 1_000)
      : null;
    let value: string | null;
    let passages: CellPassage[] | null = null;
    switch (type) {
      case "float":
        value = shownNumber(
          oneLineValue(attributes["office:value"] ?? text, 50),
        );
        break;
      case "percentage":
        value = percentOf(oneLineValue(attributes["office:value"] ?? "", 50));
        break;
      case "currency": {
        const currency = attributes["office:currency"];
        value = shownNumber(
          oneLineValue(attributes["office:value"] ?? "", 50),
          currency ? ` ${oneLineValue(currency, 10)}` : "",
        );
        break;
      }
      case "date":
        value = oneLineValue(
          (attributes["office:date-value"] ?? "").replace(/T00:00:00$/, ""),
          50,
        );
        break;
      case "time":
        value = odfTime(attributes["office:time-value"] ?? "");
        break;
      case "boolean":
        value = attributes["office:boolean-value"] === "true" ? "VRAI" : "FAUX";
        break;
      default: {
        const written = withStrike(
          "",
          attributes["office:string-value"] ?? text,
          false,
        );
        value = written.trim() === "" ? null : `« ${oneLineValue(written)} »`;
        if (attributes["office:string-value"] === undefined && value !== null)
          passages = this.passages;
      }
    }
    if (value !== null && value.trim() === "") value = null;
    // Les commentaires vont à la première copie d'une cellule répétée, une fois : une cellule qui n'a
    // qu'un commentaire, répétée sur toute la feuille, ne fait pas tourner la lecture des millions de
    // fois.
    const column = this.column + 1;
    const row = this.row + 1;
    if (column <= SHEET_MAX_COLUMNS && row <= SHEET_MAX_ROWS) {
      for (const comment of this.pendingComments) {
        this.output.comment(column, row, {
          reference: `${this.sheetRef}!${columnName(column)}${row}`,
          mark: cellMark(this.sheetHidden, false),
          ...comment,
        });
      }
    }
    this.pendingComments = [];
    const style = attributes["table:style-name"];
    this.cells.push({
      repeat,
      empty: value === null && formula === null,
      format: style === undefined ? undefined : this.formatHides(style),
      struck: this.cellStrikes(style),
      line: (reference, mark, cellStruck) => {
        const shown = passages && cellText(passages, cellStruck);
        return cellLine(
          reference,
          shown
            ? `« ${oneLineValue(shown.text)} »`
            : (value ?? "valeur non enregistrée"),
          formula,
          mark,
          shown ? shown.struck : cellStruck,
        );
      },
    });
    this.column += repeat;
  }

  private finishRow(): void {
    const top = this.row;
    this.row = Math.min(this.row + this.rowRepeat, SHEET_MAX_ROWS);
    if (this.cells.every((cell) => cell.empty)) return;
    // Les lignes d'avant le départ (#658) ne sont pas parcourues : une ligne répétée un million de
    // fois dans une feuille sautée ne coûte rien.
    for (
      let row = Math.max(top + 1, this.output.firstRow);
      row <= this.row;
      row++
    ) {
      let column = 0;
      for (const cell of this.cells) {
        if (cell.empty) {
          column += cell.repeat;
          continue;
        }
        for (let copy = 0; copy < cell.repeat; copy++) {
          column++;
          if (this.output.full || column > SHEET_MAX_COLUMNS) return;
          const reference = `${this.sheetRef}!${columnName(column)}${row}`;
          // Le format : celui de la cellule, sinon le style par défaut de sa ligne ou de sa colonne.
          const hidden =
            this.rowHidden ||
            this.hiddenColumns.has(column) ||
            (cell.format ?? (this.rowFormat || this.formatColumns.has(column)));
          this.output.cell(
            column,
            row,
            cell.line(
              reference,
              cellMark(this.sheetHidden, hidden),
              cell.struck ?? this.rowStruck ?? this.struckColumns.has(column),
            ),
          );
        }
      }
    }
  }
}

function readOds(
  zip: ZipArchive,
  writer: Writer,
  start: SheetStart | null,
): SheetsResult {
  const styles = newOdtStyles();
  const formats: OdsFormats = { data: new Map(), cells: new Map() };
  const stylesName = entryName(zip, "styles.xml");
  const stylesBytes = stylesName ? readXml(zip, stylesName) : null;
  if (stylesBytes) {
    parseXml(
      stylesBytes,
      bothHandlers(odtStylesHandler(styles), odsFormatsHandler(formats)),
    );
  }
  const contentName = entryName(zip, "content.xml");
  const content = contentName ? readXml(zip, contentName) : null;
  if (!content) throw new ZipRefusal("malformed");
  const { names, hidden, links } = odsSheets(content, styles, formats);
  const output = new SheetOutput(writer, names.length, start);
  const count = output.count;
  // Une feuille d'avant le départ (#658) n'est pas lue : l'en-tête ne la dit pas « lue ».
  output.preamble(
    names.filter(
      (_, position) =>
        hidden.has(position) && position + 1 >= (start?.index ?? 1),
    ),
    [],
    links,
  );
  const reader = new OdsReader(output, hidden, names, styles, formats);
  const cut = readPart(content, reader, writer);
  if (cut !== null)
    return {
      cut: Math.min(cut, 99),
      stop: output.stop,
      next: output.next,
      count,
    };
  output.writeComments();
  if (reader.hiddenText > 0 && !writer.full) {
    const many = reader.hiddenText > 1;
    output.block(
      `[Ce classeur contient ${reader.hiddenText} passage${many ? "s" : ""} en texte masqué, qui n'${many ? "ont" : "a"} pas été lu${many ? "s" : ""}.]`,
    );
  }
  return {
    cut: writer.full ? 100 : null,
    stop: output.stop,
    next: null,
    count,
  };
}

// ---------------------------------------------------------------------------------------------
// Les présentations : PowerPoint (PresentationML) et OpenDocument présentation (#1407).
//
// DIAPOSITIVE PAR DIAPOSITIVE, dans l'ordre de la présentation (`p:sldIdLst` pour PowerPoint, l'ordre
// des `draw:page` pour OpenDocument) : un titre « Diapositive 3 sur 12 », le titre de la diapositive
// (`###`), le texte de ses zones (paragraphes, listes, tableaux), puis ses notes de l'orateur et ses
// commentaires, chacun sous son titre, jamais mêlés au texte de la diapositive.
//
// CE QUI EST MASQUÉ. Une diapositive masquée (`show="0"` ; un style de page
// `presentation:visibility="hidden"`) est lue, et dite masquée : la personne la voit dans son éditeur,
// comme une feuille masquée d'un classeur. Une forme masquée (`p:cNvPr hidden="1"`, le volet de
// sélection de PowerPoint ; `drawooo:display` ou `draw:display` à `"none"`, ou à `"printer"`,
// imprimée seulement) n'est PAS
// lue, comme un texte masqué : on ne la voit pas à l'écran. Il en va de même dans les notes. La fin
// du texte dit combien il y en avait. De la page de notes, tout est lu sauf l'image de la
// diapositive, l'en-tête, le pied de page, la date et le numéro.
//
// CE QUI N'EST JAMAIS OUVERT : les images, les vidéos et les sons, les objets incorporés ou liés
// (OLE), les graphiques et les SmartArt (leur texte est dans des parties à part), la macro d'un
// `.pptm`, les masques et les dispositions (leur texte de modèle n'est pas celui de la diapositive),
// les en-têtes, pieds de page, dates et numéros de diapositive, et toute relation vers l'extérieur.
// Seules les parties nommées ici sont décompressées, et seulement si ce sont des parties XML
// (`readXml`) : la présentation, ses diapositives, leurs notes, leurs commentaires et la liste de
// leurs auteurs.
// ---------------------------------------------------------------------------------------------

/** Le type de la partie principale d'une présentation PowerPoint : diaporama, modèle et macros compris. */
const PRESENTATION_MAIN_TYPES: ReadonlySet<string> = new Set([
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
  "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
  "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
  "application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml",
  "application/vnd.ms-powerpoint.template.macroEnabled.main+xml",
]);

const ODP_MIMETYPES: ReadonlySet<string> = new Set([
  "application/vnd.oasis.opendocument.presentation",
  "application/vnd.oasis.opendocument.presentation-template",
]);

/** Une valeur booléenne d'OOXML qui dit « vrai ». */
const ooxmlTrue = (value: string | undefined): boolean =>
  value === "1" || value === "true" || value === "on";

/** Une valeur booléenne d'OOXML qui dit « faux ». */
const ooxmlFalse = (value: string | undefined): boolean =>
  value === "0" || value === "false" || value === "off";

/** Le titre d'une diapositive dans le texte rendu : son rang, et sa marque si elle est masquée. */
function slideHeading(index: number, count: number, hidden: boolean): Block {
  return {
    text: `## Diapositive ${index} sur ${count}${hidden ? " (diapositive masquée)" : ""}`,
    list: false,
  };
}

/** Un commentaire d'une diapositive : son auteur, sa date, son texte, et s'il répond à un autre. */
type SlideComment = Annotation & { reply: boolean };

/**
 * Ce qui suit le texte d'une diapositive : ses notes de l'orateur sur une ligne, puis ses
 * commentaires, numérotés dans l'ordre de la présentation (`numbered` donne le premier numéro libre).
 */
function writeSlideAnnexes(
  sink: Sink,
  index: number,
  notes: string,
  comments: readonly SlideComment[],
  numbered: { next: number },
): void {
  if (notes !== "")
    sink.add({ text: `Notes de l'orateur : ${notes}`, list: false });
  if (comments.length === 0) return;
  sink.add({
    text: `Commentaires sur la diapositive ${index} :`,
    list: false,
  });
  for (const comment of comments) {
    const by = byline(comment.author, comment.date);
    sink.add({
      text: `[commentaire ${numbered.next++}]${comment.reply ? " réponse" : ""}${by} : ${comment.text || "(vide)"}`,
      list: true,
    });
  }
}

/** La note de fin sur ce qui est masqué dans une présentation, et n'a pas été lu. */
function presentationHiddenNote(shapes: number, passages: number): string {
  const parts: string[] = [];
  if (shapes > 0)
    parts.push(
      `${shapes} forme${shapes > 1 ? "s" : ""} masquée${shapes > 1 ? "s" : ""}`,
    );
  if (passages > 0)
    parts.push(`${passages} passage${passages > 1 ? "s" : ""} en texte masqué`);
  if (parts.length === 0) return "";
  const many = shapes + passages > 1;
  // « lues » pour des formes seules ; le masculin l'emporte dès qu'un passage s'y ajoute.
  const feminine = passages === 0 ? "e" : "";
  return `[Cette présentation contient ${parts.join(" et ")}, qui n'${many ? "ont" : "a"} pas été lu${feminine}${many ? "s" : ""}.]`;
}

/**
 * Les zones réservées dont le texte n'est jamais lu : en-tête, pied de page, date, numéro de la
 * diapositive, et l'image de la diapositive dans la page de notes.
 */
const SKIPPED_PLACEHOLDERS: ReadonlySet<string> = new Set([
  "dt",
  "ftr",
  "hdr",
  "sldNum",
  "sldImg",
]);

/** Les zones réservées au titre d'une diapositive. */
const TITLE_PLACEHOLDERS: ReadonlySet<string> = new Set(["title", "ctrTitle"]);

/**
 * Les zones dont les paragraphes sont des puces tant qu'ils ne disent pas le contraire (`a:buNone`) :
 * le corps et le contenu d'une diapositive, que le masque met en liste.
 */
const BULLETED_PLACEHOLDERS: ReadonlySet<string> = new Set(["body", "obj"]);

/** Les formes d'une diapositive. Un groupe en contient d'autres. */
const SLIDE_SHAPES: ReadonlySet<string> = new Set([
  "p:sp",
  "p:grpSp",
  "p:graphicFrame",
  "p:cxnSp",
  "p:pic",
  "p:contentPart",
]);

/**
 * Les éléments dont rien n'est lu : le contenu de repli (son texte double celui du choix), les
 * extensions, les animations et les transitions, le texte de remplacement d'un objet incorporé.
 */
const SLIDE_SKIPPED: ReadonlySet<string> = new Set([
  "mc:Fallback",
  "p:extLst",
  "a:extLst",
  "p:timing",
  "p:transition",
  "p:oleObj",
]);

/**
 * Le texte d'une diapositive PowerPoint (`p:sld`), ou de sa page de notes (`p:notes`). Seul compte ce
 * qui est dans `p:cSld` : les formes et leur texte. Une forme masquée n'est pas lue, et comptée ;
 * une zone d'en-tête, de pied de page, de date ou de numéro n'est pas lue.
 */
class SlideReader implements XmlHandler {
  private skip = 0;
  private inSlide = false;
  private readonly shapes: { placeholder: string | null }[] = [];
  /** 1 + le rang, dans la pile, de la forme dont rien n'est lu ; 0 si aucune. */
  private closedAt = 0;
  private paragraph:
    | (Paragraph & {
        level: number;
        bullet: "none" | "char" | "number" | null;
      })
    | null = null;
  private inText = false;
  /** Le passage en cours est barré, une fois ou deux (#2007). */
  private struck = false;
  private readonly sinks: Sink[];
  private readonly tables: Table[] = [];
  private readonly cells: Collector[] = [];
  /** #1485 : pour chaque cellule ouverte, la marque de sa fusion, ou `null` si elle n'est pas couverte. */
  private readonly cellFusions: (string | null)[] = [];
  /** Les formes masquées rencontrées, qui n'ont pas été lues. */
  hidden = 0;

  /**
   * `heading` : le rang de la diapositive et le nombre de diapositives, pour son titre ; absent pour
   * une page de notes. `bulletedBody` : les paragraphes du corps sont des puces par défaut (jamais
   * dans une page de notes, dont le masque n'en met pas).
   */
  constructor(
    top: Sink,
    private readonly room: () => number,
    private readonly heading: { index: number; count: number } | null,
    private readonly bulletedBody: boolean,
  ) {
    this.sinks = [top];
  }

  private get sink(): Sink {
    return this.sinks[this.sinks.length - 1];
  }

  open(name: string, attributes: Attributes): void {
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    if (name === "p:sld" && this.heading) {
      const { index, count } = this.heading;
      this.sink.add(slideHeading(index, count, ooxmlFalse(attributes.show)));
      return;
    }
    if (name === "p:cSld") {
      this.inSlide = true;
      return;
    }
    if (!this.inSlide) return;
    if (SLIDE_SKIPPED.has(name)) {
      this.skip = 1;
      return;
    }
    if (SLIDE_SHAPES.has(name)) {
      this.shapes.push({ placeholder: null });
      return;
    }
    if (this.closedAt > 0) return;
    switch (name) {
      case "p:cNvPr":
        // Une forme masquée dans le volet de sélection : on ne la voit pas, on ne la lit pas.
        if (this.shapes.length > 0 && ooxmlTrue(attributes.hidden)) {
          this.hidden++;
          this.closedAt = this.shapes.length;
        }
        return;
      case "p:ph": {
        const shape = this.shapes.at(-1);
        if (!shape) return;
        shape.placeholder = attributes.type ?? "obj";
        if (SKIPPED_PLACEHOLDERS.has(shape.placeholder))
          this.closedAt = this.shapes.length;
        return;
      }
      case "a:tbl":
        this.tables.push(new Table(this.room));
        return;
      case "a:tr": {
        const table = this.tables.at(-1);
        if (table) table.row = [];
        return;
      }
      case "a:tc": {
        const collector = new Collector();
        this.cells.push(collector);
        this.sinks.push(collector);
        this.cellFusions.push(pptxCellFusion(attributes));
        return;
      }
      case "a:p": {
        const placeholder = this.shapes.at(-1)?.placeholder ?? null;
        const title =
          this.cells.length === 0 &&
          placeholder !== null &&
          TITLE_PLACEHOLDERS.has(placeholder);
        this.paragraph = {
          text: "",
          heading: title ? 3 : 0,
          list: null,
          after: new Collector(),
          sink: this.sink,
          level: 0,
          bullet: null,
        };
        return;
      }
      case "a:pPr":
        if (this.paragraph) {
          const level = intAttribute(attributes.lvl) ?? 0;
          this.paragraph.level = level >= 0 ? Math.min(level, 8) : 0;
        }
        return;
      case "a:buNone":
        if (this.paragraph) this.paragraph.bullet = "none";
        return;
      case "a:buChar":
      case "a:buBlip":
        if (this.paragraph) this.paragraph.bullet = "char";
        return;
      case "a:buAutoNum":
        if (this.paragraph) this.paragraph.bullet = "number";
        return;
      case "a:r":
      case "a:fld":
        this.struck = false;
        return;
      case "a:rPr":
        this.struck = (attributes.strike ?? "noStrike") !== "noStrike";
        return;
      case "a:t":
        this.inText = true;
        return;
      case "a:br":
        if (this.paragraph) this.paragraph.text += "\n";
        return;
      default:
        return;
    }
  }

  text(text: string): void {
    if (this.skip > 0 || this.closedAt > 0 || !this.inText) return;
    if (this.paragraph)
      this.paragraph.text = withStrike(this.paragraph.text, text, this.struck);
  }

  close(name: string): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    if (name === "p:cSld") {
      this.inSlide = false;
      return;
    }
    if (!this.inSlide) return;
    if (SLIDE_SHAPES.has(name)) {
      if (this.closedAt === this.shapes.length) this.closedAt = 0;
      this.shapes.pop();
      return;
    }
    if (this.closedAt > 0) return;
    switch (name) {
      case "a:t":
        this.inText = false;
        return;
      case "a:p": {
        const paragraph = this.paragraph;
        this.paragraph = null;
        if (!paragraph) return;
        const placeholder = this.shapes.at(-1)?.placeholder ?? null;
        const bulleted =
          paragraph.bullet === "char" ||
          paragraph.bullet === "number" ||
          (paragraph.bullet === null &&
            this.bulletedBody &&
            this.cells.length === 0 &&
            placeholder !== null &&
            BULLETED_PLACEHOLDERS.has(placeholder));
        if (bulleted && paragraph.heading === 0)
          paragraph.list = {
            level: paragraph.level,
            ordered: paragraph.bullet === "number",
            continuation: false,
          };
        finishParagraph(paragraph);
        return;
      }
      case "a:tc": {
        const cell = this.cells.pop();
        this.sinks.pop();
        const fusion = this.cellFusions.pop() ?? null;
        if (cell) this.tables.at(-1)?.addCell(fusion ?? cell.inline("<br>"));
        return;
      }
      case "a:tr":
        this.tables.at(-1)?.endRow();
        return;
      case "a:tbl": {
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
}

/**
 * Escouade (#1485) : la marque d'une cellule d'un tableau PowerPoint couverte par une fusion.
 * PowerPoint écrit chaque cellule couverte comme une `a:tc` à part : `hMerge="1"` à droite de la
 * première cellule de sa fusion (`gridSpan`), `vMerge="1"` en dessous (`rowSpan`). Une cellule
 * couverte des deux façons est sous la fusion, comme dans Word et dans OpenDocument (#1475). Son
 * texte, que PowerPoint ne montre pas, n'est pas lu ; la valeur n'est pas répétée.
 */
function pptxCellFusion(attributes: Attributes): string | null {
  if (ooxmlTrue(attributes.vMerge)) return FUSION_DESSUS;
  if (ooxmlTrue(attributes.hMerge)) return FUSION_GAUCHE;
  return null;
}

/**
 * Les auteurs des commentaires d'une présentation PowerPoint, par identifiant : ceux des
 * commentaires d'avant 2018 (`p:cmAuthor`) et ceux des commentaires « modernes » (`p188:author`).
 */
function readCommentAuthors(
  zip: ZipArchive,
  relations: readonly Relation[],
): Map<string, string> {
  const authors = new Map<string, string>();
  for (const relation of relations) {
    if (relation.type !== "commentAuthors" && relation.type !== "authors")
      continue;
    const name = entryName(zip, relation.target);
    const bytes = name ? readXml(zip, name) : null;
    if (!bytes) continue;
    parseXml(
      bytes,
      visit((element, attributes) => {
        if (element !== "p:cmAuthor" && element !== "p188:author") return;
        const id = attributes.id ?? "";
        if (id !== "" && !authors.has(id))
          authors.set(
            id,
            cutAt((attributes.name ?? "").replace(/\s+/g, " ").trim(), 200),
          );
      }),
    );
  }
  return authors;
}

/** Un commentaire en cours de lecture, avec la profondeur de son élément et ses paragraphes. */
type PendingComment = {
  author: string;
  date: string;
  reply: boolean;
  depth: number;
  paragraphs: string[];
};

/**
 * Les commentaires d'une partie de commentaires d'une diapositive, dans l'ordre : ceux d'avant 2018
 * (`p:cm`, leur texte dans `p:text`) et les « modernes » (`p188:cm`, leur texte en DrawingML dans
 * `p188:txBody`, avec leurs réponses). Le schéma de PowerPoint place la liste des réponses
 * (`p188:replyLst`) avant le texte du commentaire : le commentaire reste donc ouvert jusqu'à la
 * fermeture de son élément, ses réponses mises de côté, et il s'écrit avant elles.
 */
function readSlideComments(
  bytes: Uint8Array,
  authors: ReadonlyMap<string, string>,
): SlideComment[] {
  const comments: SlideComment[] = [];
  let comment: PendingComment | null = null;
  let reply: PendingComment | null = null;
  let replies: SlideComment[] = [];
  let depth = 0;
  let inText = false;
  const start = (attributes: Attributes, isReply: boolean): PendingComment => ({
    author: authors.get(attributes.authorId ?? "") ?? "",
    date: dayOf(attributes.dt ?? attributes.created),
    reply: isReply,
    depth,
    paragraphs: [],
  });
  // Écrit le commentaire ouvert, puis ses réponses.
  const flush = () => {
    if (reply) replies.push(finish(reply));
    if (comment) comments.push(finish(comment));
    comments.push(...replies);
    comment = null;
    reply = null;
    replies = [];
  };
  parseXml(bytes, {
    open(name, attributes) {
      depth++;
      if (name === "p188:reply" && comment) {
        if (reply) replies.push(finish(reply));
        reply = start(attributes, true);
        return;
      }
      if (name === "p:cm" || name === "p188:cm" || name === "p188:reply") {
        flush();
        comment = start(attributes, name === "p188:reply");
        return;
      }
      const target = reply ?? comment;
      if (!target) return;
      if (name === "p:text" || name === "a:t") inText = true;
      else if (name === "a:p") target.paragraphs.push("");
    },
    text(text) {
      const target = reply ?? comment;
      if (!target || !inText) return;
      if (target.paragraphs.length === 0) target.paragraphs.push("");
      target.paragraphs[target.paragraphs.length - 1] += text;
    },
    close(name) {
      if (name === "p:text" || name === "a:t") inText = false;
      if (reply && depth === reply.depth) {
        replies.push(finish(reply));
        reply = null;
      } else if (comment && depth === comment.depth) flush();
      depth--;
    },
  });
  flush();
  function finish(pending: PendingComment): SlideComment {
    const text = pending.paragraphs
      .map((paragraph) => paragraph.replace(/\s*\n\s*/g, " ").trim())
      .filter((paragraph) => paragraph !== "")
      .join(" / ");
    return {
      author: pending.author,
      date: pending.date,
      text,
      reply: pending.reply,
    };
  }
  return comments;
}

/**
 * Une présentation PowerPoint : les diapositives dans l'ordre de `p:sldIdLst`, chacune lue une fois
 * même si la liste la nomme deux fois, puis ses notes et ses commentaires. Rend la part lue, en pour
 * cent des diapositives, si la place a manqué ; 100 si seule la note de fin manque.
 */
function readPptx(
  zip: ZipArchive,
  mainName: string,
  writer: Writer,
): number | null {
  const presentation = readXml(zip, mainName);
  if (!presentation) throw new ZipRefusal("malformed");
  const relations = readRelations(zip, mainName);
  const slideTargets = new Map<string, string>();
  for (const relation of relations) {
    if (relation.type === "slide" && relation.id !== "")
      slideTargets.set(relation.id, relation.target);
  }
  const slides: string[] = [];
  const seen = new Set<string>();
  parseXml(
    presentation,
    visit((name, attributes) => {
      if (name !== "p:sldId") return;
      const target = slideTargets.get(attributes["r:id"] ?? "");
      const entry = target ? entryName(zip, target) : null;
      if (!entry || seen.has(entry)) return;
      seen.add(entry);
      slides.push(entry);
    }),
  );
  const authors = readCommentAuthors(zip, relations);
  const room = () => writer.room;
  const numbered = { next: 1 };
  let hidden = 0;
  for (const [position, slideName] of slides.entries()) {
    const reached = (part: number) =>
      Math.min(99, Math.floor((position * 100 + part) / slides.length));
    const bytes = readXml(zip, slideName);
    if (!bytes) continue;
    const reader = new SlideReader(
      writer,
      room,
      { index: position + 1, count: slides.length },
      true,
    );
    const cut = readPart(bytes, reader, writer);
    hidden += reader.hidden;
    if (cut !== null) return reached(cut);

    // Ses notes de l'orateur, puis ses commentaires.
    const slideRelations = readRelations(zip, slideName);
    let notes = "";
    const notesTarget = slideRelations.find(
      (relation) => relation.type === "notesSlide",
    )?.target;
    const notesName = notesTarget ? entryName(zip, notesTarget) : null;
    const notesBytes = notesName ? readXml(zip, notesName) : null;
    if (notesBytes) {
      const collector = new Collector();
      const notesReader = new SlideReader(collector, room, null, false);
      parseXml(notesBytes, notesReader);
      hidden += notesReader.hidden;
      notes = collector.inline();
    }
    const comments: SlideComment[] = [];
    for (const relation of slideRelations) {
      if (relation.type !== "comments") continue;
      const name = entryName(zip, relation.target);
      const commentBytes = name ? readXml(zip, name) : null;
      if (commentBytes)
        comments.push(...readSlideComments(commentBytes, authors));
    }
    writeSlideAnnexes(writer, position + 1, notes, comments, numbered);
    if (writer.full) return reached(100);
  }
  const note = presentationHiddenNote(hidden, 0);
  if (note !== "") writer.add({ text: note, list: false });
  return writer.full ? 100 : null;
}

/**
 * Le texte d'une présentation OpenDocument (`office:presentation`). Le texte de chaque page
 * (`draw:page`) passe par le lecteur des documents OpenDocument ({@link OdtReader}), avec ses styles,
 * son texte masqué, ses listes et ses tableaux ; ce lecteur-ci n'ajoute que ce qui fait une
 * diapositive : son titre et sa marque si elle est masquée, son titre propre (le cadre
 * `presentation:class="title"`), ses notes (`presentation:notes`) et ses commentaires
 * (`officeooo:annotation` chez LibreOffice, `office:annotation` en ODF 1.3), chacun lu à part par un
 * lecteur à lui. Une forme masquée (`drawooo:display` ou `draw:display` à `"none"` ou `"printer"`)
 * n'est pas lue, et comptée,
 * jusque dans les notes ; un cadre d'en-tête, de pied de page, de date ou de numéro de page n'est pas
 * lu.
 */
class OdpReader implements XmlHandler {
  private skip = 0;
  private readonly body: OdtReader;
  private sub: {
    reader: OdtReader;
    collector: Collector;
    annexes: Annexes;
    kind: "title" | "notes" | "comment";
    depth: number;
  } | null = null;
  /** Le style de page (`style:style` de la famille `drawing-page`) en cours de lecture. */
  private pageStyle: string | null = null;
  private readonly hiddenPageStyles = new Set<string>();
  private page: {
    index: number;
    notes: string[];
    comments: SlideComment[];
  } | null = null;
  private pages = 0;
  private readonly numbered = { next: 1 };
  /** Les formes masquées, et les passages masqués des titres, notes et commentaires. */
  hiddenShapes = 0;
  hiddenPassages = 0;

  constructor(
    private readonly writer: Writer,
    private readonly annexes: Annexes,
    private readonly styles: OdtStyles,
    private readonly count: number,
  ) {
    this.body = new OdtReader(
      writer,
      annexes,
      () => writer.room,
      styles,
      "office:presentation",
    );
  }

  private startSub(kind: "title" | "notes" | "comment"): void {
    const collector = new Collector();
    const annexes = new Annexes();
    const reader = new OdtReader(
      collector,
      annexes,
      () => this.writer.room,
      this.styles,
      "office:presentation",
    );
    reader.open("office:presentation", {});
    this.sub = { reader, collector, annexes, kind, depth: 1 };
  }

  private finishSub(): void {
    const sub = this.sub;
    this.sub = null;
    if (!sub) return;
    this.hiddenPassages += sub.annexes.hidden;
    if (sub.kind === "title") {
      const title = sub.collector.inline(" ");
      if (title !== "") this.writer.add({ text: `### ${title}`, list: false });
      return;
    }
    if (!this.page) return;
    if (sub.kind === "notes") {
      const notes = sub.collector.inline();
      if (notes !== "") this.page.notes.push(notes);
      return;
    }
    const annotation = sub.annexes.comments[0]?.annotation;
    if (annotation) this.page.comments.push({ ...annotation, reply: false });
  }

  open(name: string, attributes: Attributes): void {
    if (this.skip > 0) {
      this.skip++;
      return;
    }
    // Sur une page, dans ses notes, son titre ou ses commentaires : une forme masquée n'est pas lue,
    // et elle est comptée ; un cadre d'en-tête, de pied de page, de date ou de numéro n'est pas lu.
    if (this.page || this.sub) {
      if (isHiddenOdfShape(attributes)) {
        this.hiddenShapes++;
        this.skip = 1;
        return;
      }
      const role = attributes["presentation:class"];
      if (
        name === "draw:frame" &&
        (role === "header" ||
          role === "footer" ||
          role === "date-time" ||
          role === "page-number")
      ) {
        this.skip = 1;
        return;
      }
    }
    const sub = this.sub;
    if (sub) {
      sub.depth++;
      sub.reader.open(
        name === "officeooo:annotation" ? "office:annotation" : name,
        attributes,
      );
      return;
    }
    // Les styles de page, dans les styles automatiques : ceux qui masquent une diapositive.
    if (name === "style:style")
      this.pageStyle =
        attributes["style:family"] === "drawing-page"
          ? (attributes["style:name"] ?? null)
          : null;
    else if (
      name === "style:drawing-page-properties" &&
      this.pageStyle !== null &&
      attributes["presentation:visibility"] === "hidden"
    )
      this.hiddenPageStyles.add(this.pageStyle);

    if (name === "draw:page") {
      this.pages++;
      const hidden = this.hiddenPageStyles.has(
        attributes["draw:style-name"] ?? "",
      );
      this.writer.add(
        slideHeading(this.pages, Math.max(this.count, this.pages), hidden),
      );
      this.page = { index: this.pages, notes: [], comments: [] };
      this.body.open(name, attributes);
      return;
    }
    if (this.page) {
      const role = attributes["presentation:class"];
      if (name === "draw:frame" && role === "title") {
        this.startSub("title");
        return;
      }
      if (name === "presentation:notes") {
        this.startSub("notes");
        return;
      }
      if (name === "officeooo:annotation" || name === "office:annotation") {
        this.startSub("comment");
        this.sub?.reader.open("office:annotation", attributes);
        return;
      }
    }
    this.body.open(name, attributes);
  }

  text(text: string): void {
    if (this.skip > 0) return;
    if (this.sub) this.sub.reader.text(text);
    else this.body.text(text);
  }

  close(name: string): void {
    if (this.skip > 0) {
      this.skip--;
      return;
    }
    const sub = this.sub;
    if (sub) {
      sub.depth--;
      if (sub.depth > 0) {
        sub.reader.close(
          name === "officeooo:annotation" ? "office:annotation" : name,
        );
        return;
      }
      if (sub.kind === "comment") sub.reader.close("office:annotation");
      this.finishSub();
      return;
    }
    this.body.close(name);
    if (name === "style:style") this.pageStyle = null;
    if (name === "draw:page" && this.page) {
      const page = this.page;
      this.page = null;
      writeSlideAnnexes(
        this.writer,
        page.index,
        page.notes.join(" / "),
        page.comments,
        this.numbered,
      );
    }
  }
}

/**
 * Une forme OpenDocument qu'on ne voit pas à l'écran, dans une présentation comme dans un document.
 * Elle n'est pas lue, comme un texte masqué. LibreOffice (Impress et Writer) écrit la visibilité
 * d'une forme dans son extension, `drawooo:display` (#1454). La norme a `draw:display`, que ce
 * lecteur lit aussi. Une forme est masquée si l'un des deux le dit.
 */
function isHiddenOdfShape(attributes: Attributes): boolean {
  if (displayHidesShape(attributes["drawooo:display"])) return true;
  return displayHidesShape(attributes["draw:display"]);
}

/**
 * `"none"` : ni montrée ni imprimée. `"printer"` : imprimée seulement, ce que LibreOffice écrit
 * pour une forme ni visible, mais imprimable. `"screen"` et `"always"` se voient.
 */
function displayHidesShape(display: string | undefined): boolean {
  return display === "none" || display === "printer";
}

/** Les pages d'une présentation OpenDocument : leur nombre, pour « Diapositive 3 sur 12 ». */
function odpPageCount(content: Uint8Array): number {
  let count = 0;
  parseXml(
    content,
    visit((name) => {
      if (name === "draw:page") count++;
    }),
  );
  return count;
}

function readOdp(zip: ZipArchive, writer: Writer): number | null {
  const styles = newOdtStyles();
  const stylesName = entryName(zip, "styles.xml");
  const stylesBytes = stylesName ? readXml(zip, stylesName) : null;
  if (stylesBytes) parseXml(stylesBytes, odtStylesHandler(styles));
  const contentName = entryName(zip, "content.xml");
  const content = contentName ? readXml(zip, contentName) : null;
  if (!content) throw new ZipRefusal("malformed");
  const annexes = new Annexes();
  const reader = new OdpReader(writer, annexes, styles, odpPageCount(content));
  const cut = readPart(content, reader, writer);
  if (cut !== null) return cut;
  const note = presentationHiddenNote(
    reader.hiddenShapes,
    annexes.hidden + reader.hiddenPassages,
  );
  if (note !== "") writer.add({ text: note, list: false });
  return writer.full ? 100 : null;
}

// ---------------------------------------------------------------------------------------------
// La porte.
// ---------------------------------------------------------------------------------------------

/**
 * Le départ d'une lecture de classeur, tel que le serveur le passe : le rang de la feuille et la
 * référence de la cellule (`C340`). Null s'il n'est pas lisible.
 */
export function sheetStartOf(index: number, cell: string): SheetStart | null {
  const at = parseCell(cell);
  if (!Number.isInteger(index) || index < 1 || at === null) return null;
  return { index, row: at.row, column: at.column };
}

/**
 * Lit un document ou un classeur. Ne lève jamais : un refus est rendu comme tel. `start` (#658) ne
 * vaut que pour un classeur : un document se lit toujours depuis son début. `search` (#1434)
 * demande en plus le texte de recherche d'un document Word ({@link WordSearchText}) ; il est sans
 * effet sur les autres formats et sur le texte rendu.
 */
export function readOfficeDocument(
  bytes: Uint8Array,
  limits: OfficeLimits,
  start: SheetStart | null = null,
  search = false,
): OfficeReading {
  if (hasCompoundFileSignature(bytes))
    return { ok: false, reason: compoundFileRefusal(bytes) };
  if (!hasZipSignature(bytes)) return { ok: false, reason: "not-office" };
  try {
    const zip = openZip(bytes, limits);
    const writer = new Writer(limits.maxCharacters);
    let format: OfficeFormat;
    let cut: number | null;
    let stop: SheetStop | null = null;
    let next: SheetStop | null = null;
    let count: number | null = null;
    let restriction: WordEditRestriction | null = null;
    let searchText: WordSearchText | null = null;
    if (zip.has("mimetype")) {
      const declared = new TextDecoder()
        .decode(zip.read("mimetype") ?? new Uint8Array())
        .trim();
      const text = ODT_MIMETYPES.has(declared);
      const slides = ODP_MIMETYPES.has(declared);
      if (!text && !slides && !ODS_MIMETYPES.has(declared))
        return { ok: false, reason: "not-office" };
      if (odtEncrypted(zip)) return { ok: false, reason: "encrypted" };
      if (text) {
        format = "odt";
        cut = readOdt(zip, writer);
      } else if (slides) {
        format = "odp";
        cut = readOdp(zip, writer);
      } else {
        format = "ods";
        ({ cut, stop, next, count } = readOds(zip, writer, start));
      }
    } else {
      const main = mainPart(zip);
      if (!main) return { ok: false, reason: "not-office" };
      format = main.format;
      if (format === "docx") {
        cut = readWord(zip, main.name, writer);
        // Escouade (#1719) : les paramètres, puis « Marqué comme final ».
        restriction = combineRestrictions([
          readWordRestriction(zip, main.name),
          readMarkedFinal(zip),
        ]);
        if (search)
          searchText = readWordSearchText(zip, main.name, limits.maxCharacters);
      } else if (format === "pptx") cut = readPptx(zip, main.name, writer);
      else
        ({ cut, stop, next, count } = readXlsx(zip, main.name, writer, start));
    }
    return {
      ok: true,
      format,
      text: writer.result(),
      truncated:
        cut === null
          ? false
          : cut >= 100
            ? { readPercent: cut }
            : stop !== null
              ? { readPercent: Math.max(0, cut), sheet: stop }
              : next !== null
                ? { readPercent: Math.max(0, cut), next }
                : { readPercent: Math.max(0, cut) },
      ...(start !== null && count !== null ? { sheets: count } : {}),
      ...(restriction !== null ? { restriction } : {}),
      ...(searchText !== null ? { searchText } : {}),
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
