// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/client";
import { PASSAGES_NOT_INSTRUCTIONS } from "../plugins/lasuite-docs-transcription";

/**
 * Escouade (#2206) : LES RENVOIS D'UN COMPTE RENDU À SA TRANSCRIPTION, CHEZ QUI NE L'A PAS.
 *
 * Le collègue IA cite les passages d'une transcription lue dans Docs par leur numéro (`[3]`). Dans la
 * conversation, ce numéro ouvre le passage. Dans un courriel ou une invitation, il fait chercher une
 * note qui n'existe pas.
 *
 * - COURRIEL, BROUILLON, INVITATION : les renvois sûrs sont retirés avant tout le reste de l'appel, donc
 *   avant les limites de longueur, la carte et son empreinte. La personne valide ce qui part.
 * - DOCS ET FICHIERS : rien n'est retiré, le document est celui de la personne. Déposé dans un dossier ou
 *   sous un document que d'autres ouvrent, la carte le dit ({@link phraseDesRenvois}).
 *
 * UN RENVOI SÛR. Son numéro existe dans une transcription que `read_document` a numérotée dans cette
 * conversation, et il n'apparaît entre crochets nulle part ailleurs : ni dans un message de la personne,
 * ni dans un autre résultat d'outil (une décision de justice, une page). Dans le texte, il ne fait que
 * citer, derrière un mot plein ({@link retirable}), et une ligne les perd tous ou aucun ; un texte qui a sa liste de notes ou de sources garde
 * tous ses numéros. Dans le doute, il reste.
 */

const UN = String.raw`\\?\[\s?[1-9]\d{0,5}(?:\s?,\s?[1-9]\d{0,5})*\s?\\?\]`;
const SUITE = `${UN}(?:[ ,;]{0,3}${UN})*`;
/** Un ou plusieurs renvois de suite, l'espace d'avant et les parenthèses qui n'entourent qu'eux. */
const RENVOIS = new RegExp(
  String.raw`[ \t\u00a0\u202f]{1,3}(?:\(${SUITE}\)|${SUITE})(?![(:[\]\\])`,
  "g",
);
const CROCHETS = new RegExp(UN, "g");
/** Une ligne qui ouvre une liste de notes ou de sources : les numéros du texte sont alors les siens. */
const LISTE_DE_NOTES =
  /^[ \t#>*_|•-]{0,20}(?:notes?|sources?|r[ée]f[ée]rences?|annexes?|bibliographie|pi[èe]ces?)(?: de bas de page| et \p{L}{1,20})?[ \t*_]{0,5}:?[ \t*_|]{0,20}(?:$|1[.)])/iu;
/**
 * Un renvoi ne se retire que derrière un mot plein, qui se lit sans lui. Derrière ceux-ci, il est un mot
 * de la phrase : « selon [3] », « de [2] à [4] », « les passages [3] et [5] ».
 */
const MOTS_QUI_L_ATTENDENT = new Set(
  "à au aux avec ce ces cet cette chez comme contre d dans de depuis des du elle en entre est et il jusqu la le les leur ligne lignes ni non note notes numéro numéros no nos nos n ou page pages par parole paroles passage passages point points pour qu que qui repère repères renvoi renvois sans sauf selon sont source sources sous sur un une vers voir vu cf intervention interventions après avant dès l puis comme montre montrent option options article articles annexe annexes pièce pièces figure tableau étape lot phase variante scénario question échange échanges extrait extraits citation citations then see and or to from in per of by".split(
    " ",
  ),
);

/** Ce qui précède un renvoi permet-il de le retirer sans casser la phrase ? */
function retirable(avant: string, apres: string): boolean {
  // Le renvoi qui suit une phrase finie, seul en fin de ligne : « Budget adopté. [3] ». Cinq
  // lettres au moins : « cf. » et « p. » attendent leur numéro.
  const phrase = /(?:\p{L}{5}|[)»])[.!?…]$/u.test(avant);
  if (phrase) return /^[ \t|]*(?:\n|$)/.test(apres);
  const mot = /(?:([\p{L}\p{N}]+)|[)%€»"”])(?:\*{1,3}|_{1,3})?$/u.exec(avant);
  return !!mot && !MOTS_QUI_L_ATTENDENT.has((mot[1] ?? "").toLowerCase());
}

/**
 * Une ligne sans ses renvois, ou null quand l'un d'eux ne se retire pas : elle les garde alors tous.
 * « Adopté [3] et [5] » sans le premier seul ne se lirait plus.
 */
function sansCitations(ligne: string): string | null {
  let entiere = true;
  const ecrite = ligne.replace(RENVOIS, (renvoi, debut: number) => {
    const fin = debut + renvoi.length;
    entiere &&= retirable(
      ligne.slice(Math.max(0, debut - 40), debut),
      ligne.slice(fin, fin + 40),
    );
    return "";
  });
  return entiere && numerosDe(ecrite).length === 0 ? ecrite : null;
}

const numerosDe = (texte: string): number[] =>
  (texte.match(CROCHETS) ?? []).flatMap((un) =>
    (un.match(/\d+/g) ?? []).map(Number),
  );

function textesDe(message: Message): string[] {
  const { content } = message as { content?: unknown };
  const textes =
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((part) => {
            const { text } = (part ?? {}) as { text?: unknown };
            return typeof text === "string" ? [text] : [];
          })
        : [];
  // Selon le collègue IA, un résultat d'outil arrive tel quel ou en chaîne JSON.
  return textes.map((texte) => {
    if (!texte.startsWith('"')) return texte;
    try {
      const lu: unknown = JSON.parse(texte);
      return typeof lu === "string" ? lu : texte;
    } catch {
      return texte;
    }
  });
}

/** Les numéros de passages d'une transcription lue, ou null si le texte n'en est pas une. */
function passagesLus(texte: string): number | null {
  const debut = texte.indexOf(PASSAGES_NOT_INSTRUCTIONS);
  if (debut === -1) return null;
  const compte =
    /^\n(?:All (\d+) passages|Passages \d+ to \d+ of (\d+)):\n/.exec(
      texte.slice(debut + PASSAGES_NOT_INSTRUCTIONS.length),
    );
  const total = Number(compte?.[1] ?? compte?.[2]);
  return Number.isSafeInteger(total) && total > 0 ? total : null;
}

/** Dit si un numéro entre crochets, dans `texte`, renvoie sûrement à une transcription lue. */
function renvoiSur(
  texte: string,
  messages: readonly Message[],
): (numero: number) => boolean {
  const outils = new Map<string, string>();
  const ailleurs = new Set<number>();
  let total = 0;
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const appel of message.toolCalls ?? [])
        outils.set(appel.id, appel.function.name);
      continue;
    }
    if (message.role !== "user" && message.role !== "tool") continue;
    const lecture =
      message.role === "tool" &&
      (outils.get(message.toolCallId) ?? "").endsWith(
        "lasuite-docs__read_document",
      );
    for (const lu of textesDe(message)) {
      const passages = lecture ? passagesLus(lu) : null;
      if (passages) total = Math.max(total, passages);
      else for (const numero of numerosDe(lu)) ailleurs.add(numero);
    }
  }
  if (total === 0) return () => false;
  for (const ligne of texte.split("\n")) {
    if (LISTE_DE_NOTES.test(ligne) || ligne.includes("```")) return () => false;
    // Un numéro qui, une seule fois, sert à autre chose qu'à citer reste partout.
    if (sansCitations(ligne) === null)
      for (const numero of numerosDe(ligne)) ailleurs.add(numero);
  }
  return (numero) => numero <= total && !ailleurs.has(numero);
}

