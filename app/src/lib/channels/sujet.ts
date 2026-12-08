// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createContext, useContext } from "react";
import type { AgentChannel } from "./queries";

/**
 * Escouade (#505, spec 15) : un sujet est une conversation de la personne avec un collègue IA seul.
 * Celle d'une tâche confiée en est un dans la liste des sujets, marqué « Tâche confiée », mais elle
 * garde les mots d'une conversation : ni « Ce sujet », ni « Pour ce sujet », ni le refus qui parle
 * de nouveau sujet. Un groupe n'est jamais un sujet.
 */
export function isSubject(
  channel: Pick<AgentChannel, "agentIds" | "task">,
): boolean {
  return channel.agentIds.length === 1 && channel.task !== true;
}

/**
 * Escouade (#505, spec 15 §2) : si l'en-tête propose **Nouveau sujet**. Pas pour un groupe, ni pour
 * un collègue IA supprimé (la conversation n'est plus active), ni tant que son profil ne se lit pas :
 * un collègue IA que la personne ne peut plus utiliser ne se lit pas, et sa conversation s'ouvre en
 * lecture seulement.
 */
export function offersNewSubject(
  channel: Pick<AgentChannel, "agentIds" | "active"> | undefined,
  profileReadable: boolean,
): boolean {
  return (
    channel !== undefined &&
    channel.agentIds.length === 1 &&
    channel.active &&
    profileReadable
  );
}

/**
 * Escouade (#505) : vrai sous l'écran d'un sujet, pour les cartes de validation et ce qui est
 * autorisé dans le fil. Faux par défaut : un groupe, une tâche confiée, une consultation et la page
 * des validations gardent « Pour cette conversation ».
 */
export const SujetContext = createContext(false);

export function useInSubject(): boolean {
  return useContext(SujetContext);
}
