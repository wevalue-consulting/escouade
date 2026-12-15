// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'OCR des PDF scannés, par le service d'OCR de Mistral (#108, suite de #40). Coupé par défaut :
 * sans les variables `OCR_*` (`ocr-config.ts`), rien ici ne tourne.
 *
 * APPELÉ DANS UN SEUL CAS : un PDF que la lecture sur place (`pdf-text.ts`) a dit scanné, c'est-à-dire
 * dont elle a lu chaque page, sans erreur, sans trouver de texte (`pdf-attachments.ts`,
 * `readAttachedPdf`). Jamais pour un PDF qui a du texte, même peu, ni pour un PDF de plus de 300 pages
 * (la lecture sur place n'en lit pas plus, et ne peut donc pas dire qu'il n'a aucun texte), ni pour un
 * PDF chiffré, protégé, endommagé ou trop gros : ceux-là sont refusés comme avant, sauf le PDF scanné
 * qui ne part pas, refusé par `ocr-not-sent`. Le PDF a passé les contrôles de #40 (taille, signature,
 * analyse isolée) avant d'arriver ici.
 *
 * LE DOCUMENT ENTIER PART CHEZ LE FOURNISSEUR, en un appel : `POST <OCR_BASE_URL>/ocr`, le PDF dans le
 * corps en `data:application/pdf;base64,…` (`document_url`). Pas de téléversement préalable : l'API
 * Files n'existe pas sur les adresses régionales de Mistral (documentation de l'inférence régionale,
 * lue le 2026-12-06). Le paramètre `pages` limite les pages traitées, donc facturées, aux
 * `maxPages` premières ; il ne limite pas ce qui part, qui est le fichier entier. Les images ne
 * reviennent pas (`include_image_base64: false`).
 *
 * GARDE-FOUS, les mêmes que ceux de #40, plus ceux d'un appel sortant :
 *  - taille du PDF (`maxBytes`, 8 Mo : celle d'une pièce jointe PDF), revérifiée ici avec la
 *    signature, avant tout envoi ; le corps envoyé pèse un tiers de plus (base64) ;
 *  - pages traitées (`maxPages`) et caractères rendus (`maxCharacters`), avec la note de coupe de #40 ;
 *  - un délai (`timeoutMs`) compté dès la mise en file : attente, appel et lecture de la réponse
 *    compris. La requête d'envoi de la personne reste ouverte assez longtemps pour lui
 *    ({@link PDF_OCR_UPLOAD_SECONDS}, `http-server.ts`) ;
 *  - une réponse lue au plus jusqu'à `maxResponseBytes` ;
 *  - aucune redirection suivie (`redirect: "error"`), comme la dictée : un document ne part jamais
 *    vers une adresse que l'exploitant n'a pas écrite ;
 *  - `maxConcurrent` appels à la fois, `maxWaiting` en attente au plus, au-delà « réessayez » ;
 *  - une voie par personne, comme la lecture sur place : ses PDF passent l'un après l'autre, une
 *    seule place à la fois dans la file commune, `maxPerReader` en cours ou en attente au plus.
 *    Une personne ne remplit pas seule la file, ni la facture d'un coup ;
 *  - les PDF qui attendent derrière la tête de leur voie ont un plafond pour l'instance
 *    (`maxWaitingInLanes`, #389), la même règle que la lecture sur place depuis #350 ;
 *  - le texte rendu est nettoyé comme celui de #40 (`cleanText`), et l'appelant le traite comme un
 *    contenu non fiable (`markUntrusted` dans `attachment-parts.ts`) : c'est le texte d'un document
 *    qu'on n'a pas écrit, lu par un service tiers.
 *
 * Rien du corps d'une réponse en erreur n'est journalisé ni rendu : il pourrait citer le document.
 * Le journal ne dit que l'état HTTP.
 *
 * ARRÊTÉ APRÈS UN REFUS DÉFINITIF. Un 401 ou un 403 dit que la clé est révoquée ou refusée : réessayer
 * renverrait le document entier pour rien, à chaque tour qui le relit. Dès le premier, l'OCR s'arrête
 * jusqu'au redémarrage du serveur : rien ne part plus, pas même un appel déjà en file, et un PDF
 * scanné reçoit le refus `ocr-stopped` (`pdf-ocr-stopped` au journal, une fois). Sa phrase dit que
 * l'OCR est arrêté sur ce serveur, et non qu'il n'existe pas : c'était celle de #40, donnée avant à
 * tort. Les autres échecs (429, 5xx, délai, réseau) n'arrêtent rien : ils peuvent passer.
 */
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OCR_PAGES,
  MAX_PDF_BYTES,
} from "@openbot/shared/attachments";
import PQueue from "p-queue";
import { hasPdfSignature } from "../channels/attachment-mime";
import type { OcrConfig } from "./ocr-config";
import { cleanText, PDF_LIMITS, type PdfExtraction } from "./pdf-text";

export type OcrLimits = {
  /** Taille du PDF envoyé. La même que celle d'une pièce jointe PDF. */
  maxBytes: number;
  /** Pages demandées au service au plus ; les suivantes ne sont ni traitées ni facturées. */
  maxPages: number;
  /** Caractères rendus au plus, marques de page comprises : la limite de #40. */
  maxCharacters: number;
  /** Délai depuis la mise en file : attente, appel et lecture de la réponse compris. */
  timeoutMs: number;
  /** Taille de la réponse lue au plus. */
  maxResponseBytes: number;
  /** Appels simultanés. */
  maxConcurrent: number;
  /** Appels en attente au-delà desquels on refuse (« réessayez »). */
  maxWaiting: number;
  /**
   * Appels d'une même voie (`reader`, la personne) en cours ou en attente au plus, au-delà desquels
   * on refuse. Une voie n'occupe jamais qu'une place à la fois dans la file commune.
   */
  maxPerReader: number;
  /**
   * Escouade (#389) : appels qui attendent derrière la tête de leur voie, toutes voies confondues,
   * au plus ; au-delà, on refuse (« réessayez »). La tête d'une voie n'y compte pas.
   */
  maxWaitingInLanes: number;
};

/**
 * LES LIMITES CHOISIES.
 *
 * - 8 Mo : celle d'un PDF joint (`MAX_PDF_BYTES`) ; le corps envoyé fait environ 10,7 Mo en base64.
 *   Mistral documente 50 Mo et 1 000 pages au plus par document (« Known limitations », lue le
 *   2026-12-15), sans limite à part pour un document en `data:` base64 ; un envoi de 8 Mo n'a pas été
 *   essayé contre le vrai service. Le refus d'un PDF de plus de 300 pages, avant l'OCR, le tient
 *   aussi sous les 1 000 pages, que le paramètre `pages` ne lève pas.
 * - 30 pages : une page scannée de texte donne 2 000 à 4 000 caractères ; 30 pages remplissent déjà
 *   l'essentiel des 120 000 caractères. Au-delà, on paierait des pages qu'on couperait.
 * - 120 000 caractères : la limite de #40 (`MAX_EXTRACTED_CHARACTERS`).
 * - 60 s : un appel d'OCR de quelques pages répond en secondes (une page en 0,6 s contre l'adresse
 *   européenne de Mistral, essai du 2026-12-06) ; la personne attend la fin de l'envoi. Trente pages
 *   n'ont pas été mesurées, et Mistral ne documente aucun délai : un dépassement donne `ocr-failed`
 *   (`timeout` au journal).
 * - 8 Mo de réponse : 120 000 caractères de Markdown en font moins d'un ; le reste laisse place aux
 *   métadonnées par page (dimensions, tableaux, blocs).
 * - 2 appels à la fois, 8 en attente : les huit pièces jointes d'un message.
 * - 8 par personne, l'un après l'autre : comme la lecture sur place (`maxPerReader` de #40).
 * - 16 PDF au plus qui attendent derrière la tête de leur voie, toutes voies confondues (#389), la
 *   règle de la lecture sur place (`maxWaitingInLanes` de `pdf-text.ts`, #350). Chacun est tenu en
 *   mémoire par son appelant, 8 Mo au plus. Le délai de 60 s borne le temps qu'il passe dans la
 *   voie, pas leur nombre ; et un PDF scanné quitte la voie de la lecture sur place, et son
 *   plafond, avant d'entrer dans celle-ci. 16, c'est deux fois la file commune, comme les 32 de la
 *   lecture sur place pour ses 16 places : deux personnes qui joignent chacune huit PDF scannés au
 *   même moment passent sans refus (2 × 7 = 14). La tête d'une voie n'y compte pas : le premier PDF
 *   d'une personne n'est refusé que par la file commune, comme avant.
 *
 * LE PIRE CAS EN MÉMOIRE (#404), les PDF que tiennent les appelants de l'OCR, 8 Mo chacun au plus
 * (`maxBytes`) :
 * - les têtes de voie : une voie n'a qu'une place dans la file commune, et la tête qui n'y entre pas
 *   est refusée tout de suite. Il y en a donc au plus `maxConcurrent` + `maxWaiting` = 2 + 8 = 10,
 *   les appels sans voie compris ;
 * - derrière elles : sans plafond, `maxPerReader` − 1 = 7 par tête, soit 10 × 7 = 70 ; avec lui,
 *   `maxWaitingInLanes` = 16 ;
 * - au total : sans plafond, 10 + 70 = 80 PDF, 640 Mo ; avec lui, 10 + 16 = 26 PDF, 208 Mo.
 * Les deux appels en cours tiennent en plus, le temps de l'envoi, le corps de leur requête : le PDF
 * en base64 (environ 10,7 Mo) et ses copies.
 */
export const OCR_LIMITS: Readonly<OcrLimits> = Object.freeze({
  maxBytes: MAX_PDF_BYTES,
  maxPages: MAX_OCR_PAGES,
  maxCharacters: MAX_EXTRACTED_CHARACTERS,
  timeoutMs: 60_000,
  maxResponseBytes: 8 * 1024 * 1024,
  maxConcurrent: 2,
  maxWaiting: 8,
  maxPerReader: MAX_ATTACHMENTS_PER_MESSAGE,
  maxWaitingInLanes: 16,
});

/**
 * Combien de secondes le serveur garde ouverte la requête qui joint un fichier, quand l'OCR est posé :
 * la lecture sur place (#40), puis l'OCR, plus une marge pour la base et la réponse. Sans cela, Bun
 * coupe à 10 s une requête restée muette (`idleTimeout`), et la personne n'aurait jamais la réponse
 * d'un OCR un peu long.
 */
export const PDF_OCR_UPLOAD_SECONDS = Math.ceil(
  (PDF_LIMITS.timeoutMs + OCR_LIMITS.timeoutMs) / 1000 + 10,
);

/**
 * Lit le texte d'un PDF scanné de `pages` pages, ou dit pourquoi il ne l'a pas lu. `reader` nomme la
 * voie de la personne pour qui on lit (voir `maxPerReader`) ; sans lui, l'appel entre directement
 * dans la file commune.
 */
export type PdfOcr = (
  bytes: Uint8Array,
  pages: number,
  reader?: string,
) => Promise<PdfExtraction>;

type Transport = (url: string, init: RequestInit) => Promise<Response>;

/** Les états qui arrêtent l'OCR jusqu'au redémarrage : clé révoquée, ou refusée. */
const DEFINITIVE_REFUSALS: ReadonlySet<number> = new Set([401, 403]);

/** Ce que rend l'OCR arrêté : un PDF scanné, qui ne part pas tant que l'OCR est arrêté. */
const stopped = (): PdfExtraction => ({ ok: false, reason: "ocr-stopped" });

/** Une page telle que la renvoie le service : seul son texte compte ici. */
type OcrPage = { index: number; markdown: string };

/** Les images d'une page en Markdown (`![img-0.jpeg](img-0.jpeg)`) : on ne les a pas demandées. */
const IMAGE_REFERENCE = /!\[[^\]\n]*\]\([^)\n]*\)/g;

