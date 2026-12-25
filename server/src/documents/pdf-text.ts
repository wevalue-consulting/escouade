// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Lire le texte d'un PDF, dans le conteneur, sans rien envoyer nulle part.
 *
 * `extractPdfText` est la seule porte : les pièces jointes des conversations s'en servent, et le
 * `read_file` du connecteur Microsoft 365 aussi (il reçoit des octets, il rend du texte ou une raison
 * de refus). Rien ici ne dépend d'une conversation ni d'une base.
 *
 * BIBLIOTHÈQUE : unpdf 2.2.3 (MIT), qui embarque pdf.js 6.5.438 de Mozilla (Apache-2.0) dans une
 * version « serverless » sans dépendance. Retenue contre :
 *  - `pdfjs-dist`, le même pdf.js, mais 66 Mo installés et un binaire natif (`@napi-rs/canvas`)
 *    chargé dès l'import, qui coûtait 1,2 s et ajoutait du code natif là où on n'en veut pas ;
 *  - `pdftotext` (poppler) : du C++ qui analyse un format hostile (la famille de failles JBIG2 et
 *    consorts), sous GPL, et un paquet système de plus dans l'image, la CI et chaque poste.
 * pdf.js est en JavaScript : une faille n'y corrompt pas la mémoire, mais elle peut donner
 * l'exécution de JavaScript, pas seulement un déni de service. CVE-2024-4367 (pdf.js avant 4.2.67)
 * le faisait, par le code qu'il compilait à partir d'une police. pdf.js 6 n'a plus ce chemin : il ne
 * compile plus rien (pas d'`eval`, voir l'en-tête de `pdf-text-child.ts`). Ce qui suit borne ce
 * qu'une telle faille atteindrait ; sous Linux, le noyau la borne aussi (#609). Le revers : un
 * correctif de pdf.js n'arrive ici qu'une fois repris par unpdf, d'où la version épinglée et sa mise
 * à jour suivie par Renovate.
 * Licences : unpdf MIT, pdf.js Apache-2.0, décodeurs JBIG2 et OpenJPEG embarqués BSD (jamais appelés
 * ici : on ne décode aucune image) ; toutes compatibles avec l'EUPL-1.2. Leurs textes sont livrés
 * avec le paquet, dans `unpdf/dist/licenses`.
 *
 * ISOLEMENT. L'analyse tourne dans un processus enfant (`pdf-text-child.ts`), du même utilisateur
 * et dans le même conteneur que le serveur. Sous Linux, l'enfant s'isole lui-même par le noyau avant
 * de lire (#609, Landlock et seccomp, `kernel-sandbox.ts`) : ni réseau, ni programme lancé, ni fichier
 * du serveur, ni écriture (voir l'en-tête de l'enfant). Ce qui suit borne ses ressources et ne lui
 * confie aucun secret. Il est :
 *  - lancé sans les variables d'environnement du serveur (sa seule variable : `DO_NOT_TRACK=1`, voir
 *    `runChild`), sans `.env`, sans installation automatique de Bun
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
 *    « réessayez » plutôt que d'empiler des PDF que personne n'attendra. Et une seule place à la
 *    fois par voie dans cette file (`maxPerReader`, voir `PDF_LIMITS`), pour qu'aucune personne ne
 *    la remplisse seule ; les PDF qui attendent derrière la tête de leur voie ont leur propre
 *    plafond pour l'instance (`maxWaitingInLanes`, #350).
 */

import { dirname, join } from "node:path";
import { domainToASCII, domainToUnicode } from "node:url";
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OCR_PAGES,
  MAX_PDF_BYTES,
} from "@openbot/shared/attachments";
import {
  type PersonError,
  type PersonMessageCode,
  personError,
  personMessageText,
} from "@openbot/shared/person-messages";
import { productName } from "@openbot/shared/product-name";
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
  /**
   * Lectures d'une même voie (`reader`) en cours ou en attente au plus, au-delà desquelles on
   * refuse. Une voie n'occupe jamais qu'une place à la fois dans la file commune : ses autres PDF
   * attendent derrière le premier.
   */
  maxPerReader: number;
  /**
   * Escouade (#350) : PDF qui attendent derrière la tête de leur voie, toutes voies confondues, au
   * plus ; au-delà, on refuse (« réessayez »). La tête d'une voie n'y compte pas.
   */
  maxWaitingInLanes: number;
};

