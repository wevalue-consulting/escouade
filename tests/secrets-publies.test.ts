// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { loadConfig } from "../server/src/config";
import {
  PUBLISHED_SECRETS,
  publishedSecretRefusal,
} from "../shared/published-secrets";
import { loadWorkerEnv } from "../worker/src/env";

/**
 * Escouade (#1908) : aucun secret n'a de valeur par défaut dans le dépôt, et une valeur que le dépôt a
 * publiée arrête chaque service qui la reçoit. `scripts/start-restart-guard.test.ts` tient la
 * génération par `scripts/start.sh`.
 */
const DEPOT = join(import.meta.dir, "..");
const lire = (chemin: string) => readFileSync(join(DEPOT, chemin), "utf8");
const NOMS = Object.keys(PUBLISHED_SECRETS) as Array<
  keyof typeof PUBLISHED_SECRETS
>;

/** Un environnement avec lequel le serveur charge sa configuration. */
const SERVEUR = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://openbot:openbot@127.0.0.1:5432/openbot",
  KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  OPENBOT_SINGLE_USER: "true",
  TENANT_PACKAGE_DIR: "../examples/default",
};

describe("la composition n'écrit aucun secret (#1908)", () => {
  test("aucune composition ni aucun exemple de .env ne donne une valeur publiée, et la composition n'en a pas d'autre par défaut", () => {
    const compositions = [
      "docker-compose.yml",
      ...readdirSync(join(DEPOT, "docker/compose")).map(
        (nom) => `docker/compose/${nom}`,
      ),
      ".env.example",
      ".env.souverain.example",
      ".env.personal.example",
    ];
    for (const chemin of compositions)
      for (const valeur of Object.values(PUBLISHED_SECRETS))
        expect({
          chemin,
          valeur,
          donne: lire(chemin).includes(valeur),
        }).toEqual({ chemin, valeur, donne: false });
    // Une autre valeur par défaut serait tout autant publiée.
    const composition = lire("docker-compose.yml");
    for (const nom of NOMS) {
      const lectures = [
        ...composition.matchAll(new RegExp(`\\$\\{${nom}([^}]*)\\}`, "g")),
      ].map((lu) => lu[1]);
      expect(lectures.length).toBeGreaterThan(1);
      expect({ nom, lectures: [...new Set(lectures)] }).toEqual({
        nom,
        lectures: [":-"],
      });
    }
  });

  test("start.sh reconnaît les mêmes valeurs publiées que les services, et ne s'en sert pas comme défaut", () => {
    const script = lire("scripts/start.sh");
    const [, reconnues = ""] =
      /^ {4}(openbot-dev-[^)]*)\) return 0 ;;$/m.exec(script) ?? [];
    expect(reconnues.split("|").sort()).toEqual(
      Object.values(PUBLISHED_SECRETS).sort(),
    );
    expect(script.match(/openbot-dev-/g)?.length).toBe(NOMS.length);
  });

  test("sans aucun secret, chaque profil de la composition se lit", () => {
    const dossier = mkdtempSync(join(tmpdir(), "escouade-secrets-"));
    try {
      for (const fichiers of [
        ["docker-compose.yml"],
        ["docker-compose.yml", "docker/compose/essai.yml"],
      ])
        for (const profils of [[], ["openbot"], ["harness"]]) {
          const lu = Bun.spawnSync(
            [
              "docker",
              "compose",
              ...fichiers.flatMap((nom) => ["-f", join(DEPOT, nom)]),
              "--project-directory",
              dossier,
              "--env-file",
              "/dev/null",
              ...profils.flatMap((nom) => ["--profile", nom]),
              "config",
              "--quiet",
            ],
            {
              env: {
                PATH: process.env.PATH ?? "",
                PICKED_HARNESS_IMAGE: "harnais:essai",
              },
              stderr: "pipe",
            },
          );
          expect({
            fichiers,
            profils,
            code: lu.exitCode,
            erreur: lu.exitCode === 0 ? "" : lu.stderr.toString(),
          }).toEqual({ fichiers, profils, code: 0, erreur: "" });
        }
    } finally {
      rmdirSync(dossier);
    }
  }, 30_000);

  test("le superviseur n'est joint que par le serveur", () => {
    const { services, networks } = parse(lire("docker-compose.yml")) as {
      services: Record<string, { networks?: string[] }>;
      networks: Record<string, unknown>;
    };
    expect(Object.keys(networks)).toContain("superviseur");
    expect(services.supervisor?.networks).toEqual(["superviseur"]);
    expect(
      Object.entries(services)
        .filter(([, service]) => service.networks?.includes("superviseur"))
        .map(([nom]) => nom)
        .sort(),
    ).toEqual(["server", "supervisor"]);
  });
});

