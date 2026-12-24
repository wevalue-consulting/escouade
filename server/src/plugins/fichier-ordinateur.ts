// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  MAX_COMPUTER_FILE_BYTES,
  readBytesAtMost,
} from "@openbot/shared/file-download";
import {
  type ComputerAccessProfile,
  canUseComputer,
} from "../agents/computer-access";
import type { AgentActor } from "../agents/profile-types";
import type { AuditInitiator } from "../audit";
import type { ComputerGateway } from "../computer/gateway";
import {
  extractOfficeText,
  type OfficeExtractor,
} from "../documents/office-text";
import { noteAvantModification } from "../documents/restriction-modification";
import type { McpCallResult } from "./mcp";

export { MAX_COMPUTER_FILE_BYTES };
export type SaveFileToComputer = (
  name: string,
  bytes: Uint8Array,
) => Promise<{ path: string; size: number; sha256: string }>;

type Demande = { actorId: string; botId: string; initiator?: AuditInitiator };

export type PrepareComputerFile = (
  demande: Demande,
) => Promise<SaveFileToComputer>;

export function preparerDepotSurOrdinateur(options: {
  gateway?: Pick<ComputerGateway, "seatFor" | "saveFileToComputer">;
  isolation?: "shared" | "per-person";
  singleUser: boolean;
  servicesEnabled?: boolean;
  actorFor: (id: string) => Promise<AgentActor>;
  profileFor: (
    actor: AgentActor,
    botId: string,
  ) => Promise<ComputerAccessProfile | null>;
}): PrepareComputerFile {
  return async ({ actorId, botId, initiator }) => {
    const { gateway } = options;
    if (!gateway)
      throw new Error(
        "Aucun ordinateur n'est disponible pour déposer le fichier.",
      );
    if (!options.singleUser && options.isolation !== "per-person")
      throw new Error("Le dépôt demande un ordinateur réservé à la personne.");
    const siegePersonnel = async () => {
      const actor = await options.actorFor(actorId);
      const profile = await options.profileFor(actor, botId);
      if (!canUseComputer(profile, actor, options.servicesEnabled))
        throw new Error(
          "Ce collègue IA ne peut pas utiliser l'ordinateur pour cette personne.",
        );
      const seat = await gateway.seatFor(botId, actor.id);
      if (
        !options.singleUser &&
        (seat.key.kind !== "person" || seat.key.personId !== actor.id)
      )
        throw new Error(
          "Le dépôt demande un ordinateur réservé à la personne.",
        );
      return seat;
    };
    await siegePersonnel();
    return async (name, bytes) => {
      // Un retrait de droit pendant le téléchargement prend effet avant le dépôt.
      const seat = await siegePersonnel();
      return gateway.saveFileToComputer(
        seat,
        { id: actorId, userId: actorId, initiator },
        name,
        bytes,
      );
    };
  };
}

/**
 * Escouade (#2136) : ce que la lecture d'un document Word dit de sa protection (#1077), dit aussi à sa
 * copie sur l'ordinateur, avec son suivi des modifications. C'est là que le collègue IA le modifie :
 * sans cette note, il changeait un document protégé sans le savoir, et la personne ne l'apprenait pas.
 * La copie est déjà faite : une lecture qui échoue n'y change rien, et se dit.
 */
async function noteDuDocument(
  name: string,
  bytes: Uint8Array,
  reader: string | undefined,
  extract: OfficeExtractor,
): Promise<string> {
  if (!/\.docx$/i.test(name)) return "";
  try {
    const read = await extract(bytes, {
      maxCharacters: 1,
      ...(reader ? { reader } : {}),
    });
    return noteAvantModification(read.ok ? read.value : null);
  } catch {
    return noteAvantModification(null);
  }
}

export async function saveDownloadedFile(
  connection: {
    actorId?: string;
    saveFileToComputer?: SaveFileToComputer;
    signal?: AbortSignal;
  },
  name: string,
  response: Response,
  extract: OfficeExtractor = extractOfficeText,
): Promise<McpCallResult> {
  const refus = (text: string): McpCallResult => ({
    text,
    isError: true,
    truncated: false,
    definitive: true,
  });
  const refuserAvantLecture = async (text: string) => {
    await response.body?.cancel().catch(() => {});
    return refus(text);
  };
  const longueur = response.headers.get("content-length");
  const incomplet =
    "Le téléchargement est incomplet. Aucun fichier n'a été déposé.";
  const tropLong = "Le fichier dépasse la limite de 1 000 000 octets.";
  if (!connection.saveFileToComputer)
    return refuserAvantLecture(
      "Aucun ordinateur n'est disponible pour déposer le fichier.",
    );
  if (response.status !== 200 || response.headers.has("content-range"))
    return refuserAvantLecture(incomplet);
  if (Number(longueur) > MAX_COMPUTER_FILE_BYTES)
    return refuserAvantLecture(tropLong);
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesAtMost(response, MAX_COMPUTER_FILE_BYTES);
  } catch {
    // Escouade (#682) : un flux coupé en route (connexion tombée, délai du téléchargement) est un
    // téléchargement incomplet, dit comme tel au modèle et au registre, et non par l'erreur du
    // runtime. Le poste n'a rien reçu : les octets ne partent qu'une fois tous lus. Un arrêt du tour
    // reste un arrêt, comme après la lecture.
    connection.signal?.throwIfAborted();
    return refus(incomplet);
  }
  if (!bytes) return refus(tropLong);
  // fetch décompresse le corps. Dans ce cas, Content-Length décrit la version compressée.
  if (
    longueur !== null &&
    !response.headers.has("content-encoding") &&
    bytes.byteLength !== Number(longueur)
  )
    return refus(incomplet);
  connection.signal?.throwIfAborted();
  const receipt = await connection.saveFileToComputer(name, bytes);
  const note = await noteDuDocument(name, bytes, connection.actorId, extract);
  return {
    text: JSON.stringify(receipt),
    isError: false,
    truncated: false,
    ...(note ? { note } : {}),
  };
}
