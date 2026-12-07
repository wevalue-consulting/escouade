// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { PlanModelConfig } from "../../src/agents/plan-model";

/**
 * Un plan d'abonnement donné tel quel, pour les tests du code des plans qui reste jusqu'au retrait
 * du bureau (spec 09, issue 4).
 *
 * Escouade (#181) : aucune variable n'en rend plus (`planModelForEnvironment` rend toujours
 * `undefined`). Ces tests passaient par `CLAUDE_CODE_OAUTH_TOKEN` ou `CHATGPT_AUTH_FILE` et un
 * harnais installé ; ils reçoivent ici le plan que ces variables donnaient : l'adresse du harnais,
 * suivie de `/model` pour Claude, et le jeton du harnais.
 */
export function planDeTest(
  provider: PlanModelConfig["provider"],
  harnais: string,
  token = "owned-harness-token",
): PlanModelConfig {
  const endpoint = new URL(harnais);
  if (provider === "claude")
    endpoint.pathname = `${endpoint.pathname.replace(/\/$/, "")}/model`;
  return { provider, endpoint, token };
}
