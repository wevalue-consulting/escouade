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
 * CE N'EST PAS UN BAC À SABLE DU NOYAU. Ce processus a le même utilisateur que le serveur, dans le
 * même conteneur. Un code détourné ici (une faille de pdf.js qui donnerait l'exécution de
 * JavaScript ; aucune n'est connue dans pdf.js 6, qui ne compile plus rien) atteindrait encore
 * `node:net`, `Bun.spawn`, le système de fichiers, et `/proc/<pid du parent>/environ`, qui contient
 * les variables du serveur. La frontière réelle : les limites tenues par le parent, l'environnement
 * sans secret, les API réseau du web fermées, aucune adresse donnée à pdf.js, et pdf.js 6 sans chemin
 * `eval`. L'isolement par le noyau (espace de noms, utilisateur distinct, conteneur à part) est « À
 * venir » dans `docs/guide/rssi.md`.
 *
 * Ce que ce fichier fait de lui-même, avant de toucher au PDF :
 *  - il ferme les voies réseau que pdf.js pourrait prendre (fetch, WebSocket, XMLHttpRequest,
 *    EventSource, Worker) et celles de Bun qui se laissent remplacer (voir `closeTheNetwork`).
 *    pdf.js ne s'en sert que si on lui donne une adresse, et on ne lui en donne aucune ; la
 *    fermeture le garantit pour pdf.js, pas pour un code qui irait chercher `Bun.fetch` (en lecture
 *    seule) ou les modules réseau de Bun ;
 *  - il fait taire la console, pour que rien d'autre que le résultat n'arrive sur la sortie ;
 *  - sous Linux, il se désigne au noyau comme le premier processus à tuer en cas de manque de
 *    mémoire (`oom_score_adj` à 1000), pour que ce soit lui qui tombe, pas le serveur.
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

import { closeTheNetwork, silenceTheConsole } from "./pdf-child-sandbox";

type Limits = { maxPages: number; maxCharacters: number };

type ChildResult =
  | {
      ok: true;
      text: string;
      pages: number;
      pagesRead: number;
      truncated: false | "pages" | "characters";
    }
  | { ok: false; reason: "encrypted" | "protected" | "malformed" }
  /**
   * Escouade (#108) : le nombre de pages, pour que l'OCR, s'il est posé, n'en demande pas plus. Donné
   * seulement si chaque page a été lue, sans erreur : c'est lui qui ouvre l'OCR.
   */
  | { ok: false; reason: "scanned"; pages?: number };

async function volunteerForTheOomKiller(): Promise<void> {
  if (process.platform !== "linux") return;
  try {
    const { writeFile } = await import("node:fs/promises");
    await writeFile("/proc/self/oom_score_adj", "1000");
  } catch {
    // Un noyau qui refuse ne change rien au reste : le plafond du parent s'applique quand même.
  }
}

function readLimits(): Limits {
  const parsed = JSON.parse(process.argv[2] ?? "{}") as Partial<Limits>;
  const maxPages = Number(parsed.maxPages);
  const maxCharacters = Number(parsed.maxCharacters);
  if (!(maxPages > 0 && maxCharacters > 0)) {
    throw new Error("Limites de lecture absentes.");
  }
  return { maxPages, maxCharacters };
}

/** Le texte d'une page, une ligne par fin de ligne que pdf.js a repérée. */
function pageText(items: readonly unknown[]): string {
  let text = "";
  for (const item of items) {
    if (typeof item !== "object" || item === null || !("str" in item)) continue;
    const { str, hasEOL } = item as { str: unknown; hasEOL?: unknown };
    if (typeof str === "string") text += str;
    if (hasEOL === true) text += "\n";
  }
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

  return { ok: true, text, pages, pagesRead, truncated };
}

closeTheNetwork();
silenceTheConsole();
await volunteerForTheOomKiller();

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