describe("une valeur publiée arrête le service qui la reçoit (#1908)", () => {
  test("le refus nomme chaque secret publié, et lui seul, sans répéter sa valeur", () => {
    expect(publishedSecretRefusal({})).toBeNull();
    expect(
      publishedSecretRefusal({
        COMPUTER_TOKEN: "une-vraie-valeur",
        SUPERVISOR_TOKEN: "",
      }),
    ).toBeNull();
    for (const nom of NOMS) {
      const refus = publishedSecretRefusal({
        [nom]: ` ${PUBLISHED_SECRETS[nom]}\n`,
      });
      expect(refus).toStartWith(`${nom} : valeur d'exemple`);
      expect(refus).toContain("openssl rand -hex 32");
      expect(refus).not.toContain("openbot-dev");
    }
    expect(publishedSecretRefusal(PUBLISHED_SECRETS)).toStartWith(
      "COMPUTER_TOKEN, SUPERVISOR_TOKEN, WORKER_SHARED_SECRET : ",
    );
    // Sous un autre de ces noms aussi.
    expect(
      publishedSecretRefusal({
        COMPUTER_TOKEN: PUBLISHED_SECRETS.SUPERVISOR_TOKEN,
      }),
    ).toStartWith("COMPUTER_TOKEN : ");
    // La section que le refus nomme existe.
    expect(lire("docs/deployment.md")).toContain(
      "### Changer les secrets des ordinateurs\n",
    );
  });

  test("le serveur, seul utilisateur compris, et le planificateur", () => {
    expect(() => loadConfig(SERVEUR)).not.toThrow();
    for (const nom of NOMS)
      expect(() =>
        loadConfig({ ...SERVEUR, [nom]: PUBLISHED_SECRETS[nom] }),
      ).toThrow(`${nom} : valeur d'exemple`);
    const planificateur = {
      WORKER_SHARED_SECRET: "une-vraie-valeur",
      SERVER_INTERNAL_URL: "http://server:3001",
      DATABASE_URL: SERVEUR.DATABASE_URL,
    };
    expect(() => loadWorkerEnv(planificateur)).not.toThrow();
    expect(() =>
      loadWorkerEnv({
        ...planificateur,
        WORKER_SHARED_SECRET: PUBLISHED_SECRETS.WORKER_SHARED_SECRET,
      }),
    ).toThrow("WORKER_SHARED_SECRET : valeur d'exemple");
  });

  test.each([
    ["agent-computer", "COMPUTER_TOKEN"],
    ["supervisor", "COMPUTER_TOKEN"],
    ["supervisor", "SUPERVISOR_TOKEN"],
  ] as const)(
    "%s sort en erreur avec %s publié, avant d'écouter",
    async (service, nom) => {
      const enfant = Bun.spawn([process.execPath, "src/index.ts"], {
        cwd: join(DEPOT, service),
        env: {
          PATH: process.env.PATH ?? "",
          HOME: tmpdir(),
          PORT: "4999",
          COMPUTER_TOKEN: "une-vraie-valeur",
          SUPERVISOR_TOKEN: "une-vraie-valeur",
          [nom]: PUBLISHED_SECRETS[nom],
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const garde = setTimeout(() => enfant.kill("SIGKILL"), 10_000);
      const [code, erreur] = await Promise.all([
        enfant.exited,
        new Response(enfant.stderr).text(),
      ]);
      clearTimeout(garde);
      expect({ code, erreur: erreur.trim() }).toEqual({
        code: 1,
        erreur: publishedSecretRefusal({ [nom]: PUBLISHED_SECRETS[nom] }) ?? "",
      });
    },
    20_000,
  );

  test("les images de l'ordinateur et du superviseur portent la liste", () => {
    for (const service of ["agent-computer", "supervisor"])
      expect(lire(`${service}/Dockerfile`)).toContain(
        "COPY shared/published-secrets.ts /shared/published-secrets.ts\n",
      );
  });
});