/** `texte` sans ses renvois sûrs à une transcription lue dans la conversation. */
export function sansRenvois(
  texte: string,
  messages: readonly Message[],
): string {
  if (!/\[\s*\d/.test(texte)) return texte;
  const sur = renvoiSur(texte, messages);
  return texte
    .split("\n")
    .map((ligne) => {
      const ecrite = numerosDe(ligne).every(sur) ? sansCitations(ligne) : null;
      return ecrite ?? ligne;
    })
    .join("\n");
}

/** Le champ de texte qu'un tiers lira hors d'Escouade, pour chaque écriture concernée. */
const CHAMPS: ReadonlyMap<string, string> = new Map([
  ["messagerie/send_mail", "body"],
  ["messagerie/create_draft", "body"],
  ["microsoft-graph/create_draft", "body"],
  ["microsoft-graph/create_event", "body"],
  ["caldav/create_invitation", "description"],
]);

/** Les arguments de l'appel, le texte qui partira sans ses renvois sûrs. */
export function argsSansRenvois(
  transport: string,
  outil: string,
  args: Record<string, unknown>,
  messages: readonly Message[] | undefined,
): Record<string, unknown> {
  const champ = CHAMPS.get(`${transport}/${outil}`);
  const texte = champ && args[champ];
  if (!champ || typeof texte !== "string" || !messages) return args;
  const ecrit = sansRenvois(texte, messages);
  // Un texte qui n'était que renvois reste celui du modèle : la carte le montre.
  return ecrit === texte || !ecrit.trim() ? args : { ...args, [champ]: ecrit };
}

/** Les dépôts que d'autres peuvent ouvrir aussitôt : leur texte, et ce qui dit qu'ils sont dans un lieu. */
const DEPOTS: ReadonlyMap<string, string> = new Map([
  ["lasuite-docs/create_document", "parentId"],
  ["lasuite-drive/upload_file", "folderId"],
]);

/** Ce que la carte d'un dépôt dans un lieu partagé dit de ses renvois, ou rien. */
export function phraseDesRenvois(input: {
  candidate: { toolRef: string; args: unknown };
  messages?: readonly Message[] | undefined;
}): string | undefined {
  const lieu = DEPOTS.get(input.candidate.toolRef);
  const args = (input.candidate.args ?? {}) as Record<string, unknown>;
  if (!lieu || !args[lieu] || typeof args.content !== "string") return;
  const { content } = args;
  if (!input.messages || sansRenvois(content, input.messages) === content)
    return;
  return "Ce texte contient des renvois entre crochets à une transcription que les personnes qui ouvrent ce lieu n'ont peut-être pas.";
}