/** Le corps d'une réponse, lu au plus jusqu'à `limit` octets ; `null` au-delà. */
async function bodyAtMost(
  response: Response,
  limit: number,
): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Les pages d'une réponse, si elle a la forme attendue ; `null` sinon. */
function pagesOf(answer: unknown): OcrPage[] | null {
  if (typeof answer !== "object" || answer === null) return null;
  const pages = (answer as { pages?: unknown }).pages;
  if (!Array.isArray(pages)) return null;
  const read: OcrPage[] = [];
  for (const page of pages) {
    if (typeof page !== "object" || page === null) return null;
    const { index, markdown } = page as { index?: unknown; markdown?: unknown };
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      typeof markdown !== "string"
    )
      return null;
    read.push({ index, markdown });
  }
  return read;
}

/**
 * Le texte des pages, au format de #40 : chaque page précédée de « [Page N sur M] ». Les pages sont
 * rangées par leur `index` et numérotées par leur rang : on a demandé les premières pages, dans
 * l'ordre. `index` commence à 0 (essai contre le vrai service le 2026-12-06, et documentation de
 * Mistral) ; le rang ne dépend pas de cette base.
 */
function textOf(
  pages: readonly OcrPage[],
  total: number,
  asked: number,
  limits: OcrLimits,
): PdfExtraction {
  const ordered = [...pages]
    .sort((left, right) => left.index - right.index)
    .slice(0, asked);
  let text = "";
  let pagesRead = 0;
  let withText = 0;
  let truncated: false | "pages" | "characters" = false;
  for (const [position, page] of ordered.entries()) {
    const body = page.markdown.replace(IMAGE_REFERENCE, "").trim();
    if (body.length > 0) withText++;
    const block = `${position > 0 ? "\n\n" : ""}[Page ${position + 1} sur ${total}]\n${body}`;
    const room = limits.maxCharacters - text.length;
    pagesRead = position + 1;
    if (block.length > room) {
      text += block.slice(0, room);
      truncated = "characters";
      break;
    }
    text += block;
  }
  if (pagesRead === 0 || withText === 0)
    return { ok: false, reason: "ocr-empty" };
  if (truncated === false && pagesRead < total) truncated = "pages";
  return {
    ok: true,
    value: { text: cleanText(text), pages: total, pagesRead, truncated },
  };
}

