// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import type { ApprovalRecord } from "./types";

// #1286. L'adresse du coffre appartient uniquement à la carte privée de ces deux outils.
export function usesMailSender(toolRef: string) {
  return (
    toolRef === "messagerie/send_mail" || toolRef === "messagerie/create_draft"
  );
}

export type MailReceipt = {
  outcome: "accepted" | "partial" | "rejected" | "uncertain" | "not_sent";
  accepted: string[];
  rejected: string[];
};

export function uncertainMail(): MailReceipt {
  return { outcome: "uncertain", accepted: [], rejected: [] };
}

export function notSentMail(): MailReceipt {
  return { outcome: "not_sent", accepted: [], rejected: [] };
}

// Seul un refus enregistré sous la condition « encore approved » atteste
// que personne n'a pu consommer cet accord avant ce refus.
export function mailRefusedBeforeUse(request: ApprovalRecord) {
  return request.action.toolRef === "messagerie/send_mail" &&
    request.decision === "allow_once" &&
    request.status === "approved" &&
    request.consumedAt === null
    ? { mail: notSentMail() }
    : {};
}

// Le domaine est insensible à la casse. Ne jamais confondre deux parties
// locales ni déduire d'autres équivalences que celles connues ici.
// Escouade (#1491) : la carte compare de même les destinataires aux adresses
// de la conversation (`destinataires-ecrits.ts`).
export function key(address: string) {
  const at = address.lastIndexOf("@");
  return address.slice(0, at) + address.slice(at).toLowerCase();
}

/**
 * Nodemailer retire les doublons entre À et Cc. Il faut retrouver exactement
 * les adresses de la carte, une seule fois chacune, dans les deux listes réunies.
 * Garder la graphie approuvée, jamais du texte rapporté par le serveur SMTP.
 */
export function smtpReceipt(
  recipients: string[],
  accepted: unknown,
  rejected: unknown,
): MailReceipt {
  const pending = new Map<string, string>();
  for (const address of recipients) {
    const id = key(address);
    if (!pending.has(id)) pending.set(id, address);
  }
  function take(list: unknown) {
    if (!Array.isArray(list)) return;
    const addresses: string[] = [];
    for (const value of list) {
      if (typeof value !== "string") return;
      const id = key(value);
      const approved = pending.get(id);
      if (!approved) return;
      pending.delete(id);
      addresses.push(approved);
    }
    return addresses;
  }
  const yes = take(accepted);
  const no = take(rejected);
  if (!yes || !no || pending.size || !recipients.length) return uncertainMail();
  return {
    outcome: !yes.length ? "rejected" : no.length ? "partial" : "accepted",
    accepted: yes,
    rejected: no,
  };
}

// Seul le transport pose cette marque. Aucune chaîne du modèle ou du
// fournisseur ne peut faire foi, même si elle reproduit le JSON d'un reçu.
const smtp = Symbol("SMTP envelope");
export function withMail<T extends object>(
  value: T,
  receipt: MailReceipt | undefined,
) {
  return receipt ? Object.assign(value, { [smtp]: receipt }) : value;
}

export function mailOf(output: unknown): MailReceipt | undefined {
  if (
    output &&
    typeof output === "object" &&
    Object.hasOwn(output, smtp) &&
    smtp in output
  )
    return output[smtp] as MailReceipt;
}

// En reprise, l'exécuteur a déjà préparé la réponse pour le modèle.
// Sur le chemin direct, conserver l'objet de l'outil pour le rejeu.
export function mailContent(output: unknown) {
  if (
    output &&
    typeof output === "object" &&
    "content" in output &&
    typeof output.content === "string" &&
    mailOf(output)
  )
    return output.content;
}

export function reviewedMail(request: ApprovalRecord, preview: unknown) {
  const { action, result, decision, status } = request;
  const call = action.continuation;
  if (
    !result ||
    decision !== "allow_once" ||
    (status !== "consumed" && status !== "completed") ||
    action.actorId !== request.ownerUserId ||
    action.toolRef !== "messagerie/send_mail" ||
    action.scope !== "messagerie" ||
    action.effect !== "write" ||
    call?.toolName !== "mcp__messagerie__send_mail" ||
    call.toolCallId !== action.toolCallId ||
    call.threadId !== action.threadId ||
    call.runId !== action.runId
  )
    return;
  const saved = result.mail;
  if (
    saved?.outcome === "not_sent" &&
    result.error !== OUTCOME_UNKNOWN &&
    Array.isArray(saved.accepted) &&
    !saved.accepted.length &&
    Array.isArray(saved.rejected) &&
    !saved.rejected.length &&
    (request.consumedAt ||
      (status === "completed" && request.consumedAt === null && result.error))
  )
    return notSentMail();
  if (!request.consumedAt) return;
  if (result.error === OUTCOME_UNKNOWN) return uncertainMail();
  if (!saved) return;
  const { to, cc } = (preview ?? {}) as { to?: unknown; cc?: unknown };
  if (!Array.isArray(to) || !to.length || !Array.isArray(cc ?? []))
    return uncertainMail();
  const recipients = to.concat(cc ?? []);
  if (!recipients.every((value) => typeof value === "string"))
    return uncertainMail();
  const receipt = smtpReceipt(
    recipients.map((address) => address.trim()),
    saved.accepted,
    saved.rejected,
  );
  if (
    receipt.outcome !== saved.outcome ||
    (result.error && receipt.accepted.length)
  )
    return uncertainMail();
  return receipt;
}
