// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Lire le texte d'un PDF, dans le conteneur, sans rien envoyer nulle part.
 *
 * `extractPdfText` est la seule porte : les pièces jointes des conversations s'en servent, et le
 * `read_file` du connecteur Microsoft 365 pourra s'en servir de la même façon (il reçoit des octets,
 * il rend du texte ou une raison de refus). Rien ici ne dépend d'une conversation ni d'une base.
 *
 * BIBLIOTHÈQUE : unpdf 2.2.3 (MIT), qui embarque pdf.js 6.5.438 de Mozilla (Apache-2.0) dans une
 * version « serverless » sans dépendance. Retenue contre :
 *  - `pdfjs-dist`, le même pdf.js, mais 66 Mo installés et un binaire natif (`@napi-rs/canvas`)
 *    chargé dès l'import, qui coûtait 1,2 s et ajoutait du code natif là où on n'en veut pas ;
 *  - `pdftotext` (poppler) : du C++ qui analyse un format hostile (la famille de failles JBIG2 et
 *    consorts), sous GPL, et un paquet système de plus dans l'image, la CI et chaque poste.
 * pdf.js est en JavaScript : une faille y donne au pire un déni de service, que les plafonds
 * ci-dessous bornent, pas une corruption de mémoire. Le revers : un correctif de pdf.js n'arrive ici
 * qu'une fois repris par unpdf, d'où la version épinglée et sa mise à jour suivie par Renovate.
 * Licences : unpdf MIT, pdf.js Apache-2.0, décodeurs JBIG2 et OpenJPEG embarqués BSD (jamais appelés
 * ici : on ne décode aucune image) ; toutes compatibles avec l'EUPL-1.2, voir NOTICE.
 *
 * ISOLEMENT. L'analyse tourne dans un processus enfant (`pdf-text-child.ts`) :
 *  - lancé sans variable d'environnement, sans `.env`, sans installation automatique de Bun
 *    (`--no-install`, sans quoi un module manquant déclencherait un appel au registre npm), et sans
 *    shell : la commande est une liste d'arguments, le PDF passe par l'entrée standard ;
 *  - tué au bout de `timeoutMs` ;
 *  - tué si sa mémoire résidente dépasse `maxMemoryBytes`. Le plafond est tenu par le PARENT, qui
 *    relève la mémoire de l'enfant toutes les 50 ms (`/proc/<pid>/status` sous Linux, `ps` ailleurs)
 *    et le tue au-delà. Ce n'est pas une limite du noyau : `RLIMIT_AS` ne marche pas avec le moteur
 *    de Bun, qui réserve d'emblée de très grandes plages virtuelles. Entre deux relevés, l'enfant peut
 *    dépasser un peu ; c'est pourquoi il se désigne aussi au noyau comme premier à tuer ;
 *  - dont la sortie est bornée, et dont le résultat est revérifié ici (forme, longueur) ;
 *  - à raison de `maxConcurrent` à la fois, `maxWaiting` en file au plus : au-delà, on répond
 *    « réessayez » plutôt que d'empiler des PDF que personne n'attendra.
 */
import { dirname, join } from "node:path";
import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_PDF_BYTES,
} from "@openbot/shared/attachments";
import PQueue from "p-queue";
import { hasPdfSignature } from "../channels/attachment-mime";

/** Les limites de lecture d'un PDF, écrites une fois. */
export type PdfLimits = {
  /** Taille du fichier. La même que celle d'une pièce jointe PDF. */
  maxBytes: number;
  /** Pages lues au plus ; les suivantes sont ignorées, et le modèle en est averti. */
  maxPages: number;
  /** Caractères rendus au plus, marques de page comprises : la limite d'une pièce jointe texte. */
  maxCharacters: number;
  /** Délai de la lecture complète, démarrage du processus compris. */
  timeoutMs: number;
  /** Mémoire résidente de l'enfant au-delà de laquelle il est tué. */
  maxMemoryBytes: number;
  /** Lectures simultanées. */
  maxConcurrent: number;
  /** Lectures en attente au-delà desquelles on refuse (« réessayez »). */
  maxWaiting: number;
};