/** L'OCR de Mistral, réglé par `config`. `transport` et `limits` ne changent que dans les tests. */
export function createPdfOcr(
  config: OcrConfig,
  options: { transport?: Transport; limits?: Partial<OcrLimits> } = {},
): PdfOcr {
  const limits: OcrLimits = { ...OCR_LIMITS, ...options.limits };
  const transport: Transport =
    options.transport ?? ((url, init) => fetch(url, init));
  const queue = new PQueue({ concurrency: limits.maxConcurrent });
  /** L'état du refus définitif (401, 403) qui a arrêté l'OCR ; `undefined` tant qu'il tourne. */
  let stoppedBy: number | undefined;

  const call = async (
    bytes: Uint8Array,
    total: number,
    signal: AbortSignal,
  ): Promise<PdfExtraction> => {
    // Journalisé ici sauf si le délai est échu : l'appelant le dit alors, une fois (« timeout »).
    const failed = (
      why: { cause: string } | { status: number },
    ): PdfExtraction => {
      if (!signal.aborted)
        console.warn(JSON.stringify({ type: "pdf-ocr-failed", ...why }));
      return { ok: false, reason: "ocr-failed" };
    };
    // Arrêté pendant que l'appel attendait dans la file : il ne part pas.
    if (stoppedBy !== undefined) return stopped();
    const asked = Math.min(total, limits.maxPages);
    let response: Response;
    try {
      response = await transport(`${config.baseUrl}/ocr`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          document: {
            type: "document_url",
            document_url: `data:application/pdf;base64,${Buffer.from(bytes).toString("base64")}`,
          },
          pages: Array.from({ length: asked }, (_, page) => page),
          include_image_base64: false,
        }),
        signal,
        // Un document ne suit jamais une redirection vers une adresse que l'exploitant n'a pas écrite.
        redirect: "error",
      });
    } catch {
      return failed({ cause: "request" });
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (DEFINITIVE_REFUSALS.has(response.status)) {
        if (stoppedBy === undefined) {
          stoppedBy = response.status;
          console.warn(
            JSON.stringify({
              type: "pdf-ocr-stopped",
              status: response.status,
            }),
          );
        }
        return stopped();
      }
      return failed({ status: response.status });
    }
    let answer: unknown;
    try {
      const body = await bodyAtMost(response, limits.maxResponseBytes);
      if (body === null) return failed({ cause: "size" });
      answer = JSON.parse(body);
    } catch {
      return failed({ cause: "response" });
    }
    const pages = pagesOf(answer);
    if (pages === null) return failed({ cause: "shape" });
    return textOf(pages, total, asked, limits);
  };

  /** Par personne : ses appels en cours ou en attente, et le dernier, derrière lequel passer. */
  const lanes = new Map<string, { pending: number; tail: Promise<unknown> }>();
  /** Escouade (#389) : les appels qui attendent derrière la tête de leur voie, toutes voies. */
  let waitingInLanes = 0;

  const enqueue = async (
    bytes: Uint8Array,
    pages: number,
    signal: AbortSignal,
  ): Promise<PdfExtraction> => {
    if (queue.size >= limits.maxWaiting) return { ok: false, reason: "busy" };
    let started = false;
    try {
      const outcome = await queue.add(
        () => {
          started = true;
          return call(bytes, pages, signal);
        },
        { signal },
      );
      return outcome ?? { ok: false, reason: "ocr-failed" };
    } catch {
      // Échu pendant l'appel : coupé. Échu dans la file : rien n'est parti, la personne peut réessayer.
      console.warn(
        JSON.stringify({
          type: "pdf-ocr-failed",
          cause: started ? "timeout" : "waited",
        }),
      );
      return started
        ? { ok: false, reason: "ocr-failed" }
        : { ok: false, reason: "busy" };
    }
  };

  return async (bytes, pages, reader) => {
    // Avant tout envoi, et quel que soit l'appelant : la taille, la signature, un nombre de pages.
    if (bytes.byteLength > limits.maxBytes)
      return { ok: false, reason: "too-large" };
    if (!hasPdfSignature(bytes)) return { ok: false, reason: "not-pdf" };
    if (!Number.isInteger(pages) || pages < 1)
      return { ok: false, reason: "ocr-failed" };
    if (stoppedBy !== undefined) return stopped();
    /*
     * Le délai court dès maintenant : l'attente, dans la voie de la personne puis dans la file, en
     * fait partie. Échu pendant l'attente, la file retire l'appel avant tout envoi ; échu pendant
     * l'appel, elle rend la main sans attendre sa fin (`signal` de p-queue), et la requête vers le
     * service est coupée par le même signal. Un appel de la voie attend le précédent, qui rend la
     * main au plus tard à son propre délai, échu avant le sien.
     */
    const signal = AbortSignal.timeout(limits.timeoutMs);
    if (reader === undefined) return enqueue(bytes, pages, signal);
    const lane = lanes.get(reader) ?? { pending: 0, tail: Promise.resolve() };
    if (lane.pending >= limits.maxPerReader)
      return { ok: false, reason: "busy" };
    /*
     * Escouade (#389) : un appel qui arrive derrière un autre de sa voie l'attend hors de la file
     * commune, et ceux-là ont un plafond pour l'instance (`maxWaitingInLanes`), comme dans la
     * lecture sur place (#350). La tête d'une voie n'y compte pas. Il quitte ce compte quand son
     * tour vient, avant d'entrer dans la file commune, que son délai soit échu ou non :
     * `lane.tail` ne rejette jamais, ce tour vient toujours, et l'appelant tient le PDF jusque-là.
     */
    const behind = lane.pending > 0;
    if (behind && waitingInLanes >= limits.maxWaitingInLanes)
      return { ok: false, reason: "busy" };
    lane.pending++;
    lanes.set(reader, lane);
    if (behind) waitingInLanes++;
    const turn = lane.tail.then(() => {
      if (behind) waitingInLanes--;
      return enqueue(bytes, pages, signal);
    });
    lane.tail = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      lane.pending--;
      if (lane.pending === 0) lanes.delete(reader);
    }
  };
}
