import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { intelligenceMemoryFor } from "../src/memory/intelligence";
import { testEnvironment } from "./support/environment";

/** L'environnement de test sans aucune variable Intelligence ni clé CopilotKit. */
function postgresEnvironment() {
  const environment = testEnvironment();
  for (const name of Object.keys(environment)) {
    if (name.includes("INTELLIGENCE") || name.startsWith("COPILOTKIT")) {
      delete environment[name];
    }
  }
  return environment;
}

describe("mémoire personnelle selon THREAD_STORE", () => {
  test("en mode postgres, aucune mémoire Intelligence ni client construit : le store local seul", () => {
    const config = loadConfig(postgresEnvironment());
    let built = 0;
    const memory = intelligenceMemoryFor(config.runtime, () => {
      built += 1;
      return {} as never;
    });
    expect(memory).toBeUndefined();
    expect(built).toBe(0);
  });

  test("en mode Intelligence, la mémoire est construite sur les réglages du déploiement", () => {
    const config = loadConfig(testEnvironment());
    const seen: string[] = [];
    const memory = intelligenceMemoryFor(config.runtime, (settings) => {
      seen.push(settings.apiUrl);
      return {} as never;
    });
    expect(memory).toBeDefined();
    expect(seen).toEqual(["http://localhost:7100"]);
  });
});