/**
 * LES LIMITES CHOISIES.
 *
 * - 8 Mo : celle d'une image, voir `MAX_PDF_BYTES` dans `shared/attachments.ts`.
 * - 300 pages : bien plus que ce que 120 000 caractères couvrent pour un document écrit (une page
 *   pleine fait 2 000 à 4 000 caractères, on s'arrête donc vers la 40e) ; la limite ne sert qu'à
 *   borner le temps passé sur un PDF de pages vides ou presque.
 * - 120 000 caractères : la même que pour un fichier texte, environ 30 000 jetons.
 * - 20 s : un PDF texte de 8 Mo se lit en une à deux secondes ; au-delà, c'est un PDF fait pour
 *   occuper la machine.
 * - 512 Mo : Bun seul en prend une cinquantaine ; pdf.js reste sous 200 Mo pour un PDF de 8 Mo, même
 *   chargé de dessins vectoriels. Deux lectures simultanées, soit 1 Go au pire.
 * - 2 lectures à la fois, 16 en attente : de quoi absorber huit PDF joints d'un coup par deux
 *   personnes, sans laisser une rafale occuper tous les processeurs.
 */
export const PDF_LIMITS: Readonly<PdfLimits> = Object.freeze({
  maxBytes: MAX_PDF_BYTES,
  maxPages: 300,
  maxCharacters: MAX_EXTRACTED_CHARACTERS,
  timeoutMs: 20_000,
  maxMemoryBytes: 512 * 1024 * 1024,
  maxConcurrent: 2,
  maxWaiting: 16,
});

/** Le texte lu, avec ce qu'il faut pour dire au modèle ce qui manque. */
export type PdfText = {
  /** Le texte, page par page, chaque page précédée de « [Page N sur M] ». */
  text: string;
  pages: number;
  pagesRead: number;
  /** `false` si tout a été lu ; sinon ce qui a arrêté la lecture. */
  truncated: false | "pages" | "characters";
};

export type PdfRefusal =
  | "not-pdf"
  | "too-large"
  | "scanned"
  | "encrypted"
  | "protected"
  | "malformed"
  | "timeout"
  | "memory"
  | "busy"
  | "failed";

export type PdfExtraction =
  | { ok: true; value: PdfText }
  | { ok: false; reason: PdfRefusal };

const CHILD_SCRIPT = join(import.meta.dir, "pdf-text-child.ts");

/**
 * La sortie de l'enfant au plus : chaque caractère prend au plus 6 octets une fois échappé en JSON,
 * plus l'enveloppe. Au-delà, l'enfant ne fait pas ce qu'on attend de lui et il est tué.
 */
function outputCeiling(limits: PdfLimits): number {
  return limits.maxCharacters * 6 + 4096;
}

const MEMORY_POLL_MS = 50;
const VM_RSS = /^VmRSS:\s+(\d+)\s+kB/m;

/** Mémoire résidente d'un processus, en octets, ou `null` si elle ne peut être lue. */
async function residentBytes(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    try {
      const status = await Bun.file(`/proc/${pid}/status`).text();
      const match = status.match(VM_RSS);
      return match ? Number(match[1]) * 1024 : null;
    } catch {
      return null;
    }
  }
  try {
    const ps = Bun.spawn(["/bin/ps", "-o", "rss=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
    });
    const out = await new Response(ps.stdout).text();
    await ps.exited;
    const kilobytes = Number.parseInt(out.trim(), 10);
    return Number.isFinite(kilobytes) ? kilobytes * 1024 : null;
  } catch {
    return null;
  }
}

function isPdfText(value: unknown, limits: PdfLimits): value is PdfText {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.text === "string" &&
    v.text.length <= limits.maxCharacters &&
    typeof v.pages === "number" &&
    Number.isInteger(v.pages) &&
    typeof v.pagesRead === "number" &&
    Number.isInteger(v.pagesRead) &&
    v.pagesRead >= 1 &&
    v.pagesRead <= Math.min(v.pages, limits.maxPages) &&
    (v.truncated === false ||
      v.truncated === "pages" ||
      v.truncated === "characters")
  );
}

const CHILD_REFUSALS: ReadonlySet<string> = new Set([
  "encrypted",
  "protected",
  "malformed",
  "scanned",
]);

/**
 * Lance un enfant sur un PDF et attend sa réponse, sous délai et plafond de mémoire.
 *
 * `childScript` n'est un paramètre que pour les tests, qui y mettent un enfant qui ne répond jamais
 * ou qui gonfle sans fin, afin de vérifier que le parent le tue bien. Ce n'est ni une variable
 * d'environnement ni un réglage : rien en production ne peut le changer.
 */
