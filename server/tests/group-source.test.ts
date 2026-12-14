// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { appAccessTools } from "../src/plugins/app-access-tool";
import { expect, test } from "bun:test";
import {
  sourceMemberships,
  sourceThreadId,
  withSourceThread,
  type SourceGroupReader,
  turnServices,
} from "../src/plugins/group-source";

test("le fil serveur reste celui du groupe pendant le relais puis relit son service", async () => {
  const seen: string[][] = [];
  let readOnly = false;
  const sourceGroupOfThread: SourceGroupReader = async (thread, actor) => {
    seen.push([thread, actor]);
    return thread === "groupe" ? { service: "Archives", readOnly } : null;
  };
  const directory = {
    declaredSourceServices: ["Archives", "Finances"],
    sourceServicesOf: async () => ["Finances", "Archives"],
    sourceGroupOfThread,
  };
  expect(await sourceMemberships(directory, "personne", "direct")).toEqual([
    "Finances",
    "Archives",
  ]);
  await withSourceThread("groupe", () =>
    withSourceThread("sous-agent", async () => {
      expect(sourceThreadId()).toBe("groupe");
      expect(await sourceMemberships(directory, "personne", "autre")).toEqual([
        "Archives",
      ]);
      readOnly = true;
      await expect(sourceMemberships(directory, "personne")).rejects.toThrow(
        "lecture seule",
      );
    }),
  );
  expect(seen).toEqual([
    ["direct", "personne"],
    ["groupe", "personne"],
    ["groupe", "personne"],
  ]);
  expect(sourceThreadId()).toBeUndefined();
});

test("l'instance historique conserve les sources personnelles", async () => {
  const directory = {
    declaredSourceServices: [],
    sourceServicesOf: async () => ["Archives", "Finances"],
    sourceGroupOfThread: async () => {
      throw new Error("Annuaire inattendu");
    },
  };
  expect(
    await withSourceThread("groupe", () =>
      sourceMemberships(directory, "personne"),
    ),
  ).toEqual(["Archives", "Finances"]);
});

test("l'outil qui montre une application conserve le fil de son offre", async () => {
  let source: string | undefined;
  const [tool] = withSourceThread("groupe", () =>
    appAccessTools({
      store: {
        inspectApp: async () => {
          source = sourceThreadId();
          return null;
        },
      },
      botId: "agent",
      actorId: "personne",
      composioConfigured: false,
    }),
  );
  await tool?.execute({ app: "compte" });
  expect(source).toBe("groupe");
});

test("#629 : les services du tour, ceux du groupe dans un groupe, aucun sans services déclarés", async () => {
  const sourceGroupOfThread: SourceGroupReader = async (thread) =>
    thread === "groupe" ? { service: "Archives", readOnly: false } : null;
  const directory = {
    declaredSourceServices: ["Archives", "Finances"],
    sourceServicesOf: async () => ["Finances", "Archives"],
    sourceGroupOfThread,
  };
  expect(await turnServices(directory, "personne")).toEqual([
    "Finances",
    "Archives",
  ]);
  expect(
    await withSourceThread("groupe", () => turnServices(directory, "personne")),
  ).toEqual(["Archives"]);
  expect(
    await withSourceThread("groupe", () =>
      turnServices({ ...directory, declaredSourceServices: [] }, "personne"),
    ),
  ).toBeNull();
});
