// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/*
 * #26 : dans l'image tout-en-un, un dossier par collègue IA dès que plusieurs personnes se
 * connectent. Le script décide la valeur par défaut, le service `computer` ne l'appelle que si
 * l'exploitant n'a rien posé.
 */
const root = `${import.meta.dir}/../..`;
const script = `${root}/docker/s6/scripts/separate-workspaces.sh`;
const run = readFileSync(`${root}/docker/s6/s6-rc.d/computer/run`, "utf8");

function decide(environment: Record<string, string>): string {
  const result = Bun.spawnSync(["sh", script], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...environment },
  });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().trim();
}

/** Le bloc du service `computer` qui pose la valeur, exécuté seul avec ce script. */
function served(environment: Record<string, string>): string {
  const start = run.indexOf("cd /app/agent-computer");
  const end = run.indexOf("\nset --", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const block = run
    .slice(start, end)
    .replace("cd /app/agent-computer", "")
    .replaceAll(
      "/etc/s6-overlay/scripts/separate-workspaces.sh",
      `sh ${script}`,
    );
  const result = Bun.spawnSync(
    ["sh", "-euc", `${block}\nprintf %s "\${COMPUTER_SEPARATE_WORKSPACES}"`],
    { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...environment } },
  );
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

describe("dossiers séparés par défaut dans l'image tout-en-un", () => {
  test("plusieurs personnes : séparés sans réglage", () => {
    expect(decide({ PROCONNECT_CLIENT_ID: "client" })).toBe("on");
    expect(decide({ MICROSOFT_OAUTH_CLIENT_ID: "client" })).toBe("on");
    expect(decide({})).toBe("on");
  });

  test("une personne seule sans connexion : un seul dossier, comme avant", () => {
    expect(decide({ OPENBOT_SINGLE_USER: "true" })).toBe("off");
    expect(decide({ OPENBOT_SINGLE_USER: " true\n" })).toBe("off");
    expect(decide({ OPENBOT_DEV_NO_AUTH: "true" })).toBe("off");
  });

  test("un fournisseur d'identité l'emporte sur le mode une personne", () => {
    expect(
      decide({ OPENBOT_SINGLE_USER: "true", GOOGLE_OAUTH_CLIENT_ID: "client" }),
    ).toBe("on");
    expect(
      decide({ OPENBOT_SINGLE_USER: "true", OKTA_OAUTH_CLIENT_ID: "client" }),
    ).toBe("on");
  });

  test("une valeur autre que true ne vaut pas mode une personne", () => {
    expect(decide({ OPENBOT_SINGLE_USER: "false" })).toBe("on");
    expect(decide({ OPENBOT_SINGLE_USER: "yes" })).toBe("on");
  });

  test("le service computer applique la valeur par défaut quand rien n'est posé", () => {
    expect(served({ MICROSOFT_OAUTH_CLIENT_ID: "client" })).toBe("on");
    expect(served({ OPENBOT_SINGLE_USER: "true" })).toBe("off");
    expect(
      served({
        MICROSOFT_OAUTH_CLIENT_ID: "client",
        COMPUTER_SEPARATE_WORKSPACES: "",
      }),
    ).toBe("on");
  });

  test("le service computer garde la valeur posée par l'exploitant", () => {
    expect(
      served({
        MICROSOFT_OAUTH_CLIENT_ID: "client",
        COMPUTER_SEPARATE_WORKSPACES: "off",
      }),
    ).toBe("off");
    expect(
      served({
        OPENBOT_SINGLE_USER: "true",
        COMPUTER_SEPARATE_WORKSPACES: "on",
      }),
    ).toBe("on");
  });

  test("la valeur est posée avant que les variables soient transmises au poste", () => {
    expect(run.indexOf("separate-workspaces.sh")).toBeLessThan(
      run.indexOf("\nset --"),
    );
    expect(run).toContain(
      "COMPUTER_SEPARATE_WORKSPACES COMPUTER_MEMORY_HIGH_PERCENT",
    );
  });
});
