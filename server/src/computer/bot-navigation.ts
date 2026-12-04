// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : ce que la navigation d'un collègue IA doit savoir du déploiement (#63), réuni ici pour
 * être testé plutôt qu'écrit à la main dans `index.ts`.
 *
 * - `networkPolicyFor` : la politique réseau effective d'un poste, la même qui lui est poussée
 *   (`withPolicyPushOnWake`) et que la navigation lit pour décider d'un nom interne (`client.ts`).
 *   Un navigateur de personne (`person-…`) reçoit la sienne ; un collègue IA, celle que les contrôles
 *   d'entreprise calculent pour lui (groupes de son propriétaire). Sans contrôles, rien : la
 *   navigation refuse alors tout nom interne, et le poste attend sa politique.
 * - `searchService` : l'adresse du SearXNG du déploiement, relue à chaque appel comme le fait l'outil
 *   (`searxngEndpoint`), que la navigation d'un collègue IA refuse toujours.
 *
 * Une seule fonction pour la poussée et pour la navigation : un branchement faux (la politique du
 * navigateur de la personne donnée à tous les collègues IA, par exemple, qui ouvrirait les noms
 * qu'elle liste) se voit dans un test au lieu de passer inaperçu.
 */
import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { searxngEndpoint } from "../plugins/searxng-address";
import type { EgressPolicy } from "./policy-network";

type Environment = Record<string, string | undefined>;

export type ComputerNavigationOptions = {
  networkPolicyFor: (
    botId: string,
  ) => Promise<EgressPolicy | undefined> | undefined;
  searchService: () => string | null;
};

export function computerNavigationOptions(input: {
  /** La politique du navigateur de chaque personne (`personBrowserEgressPolicy`). */
  personBrowserPolicy: EgressPolicy;
  /** Les contrôles d'entreprise, quand ils sont installés (`enterpriseControls`). */
  controls: () =>
    | { policyForBot: (botId: string) => Promise<EgressPolicy> }
    | undefined;
  environment?: Environment;
}): ComputerNavigationOptions {
  return {
    networkPolicyFor: (botId) =>
      isPersonBrowserId(botId)
        ? Promise.resolve(input.personBrowserPolicy)
        : input.controls()?.policyForBot(botId),
    searchService: () => searxngEndpoint(input.environment ?? process.env),
  };
}
