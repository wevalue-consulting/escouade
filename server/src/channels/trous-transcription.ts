// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1488) : les passages manquants d'une transcription SRT ou WebVTT jointe, dits au
 * collègue IA.
 *
 * POURQUOI. Le collègue IA reçoit le fichier dans l'enveloppe des contenus non fiables, sans rien
 * sur ses trous : un brouillon de compte rendu rédigé sur un export coupé ne le disait pas. Seul le
 * lecteur du navigateur signalait une transcription incomplète, et il renumérote les passages : un
 * saut de numérotation (41, puis 45) ne lui paraissait pas incomplet. Un export SRT de Transcripts
 * bien formé numérote ses passages de 1 à N, et chaque début suit le précédent : un écart y est un
 * vrai signal.
 *
 * CE QUI EST RELEVÉ, sur le texte entier, décodé et nettoyé (pas seulement la partie que le tour lit
 * d'emblée) :
 *  - en SRT, un saut de la numérotation (« passages 42 à 44 absents »), y compris avant le premier
 *    passage, et un retour en arrière ;
 *  - un début de passage antérieur au début du précédent : des passages remis en désordre ;
 *  - un repère sans texte ;
 *  - un fichier qui finit au milieu d'un passage : un numéro ou un repère seul, un repère coupé.
 *    Une ligne de texte après le dernier passage (un pied de page, la suite d'une parole qui avait
 *    une ligne vide) n'en est pas un : le fichier ne s'arrête pas sur un passage entamé (#1502).
 *
 * CE QUI NE L'EST PAS : un silence entre deux passages, et un chevauchement (un passage qui commence
 * avant la fin du précédent), qu'un WebVTT peut avoir légitimement. Ni la numérotation d'un WebVTT,
 * dont les identifiants sont libres. Ni une phrase coupée au milieu : rien ne la distingue d'une
 * phrase finie.
 *
 * LA NOTE EST DE NOUS. Elle suit la pièce, hors de l'enveloppe, comme la note de coupe. Le fichier
 * n'y écrit que des nombres : un numéro de passage lu comme un entier, un repère qui ne passe que
 * s'il n'est fait que de chiffres, de deux-points, d'une virgule ou d'un point. Rien de ce que dit
 * le fichier ne peut donc s'y lire comme une consigne, ni la faire taire.
 */
import { SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";

/** Un passage, tel que la note le nomme : son numéro en SRT, et ses repères tels que le fichier les écrit. */
export type PassageRepere = {
  /** Le numéro SRT du passage, s'il en a un. Jamais pour un WebVTT. */
  number?: number;
  start: string;
  end: string;
};

/** Un écart relevé dans une transcription. */
export type TrouDeTranscription =
  /** En SRT : les passages `from` à `to` manquent, entre `before` (s'il y en a un) et `after`. */
  | {
      kind: "missing";
      from: number;
      to: number;
      before?: PassageRepere;
      after: PassageRepere;
    }
  /** En SRT : `passage` porte un numéro qui n'est pas plus grand que `after`, celui d'avant. */
  | { kind: "renumbered"; after: number; passage: PassageRepere }
  /** `passage` commence avant le début de celui qui le précède. */
  | { kind: "earlier"; previous: PassageRepere; passage: PassageRepere }
  /** `passage` a un repère, mais aucun texte. */
  | { kind: "empty"; passage: PassageRepere }
  /**
   * Le fichier finit au milieu d'un passage : celui de `number` ou de `start` quand on les connaît,
   * après `after`, le dernier passage entier, s'il y en a un.
   */
  | {
      kind: "unfinished";
      number?: number;
      start?: string;
      after?: PassageRepere;
    };

/** Le plus d'écarts que la note détaille : elle reste brève, et dit combien d'autres il y a. */
export const TROUS_DETAILLES = 5;

/**
 * Une ligne de temps : deux repères séparés par `-->`, puis, en WebVTT, des réglages. Un repère
 * s'écrit `HH:MM:SS,mmm` en SRT, `HH:MM:SS.mmm` ou `MM:SS.mmm` en WebVTT ; les deux séparateurs sont
 * acceptés dans les deux formats, comme le fait le lecteur du navigateur.
 */
const LIGNE_DE_TEMPS =
  /^((?:\d{1,6}:)?\d{1,2}:\d{2}[.,]\d{1,3})[ \t]*-->[ \t]*((?:\d{1,6}:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:[ \t]|$)/;

/** Un repère en millisecondes. Le texte a déjà la forme de {@link LIGNE_DE_TEMPS}. */
function millisecondes(repere: string): number {
  const [horloge = "", fraction = "0"] = repere.split(/[.,]/);
  const champs = horloge.split(":").map(Number);
  const secondes = champs.reduce((total, champ) => total * 60 + champ, 0);
  return secondes * 1000 + Number(fraction.padEnd(3, "0"));
}

/** Un numéro de passage SRT : une ligne de chiffres seuls, assez courte pour rester un entier exact. */
const NUMERO = /^\d{1,9}$/;

/**
 * Le début d'un passage, hors d'un passage : un numéro seul, une ligne de temps coupée (elle a sa
 * flèche, ou n'est faite que de chiffres, de deux-points, d'une virgule ou d'un point, comme
 * `00:02:0`). Un fichier qui finit après l'une d'elles finit au milieu d'un passage (#1502).
 */
const DEBUT_DE_PASSAGE = /-->|^\d[\d:.,]*$/;

/** Les blocs d'un WebVTT qui ne sont pas des passages. */
const BLOC_VTT_IGNORE = /^(?:NOTE(?:[ \t]|$)|STYLE$|REGION$)/;

/** Les balises d'un passage (`<i>`, `<v Léa>`, `{\an8}`) : seules, elles ne sont pas un texte. */
const BALISES = /<[^<>]*>|\{\\[^{}]*\}|&nbsp;/g;

/** Un passage lu : ses repères, son début en millisecondes, s'il a des lignes et s'il a un texte. */
type PassageLu = PassageRepere & {
  startMs: number;
  lines: boolean;
  text: boolean;
};

function sansEtat(passage: PassageLu): PassageRepere {
  const { startMs: _startMs, lines: _lines, text: _text, ...repere } = passage;
  return repere;
}

/**
 * Les écarts d'une transcription SRT (`application/x-subrip`) ou WebVTT (`text/vtt`), sur son texte
 * entier, décodé et nettoyé. Une liste vide pour une transcription sans écart, et pour tout autre
 * type de fichier.
 */
export function trousDeTranscription(
  mimeType: string,
  texte: string,
): TrouDeTranscription[] {
  const srt = mimeType === SRT_MIME;
  if (!srt && mimeType !== VTT_MIME) return [];
  const passages: PassageLu[] = [];
  let courant: (PassageLu & { lignes: string[] }) | undefined;
  /** Le numéro SRT lu hors d'un passage, qui attend sa ligne de temps. */
  let numero: number | undefined;
  /**
   * Des lignes hors d'un passage depuis la dernière ligne de temps : un numéro, un repère coupé, ou
   * l'en-tête et les identifiants d'un WebVTT, que la ligne de temps suivante efface.
   */
  let horsPassage = false;
  /** Parmi elles, un numéro seul ou une ligne de temps coupée : un passage entamé (#1502). */
  let passageEntame = false;
  /** Un bloc NOTE, STYLE ou REGION d'un WebVTT, jusqu'à la prochaine ligne vide. */
  let ignorer = false;

  /** Un passage fini : son texte, sans les balises, dit s'il en a un. */
  const finir = () => {
    if (!courant) return;
    const { lignes, ...passage } = courant;
    passage.lines = lignes.length > 0;
    passage.text = lignes.join(" ").replace(BALISES, "").trim() !== "";
    passages.push(passage);
    courant = undefined;
  };

  for (const ligne of texte.split(/\r\n|\r|\n/)) {
    const valeur = ligne.trim();
    if (valeur === "") {
      finir();
      ignorer = false;
      continue;
    }
    if (ignorer) continue;
    if (!srt && !courant && BLOC_VTT_IGNORE.test(valeur)) {
      ignorer = true;
      continue;
    }
    const temps = LIGNE_DE_TEMPS.exec(valeur);
    if (temps) {
      // En SRT, le numéro du passage collé au précédent, sans ligne vide, n'est pas une parole.
      if (srt && courant && NUMERO.test(courant.lignes.at(-1) ?? ""))
        numero = Number(courant.lignes.pop());
      finir();
      const [, start = "", end = ""] = temps;
      courant = {
        ...(srt && numero !== undefined ? { number: numero } : {}),
        start,
        end,
        startMs: millisecondes(start),
        lines: false,
        text: false,
        lignes: [],
      };
      numero = undefined;
      horsPassage = false;
      passageEntame = false;
      continue;
    }
    if (courant) {
      courant.lignes.push(valeur);
      continue;
    }
    if (srt && NUMERO.test(valeur)) numero = Number(valeur);
    horsPassage = true;
    if (DEBUT_DE_PASSAGE.test(valeur)) passageEntame = true;
  }

  // La fin du fichier : un repère sans aucune ligne après lui, un numéro seul ou un repère coupé,
  // c'est un passage coupé, pas un passage sans texte. Une ligne de texte après le dernier passage
  // n'entame pas de passage : ni fin coupée, ni repère coupé pour celui d'avant (#1502).
  finir();
  let coupe: Extract<TrouDeTranscription, { kind: "unfinished" }> | undefined;
  const dernier = passages.at(-1);
  if (passageEntame) {
    coupe = {
      kind: "unfinished",
      ...(numero !== undefined ? { number: numero } : {}),
    };
  } else if (!horsPassage && dernier && !dernier.lines) {
    passages.pop();
    coupe = {
      kind: "unfinished",
      ...(dernier.number !== undefined ? { number: dernier.number } : {}),
      start: dernier.start,
    };
  }

  const trous: TrouDeTranscription[] = [];
  // La numérotation SRT : un passage sans numéro compte pour le suivant de celui d'avant.
  let attendu = 1;
  let precedent: PassageLu | undefined;
  const sauts = (numeroLu: number, apres: PassageRepere) => {
    if (numeroLu > attendu) {
      trous.push({
        kind: "missing",
        from: attendu,
        to: numeroLu - 1,
        ...(precedent ? { before: sansEtat(precedent) } : {}),
        after: apres,
      });
    } else if (numeroLu < attendu && precedent) {
      trous.push({ kind: "renumbered", after: attendu - 1, passage: apres });
    }
  };
  for (const passage of passages) {
    const repere = sansEtat(passage);
    if (srt && passage.number !== undefined) {
      sauts(passage.number, repere);
      attendu = passage.number + 1;
    } else attendu += 1;
    if (precedent && passage.startMs < precedent.startMs) {
      trous.push({
        kind: "earlier",
        previous: sansEtat(precedent),
        passage: repere,
      });
    }
    if (!passage.text) trous.push({ kind: "empty", passage: repere });
    precedent = passage;
  }
  if (coupe) {
    // Un numéro qui saute avant le passage coupé : les passages d'entre les deux manquent aussi.
    if (srt && coupe.number !== undefined)
      sauts(coupe.number, {
        number: coupe.number,
        start: coupe.start ?? "",
        end: "",
      });
    if (precedent) coupe.after = sansEtat(precedent);
    trous.push(coupe);
  }
  return trous;
}

/** Un passage dans une phrase de la note : son numéro SRT, ou son seul début. */
function nom(passage: PassageRepere): string {
  return passage.number !== undefined
    ? `passage ${passage.number}`
    : `the passage at ${passage.start}`;
}

/** Un passage, et son début quand le nom ne le dit pas déjà. */
function nommer(passage: PassageRepere): string {
  return passage.number !== undefined && passage.start
    ? `passage ${passage.number} (${passage.start})`
    : nom(passage);
}

/** En tête de phrase. */
function capitale(texte: string): string {
  return `${texte.charAt(0).toUpperCase()}${texte.slice(1)}`;
}

/** Une plage de passages : « Passage 42 is » ou « Passages 42 to 44 are ». */
function plage(from: number, to: number): string {
  return from === to ? `Passage ${from} is` : `Passages ${from} to ${to} are`;
}

/** Une phrase par écart, en anglais comme les autres notes que lit le modèle. */
function phrase(trou: TrouDeTranscription): string {
  switch (trou.kind) {
    case "missing": {
      const suite = trou.after.start
        ? `${trou.after.start} (start of ${nom(trou.after)})`
        : nom(trou.after);
      return trou.before
        ? `${plage(trou.from, trou.to)} missing, between ${trou.before.end} (end of ${nom(trou.before)}) and ${suite}.`
        : `${plage(trou.from, trou.to)} missing: the file starts at ${suite}.`;
    }
    case "renumbered":
      return `${capitale(nommer(trou.passage))} comes after passage ${trou.after}: passages are repeated or out of order.`;
    case "earlier":
      return `${capitale(nommer(trou.passage))} starts before ${nommer(trou.previous)}, which comes before it in the file: passages are out of order.`;
    case "empty":
      return `${capitale(nommer(trou.passage))} has a timestamp but no text.`;
    case "unfinished": {
      const quoi =
        trou.number !== undefined || trou.start
          ? nommer({
              ...(trou.number !== undefined ? { number: trou.number } : {}),
              start: trou.start ?? "",
              end: "",
            })
          : "a passage";
      const apres = trou.after ? `, after ${nommer(trou.after)}` : "";
      return `The file ends in the middle of ${quoi}${apres}: the rest of the meeting is missing from it.`;
    }
  }
}

/**
 * La note qui suit une transcription jointe dont les passages ont des écarts, ou `undefined` s'il
 * n'y en a pas. Elle détaille au plus {@link TROUS_DETAILLES} écarts et compte les autres, puis
 * demande de les signaler dans la réponse plutôt que de les combler.
 */
export function noteDesTrous(
  mimeType: string,
  texte: string,
): string | undefined {
  const trous = trousDeTranscription(mimeType, texte);
  if (trous.length === 0) return undefined;
  const detail = trous.slice(0, TROUS_DETAILLES).map(phrase);
  const reste = trous.length - detail.length;
  if (reste > 0)
    detail.push(
      `There ${reste === 1 ? "is 1 more gap" : `are ${reste} more gaps`} of these kinds.`,
    );
  return `[transcript gaps: this transcript looks incomplete. ${detail.join(" ")} Do not fill these gaps or guess what was said there: in your answer, say where the transcript is incomplete or out of order, and that your answer may leave out what was said there.]`;
}

/**
 * Une coupe de pièce jointe (`cutForModel`, ou `attachedTextCut` quand le tour peut relire la suite)
 * suivie de la note des trous : la note de coupe d'abord, puis celle-ci. Le texte reçu est le texte
 * entier, décodé et nettoyé : les trous d'une partie que le tour ne lit pas d'emblée sont dits aussi.
 */
export function avecLesTrous(
  mimeType: string,
  cut: (full: string) => { text: string; note?: string },
): (full: string) => { text: string; note?: string } {
  return (full) => {
    const coupe = cut(full);
    const trous = noteDesTrous(mimeType, full);
    if (trous === undefined) return coupe;
    return {
      text: coupe.text,
      note: coupe.note === undefined ? trous : `${coupe.note}\n${trous}`,
    };
  };
}