async function runChild(
  bytes: Uint8Array,
  limits: PdfLimits,
  childScript: string,
): Promise<PdfExtraction> {
  const child = Bun.spawn(
    [
      process.execPath,
      "--smol",
      "--no-env-file",
      "--no-install",
      childScript,
      JSON.stringify({
        maxPages: limits.maxPages,
        maxCharacters: limits.maxCharacters,
      }),
    ],
    {
      cwd: dirname(childScript),
      env: {},
      stdin: bytes,
      stdout: "pipe",
      stderr: "ignore",
    },
  );

  let killedFor: "timeout" | "memory" | "failed" | null = null;
  const kill = (reason: "timeout" | "memory" | "failed") => {
    if (killedFor === null) killedFor = reason;
    child.kill("SIGKILL");
  };

  const timer = setTimeout(() => kill("timeout"), limits.timeoutMs);
  let polling = false;
  const watchdog = setInterval(async () => {
    if (polling || killedFor !== null) return;
    polling = true;
    try {
      const resident = await residentBytes(child.pid);
      if (resident !== null && resident > limits.maxMemoryBytes) {
        kill("memory");
      }
    } finally {
      polling = false;
    }
  }, MEMORY_POLL_MS);

  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    const reader = child.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > outputCeiling(limits)) {
        kill("failed");
        break;
      }
      chunks.push(value);
    }
    await child.exited;
  } finally {
    clearTimeout(timer);
    clearInterval(watchdog);
  }

  if (killedFor !== null) return { ok: false, reason: killedFor };
  if (child.exitCode !== 0) return { ok: false, reason: "failed" };

  let answer: unknown;
  try {
    answer = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return { ok: false, reason: "failed" };
  }
  if (typeof answer !== "object" || answer === null) {
    return { ok: false, reason: "failed" };
  }
  const reply = answer as Record<string, unknown>;
  if (
    reply.ok === false &&
    typeof reply.reason === "string" &&
    CHILD_REFUSALS.has(reply.reason)
  ) {
    return { ok: false, reason: reply.reason as PdfRefusal };
  }
  if (reply.ok === true) {
    const value = {
      text: reply.text,
      pages: reply.pages,
      pagesRead: reply.pagesRead,
      truncated: reply.truncated,
    };
    if (isPdfText(value, limits)) return { ok: true, value };
  }
  return { ok: false, reason: "failed" };
}

/**
 * Ce qu'un appelant peut resserrer pour un seul appel, jamais élargir. Le connecteur Microsoft 365
 * demande moins de caractères, pour que le texte tienne dans un résultat d'outil.
 */
export type PdfReadOptions = { maxCharacters?: number };

export type PdfExtractor = (
  bytes: Uint8Array,
  options?: PdfReadOptions,
) => Promise<PdfExtraction>;

/**
 * Un lecteur de PDF avec sa propre file d'attente. La production n'en a qu'un, `extractPdfText` ;
 * les tests en créent avec des limites resserrées.
 */
export function createPdfExtractor(
  overrides: Partial<PdfLimits> = {},
  childScript: string = CHILD_SCRIPT,
): PdfExtractor {
  const limits: PdfLimits = { ...PDF_LIMITS, ...overrides };
  const queue = new PQueue({ concurrency: limits.maxConcurrent });

  return async (bytes, options = {}) => {
    const asked = options.maxCharacters;
    const call: PdfLimits = {
      ...limits,
      maxCharacters:
        typeof asked === "number" && Number.isInteger(asked) && asked > 0
          ? Math.min(limits.maxCharacters, asked)
          : limits.maxCharacters,
    };
    // Avant toute analyse, et dans cet ordre : la taille d'abord, puis la signature. Le serveur l'a
    // déjà vérifiée à l'arrivée du fichier ; un autre appelant (un connecteur) ne l'a peut-être pas.
    if (bytes.byteLength > limits.maxBytes) {
      return { ok: false, reason: "too-large" };
    }
    if (!hasPdfSignature(bytes)) return { ok: false, reason: "not-pdf" };
    if (queue.size >= limits.maxWaiting) return { ok: false, reason: "busy" };
    const outcome = await queue.add(() => runChild(bytes, call, childScript));
    return outcome ?? { ok: false, reason: "failed" };
  };
}

/** Le lecteur de PDF du serveur. */
export const extractPdfText: PdfExtractor = createPdfExtractor();

/**
 * La note de coupe, ajoutée par l'appelant APRÈS l'enveloppe des contenus non fiables : elle vient de
 * nous, pas du PDF. Vide si tout a été lu.
 */
