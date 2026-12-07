// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/** Une liste vide représente le mode historique où toute l'instance forme un seul service. */
export function declareServices(
  raw: string | undefined,
  singleUser: boolean,
): string[] {
  const value = raw?.trim();
  if (!value) {
    if (singleUser) return [];
    throw new Error(
      "Plusieurs personnes peuvent se connecter. Déclarez leurs services dans OPENBOT_SERVICES, séparés par des virgules, ou écrivez OPENBOT_SERVICES=instance si toute l'instance forme un seul service.",
    );
  }
  if (value === "instance") return [];
  const names = value.split(",").map((name) => name.trim());
  if (names.some((name) => !name || name === "instance")) {
    throw new Error(
      "OPENBOT_SERVICES attend des noms séparés par des virgules. Le nom réservé instance s'emploie seul.",
    );
  }
  return [...new Set(names)];
}

export function declaredMembership(
  declared: readonly string[],
  groups: readonly string[],
): string[] {
  return declared.filter((service) => groups.includes(service));
}