/**
 * LES LIMITES CHOISIES.
 *
 * - 8 Mo : celle d'une image, voir `MAX_PDF_BYTES` dans `shared/attachments.ts`.
 * - 300 pages : bien plus que ce que 120 000 caractères couvrent pour un document écrit (une page
 *   pleine fait 2 000 à 4 000 caractères, on s'arrête donc entre la 30e et la 60e) ; la limite ne sert qu'à
 *   borner le temps passé sur un PDF de pages vides ou presque.
 * - 120 000 caractères : la même que pour un fichier texte, environ 30 000 jetons.
 * - 20 s : un PDF texte de 8 Mo se lit en une à deux secondes ; au-delà, c'est un PDF fait pour
 *   occuper la machine.
 * - 512 Mo : Bun seul en prend une cinquantaine ; pdf.js reste sous 200 Mo pour un PDF de 8 Mo, même
 *   chargé de dessins vectoriels. Deux lectures simultanées, soit 1 Go au pire.
 * - 2 lectures à la fois, 16 en attente : sans laisser une rafale occuper tous les processeurs.
 * - Une place à la fois par voie dans cette file, et 8 lectures d'une même voie au plus (les huit
 *   pièces jointes d'un message, que le composeur envoie d'un coup) : ses PDF sont lus l'un après
 *   l'autre. Sans cela, une seule personne qui joint des PDF lents remplissait les deux créneaux et
 *   les seize places, et tout le monde recevait « réessayez » pendant vingt secondes. L'appelant
 *   nomme la voie (`reader`), et c'est toujours l'identifiant de la personne : à l'envoi d'une
 *   pièce jointe, à la relecture de l'historique par un tour, et dans `read_file` (que le transport
 *   des connecteurs lui passe). Une personne n'a donc qu'une voie, que ses envois, ses tours lancés
 *   en parallèle dans plusieurs conversations et ses lectures de OneDrive se partagent. Un appel qui
 *   ne nomme pas de voie (un test) passe directement dans la file commune.
 *
 * OÙ SE COMPTENT LES PDF QUI ATTENDENT DANS LA VOIE D'UNE PERSONNE (#317) : dans sa voie, parmi ses
 * `maxPerReader`, et pas parmi les `maxWaiting` places de la file commune. La file commune ne voit
 * que la tête de chaque voie : une place au plus par personne. C'est voulu. Les compter dans la file
 * commune rendrait à une personne qui envoie huit PDF le pouvoir de la remplir seule, ce que la voie
 * a été faite pour empêcher, et changerait les limites que l'on vient d'écrire.
 *
 * LEUR PLAFOND POUR L'INSTANCE (#350) : 32 PDF au plus attendent derrière la tête de leur
 * voie, toutes voies confondues (`maxWaitingInLanes`). Chacun est tenu en mémoire par son
 * appelant, 8 Mo au plus. Sans ce plafond, seules la file commune et les voies les bornaient : une
 * voie n'a de PDF en attente que si sa tête est dans la file commune (une tête refusée fait refuser
 * ceux qui la suivent), soit 18 têtes (2 en lecture, 16 en attente) suivies chacune de 7 PDF.
 * Le pire cas compte aussi ces têtes, que leurs appelants tiennent de même (#404) :
 * - sans ce plafond, 18 + 18 × 7 = 144 PDF, 1 152 Mo ;
 * - avec lui, 18 + 32 = 50 PDF, 400 Mo.
 * 32, c'est quatre personnes qui joignent chacune huit PDF au même moment sans refus
 * (4 × 7 = 28). La tête d'une voie n'y compte pas : le premier PDF d'une personne n'est jamais
 * refusé par ce plafond, seulement par la file commune, comme avant ; sinon quelques personnes
 * chargées de PDF fermeraient la porte à tout le monde, ce
 * que les voies ont été faites pour empêcher. La messagerie n'y pèse presque pas : elle tient sa
 * place de lecture jusqu'à la fin du PDF (quatre pour l'instance, une par personne,
 * `plugins/messagerie-lectures.ts`), elle n'en met donc jamais plus d'un par personne dans une
 * voie.
 */
export const PDF_LIMITS: Readonly<PdfLimits> = Object.freeze({
  maxBytes: MAX_PDF_BYTES,
  maxPages: 300,
  maxCharacters: MAX_EXTRACTED_CHARACTERS,
  timeoutMs: 20_000,
  maxMemoryBytes: 512 * 1024 * 1024,
  maxConcurrent: 2,
  maxWaiting: 16,
  maxPerReader: MAX_ATTACHMENTS_PER_MESSAGE,
  maxWaitingInLanes: 32,
});

/** Le texte lu, avec ce qu'il faut pour dire au modèle ce qui manque. */
export type PdfText = {
  /** Le texte, page par page, chaque page précédée de « [Page N sur M] ». */
  text: string;
  pages: number;
  pagesRead: number;
  /** `false` si tout a été lu ; sinon ce qui a arrêté la lecture. */
  truncated: false | "pages" | "characters";
  /**
   * Escouade (#1591) : les pages lues qui n'ont donné aucun texte, en ordre croissant. Une page faite
   * d'une image seule (un scan glissé dans un document tapé), une page blanche, ou une page que
   * pdf.js n'a pas pu lire : sa marque « [Page N sur M] » arrive seule au modèle, et
   * {@link pdfCutNote} dit qu'elle n'a pas été lue. Absente quand l'OCR a lu le PDF.
   */
  pagesWithoutText?: readonly number[];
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
  | "failed"
  /**
   * Escouade (#609) : l'enfant n'a pas pu s'isoler par le noyau (Landlock ou seccomp manque, voir
   * `kernel-sandbox.ts`) et s'est arrêté sans rien lire. Ce n'est pas le fichier, c'est l'hôte :
   * chaque document échouera de même tant qu'un administrateur ne l'a pas réglé.
   */
  | "unconfined"
  /** Escouade (#108) : un PDF scanné que l'OCR n'a pas pu lire (refus, délai, réponse illisible). */
  | "ocr-failed"
  /** Escouade (#108) : un PDF scanné où l'OCR n'a trouvé aucun texte. */
  | "ocr-empty"
  /**
   * Escouade (#108) : un PDF scanné que l'OCR, posé, ne reçoit pas : la lecture sur place n'a pas lu
   * chaque page (plus de `maxPages` pages, ou une page illisible), et ne peut donc pas dire qu'il n'a
   * aucun texte. Rien ne part. Sans OCR posé, le même PDF reste `scanned`, la phrase de #40.
   */
  | "ocr-not-sent"
  /**
   * Escouade (#108) : un PDF scanné, l'OCR posé mais arrêté par un refus définitif du service (401,
   * 403) jusqu'au redémarrage du serveur. Rien ne part. Ni le fichier ni la personne n'y peuvent rien.
   */
  | "ocr-stopped";

export type PdfExtraction =
  | { ok: true; value: PdfText }
  | {
      ok: false;
      reason: PdfRefusal;
      /**
       * Escouade (#108) : pour un PDF scanné dont chaque page a été lue, sans erreur, son nombre de
       * pages, que l'OCR ne dépasse pas. C'est ce qui ouvre l'OCR. Absent pour un PDF de plus de
       * `maxPages` pages ou dont une page n'a pas pu être lue, et pour tout autre refus.
       */
      pages?: number;
    };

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

/**
 * Mémoire résidente d'un processus, en octets, ou `null` si elle ne peut être lue. Escouade (#571) :
 * exportée pour le lecteur des documents de bureau (`office-text.ts`), qui tient le même plafond.
 */
export async function residentBytes(pid: number): Promise<number | null> {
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
      v.truncated === "characters") &&
    (v.pagesWithoutText === undefined ||
      pagesWithoutTextFit(v.pagesWithoutText, v.pagesRead))
  );
}

