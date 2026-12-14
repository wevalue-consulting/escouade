// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#631) : sur une instance à services, le texte d'un relais n'entre pas au registre, et le
 * lecteur du registre le retire des lignes qui l'ont gardé.
 *
 * L'administrateur d'une instance à services garde le registre, mais ne lit plus ce qu'une personne
 * confie à ses propres collègues IA (spec 17, question 12). La règle de #560 (`botOfTheSamePerson`)
 * gardait la tâche d'un relais vers un collègue IA privé de la même personne ; sur une instance à
 * services, elle ne la garde plus (`texteDuRelaisAuRegistre`).
 *
 * Ce que ces tests tiennent, chaque fois avec le témoin sans services, qui garde le comportement
 * d'avant :
 * - la règle elle-même ;
 * - le bureau des relais n'écrit que le nombre de caractères, et ne dit plus « même personne » à la
 *   porte ;
 * - l'outil `message_bot` demande donc à la porte une raison sans phrase (`contenuPourAutrui`), sans
 *   la marque `ownerOnly` ;
 * - le lecteur retire la tâche d'un relais du bureau, même vers un collègue IA privé de la personne
 *   de la ligne, la réponse relayée d'un groupe, même marquée, et rebâtit la décision de la porte sur
 *   un relais, même marquée ; une question perd aussi son texte, même marquée (#771,
 *   `registre-questions-services.test.ts`).
 *
 * `cloisonnement-deux-services.integration.test.ts` (#631) tient l'ensemble sur la vraie base, avec
 * deux comptes et deux services ; `registre-relais-services.integration.test.ts`, le relais de groupe.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAssertion } from "../src/agents/callback-token";
import {
  createHandoffDesk,
  type HandoffCaps,
  type HandoffDesk,
} from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDOFF_TOOL,
} from "../src/agents/handoff-tool";
import { texteDuRelaisAuRegistre } from "../src/agents/meme-personne";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import { RAISON_NON_GARDEE } from "../src/approvals/service";
import type { ApprovalCandidate } from "../src/approvals/types";
import type { AuditEvent, AuditEventInput, AuditStore } from "../src/audit";
import { withoutPrivateShareText } from "../src/audit-partage-prive";
import type { Database } from "../src/db/client";
import type { CheckPrivateShare } from "../src/proactive/private-share";
import type { WorkQueue } from "../src/work/queue";
import type { Inscription } from "../src/trace-obligatoire";

const CAPS: HandoffCaps = { maxDepth: 2, maxPerRun: 3 };
const PERSONNE = "personne-631";
/** Ce que la personne confie à son propre collègue IA. */
const TACHE = `Le montant de la subvention est de ${randomUUID()} euros`;

function profil(over: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    name: over.id,
    title: "",
    roleDescription: "",
    avatarSeed: over.id,
    visibility: "private",
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    hidden: false,
    pinned: false,
    systemOwned: false,
    isolated: false,
    ownerUserId: null,
    deletedAt: null,
    ...over,
  } as AgentProfile;
}

/** Le collègue IA privé de la personne, à qui elle confie la tâche. */
const SIEN = profil({
  id: "analyste",
  name: "Analyste",
  ownerUserId: PERSONNE,
});

function registre() {
  const lignes: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (event) => {
      lignes.push(event);
    },
  };
  return { lignes, store };
}

/** Le bureau des relais, réel, sur une file et un annuaire simulés. */
function bureau(store: AuditStore, servicesEnabled?: boolean): HandoffDesk {
  const cles = new Set<string>();
  const queue = {
    offer: async (item: { key: string; inscrire?: Inscription }) => {
      if (cles.has(item.key)) return "already";
      cles.add(item.key);
      // Comme la vraie file : la trace d'un travail qui y entre (#549).
      await item.inscrire?.({} as never, undefined);
      return "queued";
    },
  } as unknown as WorkQueue;
  return createHandoffDesk({
    queue,
    profiles: {
      list: async () => [
        profil({ id: "assistant", name: "Assistant", ownerUserId: PERSONNE }),
        SIEN,
      ],
    } as unknown as AgentProfileStore,
    mayAddress: async () => true,
    actorFor: async (id) => ({ id, role: "user" }),
    auditStore: store,
    caps: CAPS,
    ...(servicesEnabled === undefined ? {} : { servicesEnabled }),
  });
}

function run(): RunAssertion {
  return {
    botId: "assistant",
    actorId: PERSONNE,
    runId: `run-${randomUUID()}`,
    threadId: `fil-${randomUUID()}`,
    depth: 0,
  };
}

