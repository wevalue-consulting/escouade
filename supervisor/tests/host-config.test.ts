// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import { hostConfig, runsInit } from "../src/host-config";
import { namesFor } from "../src/names";

const found = namesFor("bot", "supervisortestbot");
if (!found.ok) throw new Error(found.reason);
const names = found.names;

/**
 * Escouade (#380) : ce qui tourne en processus 1 de chaque ordinateur. Sans init, c'est `bun`, qui
 * ne ramasse pas les orphelins : chaque zombie compte dans `PidsLimit`, jusqu'à ce que plus rien ne
 * se lance. Ces tests tournent en CI ; le comportement dans un vrai conteneur, l'orphelin ramassé et
 * l'ordinateur d'avant remplacé, est tenu par `fixtures/docker-lifecycle.ts`, qui demande Docker.
 */
describe("what each computer runs as its process 1 (#380)", () => {
  test("every computer the supervisor makes is asked for an init, whatever else it is given", () => {
    const plain = hostConfig(names, { image: "computer", environment: [] });
    const everything = hostConfig(names, {
      image: "computer",
      environment: [],
      network: "escouade_default",
      runtime: "runsc",
      memoryBytes: 2_147_483_648,
      pidsLimit: 256,
      spireSocketVolume: "spire-agent-socket",
    });
    expect({ plain: plain.Init, everything: everything.Init }).toEqual({
      plain: true,
      everything: true,
    });
  });

  test("a computer runs one only when the engine says so: one made before has none, and is replaced", () => {
    expect({
      // Docker, et Podman, pour un conteneur créé avec.
      made: runsInit({ Init: true }),
      // Docker, pour un conteneur créé sans : ce qu'il rend (mesuré), et un champ absent.
      before: runsInit({ Init: null }),
      absent: runsInit({}),
      refused: runsInit({ Init: false }),
      unread: runsInit(undefined),
    }).toEqual({
      made: true,
      before: false,
      absent: false,
      refused: false,
      unread: false,
    });
  });
});
