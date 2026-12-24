// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1908) : les secrets que ce dépôt a publiés comme valeurs par défaut, et leur refus.
 *
 * `docker-compose.yml` et `scripts/start.sh` les donnaient quand `.env` ne disait rien. Ils n'y sont
 * plus, mais un `.env` ou un environnement peut encore les porter. Une valeur lisible dans un dépôt
 * public n'est pas un secret : le serveur, l'ordinateur, le superviseur et le planificateur refusent
 * de démarrer avec elle, sur toutes les installations, l'essai d'une personne seule compris
 * (`scripts/start.sh` y génère les vrais).
 *
 * Sans dépendance : les images de l'ordinateur et du superviseur copient ce fichier à côté de leur
 * propre source (leurs `Dockerfile`).
 */
export const PUBLISHED_SECRETS = {
  COMPUTER_TOKEN: "openbot-dev-computer-token",
  SUPERVISOR_TOKEN: "openbot-dev-supervisor-token",
  WORKER_SHARED_SECRET: "openbot-dev-worker-secret",
} as const;

/**
 * La phrase du refus, qui nomme chaque secret resté à sa valeur publiée et dit quoi faire, ou null.
 * Elle ne répète pas les valeurs.
 */
export function publishedSecretRefusal(
  environment: Record<string, string | undefined>,
): string | null {
  const published = Object.entries(PUBLISHED_SECRETS)
    .filter(([name, value]) => environment[name]?.trim() === value)
    .map(([name]) => name);
  if (published.length === 0) return null;
  return `${published.join(", ")} : valeur d'exemple, publiée dans le dépôt. Écrivez dans .env une valeur générée pour chaque secret nommé (openssl rand -hex 32), puis relancez. Avec scripts/start.sh, relancez-le : il les génère. Voir « Changer les secrets des ordinateurs » dans docs/deployment.md.`;
}
