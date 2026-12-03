import { describe, expect, test } from "bun:test";
import { joinedLearningContainer } from "@openbot/shared/recorder-api";
import { createLearningAutoAssign } from "../src/learning/auto-assign";
import {
  disabledPersonalLearningSpaces,
  LearningUnavailableError,
  learningUnavailable,
} from "../src/learning/disabled";
import { personalLearningContainerId } from "../src/learning/personal-space";

describe("Automatic Learning sans Intelligence (THREAD_STORE=postgres)", () => {
  test("personne n'a d'espace Learning : aucune capture n'en rejoint, rien n'est créé", async () => {
    const spaces = disabledPersonalLearningSpaces();
    const state = await spaces.state("u-1");
    expect(state).toEqual({ state: "unassigned", containerId: null });
    expect(joinedLearningContainer(state)).toBeNull();
    expect(() => spaces.kick("u-1")).not.toThrow();
    expect(spaces.containerFor("u-1")).toBe(personalLearningContainerId("u-1"));
  });

  test("une fermeture appelée par erreur refuse clairement, en 503", () => {
    expect(() => learningUnavailable()).toThrow(LearningUnavailableError);
    try {
      learningUnavailable();
    } catch (error) {
      expect((error as LearningUnavailableError).status).toBe(503);
      expect((error as Error).message).toContain("THREAD_STORE=postgres");
    }
  });

  test("l'auto-assignation coupée ne sonde rien au démarrage", async () => {
    let probes = 0;
    const assign = createLearningAutoAssign({
      enabled: false,
      store: {} as never,
      probe: async () => {
        probes += 1;
        return learningUnavailable();
      },
    });
    assign.start();
    await Bun.sleep(20);
    assign.stop();
    expect(assign.state().state).toBe("off");
    expect(probes).toBe(0);
  });
});
