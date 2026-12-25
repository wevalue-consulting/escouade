// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le processus enfant qui lit un PDF. Jamais importé : `pdf-text.ts` le lance avec
 * `bun --smol --no-env-file --no-install`, sans les variables du serveur (sa seule variable :
 * `DO_NOT_TRACK=1`, qui coupe le rapport de plantage de Bun vers bun.report), lui passe le PDF
 * sur son entrée standard et lit une seule ligne JSON sur sa sortie.
 *
 * Tout ce qui est ici tourne sur des octets venus de l'extérieur, et un PDF est un format riche :
 * polices, flux compressés, références croisées. D'où un processus à part plutôt qu'un fil du
 * serveur : s'il boucle, s'il gonfle ou s'il plante, c'est lui que le parent tue, et il ne partage
 * ni la mémoire du serveur, ni ses connexions à la base, ni ses variables d'environnement (il est
 * lancé avec la seule variable `DO_NOT_TRACK`).
 *
 * ISOLÉ PAR LE NOYAU, SOUS LINUX (Escouade, #609). Avant de lire un octet du PDF, ce processus
 * appelle `closeTheNetwork`, qui l'isole (`kernel-sandbox.ts`) : il se relance une fois sous
 * Landlock, puis pose un filtre seccomp sur tous ses fils. Un code détourné ici (une faille de
 * pdf.js qui donnerait l'exécution de JavaScript ; aucune n'est connue dans pdf.js 6, qui ne compile
 * plus rien) ne peut plus :
 *  - ouvrir une socket, par aucune voie : `node:net`, `node:http`, `Bun.fetch`, `Bun.connect` ;
 *  - lancer un programme ni créer un processus (`node:child_process`, `Bun.spawn`) ;
 *  - lire `/proc/<pid du serveur>/environ`, ni le `/proc` d'aucun autre processus, ni un fichier
 *    hors de Bun, de ses bibliothèques et du code du serveur (`server/src`, `node_modules`) ;
 *  - écrire un fichier, nulle part : il n'a aucun dossier où écrire, pas même temporaire ;
 *  - signaler un autre processus, lire sa mémoire, changer ses limites.
 * Ce qui lui reste : le PDF sur son entrée, une ligne JSON sur sa sortie, que le parent revérifie,
 * et le temps et la mémoire que le parent lui accorde. `server/tests/lecture-isolee.test.ts` le
 * prouve dans l'enfant, voie par voie ; la CI le refait dans les deux images Linux livrées. S'il ne
 * peut pas s'isoler (noyau sans Landlock, antérieur à Linux 5.13), il s'arrête sans lire et le dit
 * (`unconfined`) : la personne lit que ce déploiement ne peut pas lire les documents joints, et le
 * serveur l'écrit à son journal. Hors de Linux (macOS, poste de développement), rien n'est isolé :
 * seule tient la fermeture en JavaScript des voies que pdf.js pourrait prendre, comme avant #609.
 *
 * Ce que ce fichier fait de lui-même, avant de toucher au PDF :
 *  - il s'isole et ferme les voies réseau de JavaScript (`closeTheNetwork`). Sous Linux, l'isolement
 *    le désigne d'abord au noyau comme le premier processus à tuer en cas de manque de mémoire
 *    (`oom_score_adj` à 1000) : ce sera lui qui tombe, pas le serveur ;
 *  - il fait taire la console, pour que rien d'autre que le résultat n'arrive sur la sortie.
 * La frontière tient aussi aux limites du parent, à l'environnement sans secret, à aucune adresse
 * donnée à pdf.js, et à pdf.js 6 sans chemin `eval`.
 *
 * Réglages de pdf.js, chacun pour une raison :
 *  - aucun réglage `isEvalSupported` : pdf.js 6 n'en a plus, parce qu'il ne compile plus jamais de
 *    code à partir d'une police. C'était le chemin de CVE-2024-4367 (exécution de JavaScript par une
 *    police piégée, pdf.js < 4.2.67). `server/tests/pdf-text.test.ts` vérifie que le paquet livré ne
 *    contient ni `eval(` ni `new Function(` : une version qui en réintroduirait échoue au test ;
 *  - `disableFontFace`, `useSystemFonts: false` : aucune police n'est chargée ni cherchée ;
 *  - `useWasm: false`, `isImageDecoderSupported: false`, `isOffscreenCanvasSupported: false` : les
 *    décodeurs d'images restent froids. Seul `getTextContent` est appelé, jamais le rendu ;
 *  - `enableXfa: false` : les formulaires XFA, du XML exécuté, ne sont pas interprétés ;
 *  - aucune adresse (`url`, `cMapUrl`, `standardFontDataUrl`, `wasmUrl`) : rien à aller chercher.
 */

import { type Script, scripted } from "./numerotation";
import { closeTheNetwork, silenceTheConsole } from "./pdf-child-sandbox";

type Limits = { maxPages: number; maxCharacters: number };

type ChildResult =
  | {
      ok: true;
      text: string;
      pages: number;
      pagesRead: number;
      truncated: false | "pages" | "characters";
      /** Escouade (#1591) : les pages lues qui n'ont donné aucun texte, dans l'ordre. */
      pagesWithoutText: number[];
    }
  | { ok: false; reason: "encrypted" | "protected" | "malformed" }
  /**
   * Escouade (#108) : le nombre de pages, pour que l'OCR, s'il est posé, n'en demande pas plus. Donné
   * seulement si chaque page a été lue, sans erreur : c'est lui qui ouvre l'OCR.
   */
  | { ok: false; reason: "scanned"; pages?: number };

function readLimits(): Limits {
  const parsed = JSON.parse(process.argv[2] ?? "{}") as Partial<Limits>;
  const maxPages = Number(parsed.maxPages);
  const maxCharacters = Number(parsed.maxCharacters);
  if (!(maxPages > 0 && maxCharacters > 0)) {
    throw new Error("Limites de lecture absentes.");
  }
  return { maxPages, maxCharacters };
}

/**
 * Escouade (#1592) : le blanc, en tailles de police, au-delà duquel deux morceaux d'une même ligne
 * ne sont plus deux mots mais deux cases d'un tableau ou deux colonnes. Une espace fait un quart à
 * un tiers de la taille de la police, et pdf.js ne rend un blanc à part qu'au-delà d'environ 0,6 ;
 * un compositeur qui justifie l'étire rarement jusqu'à une taille entière. Entre deux cases (un
 * tableau de traitement de texte, une page imprimée par un navigateur), le blanc fait d'ordinaire
 * une taille ou plus, et entre deux colonnes plusieurs.
 */
const CASE_GAP = 1;

/** Un morceau de texte que rend pdf.js, réduit à ce que la lecture en lit. */
type Piece = {
  str: string;
  hasEOL: boolean;
  /** Son avance, dans l'espace de la page. */
  width: number;
  /** Sa matrice dans l'espace de la page : `[a, b, c, d, x, y]`. */
  transform: readonly number[];
};

function piece(item: unknown): Piece | null {
  if (typeof item !== "object" || item === null || !("str" in item))
    return null;
  const { str, hasEOL, width, transform } = item as {
    str: unknown;
    hasEOL?: unknown;
    width?: unknown;
    transform?: unknown;
  };
  if (typeof str !== "string") return null;
  return {
    str,
    hasEOL: hasEOL === true,
    width: typeof width === "number" ? width : Number.NaN,
    transform: Array.isArray(transform) ? transform.map(Number) : [],
  };
}

/** Le blanc que pdf.js insère entre deux morceaux d'une ligne : des espaces seules, sans fin de ligne. */
function isBlank(part: Piece | undefined): boolean {
  return (
    part !== undefined &&
    part.str !== "" &&
    part.str.trim() === "" &&
    !part.str.includes("\n")
  );
}

/**
 * Escouade (#1592) : le blanc entre la fin de `before` et le début de `after`, en tailles de
 * police, tout mesuré dans l'espace de la page. La largeur du blanc que rend pdf.js ne
 * sert pas : elle est dans l'espace du texte, sans les échelles de `cm` et de `Tm`, alors que sa
 * matrice les porte. Un PDF écrit en police de taille 1 sous une matrice de texte à 11 (cairo), ou
 * sous une échelle de 0,75 (Chrome), se mesurerait faux. Ici, l'écart des deux origines est projeté
 * sur la direction du texte (`a`, `b` de la matrice), moins l'avance de `before`, puis divisé par
 * la taille de la police (`c`, `d`), quelle que soit la rotation. Escouade (#1660) : la plus grande
 * des deux tailles voisines, pas celle de `before` seule. Des petites capitales (« M. DURAND »,
 * police à 80 %) ou un renvoi en petit corps, suivis d'un blanc justifié du corps courant, ne
 * passent plus le seuil ; deux cases d'un tableau, même d'un en-tête plus grand, si. Une mesure qui
 * ne se fait pas (`NaN`) ne dépasse aucun seuil : le blanc reste une espace.
 */
function gapInFontSizes(before: Piece, after: Piece): number {
  const [a, b, c, d, x, y] = before.transform;
  const [, , nextC, nextD, nextX, nextY] = after.transform;
  const advance = ((nextX - x) * a + (nextY - y) * b) / Math.hypot(a, b);
  const fontSize = Math.max(Math.hypot(c, d), Math.hypot(nextC, nextD));
  return (advance - before.width) / fontSize;
}

/**
 * Escouade (#1592) : vrai si `blank`, le blanc entre `before` et `after` sur une même ligne, sépare
 * deux cases plutôt que deux mots.
 */
function isCaseGap(
  blank: Piece,
  before: Piece | undefined,
  after: Piece | undefined,
): boolean {
  if (!isBlank(blank) || before === undefined || after === undefined)
    return false;
  if (before.hasEOL || isBlank(before) || isBlank(after)) return false;
  return gapInFontSizes(before, after) > CASE_GAP;
}

/**
 * Escouade (#2219) : un exposant ou un indice, collé au nombre qu'il suit. Un PDF ne le dit pas : il
 * écrit un petit texte, plus haut ou plus bas. LibreOffice, Word, LaTeX et les navigateurs le font aux
 * deux tiers ou aux cinq sixièmes du corps, monté d'un tiers, ou descendu d'un sixième. Le
 * corps et la hauteur se demandent ensemble : des petites capitales ou des centimes en petit corps
 * restent sur la ligne, et le texte qui suit une lettrine est bien plus petit qu'elle.
 */
const SCRIPT_MIN_SIZE = 0.45;
const SCRIPT_MAX_SIZE = 0.9;
const SCRIPT_MIN_GAP = -0.5;
const RAISED = { from: 0.2, to: 0.75 };
const LOWERED = { from: 0.08, to: 0.4 };

/**
 * `base` : le dernier morceau de la ligne qui n'est ni un exposant ni un indice, auquel `part` se
 * mesure ; `before` : le morceau d'avant (le signe de « 10⁻⁶ », pour le chiffre), qui le
 * touche si pdf.js n'a pas mis de blanc entre eux. Une mesure qui ne se fait pas (`NaN`) ne donne rien.
 */
function scriptOf(
  part: Piece,
  before: Piece | undefined,
  base: Piece | undefined,
): Script | undefined {
  if (!before || !base || isBlank(before)) return undefined;
  // Un morceau qui repart en arrière ouvre une autre ligne, même serrée au point que pdf.js les joigne.
  if (!(gapInFontSizes(before, part) >= SCRIPT_MIN_GAP)) return undefined;
  const [a, b, c, d, x, y] = base.transform;
  const [, , ownC, ownD, ownX, ownY] = part.transform;
  const ratio = Math.hypot(ownC, ownD) / Math.hypot(c, d);
  if (!(ratio >= SCRIPT_MIN_SIZE && ratio <= SCRIPT_MAX_SIZE)) return undefined;
  // L'écart à la ligne de base (`a`, `b`), en hauteurs de lettre. Pas sur `c`, `d` : une italique que le
  // logiciel fait en penchant les lettres les penche, sans pencher la ligne.
  const rise = ((ownY - y) * a - (ownX - x) * b) / (a * d - b * c);
  if (rise >= RAISED.from && rise <= RAISED.to) return "super";
  return -rise >= LOWERED.from && -rise <= LOWERED.to ? "sub" : undefined;
}

/**
 * Les centimes d'un prix, souvent montés eux aussi : « 9,99 € » reste un prix, et ne devient pas
 * « 9,⁹⁹ € ». Deux chiffres juste, après un nombre et sa virgule (ou « € »), ou avec elle : un appel de
 * note après une date (« 2027³ ») ou un montant (« 1 250 €¹² », avec son espace) n'en est pas.
 */
function isCents(before: string, raised: string): boolean {
  return (
    (/\d[.,€]$/.test(before) && /^\d\d(?:\s?€)?$/.test(raised.trim())) ||
    (/\d$/.test(before) && /^[.,€]\d\d(?:\s?€)?$/.test(raised.trim()))
  );
}

/**
 * Le texte d'une page, une ligne par fin de ligne que pdf.js a repérée. Escouade (#1592) : deux
 * morceaux d'une ligne séparés d'un blanc large (une case d'un tableau et la suivante, deux
 * colonnes) le sont d'une tabulation, plus d'une espace comme deux mots. Escouade (#2219) : un exposant
 * ou un indice s'écrit comme dans un document Word (`numerotation.ts`) : « 10⁶ », et non « 106 ».
 */
function pageText(items: readonly unknown[]): string {
  const parts = items.map(piece).filter((part) => part !== null);
  let text = "";
  let base: Piece | undefined;
  parts.forEach((part, at) => {
    const script = scriptOf(part, parts[at - 1], base);
    text += isCaseGap(part, parts[at - 1], parts[at + 1])
      ? "\t"
      : scripted(part.str, isCents(text, part.str) ? undefined : script);
    if (part.hasEOL) text += "\n";
    if (!script && !isBlank(part)) base = part;
  });
  return text.trim();
}

/** Coupe sans séparer une paire de substitution UTF-16. */
function cutAt(text: string, length: number): string {
  if (length <= 0) return "";
  if (text.length <= length) return text;
  const sliced = text.slice(0, length);
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

async function extract(
  bytes: Uint8Array,
  limits: Limits,
): Promise<ChildResult> {
  const { getResolvedPDFJS } = await import("unpdf");
  const pdfjs = await getResolvedPDFJS();

  let document: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
  try {
    document = await pdfjs.getDocument({
      data: bytes,
      disableFontFace: true,
      useSystemFonts: false,
      useWasm: false,
      useWorkerFetch: false,
      isImageDecoderSupported: false,
      isOffscreenCanvasSupported: false,
      enableXfa: false,
      stopAtErrors: false,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    }).promise;
  } catch (error) {
    // Un mot de passe demandé, c'est un PDF chiffré ; tout autre refus d'ouvrir, un PDF qui ne tient
    // pas debout (structure invalide, références croisées introuvables, flux tronqué).
    if ((error as { name?: unknown } | null)?.name === "PasswordException") {
      return { ok: false, reason: "encrypted" };
    }
    return { ok: false, reason: "malformed" };
  }

  // `null` : aucune restriction. Sinon, les droits accordés par l'auteur : un `Set` depuis pdf.js 6,
  // un tableau avant, d'où la conversion. Sans le droit de copier, l'auteur a interdit d'en extraire
  // le texte, et on s'y tient.
  const permissions: Iterable<number> | null = await document.getPermissions();
  if (
    permissions !== null &&
    !new Set(permissions).has(pdfjs.PermissionFlag.COPY)
  ) {
    return { ok: false, reason: "protected" };
  }

  const pages = document.numPages;
  if (!(pages > 0)) return { ok: false, reason: "malformed" };

  const lastPage = Math.min(pages, limits.maxPages);
  let text = "";
  let pagesRead = 0;
  let pagesWithText = 0;
  let pagesFailed = 0;
  /** Escouade (#1591) : une page lue sans texte (image seule, page blanche, page illisible). */
  const pagesWithoutText: number[] = [];
  let truncated: false | "pages" | "characters" = false;

  for (let number = 1; number <= lastPage; number++) {
    let body: string;
    try {
      const page = await document.getPage(number);
      body = pageText((await page.getTextContent()).items);
      page.cleanup();
    } catch {
      pagesFailed++;
      body = "";
    }
    pagesRead = number;
    if (body.length > 0) pagesWithText++;
    else pagesWithoutText.push(number);

    const block = `${number > 1 ? "\n\n" : ""}[Page ${number} sur ${pages}]\n${body}`;
    const room = limits.maxCharacters - text.length;
    if (block.length > room) {
      text += cutAt(block, room);
      truncated = "characters";
      break;
    }
    text += block;
  }
  if (truncated === false && lastPage < pages) truncated = "pages";

  if (pagesWithText === 0) {
    // Aucune page lisible n'a donné de texte : ce sont des images (un scan). Si en revanche aucune
    // page n'a pu être lue du tout, le PDF est cassé, et le dire scanné enverrait chercher un OCR.
    if (pagesFailed === pagesRead) return { ok: false, reason: "malformed" };
    // Escouade (#108) : le nombre de pages, qui seul ouvre l'OCR, n'est donné que si chaque page a
    // été lue, sans erreur. Au-delà de `maxPages`, ou quand une page n'a pas pu être lue, on ne sait
    // pas que le PDF n'a aucun texte : il est refusé comme scanné, et ne part pas à l'OCR.
    return pagesRead === pages && pagesFailed === 0
      ? { ok: false, reason: "scanned", pages }
      : { ok: false, reason: "scanned" };
  }

  return { ok: true, text, pages, pagesRead, truncated, pagesWithoutText };
}

closeTheNetwork();
silenceTheConsole();

let result: ChildResult;
try {
  const limits = readLimits();
  const bytes = new Uint8Array(await Bun.stdin.arrayBuffer());
  result = await extract(bytes, limits);
} catch {
  result = { ok: false, reason: "malformed" };
}
await Bun.write(Bun.stdout, JSON.stringify(result));
process.exit(0);
