// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1542 : les phrases du résultat d'un brouillon enregistré ou d'un courriel déplacé par la
 * messagerie. Le connecteur les écrit pour le modèle, en anglais (`server/src/plugins/messagerie.ts`) ;
 * le fil les relit pour les dire à la personne (`app/src/lib/plugins/messagerie-ecriture.ts`), quand
 * aucune carte de validation ne le fait à sa place (« Toujours ici » ou « Pour cette conversation »,
 * une règle « Agir sans demander », ou une carte déjà décidée pour `move_mail`). Écrites une seule fois, ici, pour
 * que les deux bouts ne divergent pas, comme celles de l'agenda (`agenda-event.ts`, #1524).
 */

/**
 * Ce que `list_folders` et `create_draft` ajoutent au nom d'un dossier qui ne s'ouvre pas (revue
 * de la PR 325, #335). Le modèle sait avant d'essayer qu'il ne l'ouvrira pas (un argument qui
 * porterait le vrai nom est refusé, le nom montré peut ne pas être le vrai), il peut le dire à la
 * personne, et il distingue ce dossier d'un homonyme au nom propre (un « Archives » suivi
 * d'étiquettes, venu d'un tiers, à côté du vrai). Une phrase fixe, qui ne recopie rien du nom brut.
 */
export const NOM_NETTOYE =
  "you cannot open this folder: its name holds invisible or control characters or line breaks, or runs past 200 characters, and may be shown cleaned or cut; the person opens it in their own mail client";

/** La fin du résultat d'un brouillon enregistré : il n'est pas envoyé. */
const PAS_ENVOYE =
  "It is NOT sent: the person reviews and sends it from their own mail client.";

/**
 * Le brouillon enregistré. `dossier` est le nom tel que le connecteur le montre ; `nettoye` dit qu'il
 * ne s'ouvre pas ({@link NOM_NETTOYE}).
 */
export function brouillonEnregistre(
  dossier: string,
  nettoye: boolean,
  uid: number | undefined,
  destinataires: number,
): string {
  return `Draft saved in ${dossier}${nettoye ? ` [${NOM_NETTOYE}]` : ""}${uid ? ` (uid ${uid})` : ""}, to ${destinataires} recipient(s). ${PAS_ENVOYE}`;
}

/** Le courriel déplacé d'un dossier à un autre. */
export function courrielDeplace(
  uid: number,
  dossier: string,
  destination: string,
): string {
  return `Moved the message with uid ${uid} from ${dossier} to ${destination}.`;
}

/** Aucun courriel de cet identifiant dans ce dossier : rien n'est déplacé. */
export function courrielAbsent(uid: number, dossier: string): string {
  return `There is no message with uid ${uid} in ${dossier}, so nothing was moved.`;
}

/** Ce que le fil relit d'un brouillon enregistré ; null pour tout autre texte. */
export function lireBrouillonEnregistre(texte: string): {
  dossier: string;
  nettoye: boolean;
  destinataires: number;
} | null {
  const debut = "Draft saved in ";
  const fin = new RegExp(
    `, to (\\d+) recipient\\(s\\)\\. ${PAS_ENVOYE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
  ).exec(texte);
  if (!texte.startsWith(debut) || !fin) return null;
  // Lu depuis la fin : le nom d'un dossier peut contenir n'importe quelle suite de mots.
  let reste = texte.slice(debut.length, fin.index).replace(/ \(uid \d+\)$/, "");
  const mention = ` [${NOM_NETTOYE}]`;
  const nettoye = reste.endsWith(mention);
  if (nettoye) reste = reste.slice(0, -mention.length);
  if (!reste) return null;
  return { dossier: reste, nettoye, destinataires: Number(fin[1]) };
}

/**
 * Ce que le fil relit d'un courriel déplacé ; null pour tout autre texte, et pour un texte dont les
 * deux dossiers ne se départagent pas (un nom qui contient lui-même « from » ou « to »).
 */
export function lireCourrielDeplace(texte: string): {
  uid: string;
  dossier: string;
  destination: string;
} | null {
  const lu = /^Moved the message with uid (\d+) from (.+)\.$/s.exec(texte);
  if (!lu) return null;
  const parties = (lu[2] ?? "").split(" to ");
  if (parties.length !== 2 || !parties[0] || !parties[1]) return null;
  return { uid: lu[1] ?? "", dossier: parties[0], destination: parties[1] };
}

/** Ce que le fil relit d'un courriel introuvable ; null pour tout autre texte. */
export function lireCourrielAbsent(
  texte: string,
): { uid: string; dossier: string } | null {
  const lu =
    /^There is no message with uid (\d+) in (.+), so nothing was moved\.$/s.exec(
      texte,
    );
  return lu?.[1] && lu[2] ? { uid: lu[1], dossier: lu[2] } : null;
}