/**
 * Escouade (#1591) : une liste de pages sans texte que l'enfant a le droit de donner : des numéros de
 * pages lues, en ordre strictement croissant, et au moins une page lue qui a du texte (sinon le PDF
 * est refusé comme scanné, il n'arrive pas ici).
 */
function pagesWithoutTextFit(value: unknown, pagesRead: number): boolean {
  if (!Array.isArray(value) || value.length >= pagesRead) return false;
  let previous = 0;
  for (const page of value) {
    if (!Number.isInteger(page) || page <= previous || page > pagesRead)
      return false;
    previous = page;
  }
  return true;
}

/**
 * Les caractères de contrôle qui deviennent U+FFFD : C0 sauf la tabulation, LF et CR ; DEL et C1
 * sauf NEL (U+0085), une fin de ligne (#335). Voir `cleanText`.
 */
const CONTROLES =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: les remplacer est le but.
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u0084\u0086-\u009f]/g;

/**
 * Les caractères invisibles qui partent : les caractères de format (`\p{Cf}`, #111) et les
 * ignorables par défaut (`\p{Default_Ignorable_Code_Point}`, #359). Sauf ceux dont une écriture a
 * besoin (trait d'union conditionnel, ZWNJ, ZWJ), et sauf les sélecteurs de variante, que
 * {@link SELECTEURS} trie ensuite. Voir `cleanText`.
 */
