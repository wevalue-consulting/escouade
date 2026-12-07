// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createContext } from "react";

/**
 * Escouade (spec 16, question 13) : le nom du collègue IA dont les messages portent les cartes de
 * consultation de cette conversation, pour que « Demander à » le nomme (« <Nom> vous a consulté… »).
 *
 * Seul le collègue de la conversation consulte : un collègue consulté n'a ni sous-agent ni relais, et
 * la réponse d'un collègue à qui l'on a passé le relais arrive en texte, sans ses étapes. Absent (une
 * carte dessinée hors d'une conversation, un profil pas encore chargé), le texte dit « Un collègue
 * IA ».
 */
export const NomDuConsultantContext = createContext<string | undefined>(
  undefined,
);
