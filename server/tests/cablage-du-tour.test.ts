// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import type { AbstractAgent, RunAgentInput } from "@ag-ui/client";
import {
  type ActorAgentResolver,
  type AgentResolutionContext,
  CoworkerUnavailableError,
} from "../src/agents/agent-resolver";
import {
  constructeurDuTour,
  coordinationDuTour,
} from "../src/agents/cablage-du-tour";
import { consultationInitiator } from "../src/agents/consultation";
import type { SubagentTool } from "../src/agents/equipe";
import { constructeurDuRelais } from "../src/agents/handoff-wiring";
import type { AgentActor } from "../src/agents/profile-types";
import type { SubagentParent } from "../src/agents/subagent";
import { handoffInitiator, PERSON_INITIATOR } from "../src/audit";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime } from "../src/copilot";
import { testEnvironment } from "./support/environment";
import { runnerSansBase } from "./support/runner-local";

/*
 * Escouade (#82) : l'échéance d'un tour sans navigateur, de bout en bout jusqu'à l'outil
 * `run_subagent` d'un chef d'équipe (spec 01, section 2, « Délai »). Ces pièces étaient le câblage de
 * `index.ts` et de `handoff-wiring.ts`, qu'aucun test ne voyait : une échéance oubliée y laissait
 * chaque consultation à ses 4 minutes entières, dans un tour coupé à 5.
 *
 * Le reste du chemin est tenu ailleurs : `createTurnRunner` pose l'échéance (`consultation.test.ts`),
 * le résolveur la passe à `handoffForActor` (idem), et la livraison d'un relais la compte
 * (`agent-handoff-delivery.test.ts`).
 */

const ACTOR = { id: "personne-1", role: "user" } as AgentActor;
const AGENT = { agentId: "construit" } as unknown as AbstractAgent;
const ECHEANCE = Date.parse("2026-12-05T10:05:00Z");

describe("un collègue IA construit pour un tour sans navigateur", () => {
  const banc = (resultat: () => Promise<AbstractAgent>) => {
    const vus: { actorId: string; agentId: string; context: unknown }[] = [];
    const construire = constructeurDuTour({
      actorFor: async (id) => ({ ...ACTOR, id }),
      resolveAgentForActor: async (actor, agentId, context) => {
        vus.push({ actorId: actor.id, agentId, context });
        return resultat();
      },
    });
    return { vus, construire };
  };

  test("reçoit l'échéance du tour, avec son initiateur, sa profondeur et son genre", async () => {
    const { vus, construire } = banc(async () => AGENT);
    const initiator = { kind: "routine", id: "r-1" } as const;
    expect(
      await construire({
        ownerUserId: "personne-1",
        agentId: "chef-equipe",
        initiator,
        depth: 2,
        subagent: true,
        echeance: ECHEANCE,
      }),
    ).toBe(AGENT);
    expect(vus).toEqual([
      {
        actorId: "personne-1",
        agentId: "chef-equipe",
        context: { initiator, depth: 2, subagent: true, echeance: ECHEANCE },
      },
    ]);
  });

  test("sans échéance, le contexte n'en porte pas", async () => {
    const { vus, construire } = banc(async () => AGENT);
    await construire({
      ownerUserId: "personne-1",
      agentId: "chef-equipe",
      initiator: PERSON_INITIATOR,
    });
    // `toEqual` passe sur une clé absente ou `undefined`, et échoue sur toute valeur posée : ni
    // profondeur, ni `subagent`, ni échéance, et l'initiateur exact.
    expect(vus).toHaveLength(1);
    expect(vus[0]?.context).toEqual({ initiator: PERSON_INITIATOR });
  });

  test("un collègue IA indisponible est nommé ; une autre erreur remonte telle quelle", async () => {
    const absent = banc(async () => {
      throw new CoworkerUnavailableError("absent");
    });
    const erreur = await absent
      .construire({
        ownerUserId: "personne-1",
        agentId: "parti",
        initiator: PERSON_INITIATOR,
      })
      .catch((caught: unknown) => caught);
    expect((erreur as Error).name).toBe("RoutineBotNotRegistered");
    expect((erreur as Error).message).toContain("parti");

    const panne = banc(async () => {
      throw new Error("la base ne répond pas");
    });
    await expect(
      panne.construire({
        ownerUserId: "personne-1",
        agentId: "chef-equipe",
        initiator: PERSON_INITIATOR,
      }),
    ).rejects.toThrow("la base ne répond pas");
  });
});

