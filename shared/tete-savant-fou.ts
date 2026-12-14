// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#851) : la graine de la tête de Dr Éclosion, le collègue IA qui fabrique les collègues
 * IA. C'est une tête de savant fou, une mèche ébouriffée et des lunettes rondes de labo, dessinée
 * par `app/src/components/agents/colleague-face.tsx`. La seule tête à porter des accessoires : une
 * exception à la direction « Regard » (#539), que Félix accepte pour Dr Éclosion seul.
 *
 * Seul un paquet de déploiement la donne (`examples/service-public/agents.yaml`). Une personne qui
 * la demande pour son collègue IA, à la création ou en le modifiant, ne l'obtient pas
 * (`server/src/agents/routes.ts`), et la copie de Dr Éclosion ne la garde pas
 * (`server/src/agents/profile-store.ts`).
 */
export const TETE_SAVANT_FOU = "savant-fou";
