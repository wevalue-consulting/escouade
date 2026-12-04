// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopback } from "./support/boucle-locale";
import { PLANTS, plantTarget } from "./support/egress-sonde";
import { proxiedHost, startRefusingProxy } from "./support/proxy-refusant";

/**
 * Les outils du test de sortie réseau (`egress-copilotkit.integration.test.ts`), vérifiés voie par
 * voie : un préchargement ne garde que les voies où l'on a planté un appel.
 *
 * `support/egress-sonde.ts` tourne en sous-processus sous `support/egress-recorder.ts`, avec le
 * proxy du test, et plante un appel par voie. Chaque voie doit laisser sa trace : dans le relevé du
 * préchargement, ou dans celui du proxy, ou les deux. Une voie que le préchargement refuse doit
 * avoir reçu `EgressRefused`, et non l'erreur d'un réseau injoignable, sous la forme que la table
 * attend (levée, promesse rejetée, rappel ou événement), d'une garde qu'elle attend au relevé. Une
 * voie qui n'est pas
 * attendue au proxy ne doit pas y arriver : le préchargement l'a arrêtée avant. Le préchargement
 * n'est jamais chargé dans le processus du test : il en remplacerait les points d'entrée réseau pour
 * tous les fichiers suivants.
 */

const SUPPORT = fileURLToPath(new URL("./support/", import.meta.url));

describe("la boucle locale", () => {
  test.each([
    "127.0.0.1",
    "127.8.9.10",
    "localhost",
    "LOCALHOST",
    "::1",
    "[::1]",
    "::ffff:127.0.0.1",
    "0.0.0.0",
    "::",
    "/tmp/.s.PGSQL.5432",
  ])("%p en est", (host) => {
    expect(isLoopback(host)).toBe(true);
  });

  test.each([
    "",
    "127.sonde.invalid",
    "localhost.sonde.invalid",
    "192.168.1.26",
    "10.0.0.1",
    "192.0.2.1",
    "::ffff:192.0.2.1",
    "api.intelligence.copilotkit.ai",
    "relative/socket",
  ])("%p n'en est pas", (host) => {
    expect(isLoopback(host)).toBe(false);
  });
});

describe("le proxy du test", () => {
  test("lit l'hôte d'une requête HTTP et d'un tunnel", () => {
    expect(
      proxiedHost("GET http://192.0.2.1:9/x HTTP/1.1\r\nHost: a\r\n"),
    ).toBe("192.0.2.1");
    expect(proxiedHost("CONNECT api.example.com:443 HTTP/1.1\r\n")).toBe(
      "api.example.com",
    );
  });

  test("rend une chaîne vide pour une requête qu'il ne sait pas lire", () => {
    expect(proxiedHost("GET /relatif HTTP/1.1\r\n")).toBe("");
    expect(proxiedHost("\u0016\u0003\u0001")).toBe("");
  });
});

describe("le préchargement de sortie réseau", () => {
  test("chaque voie plantée est notée et refusée, par le préchargement ou par le proxy", async () => {
    const directory = mkdtempSync(join(tmpdir(), "escouade-sonde-"));
    const log = join(directory, "releve.jsonl");
    const proxy = startRefusingProxy();
    try {
      const child = Bun.spawn(
        [
          "bun",
          "--preload",
          join(SUPPORT, "egress-recorder.ts"),
          join(SUPPORT, "egress-sonde.ts"),
        ],
        {
          env: {
            PATH: process.env.PATH ?? "",
            HOME: directory,
            ESCOUADE_EGRESS_LOG: log,
            ...proxy.env,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const exitCode = await child.exited;
      const output = await new Response(child.stderr).text();
      const errors = JSON.parse(
        (await new Response(child.stdout).text()).trim() || "{}",
      ) as Record<string, { name: string; form: string; api?: string }>;
      expect({ exitCode, output: exitCode === 0 ? "" : output }).toEqual({
        exitCode: 0,
        output: "",
      });

      const noted = existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line.trim() !== "")
            .map(
              (line) =>
                JSON.parse(line) as {
                  api: string;
                  host?: string;
                  command?: string;
                },
            )
        : [];
      const proxied = new Set(proxy.attempts.map((entry) => entry.host));

      const missing: string[] = [];
      for (const [index, plant] of PLANTS.entries()) {
        const address = plantTarget(index);
        for (const expected of plant.connections?.(address) ?? []) {
          const found = noted.some(
            (entry) =>
              entry.api === expected.api && entry.host === expected.host,
          );
          if (!found)
            missing.push(
              `${plant.voie} : ${expected.api} vers « ${expected.host} »`,
            );
        }
        if (plant.proxy && !proxied.has(address)) {
          missing.push(`${plant.voie} : proxy vers ${address}`);
        }
        if (!plant.proxy && proxied.has(address)) {
          missing.push(`${plant.voie} : arrivée au proxy vers ${address}`);
        }
        const received = errors[plant.voie];
        if (plant.sansErreur && received !== undefined) {
          missing.push(
            `${plant.voie} : erreur ${received.name}, ${received.form}`,
          );
        }
        // La garde qui refuse doit être l'une de celles que la voie laisse au relevé : une garde
        // doublée par une autre, plus bas, ne passe pas inaperçue.
        const guards = [
          ...(plant.connections?.(address) ?? []),
          ...(plant.processes ?? []),
        ].map((expected) => expected.api);
        if (
          plant.refused &&
          (received?.name !== "EgressRefused" ||
            received.form !== plant.refused ||
            !guards.includes(received.api ?? ""))
        ) {
          missing.push(
            `${plant.voie} : refusée par ${plant.refused}, garde ${guards.join(" ou ")} (reçu : ${
              received
                ? `${received.name}, ${received.form}, ${received.api ?? "?"}`
                : "rien"
            })`,
          );
        }
        for (const launched of plant.processes ?? []) {
          const found = noted.some(
            (entry) =>
              entry.api === launched.api &&
              entry.command?.startsWith(launched.command),
          );
          if (!found) missing.push(`${plant.voie} : ${launched.api} noté`);
        }
      }
      expect(missing).toEqual([]);
    } finally {
      proxy.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
