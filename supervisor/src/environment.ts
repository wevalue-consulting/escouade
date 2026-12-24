import { computerTokenFor } from "../../shared/computer-token";
import type { ComputerNames } from "./names";

/**
 * What a computer is told about itself.
 *
 * Kept separate from the HTTP server so the exact environment boundary is testable without
 * starting a listener or connecting to Docker. Nothing here is caller-supplied: a request says
 * whose computer, never what to run or what to set.
 */
export function environmentFor(
  names: Pick<ComputerNames, "kind" | "id">,
  env: Record<string, string | undefined> = process.env,
): string[] {
  /*
   * Escouade (#550) : et le mandataire de sortie du déploiement (`SORTIE_URL`), par lequel sort un
   * ordinateur posé sur le réseau interne de la composition (`COMPUTER_NETWORK`). Sans lui, un tel
   * ordinateur ne joindrait rien ; sans le réseau, il sortirait en direct comme avant.
   */
  const passthrough = Object.entries(env).filter(
    ([key]) => key.startsWith("EGRESS_PROXY") || key === "SORTIE_URL",
  );
  const deploymentToken = env.COMPUTER_TOKEN?.trim() || undefined;
  /*
   * Its own token, never the deployment's.
   *
   * A Bot can read whatever its computer's process was started with (`/proc/1/environ`), so whatever
   * is put here is the Bot's. The deployment's token opens every computer; this one opens only the
   * computer it is in, which the Bot is already on. The server derives the same value for the same
   * computer when it calls it (shared/computer-token.ts). And since `ensure` replaces a computer
   * holding any token but this one (`holdsCurrentToken`), a computer created before this holding the
   * deployment's token is replaced, volumes kept, the next time it is asked for.
   */
  const computerToken = deploymentToken
    ? computerTokenFor(deploymentToken, { kind: names.kind, id: names.id })
    : undefined;
  const spireSocketVolume = env.SPIRE_AGENT_SOCKET_VOLUME;
  // Fail fast here rather than forwarding an invalid mode that crashes the child at
  // `browserModeFromEnv`: whitespace-only is falsy after trim, anything else must be headless
  // or headed.
  const rawBrowserMode = env.COMPUTER_BROWSER_MODE?.trim() || undefined;
  if (
    rawBrowserMode !== undefined &&
    rawBrowserMode !== "headless" &&
    rawBrowserMode !== "headed"
  ) {
    throw new Error(
      `COMPUTER_BROWSER_MODE must be headless or headed, not ${JSON.stringify(env.COMPUTER_BROWSER_MODE)}.`,
    );
  }
  const browserMode = rawBrowserMode;
  return [
    /*
     * The seat a request that names no Bot falls back to. An isolated Bot's computer is that Bot's,
     * as every computer was before; a person's computer carries several Bots and leaves the default.
     */
    ...(names.kind === "bot" ? [`COMPUTER_BOT_ID=${names.id}`] : []),
    // And a person's computer is told it is that person's: Record runs in its Bots' browsers, which it refuses on the
    // computer every person shares (agent-computer's person-access.ts).
    ...(names.kind === "person" ? [`COMPUTER_PERSON_ID=${names.id}`] : []),
    /*
     * A folder each. A person's computer carries every Bot that person uses, and each keeps its own
     * files and starts its shell there, as each keeps its own browser profile. On an isolated Bot's
     * computer there is one Bot and one folder, which is the same rule with nothing to separate.
     */
    "COMPUTER_SEPARATE_WORKSPACES=on",
    // Escouade (#1016) : aucun rapport de plantage de Bun vers bun.report, même depuis une image
    // construite avant qu'elle le pose elle-même (#994).
    "DO_NOT_TRACK=1",
    ...(computerToken ? [`COMPUTER_TOKEN=${computerToken}`] : []),
    ...(spireSocketVolume
      ? ["SPIFFE_ENDPOINT_SOCKET=/tmp/spire-agent/public/api.sock"]
      : []),
    ...(browserMode ? [`COMPUTER_BROWSER_MODE=${browserMode}`] : []),
    ...passthrough.map(([key, value]) => `${key}=${value ?? ""}`),
  ];
}

/**
 * Escouade (#550, revue de la PR 553) : ce que le superviseur dit au démarrage quand ses ordinateurs
 * seraient posés hors du réseau fermé de la composition, ou null.
 *
 * `SORTIE_URL` posée, c'est la forme fermée : ses ordinateurs vont sur
 * `<COMPUTER_NAMESPACE>-ordinateurs`, le réseau interne dont `sortie` est le seul chemin vers
 * l'extérieur. Un `COMPUTER_NETWORK` écrit dans `.env` avec une autre valeur (l'ancien commentaire de
 * `docker-compose.yml` demandait d'y poser le réseau du projet) les en sortirait en silence : leur
 * sortie ne serait plus tenue par le réseau. Vide, ils iraient sur le pont par défaut, où `sortie` ne
 * se joint pas. L'installation d'essai vide `SORTIE_URL` : rien à dire.
 */
export function networkWarning(
  env: Record<string, string | undefined>,
  namespace: string,
): string | null {
  if (!env.SORTIE_URL?.trim()) return null;
  const closed = `${namespace}-ordinateurs`;
  const network = env.COMPUTER_NETWORK?.trim() ?? "";
  if (network === closed) return null;
  const where = network
    ? `COMPUTER_NETWORK vaut « ${network} », et non « ${closed} »`
    : `COMPUTER_NETWORK est vide, au lieu de « ${closed} »`;
  return `${where}, le réseau fermé de la composition : les ordinateurs de ce superviseur sont posés hors de lui, et leur sortie n'est plus tenue par le réseau. Retirez COMPUTER_NETWORK de .env, puis relancez la composition.`;
}
