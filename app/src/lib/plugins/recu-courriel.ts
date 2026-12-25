// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";

export const SEND_MAIL = "messagerie/send_mail";
export const SEND_MAIL_TOOL = "mcp__messagerie__send_mail";

export type MailReceipt = {
  outcome: "accepted" | "partial" | "rejected" | "not_sent" | "uncertain";
  accepted: string[];
  rejected: string[];
};

// #1241. Le serveur de messagerie ne confirme jamais la livraison.
// Le registre ne reprend ni les adresses ni le texte de la réponse SMTP.
export function mailWords(outcome: unknown) {
  switch (outcome) {
    case "accepted":
      return {
        label: t(
          "Courriel accepté par le serveur",
          "Email accepted by the server",
        ),
        detail: t("Livraison non confirmée.", "Delivery not confirmed."),
      };
    case "partial":
      return {
        label: t(
          "Courriel accepté en partie par le serveur",
          "Email partially accepted by the server",
        ),
        detail: t(
          "Livraison non confirmée. Ne renvoyez pas le message au groupe.",
          "Delivery not confirmed. Do not resend the message to the group.",
        ),
      };
    case "not_sent":
      return {
        label: t("Courriel non envoyé", "Email not sent"),
        detail: t(
          "Vérifiez votre accès à la messagerie avant de réessayer.",
          "Check your email access before trying again.",
        ),
      };
    case "rejected":
      return {
        label: t(
          "Courriel refusé par le serveur",
          "Email rejected by the server",
        ),
        detail: t(
          "Vérifiez les adresses avant tout nouvel envoi.",
          "Check the addresses before sending again.",
        ),
      };
    default:
      return {
        label: t("Envoi incertain", "Email status unknown"),
        detail: t(
          "Le courriel a pu arriver, même s'il n'est pas dans vos messages envoyés. Demandez à un destinataire avant tout nouvel envoi.",
          "The email may have arrived even if it is not in your sent messages. Ask a recipient before sending again.",
        ),
      };
  }
}