const INVISIBLES =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: la classe vise les sélecteurs eux-mêmes, un par un.
  /(?![\u00AD\u200C\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/**
 * Une suite de sélecteurs de variante (U+FE00 à U+FE0F, U+E0100 à U+E01EF), avec le caractère qui
 * la précède quand il y en a un : voir {@link selecteurGarde}.
 */
const SELECTEURS =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: la classe vise les sélecteurs eux-mêmes, un par un.
  /([^\uFE00-\uFE0F\u{E0100}-\u{E01EF}]?)([\uFE00-\uFE0F\u{E0100}-\u{E01EF}]+)/gu;

/**
 * Le seul sélecteur de variante qu'une suite peut garder, juste après `base` (#335) : VS15 ou VS16
 * (U+FE0E, U+FE0F) après un caractère qui a une forme emoji (`\p{Emoji}` : ❤, 1, ©…), ou un
 * sélecteur idéographique (U+E0100 à U+E01EF) après un idéogramme (`\p{Ideographic}`). Aucun autre :
 * ni VS1 à VS14 (U+FE00 à U+FE0D), ni un sélecteur en tête, après une espace ou après un autre
 * sélecteur.
 */
function selecteurGarde(base: string, selecteur: string): boolean {
  const point = selecteur.codePointAt(0) ?? 0;
  if (point === 0xfe0e || point === 0xfe0f) return /\p{Emoji}/u.test(base);
  if (point >= 0xe0100) return /\p{Ideographic}/u.test(base);
  return false;
}

/**
 * Le texte tel qu'il peut aller au modèle et en base.
 *
 * pdf.js rend ce que disent les polices du PDF, et c'est l'auteur du PDF qui les écrit : un glyphe
 * nommé `/uniD800` donne une demi-paire UTF-16 isolée, une table ToUnicode qui pointe vers `<0000>`
 * ou `<001B>` un caractère de contrôle. Rien de cela n'est du texte :
 *  - un fournisseur de modèle peut refuser la requête qui porte une demi-paire isolée ;
 *  - Postgres refuse une demi-paire isolée comme un caractère nul dans une colonne `jsonb`, et
 *    `threads.messages`, où le résultat de `read_file` est rangé, ne s'écrirait plus ;
 *  - JSON écrit chaque caractère de contrôle sur six (`\u001b`) : 120 000 caractères de contrôle en
 *    pèseraient 720 000 dans chaque requête au modèle.
 * Chacun devient U+FFFD, un pour un, sauf la tabulation et les fins de ligne. DEL (U+007F) et les
 * contrôles C1 (U+0080 à U+009F) aussi (#335) : JSON ne les échappe pas, mais ils ne se voient pas
 * à l'écran, et U+009B ouvre une séquence de commande de terminal. NEL (U+0085) reste, comme LF et
 * CR : c'est une fin de ligne, que {@link surUneLigne} change en espace et qu'un corps garde.
 *
 * Les caractères de format invisibles (`\p{Cf}`) partent, eux, sans rien laisser (#111). pdf.js 6
 * laisse déjà tomber un glyphe qui n'en dit pas d'autres, mais pas un glyphe qui en dit un à la
 * suite d'une lettre, ce qu'une table ToUnicode peut écrire. Ils ne se voient pas à l'écran, et le
 * modèle les lit : des étiquettes (U+E0000 à U+E007F) écrivent une consigne invisible en toutes
 * lettres, des forçages et des isolats de direction font lire autre chose que ce qu'une personne
 * voit. Ce que lisent les connecteurs de messagerie (IMAP #298, Microsoft 365 #328) et Fichiers,
 * le nom d'une pièce jointe à une conversation et les résultats de SearXNG passent par ici (#335),
 * comme le texte d'un fichier texte joint à une conversation (#359).
 * Restent le trait d'union conditionnel et les liants (ZWJ, ZWNJ), dont certaines écritures ont
 * besoin. Un drapeau de subdivision (Écosse, pays de Galles) est fait d'étiquettes : il devient un
 * drapeau noir (🏴), et c'est voulu.
 *
 * LES IGNORABLES PAR DÉFAUT (#359) partent avec eux : les points qu'Unicode demande de ne pas
 * afficher (`\p{Default_Ignorable_Code_Point}`) sans les ranger tous dans `\p{Cf}`. Ce sont le
 * graphème de liaison (CGJ, U+034F), les remplissages hangul (U+115F, U+1160, U+3164, U+FFA0), les
 * voyelles inhérentes khmères (U+17B4, U+17B5), les sélecteurs mongols (U+180B à U+180D, U+180F),
 * et les points non attribués des plages réservées à l'invisible (U+2065, U+FFF0 à U+FFF8, U+E0000,
 * U+E0002 à U+E001F, U+E0080 à U+E0FFF hors sélecteurs). Répétés, ils écrivaient un message caché
 * sans borne. Ce sont les seuls points que #359 change : un test compare cette règle à celle de
 * #335 sur tout Unicode (`pdf-text.test.ts`). Un sélecteur mongol se perd comme VS1 à VS14 : une
 * variante de glyphe, pas la lettre. Les caractères de format qu'Unicode ne dit pas ignorables
 * (U+0600 à U+0605, U+FFF9 à U+FFFB…) partent comme avant.
 *
 * LES SÉLECTEURS DE VARIANTE (#335) sont invisibles eux aussi (catégorie Mn), et une suite de
 * sélecteurs après un caractère peut porter un message entier, un octet par sélecteur (« emoji
 * smuggling »). Une suite n'en garde qu'un, celui dont une écriture a besoin, juste après son
 * caractère ({@link selecteurGarde}) : VS16 après ❤ (U+2764), VS15 après ☺ (U+263A), un
 * sélecteur idéographique après un idéogramme. Les autres partent : la suite cachée, un sélecteur
 * en tête ou isolé, VS1 à VS14 (une variante de glyphe mathématique ou de compatibilité CJK se
 * perd, pas le caractère). Cette étape vient après le retrait des caractères invisibles : un
 * sélecteur qu'un caractère invisible retiré séparait de son caractère (❤, U+200B, VS16 ; ❤, CGJ,
 * VS16) retrouve sa place, et y reste seul. Un texte nettoyé l'est une fois pour toutes : un second passage ne le
 * change pas, ce dont `dossierDe` de la messagerie a besoin pour reconnaître un nom propre.
 *
 * L'ORDRE COMPTE : les demi-paires deviennent U+FFFD AVANT le retrait. Retirer un caractère de
 * format posé entre deux demi-paires isolées (U+DB40, U+FEFF, U+DC41) les recollerait en une paire
 * bien formée, une étiquette (U+E0041), que `toWellFormed` garderait ensuite. Une fois le texte
 * bien formé, on ne retire que des points de code entiers, et aucune paire ne peut plus se former
 * (revue de la PR 286).
 *
 * Le texte ne fait que raccourcir : le plafond de caractères vérifié juste avant tient toujours.
 */
export function cleanText(text: string): string {
  return text
    .replace(CONTROLES, "�")
    .toWellFormed()
    .replace(INVISIBLES, "")
    .replace(SELECTEURS, (_tout, base: string, suite: string) => {
      const premier = String.fromCodePoint(suite.codePointAt(0) ?? 0);
      return selecteurGarde(base, premier) ? base + premier : base;
    });
}

/**
 * Les fins de ligne : CRLF (une seule), CR, LF, NEL (U+0085), et les séparateurs de ligne et de
 * paragraphe d'Unicode (U+2028, U+2029).
 */
const FINS_DE_LIGNE = /\r\n|[\r\n\u0085\u2028\u2029]/g;

/**
 * Un champ d'une ligne, tel que le modèle le lit et que le registre l'écrit : `cleanText`, puis
 * chaque fin de ligne devient une espace (#310). C'est la règle des champs d'une ligne de la
 * messagerie IMAP, de Microsoft 365 et des noms de Fichiers (#328, #335) : un sujet, un nom, une
 * adresse, un nom de dossier ou de fichier. Sans `trim` : un nom de dossier doit rester tel que le
 * serveur le donne.
 */
export function surUneLigne(texte: string): string {
  return cleanText(texte).replace(FINS_DE_LIGNE, " ");
}

/**
 * Un texte qu'un tiers choisit, cité entre guillemets, ses `"` et `\` échappés comme dans une
 * chaîne d'en-tête de courriel : `"Nom"`. Un nom peut imiter une adresse
 * (`"ceo@entreprise.fr" <pirate@ailleurs>`) ou la fin d'une citation : échappé, son guillemet ne
 * ferme pas la citation, et rien de ce qu'il écrit ne se lit hors d'elle (#335). Sert au nom d'un
 * expéditeur ou d'un destinataire (messagerie) et au nom d'un fichier joint à une conversation. Le
 * texte est déjà passé par `surUneLigne` ou la même règle.
 */
export function entreGuillemets(texte: string): string {
  return `"${texte.replace(/["\\]/g, "\\$&")}"`;
}

/**
 * Ce que le modèle lit à la place d'une adresse de courriel qui n'en est pas une (#358) : une phrase
 * fixe, qui ne recopie rien de l'adresse.
 */
export const ADRESSE_ILLISIBLE = "(unreadable address)";

/**
 * Une partie locale en points et caractères d'atome (RFC 5322, 3.2.3), ASCII, sans `&`, `` ` `` ni
 * `!` : les deux premiers ouvrent quelque chose en Markdown, et micromark, l'analyseur de
 * l'interface, ne fait pas de lien automatique d'une adresse qui porte le troisième (la route
 * d'UUCP, que `estAdresseNue` refuse aussi).
 */
const PARTIE_LOCALE =
  /^[A-Za-z0-9#$%'*+/=?^_{|}~-]+(?:\.[A-Za-z0-9#$%'*+/=?^_{|}~-]+)*$/;

/** Un nom d'hôte ASCII d'au moins deux labels : lettres, chiffres, traits d'union (RFC 1123). */
const DOMAINE_ASCII =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** La plus longue adresse : celle d'un chemin SMTP (RFC 5321, 4.5.3.1.3). */
const MAX_ADRESSE = 254;

/**
 * Une adresse de courriel écrite par un tiers (l'expéditeur, un destinataire, un organisateur), telle
 * que le modèle peut la lire, ou null quand elle n'en est pas une, à marquer {@link ADRESSE_ILLISIBLE}
 * (#358). Le serveur IMAP, imapflow, mailparser et Graph la rendent telle que l'expéditeur l'a écrite
 * (mesuré pour les trois premiers, `docs/guide/rssi.md`) : une partie locale entre guillemets peut
 * porter une phrase, des chevrons, une fausse adresse ; une autre, des caractères invisibles.
 *
 * MARQUÉE, JAMAIS NETTOYÉE NI COUPÉE, SAUF À SES DEUX BOUTS. `trim` y retire ce que JavaScript
 * compte comme espace : l'espace et la tabulation, mais aussi U+FEFF, U+2028, U+00A0 ou U+3000
 * (revue de la PR 366). Rien d'autre n'est retiré. `chef\u200B@ministere.fr` est une autre boîte que
 * `chef@ministere.fr` : nettoyée, elle usurperait la vraie ; coupée, de même. Est donc refusée une
 * adresse qui dépasse {@link MAX_ADRESSE} caractères ou 64 pour sa partie locale, dont la partie
 * locale n'est pas un atome pointé ASCII (guillemets, espaces, commentaire, chevrons, partie locale
 * internationalisée, `&`, `` ` `` ou `!`, qui ne servent pas), ou dont le domaine n'est pas un nom
 * d'hôte d'au moins deux labels (littéral `[127.0.0.1]`, domaine absent, U+FFFD laissé par des
 * octets mal formés). Une adresse que `surUneLigne` changerait (caractère invisible, de contrôle, fin
 * de ligne) l'est par là même : la partie locale est ASCII et visible, et un domaine non ASCII doit
 * faire l'aller et retour ci-dessous, qu'un caractère invisible ou de contrôle ne fait pas. Un
 * contrôle à part le redisait : aucun test ne pouvait échouer sans lui, il a été retiré.
 *
 * LES CARACTÈRES DE CONFUSION. Un domaine internationalisé est montré en ASCII (punycode,
 * `xn--…`), comme un navigateur montre un domaine douteux : `ministеre.fr` écrit avec un `е`
 * cyrillique se lit `xn--…`, et non comme `ministere.fr`. Il doit faire l'aller et retour : un
 * domaine que la conversion changerait autrement qu'en casse (lettres pleine chasse, caractères
 * ignorés par UTS 46) est refusé. Une partie locale internationalisée (RFC 6531) est refusée : il n'y
 * a pas de punycode pour elle, et un `а` cyrillique y imiterait un `a`.
 *
 * Ce qui reste est inerte en Markdown : écrite entre `<…>`, elle est un lien `mailto:` vers elle-même,
 * qui montre l'adresse exacte (CommonMark ne lit dans `<…>` qu'un lien automatique ou une balise, et
 * une adresse valide ici est toujours un lien automatique).
 */
export function adresseLue(brute: unknown): string | null {
  if (typeof brute !== "string") return null;
  const ecrite = brute.trim();
  if (ecrite === "" || ecrite.length > MAX_ADRESSE) return null;
  const arobase = ecrite.lastIndexOf("@");
  const locale = ecrite.slice(0, arobase);
  const domaine = ecrite.slice(arobase + 1);
  if (arobase < 1 || locale.length > 64 || !PARTIE_LOCALE.test(locale))
    return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: tout l'ASCII, contrôles compris.
  const ascii = /^[\u0000-\u007f]*$/.test(domaine)
    ? domaine
    : domainToASCII(domaine);
  if (!DOMAINE_ASCII.test(ascii)) return null;
  if (
    ascii !== domaine &&
    domainToUnicode(ascii).toLowerCase() !== domaine.toLowerCase()
  )
    return null;
  return `${locale}@${ascii}`;
}

const CHILD_REFUSALS: ReadonlySet<string> = new Set([
  "encrypted",
  "protected",
  "malformed",
  "scanned",
  "unconfined",
]);

/**
 * Escouade (#609) : la ligne du journal quand un enfant de lecture dit n'avoir pas pu s'isoler
 * (`unconfined`, rendu par `closeTheNetwork` avant toute lecture). La personne lit « prévenez un
 * administrateur » ; l'exploitant lit ici quoi vérifier. Écrite à chaque document refusé : la cause
 * tient à l'hôte, pas au fichier. Un enfant détourné pourrait la provoquer sans raison ; il n'y
 * gagnerait qu'une ligne de journal et un refus, qu'il peut déjà obtenir.
 */
export function logUnconfinedReader(reader: "pdf" | "office"): void {
  console.warn(
    JSON.stringify({
      type: "document-reader-unconfined",
      reader,
      message:
        "Lecture d'un document joint refusée : le processus de lecture n'a pas pu s'isoler par le noyau (Landlock, puis seccomp). Sans Landlock (noyau antérieur à Linux 5.13, Landlock absent de lsm=, profil seccomp du conteneur qui refuse landlock_*), aucun document ne se lit. Dans server/, lancer bun scripts/verifier-lecture-isolee.ts pour voir ce qui manque.",
    }),
  );
}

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
      // Une seule variable, et aucune du serveur : `DO_NOT_TRACK=1`, que `sovereign-defaults.ts` ne
      // pose que dans le processus du serveur. Sans elle, Bun enverrait le rapport d'un plantage à
      // bun.report, et l'enfant est le processus qui lit l'entrée hostile, donc celui qui risque le
      // plus de planter. Le service computer la reçoit de la même façon (docker/s6/…/computer/run).
      env: { DO_NOT_TRACK: "1" },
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
    // Si la lecture de sa sortie a levé une erreur, l'enfant tourne encore, et plus rien ne le
    // surveille : il ne survit pas à ses limites.
    if (child.exitCode === null) child.kill("SIGKILL");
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
    if (reply.reason === "unconfined") logUnconfinedReader("pdf");
    // Escouade (#108) : le nombre de pages d'un PDF scanné, revérifié comme le reste. L'enfant ne le
    // donne que s'il a lu chaque page ; au-delà de `maxPages`, il n'a pas pu, et l'OCR ne s'ouvre pas.
    const pages = reply.pages;
    return reply.reason === "scanned" &&
      typeof pages === "number" &&
      Number.isInteger(pages) &&
      pages > 0 &&
      pages <= limits.maxPages
      ? { ok: false, reason: "scanned", pages }
      : { ok: false, reason: reply.reason as PdfRefusal };
  }
  if (reply.ok === true) {
    const value = {
      text: reply.text,
      pages: reply.pages,
      pagesRead: reply.pagesRead,
      truncated: reply.truncated,
      ...(reply.pagesWithoutText === undefined
        ? {}
        : { pagesWithoutText: reply.pagesWithoutText }),
    };
    if (isPdfText(value, limits)) {
      return { ok: true, value: { ...value, text: cleanText(value.text) } };
    }
  }
  return { ok: false, reason: "failed" };
}

/**
 * Ce qu'un appelant peut resserrer pour un seul appel, jamais élargir. Le connecteur Microsoft 365
 * demande moins de caractères, pour que le texte tienne dans un résultat d'outil.
 *
 * `reader` nomme la voie de la personne pour qui on lit (son identifiant) : ses lectures passent
 * l'une après l'autre, voir `maxPerReader` et `PDF_LIMITS`. Sans lui, la lecture entre directement
 * dans la file commune.
 */
export type PdfReadOptions = { maxCharacters?: number; reader?: string };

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
  /** Par personne : ses lectures en cours ou en attente, et la dernière, derrière laquelle passer. */
  const lanes = new Map<string, { pending: number; tail: Promise<unknown> }>();
  /** Escouade (#350) : les PDF qui attendent derrière la tête de leur voie, toutes voies. */
  let waitingInLanes = 0;

  const enqueue = async (
    bytes: Uint8Array,
    call: PdfLimits,
  ): Promise<PdfExtraction> => {
    if (queue.size >= limits.maxWaiting) return { ok: false, reason: "busy" };
    /*
     * Toute erreur devient « failed » : un enfant qui ne se lance pas (plus de processus permis,
     * plus de mémoire) ne fait ni échouer le tour qui relit un PDF de l'historique, ni répondre 500
     * à l'envoi. Chaque appelant sait dire « n'a pas pu être lu ».
     */
    const outcome = await queue.add(async (): Promise<PdfExtraction> => {
      try {
        return await runChild(bytes, call, childScript);
      } catch {
        return { ok: false, reason: "failed" };
      }
    });
    return outcome ?? { ok: false, reason: "failed" };
  };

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

    const reader = options.reader;
    if (reader === undefined) return enqueue(bytes, call);
    /*
     * Une place à la fois dans la file commune pour une même personne : sa lecture suivante attend
     * la fin de la précédente, hors de la file. Les autres ne voient donc jamais qu'une lecture de
     * cette personne devant eux, quelle que soit la quantité de PDF qu'elle envoie.
     */
    const lane = lanes.get(reader) ?? { pending: 0, tail: Promise.resolve() };
    if (lane.pending >= limits.maxPerReader)
      return { ok: false, reason: "busy" };
    /*
     * Escouade (#350) : un PDF qui arrive derrière un autre de sa voie l'attend hors de la
     * file commune, et ceux-là ont un plafond pour l'instance (`maxWaitingInLanes`). La tête
     * d'une voie n'y compte pas. Il quitte ce compte quand son tour vient, avant d'entrer dans la
     * file commune : `lane.tail` ne rejette jamais, ce tour vient toujours.
     */
    const behind = lane.pending > 0;
    if (behind && waitingInLanes >= limits.maxWaitingInLanes)
      return { ok: false, reason: "busy" };
    lane.pending++;
    lanes.set(reader, lane);
    if (behind) waitingInLanes++;
    const turn = lane.tail.then(() => {
      if (behind) waitingInLanes--;
      return enqueue(bytes, call);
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

/** Le lecteur de PDF du serveur. */
export const extractPdfText: PdfExtractor = createPdfExtractor();

/**
 * La note de coupe, ajoutée par l'appelant APRÈS l'enveloppe des contenus non fiables : elle vient de
 * nous, pas du PDF. Vide si tout a été lu et que chaque page lue a donné du texte.
 *
 * Escouade (#1591) : elle dit aussi quelles pages lues n'ont donné aucun texte. Sans elle, une page
 * scannée au milieu d'un document tapé arrivait au modèle comme une page vide, et rien ne le
 * distinguait d'une page blanche ni d'un document lu en entier.
 */
export function pdfCutNote(
  read: PdfText,
  limits: Pick<PdfLimits, "maxCharacters"> = PDF_LIMITS,
): string {
  const notes: string[] = [];
  if (read.truncated === "characters") {
    notes.push(
      `[PDF coupé : lu jusqu'à la page ${read.pagesRead} sur ${read.pages}, limite de ${limits.maxCharacters} caractères atteinte. La suite du document n'a pas été lue.]`,
    );
  } else if (read.truncated === "pages") {
    notes.push(
      `[PDF coupé : seules les ${read.pagesRead} premières pages sur ${read.pages} ont été lues.]`,
    );
  }
  const sansTexte = pagesWithoutTextNote(read.pagesWithoutText ?? []);
  if (sansTexte !== "") notes.push(sansTexte);
  return notes.join("\n");
}

/**
 * Escouade (#1591) : au plus tant de suites de pages nommées dans la note ; les autres sont comptées.
 * La note tient ainsi en quelques centaines de caractères, dans la marge que les connecteurs laissent
 * après le texte (`PDF_RESULT_CHARACTERS`), même pour un PDF dont une page sur deux est une image.
 */
const MAX_PAGE_RUNS = 10;

/** Les pages sans texte, en suites : « 2 », « 4 à 7 ». */
function pageRuns(pages: readonly number[]): { first: number; last: number }[] {
  const runs: { first: number; last: number }[] = [];
  for (const page of pages) {
    const run = runs.at(-1);
    if (run !== undefined && page === run.last + 1) run.last = page;
    else runs.push({ first: page, last: page });
  }
  return runs;
}

/** Escouade (#1591) : la phrase sur les pages lues sans texte, ou rien s'il n'y en a pas. */
function pagesWithoutTextNote(pages: readonly number[]): string {
  if (pages.length === 0) return "";
  const runs = pageRuns(pages);
  const named = runs.slice(0, MAX_PAGE_RUNS);
  const list = named
    .map(({ first, last }) =>
      first === last ? `${first}` : `${first} à ${last}`,
    )
    .join(", ");
  const left = runs
    .slice(MAX_PAGE_RUNS)
    .reduce((count, { first, last }) => count + last - first + 1, 0);
  const more =
    left === 0
      ? ""
      : ` et ${left} autre${left > 1 ? "s" : ""} page${left > 1 ? "s" : ""}`;
  if (pages.length === 1) {
    return `[Page ${list} sans texte lisible : son contenu n'a pas été lu. C'est une page blanche, ou une image (souvent un scan) dont le texte n'est pas lu.]`;
  }
  return `[Pages ${list}${more} sans texte lisible : leur contenu n'a pas été lu. Ce sont des pages blanches, ou des images (souvent un scan) dont le texte n'est pas lu.]`;
}

/**
 * Ce que le MODÈLE apprend quand un PDF venu d'un connecteur (un fichier OneDrive ou SharePoint lu
 * par `read_file`) n'a pas été lu. Un constat, pas une consigne : le résultat d'un outil est une
 * donnée, et la phrase dit ce qui s'est passé, comme les autres refus du connecteur. L'appelant le
 * rend avec `isError`, ce qui suffit au modèle pour ne pas répondre comme s'il avait lu le fichier.
 */
export function pdfFileRefusal(reason: PdfRefusal, name: string): string {
  // Escouade (#193) : le nom du produit du paquet, lu à l'appel.
  const unread = `${productName()} n'a pas lu « ${name} »`;
  const cause: Record<PdfRefusal, string> = {
    "too-large": `${unread} : il dépasse la limite de ${Math.round(PDF_LIMITS.maxBytes / (1024 * 1024))} Mo pour un PDF.`,
    "not-pdf": `${unread} : ce n'est pas un PDF, son contenu ne commence pas par l'en-tête d'un PDF.`,
    scanned: `${unread} : ce PDF ne contient que des images, sans texte (c'est souvent un document scanné), et la lecture du texte dans les images n'est pas disponible.`,
    encrypted: `${unread} : ce PDF est protégé par un mot de passe.`,
    protected: `${unread} : l'auteur de ce PDF en a interdit la copie du texte, et ${productName()} respecte cette restriction.`,
    malformed: `${unread} : ce PDF est endommagé ou mal formé.`,
    timeout: `${unread} : sa lecture a pris plus de ${Math.round(PDF_LIMITS.timeoutMs / 1000)} secondes et a été arrêtée.`,
    memory: `${unread} : sa lecture demandait trop de mémoire et a été arrêtée.`,
    busy: `${unread} pour l'instant : trop de PDF étaient en cours de lecture. Un nouvel essai dans un instant peut aboutir.`,
    failed: `${unread} : sa lecture a échoué.`,
    // Escouade (#609) : ni le fichier ni son contenu ne sont en cause.
    unconfined: `${unread} : ce déploiement ne peut lire aucun document pour l'instant, faute d'isoler la lecture. Le fichier n'y est pour rien, et un nouvel essai ne changera rien tant qu'un administrateur ne l'a pas réglé.`,
    // Escouade (#108) : le connecteur ne passe pas par l'OCR ; ces quatre-là ne lui arrivent pas.
    "ocr-failed": `${unread} : ce PDF ne contient que des images, et leur lecture par OCR n'a pas abouti.`,
    "ocr-empty": `${unread} : ce PDF ne contient que des images, et l'OCR n'y a trouvé aucun texte.`,
    "ocr-not-sent": `${unread} : les pages lues de ce PDF ne contiennent que des images, mais il n'est pas confié à l'OCR : il dépasse ${PDF_LIMITS.maxPages} pages, ou l'une de ses pages n'a pas pu être lue.`,
    "ocr-stopped": `${unread} : ce PDF ne contient que des images, et la lecture par OCR est arrêtée sur ce serveur.`,
  };
  return cause[reason];
}

/**
 * Escouade (#187) : le code du catalogue (`shared/person-messages.ts`) de chaque raison, pour la
 * personne qui joint le PDF.
 */
export const PDF_REFUSAL_CODE = {
  "too-large": "attachment.pdf_too_large",
  "not-pdf": "attachment.pdf_not_pdf",
  scanned: "attachment.pdf_scanned",
  encrypted: "attachment.pdf_encrypted",
  protected: "attachment.pdf_protected",
  malformed: "attachment.pdf_malformed",
  timeout: "attachment.pdf_timeout",
  memory: "attachment.pdf_memory",
  busy: "attachment.pdf_busy",
  failed: "attachment.pdf_failed",
  unconfined: "attachment.reader_unconfined",
  "ocr-failed": "attachment.pdf_ocr_failed",
  "ocr-empty": "attachment.pdf_ocr_empty",
  "ocr-not-sent": "attachment.pdf_ocr_not_sent",
  "ocr-stopped": "attachment.pdf_ocr_stopped",
} as const satisfies Record<PdfRefusal, PersonMessageCode>;

/**
 * La réponse d'erreur d'un PDF refusé à l'envoi : son code, le nom du fichier et la limite en
 * cause. Escouade (#196) : `error` est la phrase anglaise du catalogue, comme pour tous les autres
 * codes ; la phrase française d'avant reste au catalogue, que l'interface lit par le code.
 */
export function pdfRefusalError(reason: PdfRefusal, name: string): PersonError {
  switch (reason) {
    case "too-large":
      return personError(PDF_REFUSAL_CODE[reason], {
        name,
        limitBytes: PDF_LIMITS.maxBytes,
      });
    case "timeout":
      return personError(PDF_REFUSAL_CODE[reason], {
        name,
        limitSeconds: Math.round(PDF_LIMITS.timeoutMs / 1000),
      });
    case "protected":
      return personError(PDF_REFUSAL_CODE[reason], {
        name,
        product: productName(),
      });
    case "ocr-not-sent":
      return personError(PDF_REFUSAL_CODE[reason], {
        name,
        limitPages: PDF_LIMITS.maxPages,
        ocrPages: MAX_OCR_PAGES,
      });
    default:
      return personError(PDF_REFUSAL_CODE[reason], { name });
  }
}

/** La phrase dite à la personne qui joint le PDF, en français, nommant le fichier. */
export function pdfRefusalMessage(reason: PdfRefusal, name: string): string {
  const { code, params } = pdfRefusalError(reason, name);
  return personMessageText(code, params as never, "fr");
}