export function pdfCutNote(
  read: PdfText,
  limits: Pick<PdfLimits, "maxCharacters"> = PDF_LIMITS,
): string {
  if (read.truncated === "characters") {
    return `[PDF coupé : lu jusqu'à la page ${read.pagesRead} sur ${read.pages}, limite de ${limits.maxCharacters} caractères atteinte. La suite du document n'a pas été lue.]`;
  }
  if (read.truncated === "pages") {
    return `[PDF coupé : seules les ${read.pagesRead} premières pages sur ${read.pages} ont été lues.]`;
  }
  return "";
}

/**
 * La phrase rendue au MODÈLE quand le PDF vient d'un connecteur (un fichier OneDrive ou SharePoint
 * lu par `read_file`). Même cause que pour un PDF joint, mais rien à « joindre à nouveau » : le
 * modèle doit dire à la personne ce qui s'est passé plutôt que d'inventer le contenu.
 */
export function pdfFileRefusal(reason: PdfRefusal, name: string): string {
  const file = `« ${name} »`;
  const cause: Record<PdfRefusal, string> = {
    "too-large": `${file} dépasse la limite de ${Math.round(PDF_LIMITS.maxBytes / (1024 * 1024))} Mo pour un PDF : il n'a pas été lu.`,
    "not-pdf": `${file} n'est pas un PDF : son contenu ne commence pas par l'en-tête d'un PDF, il n'a pas été lu.`,
    scanned: `${file} : ce PDF ne contient que des images, sans texte à lire (c'est souvent un document scanné). La lecture du texte dans les images n'est pas disponible.`,
    encrypted: `${file} : ce PDF est protégé par un mot de passe et ne peut pas être lu.`,
    protected: `${file} : l'auteur de ce PDF en a interdit la copie du texte, et Escouade respecte cette restriction.`,
    malformed: `${file} : ce PDF est endommagé ou mal formé, il n'a pas pu être lu.`,
    timeout: `${file} : la lecture de ce PDF a pris plus de ${Math.round(PDF_LIMITS.timeoutMs / 1000)} secondes et a été arrêtée.`,
    memory: `${file} : ce PDF demande trop de mémoire pour être lu, sa lecture a été arrêtée.`,
    busy: `${file} n'a pas pu être lu pour l'instant : trop de PDF sont en cours de lecture.`,
    failed: `${file} n'a pas pu être lu.`,
  };
  return `${cause[reason]} ${reason === "busy" ? "Réessayez dans un instant." : "Dites-le à la personne plutôt que de répondre sur son contenu."}`;
}

/** La phrase dite à la personne qui joint le PDF, en français, nommant le fichier. */
export function pdfRefusalMessage(reason: PdfRefusal, name: string): string {
  const file = `« ${name} »`;
  switch (reason) {
    case "too-large":
      return `${file} dépasse la limite de ${Math.round(PDF_LIMITS.maxBytes / (1024 * 1024))} Mo pour un PDF. Enregistrez-le en taille réduite ou découpez-le, puis joignez-le à nouveau.`;
    case "not-pdf":
      return `${file} n'est pas un PDF : son contenu ne commence pas par l'en-tête d'un PDF. Ouvrez-le et enregistrez-le en PDF, puis joignez-le à nouveau.`;
    case "scanned":
      return `${file} : ce PDF ne contient que des images, sans texte à lire. C'est souvent un document scanné. Joignez plutôt la version d'origine, exportée en PDF depuis son logiciel : la lecture du texte dans les images n'est pas disponible.`;
    case "encrypted":
      return `${file} : ce PDF est protégé par un mot de passe et ne peut pas être lu. Enregistrez-en une copie sans mot de passe, puis joignez-la.`;
    case "protected":
      return `${file} : l'auteur de ce PDF en a interdit la copie du texte, et Escouade respecte cette restriction. Demandez une version sans restriction.`;
    case "malformed":
      return `${file} : ce PDF est endommagé ou mal formé, il n'a pas pu être lu. Ouvrez-le, enregistrez-le à nouveau en PDF, puis joignez-le.`;
    case "timeout":
      return `${file} : la lecture de ce PDF a pris trop de temps (plus de ${Math.round(PDF_LIMITS.timeoutMs / 1000)} secondes) et a été arrêtée. Découpez-le en plusieurs fichiers, puis joignez-les.`;
    case "memory":
      return `${file} : ce PDF demande trop de mémoire pour être lu, sa lecture a été arrêtée. Découpez-le ou enregistrez-le en taille réduite, puis joignez-le à nouveau.`;
    case "busy":
      return `Trop de PDF sont en cours de lecture. Réessayez de joindre ${file} dans un instant.`;
    case "failed":
      return `${file} n'a pas pu être lu. Réessayez ; si cela recommence, le PDF est sans doute endommagé.`;
  }
}