describe("la règle du texte d'un relais au registre (#631)", () => {
  test("sur une instance à services, jamais ; sans services, la règle de #560", () => {
    const autrui = profil({ id: "autre", ownerUserId: "autre-631" });
    const public_ = profil({
      id: "public",
      ownerUserId: PERSONNE,
      visibility: "public",
    });

    expect(texteDuRelaisAuRegistre(SIEN, PERSONNE, true)).toBe(false);
    expect(texteDuRelaisAuRegistre(autrui, PERSONNE, true)).toBe(false);
    expect(texteDuRelaisAuRegistre(public_, PERSONNE, true)).toBe(false);

    expect(texteDuRelaisAuRegistre(SIEN, PERSONNE, false)).toBe(true);
    expect(texteDuRelaisAuRegistre(autrui, PERSONNE, false)).toBe(false);
    expect(texteDuRelaisAuRegistre(public_, PERSONNE, false)).toBe(false);
  });
});

describe("le bureau des relais, sur une instance à services (#631)", () => {
  test("vers un collègue IA privé de la personne : le nombre de caractères, sans la tâche", async () => {
    const { lignes, store } = registre();
    const desk = bureau(store, true);
    const from = run();

    expect(await desk.memePersonne?.(from, "Analyste")).toBe(false);
    const sent = await desk.send({
      from,
      target: "Analyste",
      envelope: { task: TACHE },
    });

    expect(sent.ok).toBe(true);
    const relais = lignes.filter(
      (ligne) => ligne.eventType === "agent.handoff_offered",
    );
    expect(relais).toHaveLength(1);
    expect(relais[0]?.payload).toMatchObject({
      bot: "assistant",
      to: "analyste",
      characters: TACHE.length,
    });
    expect(relais[0]?.payload).not.toHaveProperty("task");
    expect(JSON.stringify(lignes)).not.toContain(TACHE);
  });

  test.each([
    ["sans services", false],
    ["sans le dire", undefined],
  ])(
    "témoin %s : la tâche reste, comme depuis #560",
    async (_cas, servicesEnabled) => {
      const { lignes, store } = registre();
      const desk = bureau(store, servicesEnabled);
      const from = run();

      expect(await desk.memePersonne?.(from, "Analyste")).toBe(true);
      await desk.send({ from, target: "Analyste", envelope: { task: TACHE } });

      const relais = lignes.find(
        (ligne) => ligne.eventType === "agent.handoff_offered",
      );
      expect(relais?.payload).toMatchObject({ task: TACHE });
    },
  );
});

describe("l'outil `message_bot` devant la porte, sur une instance à services (#631)", () => {
  async function candidatDe(servicesEnabled: boolean) {
    const { store } = registre();
    const vus: ApprovalCandidate[] = [];
    const coordination = createCoordinationTools({
      desk: bureau(store, servicesEnabled),
      caps: CAPS,
      botsReachableFrom: async () => [SIEN.id],
      route: async () => ({ reached: "the group" }),
      auditStore: store,
      authoriseRun: async () => true,
      approvalGate: async (candidate) => {
        vus.push(candidate);
        // Une décision déjà rendue : l'outil s'arrête là, rien n'est envoyé.
        return { replay: "déjà traité", complete: async () => {} };
      },
      privateShare: {
        check: (async () => ({
          status: "allowed",
          reason: "Règle « Agir sans demander ».",
        })) as CheckPrivateShare,
        audienceFor: async () => null,
      },
    });
    const tool = (await coordination.toolsForRun(run())).find(
      (candidate) => candidate.name === HANDOFF_TOOL,
    );
    if (!tool) throw new Error("le relais n'est pas offert à ce run");
    expect(await tool.execute({ bot: "Analyste", task: TACHE })).toBe(
      "déjà traité",
    );
    expect(vus).toHaveLength(1);
    return vus[0] as ApprovalCandidate;
  }

  test("vers son propre collègue IA privé : une raison sans phrase, sans la marque", async () => {
    const candidat = await candidatDe(true);

    expect(candidat.contenuPourAutrui).toBe(true);
    expect(candidat.ownerOnly).toBeUndefined();
  });

  test("témoin sans services : la raison gardée, avec la marque (#587)", async () => {
    const candidat = await candidatDe(false);

    expect(candidat.ownerOnly).toBe(true);
    expect(candidat.contenuPourAutrui).toBeUndefined();
  });
});

