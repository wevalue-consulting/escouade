// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { EnterpriseSettings } from "./settings-store";

/**
 * Escouade (#29) : ce que la configuration fixe de la liste des modèles, et ce qu'elle a d'étrange.
 *
 * Sorti d'index.ts pour être testé : c'est ce que le serveur passe à `fixSettings` au démarrage.
 */

/** Les réglages à fixer au démarrage, ou rien quand l'écran garde la main. */
export function modelSettingsFixedBy(config: {
  singleUser: boolean;
  modelAllowlist?: string[];
}): Partial<EnterpriseSettings> | undefined {
  // Une personne seule voit tous les modèles de son fournisseur ; rien ne la restreint.
  if (config.singleUser)
    return { modelAllowlist: { enabled: false, models: [] } };
  // En équipe, MODEL_ALLOWLIST fixe la liste ; l'écran ne la change plus.
  if (config.modelAllowlist)
    return { modelAllowlist: { enabled: true, models: config.modelAllowlist } };
  return undefined;
}

/**
 * Ce qu'il faut dire à l'exploitant au démarrage : les entrées d'un autre fournisseur, qui ne
 * laisseront jamais passer aucun modèle, et un modèle par défaut absent de la liste, qui fera
 * refuser chaque collègue IA intégré qui l'utilise.
 *
 * Escouade (#308) : une entrée sans fournisseur n'est pas d'un autre fournisseur. Elle est dite à
 * part : jamais proposée, elle n'autorise qu'un collègue IA distant dont la réponse donne ce nom
 * exact. Une faute de frappe (`albert-large` pour `openai/albert-large`) s'y lit.
 */
export function modelAllowlistProblems(
  entries: readonly string[],
  model: { provider: string; defaultModel: string },
): { foreign: string[]; withoutProvider: string[]; defaultMissing: boolean } {
  return {
    foreign: entries.filter(
      (entry) => entry.includes("/") && !entry.startsWith(`${model.provider}/`),
    ),
    withoutProvider: entries.filter((entry) => !entry.includes("/")),
    defaultMissing: !entries.includes(
      `${model.provider}/${model.defaultModel}`,
    ),
  };
}
