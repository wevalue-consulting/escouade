import { describe, expect, test } from "bun:test";
import { environmentFor, networkWarning } from "../src/environment";

/**
 * `HMAC-SHA256("secret", "openbot computer token v1\nbot:invoice-collector")`, worked out with
 * `openssl dgst -sha256 -hmac secret` rather than by the code under test: the computer's own token,
 * which is never the deployment's (shared/computer-token.ts).
 */
const INVOICE_COLLECTOR_TOKEN =
  "31db2a55d194c376fc535e591cc965ed9c597031945934f1913254fb8ca7e1cc";

describe("what the supervisor tells a computer about its browser", () => {
  test("passes the deployment's browser mode to an isolated Bot's computer", () => {
    expect(
      environmentFor(
        { kind: "bot", id: "invoice-collector" },
        { COMPUTER_TOKEN: "secret", COMPUTER_BROWSER_MODE: "headed" },
      ),
    ).toEqual([
      "COMPUTER_BOT_ID=invoice-collector",
      "COMPUTER_SEPARATE_WORKSPACES=on",
      "DO_NOT_TRACK=1",
      `COMPUTER_TOKEN=${INVOICE_COLLECTOR_TOKEN}`,
      "COMPUTER_BROWSER_MODE=headed",
    ]);
  });

  test("does not invent a browser mode when the deployment left it unset", () => {
    expect(
      environmentFor(
        { kind: "bot", id: "invoice-collector" },
        { COMPUTER_TOKEN: "secret" },
      ),
    ).toEqual([
      "COMPUTER_BOT_ID=invoice-collector",
      "COMPUTER_SEPARATE_WORKSPACES=on",
      "DO_NOT_TRACK=1",
      `COMPUTER_TOKEN=${INVOICE_COLLECTOR_TOKEN}`,
    ]);
  });

  test("a person's computer gives each of their Bots its own folder, and names no Bot", () => {
    // It carries every Bot the person uses, so no one Bot is its default, and files are kept apart
    // per Bot the way browser profiles already are.
    const environment = environmentFor(
      { kind: "person", id: "u-ada" },
      { COMPUTER_TOKEN: "secret" },
    );
    expect(environment).toContain("COMPUTER_SEPARATE_WORKSPACES=on");
    expect(
      environment.some((line) => line.startsWith("COMPUTER_BOT_ID=")),
    ).toBe(false);
    // Escouade (#1016) : même depuis une image qui ne le pose pas elle-même.
    expect(environment).toContain("DO_NOT_TRACK=1");
    // Told whose it is, so Record runs in its Bots' browsers there.
    expect(environment).toContain("COMPUTER_PERSON_ID=u-ada");
  });
});

describe("Escouade (#550) : le mandataire de sortie du déploiement", () => {
  test("un ordinateur reçoit SORTIE_URL, comme les proxys de sortie, et pas la liste de l'exploitant", () => {
    const environment = environmentFor(
      { kind: "person", id: "u-ada" },
      {
        COMPUTER_TOKEN: "secret",
        SORTIE_URL: "http://sortie:3128",
        SORTIE_HOTES: "albert.api.etalab.gouv.fr",
        EGRESS_PROXY_DEFAULT: "http://proxy.interne:8080",
      },
    );
    expect(environment).toContain("SORTIE_URL=http://sortie:3128");
    expect(environment).toContain(
      "EGRESS_PROXY_DEFAULT=http://proxy.interne:8080",
    );
    // La liste de l'exploitant est l'affaire du mandataire : l'ordinateur n'en a pas besoin.
    expect(environment.some((line) => line.startsWith("SORTIE_HOTES="))).toBe(
      false,
    );
  });

  test("vide, elle passe vide : l'ordinateur sort alors en direct, comme avant", () => {
    expect(
      environmentFor(
        { kind: "person", id: "u-ada" },
        { COMPUTER_TOKEN: "secret", SORTIE_URL: "" },
      ),
    ).toContain("SORTIE_URL=");
  });
});

describe("Escouade (#550) : des ordinateurs hors du réseau fermé se disent au démarrage", () => {
  test("le réseau fermé de la composition, ou l'installation d'essai : rien à dire", () => {
    expect(
      networkWarning(
        {
          SORTIE_URL: "http://sortie:3128",
          COMPUTER_NETWORK: "openbot-ordinateurs",
        },
        "openbot",
      ),
    ).toBeNull();
    expect(
      networkWarning({ SORTIE_URL: "", COMPUTER_NETWORK: "" }, "openbot"),
    ).toBeNull();
    expect(
      networkWarning(
        { SORTIE_URL: "", COMPUTER_NETWORK: "openbot_default" },
        "openbot",
      ),
    ).toBeNull();
  });

  test("un autre réseau, écrit dans .env, ou aucun, sous la forme fermée : un avertissement qui dit quoi faire", () => {
    const autre = networkWarning(
      {
        SORTIE_URL: "http://sortie:3128",
        COMPUTER_NETWORK: "openbot_default",
      },
      "openbot",
    );
    expect(autre).toStartWith(
      "COMPUTER_NETWORK vaut « openbot_default », et non « openbot-ordinateurs »",
    );
    expect(autre).toContain("Retirez COMPUTER_NETWORK de .env");
    expect(
      networkWarning({ SORTIE_URL: "http://sortie:3128" }, "seconde"),
    ).toStartWith(
      "COMPUTER_NETWORK est vide, au lieu de « seconde-ordinateurs »",
    );
  });

  /**
   * Le vrai démarrage (`src/index.ts`), et non la seule fonction : l'avertissement doit partir. Un
   * `COMPUTER_MEMORY_BYTES` illisible arrête le processus juste après, avant le serveur et Docker.
   */
  function demarrage(env: Record<string, string>) {
    const run = Bun.spawnSync([process.execPath, "src/index.ts"], {
      cwd: `${import.meta.dir}/..`,
      // Si l'arrêt passait un jour après le serveur, le test échouerait vite au lieu d'attendre.
      timeout: 10_000,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        SUPERVISOR_TOKEN: "essai",
        COMPUTER_MEMORY_BYTES: "pas-un-nombre",
        DOCKER_SOCKET: "/nonexistent/docker.sock",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(run.stderr.toString()).toContain("COMPUTER_MEMORY_BYTES");
    return `${run.stdout.toString()}${run.stderr.toString()}`;
  }

  test("le superviseur le dit à son démarrage, et se tait sur le réseau fermé", () => {
    expect(
      demarrage({
        SORTIE_URL: "http://sortie:3128",
        COMPUTER_NETWORK: "openbot_default",
      }),
    ).toContain(
      '"type":"computer-network-outside-closed","message":"COMPUTER_NETWORK vaut « openbot_default »',
    );
    expect(
      demarrage({
        SORTIE_URL: "http://sortie:3128",
        COMPUTER_NETWORK: "openbot-ordinateurs",
      }),
    ).not.toContain("computer-network-outside-closed");
  });
});
