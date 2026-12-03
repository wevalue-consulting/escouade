// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Réglages imposés par le fork souverain, évalués avant tout autre module du serveur.
 *
 * Importé en premier par index.ts, si bien qu'un .env ne peut pas les rouvrir :
 * - aucune télémétrie CopilotKit (Segment / PostHog) ne quitte le déploiement ;
 * - aucun appel « phone home » de gestion distante.
 */
process.env.COPILOTKIT_TELEMETRY_DISABLED = "1";
process.env.DO_NOT_TRACK = "1";
process.env.OPENBOT_PRODUCT_TELEMETRY = "0";
process.env.OPENBOT_SELF_HOST_BANNER = "false";

export const SOVEREIGN_FORK = true;
