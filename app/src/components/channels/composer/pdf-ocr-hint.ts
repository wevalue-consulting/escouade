// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Attachment } from "@copilotkit/react-core/v2";
import { classifyAttachment } from "@/lib/channels/attachments";

/**
 * Escouade (#108) : si la tuile d'un fichier en cours d'envoi prévient que sa lecture peut durer.
 *
 * Seulement sur une instance qui lit les PDF scannés par OCR (`pdfOcr` de /api/capabilities),
 * seulement pendant l'envoi, et seulement pour un PDF. Le PDF se reconnaît ici à ce qu'en dit le
 * navigateur, son type ou son nom : il ne s'agit que de prévenir, le serveur juge aux octets. Le
 * navigateur ne sait pas non plus si le PDF est scanné : il prévient pour tout PDF.
 */
export function readsScannedPdf(
  attachment: Pick<Attachment, "status" | "filename" | "source">,
  pdfOcr: boolean,
): boolean {
  if (!pdfOcr || attachment.status !== "uploading") return false;
  const { mimeType } = attachment.source;
  return (
    (mimeType !== undefined && classifyAttachment(mimeType) === "pdf") ||
    /\.pdf$/i.test(attachment.filename ?? "")
  );
}