describe("la coordination d'un tour", () => {
  const INPUT = {
    threadId: "fil-1",
    runId: "tour-1",
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: { suivi: true },
  } as unknown as RunAgentInput;
  const RELAIS = { name: "message_bot" } as never;

  const banc = () => {
    const parents: SubagentParent[] = [];
    const appels: unknown[][] = [];
    const coordination = coordinationDuTour({
      consultationTurnTimeoutMs: 456,
      coordinationForActor: (actorId, initiator, depth) => async (botId) => {
        appels.push([actorId, initiator, depth, botId]);
        return [RELAIS];
      },
      sousAgentPour: (parent) => {
        parents.push(parent);
        return { name: "run_subagent" } as unknown as SubagentTool;
      },
      lignee: () => ({ rootTaskId: "tache-1" }),
    });
    return { parents, appels, coordination };
  };

  test("le sous-agent reçoit l'échéance, la profondeur et la lignée du tour", async () => {
    const { parents, appels, coordination } = banc();
    const initiator = { kind: "routine", id: "r-1" } as const;
    const outils = await coordination(
      "personne-1",
      initiator,
      1,
      ECHEANCE,
    )("chef-equipe", INPUT);
    expect(outils).toHaveLength(2);
    expect(appels).toEqual([["personne-1", initiator, 1, "chef-equipe"]]);
    expect(parents).toEqual([
      {
        actorId: "personne-1",
        botId: "chef-equipe",
        threadId: "fil-1",
        runId: "tour-1",
        rootTaskId: "tache-1",
        initiator,
        depth: 1,
        echeance: ECHEANCE,
      },
    ]);
  });

  test("sans initiateur, la personne ; sans échéance ni profondeur, rien de plus", async () => {
    const { parents, coordination } = banc();
    await coordination("personne-1")("chef-equipe", INPUT);
    expect(parents[0]).toEqual({
      actorId: "personne-1",
      botId: "chef-equipe",
      threadId: "fil-1",
      runId: "tour-1",
      rootTaskId: "tache-1",
      initiator: PERSON_INITIATOR,
    });
  });

  test("seul un tour marqué par le serveur reçoit le délai des consultations", async () => {
    const { parents, coordination } = banc();
    const outils = coordination(
      "personne-1",
      PERSON_INITIATOR,
      undefined,
      undefined,
      (input) => input === INPUT,
    );
    await outils("chef-equipe", INPUT);
    await outils("chef-equipe", { ...INPUT });
    expect(parents.map((parent) => parent.consultationTurnTimeoutMs)).toEqual([
      456,
      undefined,
    ]);
  });

  test("une consultation n'a aucune coordination, pas même un sous-agent", async () => {
    const { parents, appels, coordination } = banc();
    expect(
      await coordination(
        "personne-1",
        consultationInitiator("tour-du-chef", PERSON_INITIATOR),
        1,
        ECHEANCE,
      )("subventions", INPUT),
    ).toEqual([]);
    expect(parents).toEqual([]);
    expect(appels).toEqual([]);
  });
});

describe("un collègue IA sollicité par relais", () => {
  test("est construit avec l'échéance du relais, au nom du collègue qui a passé la main", async () => {
    const vus: unknown[] = [];
    const construire = constructeurDuRelais({
      actorFor: async (id) => ({ ...ACTOR, id }),
      agentFor: async (input) => {
        vus.push(input);
        return AGENT;
      },
    });
    expect(
      await construire({
        actorId: "personne-1",
        botId: "chef-equipe",
        fromBotId: "assistant",
        initiator: PERSON_INITIATOR,
        echeance: ECHEANCE,
      }),
    ).toBe(AGENT);
    expect(vus).toEqual([
      {
        actor: { ...ACTOR, id: "personne-1" },
        botId: "chef-equipe",
        initiator: handoffInitiator("assistant", PERSON_INITIATOR),
        echeance: ECHEANCE,
      },
    ]);
  });

  test("une personne qu'on ne peut confirmer : rien n'est construit", async () => {
    const vus: unknown[] = [];
    const construire = constructeurDuRelais({
      actorFor: async () => {
        throw new Error("inconnue");
      },
      agentFor: async (input) => {
        vus.push(input);
        return AGENT;
      },
    });
    await expect(
      construire({
        actorId: "personne-1",
        botId: "chef-equipe",
        fromBotId: "assistant",
      }),
    ).rejects.toThrow("who this is for could not be confirmed");
    expect(vus).toEqual([]);
  });

  test("le runtime passe l'échéance au résolveur", async () => {
    const contextes: (AgentResolutionContext | undefined)[] = [];
    const resolver = {
      resolveAgentsForActor: async () => ({}),
      resolveAgentForActor: async (
        _actor: AgentActor,
        _agentId: string,
        context?: AgentResolutionContext,
      ) => {
        contextes.push(context);
        return AGENT;
      },
    } as unknown as ActorAgentResolver;
    const runtime = mountCopilotRuntime(
      loadConfig(testEnvironment()),
      resolver,
      async () => ({ id: ACTOR.id, name: "Personne" }),
      async () => ACTOR,
      { runner: runnerSansBase() },
    );
    const initiator = handoffInitiator("assistant", PERSON_INITIATOR);
    expect(
      await runtime.agentFor({
        actor: ACTOR,
        botId: "chef-equipe",
        initiator,
        echeance: ECHEANCE,
      }),
    ).toBe(AGENT);
    await runtime.agentFor({ actor: ACTOR, botId: "chef-equipe", initiator });
    expect(contextes).toEqual([
      { initiator, echeance: ECHEANCE },
      { initiator },
    ]);
  });
});
