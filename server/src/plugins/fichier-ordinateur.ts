// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  MAX_COMPUTER_FILE_BYTES,
  readBytesAtMost,
} from "@openbot/shared/file-download";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import {
  type ComputerAccessProfile,
  canUseComputer,
} from "../agents/computer-access";
import type { AgentActor } from "../agents/profile-types";
import { ApprovalRefusedError } from "../approvals/types";
import type { AuditInitiator } from "../audit";
import { cutAtCodeUnits } from "../channels/text";
import type { ComputerGateway } from "../computer/gateway";
import { surUneLigne } from "../documents/pdf-text";
import {
  commeLu,
  markdownText,
  messageDuReseau,
  PORTE_UNE_ADRESSE,
} from "./markdown-link";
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

/** Le nom le plus long montré pour une copie : une ligne du fil, pas un paragraphe écrit par un tiers. */
const NOM_DE_COPIE = 120;

/**
 * Escouade (#1993) : le nom d'un fichier copié, tel que le reçu et les refus le portent. Un tiers l'a
 * choisi : sur une ligne, sans caractère invisible ni de contrôle (`surUneLigne`), et coupé s'il est long.
 */
export function nomDeCopie(name: string): string {
  const nom = surUneLigne(name).trim();
  return nom.length > NOM_DE_COPIE
    ? `${cutAtCodeUnits(nom, NOM_DE_COPIE).toWellFormed().trimEnd()}…`
    : nom;
}

/**
 * Escouade (#1993) : une copie qui n'a pas eu lieu nomme son fichier, son Markdown échappé. Le refus va
 * aussi au registre : un nom qui porte une adresse n'y est pas recopié, comme celui d'un fichier Google
 * Drive (#519).
 */
export function copieRefusee(name: string, motif: string): string {
  return `${fichierNomme(name)} n'a pas été copié sur l'ordinateur. ${motif}`;
}

function fichierNomme(name: string): string {
  const nom = nomDeCopie(name);
  return nom === "" || PORTE_UNE_ADRESSE.test(commeLu(nom))
    ? "Un fichier dont le nom ne peut pas être répété ici"
    : `« ${markdownText(nom)} »`;
}

/** Le motif d'un fichier trop lourd, avec la limite. */
export const COPIE_TROP_LOURDE =
  "Le fichier dépasse la taille permise : 1 Mo (1 000 000 octets) au plus.";

export async function saveDownloadedFile(
  connection: { saveFileToComputer?: SaveFileToComputer; signal?: AbortSignal },
  name: string,
  response: Response,
): Promise<McpCallResult> {
  const refus = (motif: string): McpCallResult => ({
    text: copieRefusee(name, motif),
    isError: true,
    truncated: false,
    definitive: true,
  });
  const refuserAvantLecture = async (motif: string) => {
    await response.body?.cancel().catch(() => {});
    return refus(motif);
  };
  const longueur = response.headers.get("content-length");
  const incomplet =
    "Le téléchargement est incomplet. Aucun fichier n'a été déposé.";
  if (!connection.saveFileToComputer)
    return refuserAvantLecture(
      "Aucun ordinateur n'est disponible pour déposer le fichier.",
    );
  if (response.status !== 200 || response.headers.has("content-range"))
    return refuserAvantLecture(incomplet);
  if (Number(longueur) > MAX_COMPUTER_FILE_BYTES)
    return refuserAvantLecture(COPIE_TROP_LOURDE);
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
  if (!bytes) return refus(COPIE_TROP_LOURDE);
  // fetch décompresse le corps. Dans ce cas, Content-Length décrit la version compressée.
  if (
    longueur !== null &&
    !response.headers.has("content-encoding") &&
    bytes.byteLength !== Number(longueur)
  )
    return refus(incomplet);
  connection.signal?.throwIfAborted();
  let receipt: Awaited<ReturnType<SaveFileToComputer>>;
  try {
    receipt = await connection.saveFileToComputer(name, bytes);
  } catch (error) {
    // Une carte qui attend, un refus de la porte ou un arrêt du tour gardent leur sens pour la suite.
    if (
      connection.signal?.aborted ||
      error instanceof HeadlessToolSuspension ||
      error instanceof ApprovalRefusedError
    )
      throw error;
    // Escouade (#1993) : l'ordinateur ne l'a pas pris, ou ne l'a pas confirmé : on ne sait pas lequel.
    const dit = messageDuReseau(error);
    return {
      text: `${fichierNomme(name)} : la copie sur l'ordinateur n'est pas confirmée.${dit ? ` ${dit}` : ""}`,
      isError: true,
      truncated: false,
      definitive: true,
    };
  }
  // Escouade (#1993) : le nom d'origine, que le chemin (`import-…`) ne dit pas.
  return {
    text: JSON.stringify({ ...receipt, name: nomDeCopie(name) }),
    isError: false,
    truncated: false,
  };
}
