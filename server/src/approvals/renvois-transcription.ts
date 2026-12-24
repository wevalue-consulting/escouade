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
 * ni dans un autre résultat d'outil (une décision de justice, une page), ni en tête d'une ligne du texte
 * lui-même, comme une liste de notes. Dans le doute, il reste.
 */

const NUMERO = String.raw`[1-9]\d{0,5}`;
const UN = String.raw`\\?\[\s*${NUMERO}(?:\s*[,;–-]\s*${NUMERO})*\s*\\?\]`;
/**
 * Un ou plusieurs renvois de suite, avec l'espace d'avant et les parenthèses qui n'entourent qu'eux. Pas
 * une case de tableau informatique (`a[1]`), ni la fin d'un lien (`[texte][1]`), ni son début (`[1](adresse)`), ni une définition (`[1]: adresse`).
 */
const RENVOIS = new RegExp(
  String.raw`(?:(?<=\S)[ \t\u00a0\u202f]{1,3}|(?<![\]\\\w]))(?:\((${UN}(?:[ ,;]{0,3}${UN})*)\)|(${UN}(?:[ ,;]{0,3}${UN})*))(?![(:[\]])`,
  "g",
);
const CROCHETS = new RegExp(UN, "g");
/** « au passage [3] » : sans son numéro, la phrase ne dirait plus rien. */
const MOT_QUI_L_ATTEND =
  /(?:passages?|interventions?|rep[èe]res?|num[ée]ros?|notes?|voir|cf\.?|:)$/i;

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
  for (const ligne of texte.split("\n"))
    if (/^\s*(?:[-*+]\s+)?\\?\[\s*\d+\s*\\?\]/.test(ligne))
      for (const numero of numerosDe(ligne).slice(0, 1)) ailleurs.add(numero);
  return (numero) => numero <= total && !ailleurs.has(numero);
}

/** `texte` sans ses renvois sûrs à une transcription lue dans la conversation. */
export function sansRenvois(
  texte: string,
  messages: readonly Message[],
): string {
  if (!/\[\s*\d/.test(texte)) return texte;
  const sur = renvoiSur(texte, messages);
  return texte.replace(RENVOIS, (tout: string, ...reste: unknown[]) => {
    const debut = reste.at(-2) as number;
    const avant = texte.slice(Math.max(0, debut - 20), debut);
    return numerosDe(tout).every(sur) && !MOT_QUI_L_ATTEND.test(avant)
      ? ""
      : tout;
  });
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