function ligne(
  eventType: string,
  payload: Record<string, unknown>,
): AuditEvent {
  return {
    id: randomUUID(),
    actorUserId: PERSONNE,
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType: "agent",
    targetId: typeof payload.to === "string" ? payload.to : null,
    payload,
    createdAt: new Date().toISOString(),
  };
}

/** Une base qui rend ces profils à la lecture, et compte les lectures. */
function baseAvec(
  profils: {
    agentId: string;
    ownerUserId: string | null;
    visibility: string;
  }[],
) {
  const lectures = { n: 0 };
  const database = {
    select: () => {
      lectures.n += 1;
      return { from: () => ({ where: async () => profils }) };
    },
  } as unknown as Database;
  return { database, lectures };
}

const PROFIL_SIEN = {
  agentId: "analyste",
  ownerUserId: PERSONNE,
  visibility: "private",
};

/** La raison du relecteur, qui cite la tâche. */
const CITE = `La personne demande : « ${TACHE} ».`;

/** Une page du registre où chaque ligne a gardé son texte, comme avant #631. */
function page() {
  return {
    bureau: ligne("agent.handoff_offered", {
      bot: "assistant",
      to: "analyste",
      run: "run-1",
      task: TACHE,
    }),
    groupe: ligne("agent.handoff_offered", {
      bot: "assistant",
      to: "analyste",
      group: "groupe-1",
      task: TACHE,
      ownerOnly: true,
    }),
    porte: ligne("approval.evaluated", {
      tool: "bot/message_bot",
      ownerOnly: true,
      outcome: {
        behaviour: "ask",
        source: "auto_review",
        reason: CITE,
        review: {
          verdict: "needs_approval",
          preApproved: false,
          reason: CITE,
          safety: "none",
        },
      },
    }),
    question: ligne("agent.escalated", {
      bot: "assistant",
      question: TACHE,
      reached: "you",
      ownerOnly: true,
    }),
  };
}

describe("le lecteur du registre, sur une instance à services (#631)", () => {
  test("la tâche d'un relais du bureau vers un collègue IA privé de la personne est retirée", async () => {
    const { database } = baseAvec([PROFIL_SIEN]);
    const { bureau: relais } = page();

    const [lu] = await withoutPrivateShareText(database, [relais], {
      servicesEnabled: true,
    });

    expect(lu?.payload).toEqual({
      bot: "assistant",
      to: "analyste",
      run: "run-1",
      withheld: ["task"],
    });
  });

  test("la réponse relayée d'un groupe est retirée, même marquée", async () => {
    const { database, lectures } = baseAvec([PROFIL_SIEN]);
    const { groupe } = page();

    const [lu] = await withoutPrivateShareText(database, [groupe], {
      servicesEnabled: true,
    });

    expect(lectures.n).toBe(0);
    expect(lu?.payload).toEqual({
      bot: "assistant",
      to: "analyste",
      group: "groupe-1",
      ownerOnly: true,
      withheld: ["task"],
    });
  });

  test("la décision de la porte sur un relais est rebâtie, même marquée", async () => {
    const { database } = baseAvec([PROFIL_SIEN]);
    const { porte } = page();

    const [lu] = await withoutPrivateShareText(database, [porte], {
      servicesEnabled: true,
    });

    expect(JSON.stringify(lu)).not.toContain(TACHE);
    expect(lu?.payload.outcome).toEqual({
      behaviour: "ask",
      source: "auto_review",
      reason: RAISON_NON_GARDEE,
      review: {
        verdict: "needs_approval",
        preApproved: false,
        reason: RAISON_NON_GARDEE,
        safety: "none",
      },
    });
    expect(lu?.payload.withheld).toEqual([
      "outcome.reason",
      "outcome.review.reason",
    ]);
  });

  test("une question que seule la personne lit perd aussi son texte, même marquée (#771)", async () => {
    const { database, lectures } = baseAvec([PROFIL_SIEN]);
    const { question } = page();

    const [lu] = await withoutPrivateShareText(database, [question], {
      servicesEnabled: true,
    });

    // Rien à relire d'un profil : une question n'a pas de destinataire.
    expect(lectures.n).toBe(0);
    expect(lu?.payload).toEqual({
      bot: "assistant",
      ownerOnly: true,
      withheld: ["question", "reached"],
    });
  });

  test("témoin sans services : chaque ligne garde son texte, comme depuis #587", async () => {
    const { database } = baseAvec([PROFIL_SIEN]);
    const lignes = Object.values(page());

    for (const options of [{ servicesEnabled: false }, undefined]) {
      const lu = await withoutPrivateShareText(database, lignes, options);
      expect(lu).toEqual(lignes);
    }
  });
});
