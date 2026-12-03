import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * La mémoire personnelle n'a qu'un store, local (`memory/store.ts`, qui ne prend que la base) : il
 * n'y a plus de mode où elle serait recopiée ailleurs. Ce test garde le seul aiguillage qui reste,
 * THREAD_STORE.
 */
describe("mémoire personnelle et THREAD_STORE", () => {
  test("les anciennes variables Intelligence ne changent rien : le mode est postgres", () => {
    const config = loadConfig(testEnvironment());
    expect(config.runtime).toEqual({ mode: "postgres", durableHistory: true });
  });

  test("THREAD_STORE=intelligence est refusé au démarrage", () => {
    expect(() =>
      loadConfig(testEnvironment({ THREAD_STORE: "intelligence" })),
    ).toThrow("THREAD_STORE=intelligence n'existe plus");
  });

  test("THREAD_STORE n'accepte que postgres", () => {
    expect(() =>
      loadConfig(testEnvironment({ THREAD_STORE: "redis" })),
    ).toThrow("THREAD_STORE n'accepte que « postgres ».");
    expect(
      loadConfig(testEnvironment({ THREAD_STORE: "postgres" })).runtime.mode,
    ).toBe("postgres");
  });
});
