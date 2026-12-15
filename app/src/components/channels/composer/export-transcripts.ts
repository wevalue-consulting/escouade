// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1504) : la seule pièce de la zone de saisie est-elle un export Markdown de
 * Transcripts ? Le bouton **Préparer le compte rendu** lui est alors proposé, comme à un SRT.
 *
 * Le nom (`.md`, `.txt`) ne suffit jamais : seul le texte, lu par la règle de
 * `shared/export-transcripts.ts` que le serveur suit aussi, le dit. Avant le premier envoi, le texte
 * est celui du fichier choisi sur le poste. Dans un sujet existant, c'est celui que le serveur a
 * rangé et sert, sous le type qu'il a reconnu : la lecture passe par la route de la pièce, avec les
 * droits du moment.
 */
import { estExportTranscripts } from "@openbot/shared/export-transcripts";
import { useEffect, useState } from "react";
import {
  MAX_FILE_BYTES,
  mediaTypeOf,
  namesNoFormat,
} from "@/lib/channels/attachments";
import { estExportServi, typeExport } from "../transcription";

/** La pièce déjà rangée par le serveur : son identifiant et le type qu'il a reconnu. */
export type PieceRangee = { id: string; mimeType: string };

async function fichierEstUnExport(fichier: File) {
  const type = mediaTypeOf(fichier.type);
  if (!typeExport(type) && !namesNoFormat(type)) return false;
  if (fichier.size === 0 || fichier.size > MAX_FILE_BYTES) return false;
  return estExportTranscripts(await fichier.text());
}

export function useExportTranscripts(
  fichier: File | undefined,
  piece: PieceRangee | undefined,
): boolean {
  const id = piece?.id;
  const type = piece ? mediaTypeOf(piece.mimeType) : undefined;
  const [lu, retenir] = useState<{ cle: unknown; export: boolean }>();
  const cle = fichier ?? (id && type ? `${id}|${type}` : undefined);
  useEffect(() => {
    if (!cle) return;
    const controle = new AbortController();
    const question = fichier
      ? fichierEstUnExport(fichier)
      : id && type && typeExport(type)
        ? estExportServi({ id, type }, controle.signal)
        : Promise.resolve(false);
    void question
      .then((reponse) => {
        if (!controle.signal.aborted) retenir({ cle, export: reponse });
      })
      .catch(() => {
        if (!controle.signal.aborted) retenir({ cle, export: false });
      });
    return () => controle.abort();
  }, [cle, fichier, id, type]);
  return Boolean(cle) && lu?.cle === cle && lu?.export === true;
}
