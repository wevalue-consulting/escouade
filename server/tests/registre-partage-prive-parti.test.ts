// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#560) : un partage privé parti vers une autre personne ne laisse pas son contenu au
 * registre.
 *
 * Le registre est lu par les administrateurs (Paramètres > Activité, Administration). Un relais vers
 * le collègue IA d'une autre personne résume ce que la première lui a confié, et une question posée
 * dans un groupe est lue par ses autres membres. Depuis #511 et la PR 538, les lignes d'échec de ces
 * partages ne gardaient plus le contenu ; les lignes de réussite le gardaient encore.
 *
 * Ce que ces tests tiennent, sur la charge entière de chaque ligne (`toEqual`, jamais
 * `toMatchObject`, qui laisserait passer une clé `task` remise) :
 * - un relais vers le collègue IA d'une autre personne : `agent.handoff_offered` garde le collègue
 *   IA, le run, le destinataire, l'accord pris et la longueur du texte, jamais la tâche ;
 * - dans le doute sur le destinataire (aucun propriétaire, collègue IA public) : de même ;
 * - un relais entre deux collègues IA privés de la même personne garde la tâche, comme avant ;
 * - une question que d'autres personnes liraient : `agent.escalated`, et `agent.escalation_failed`
 *   quand la route tombe, ne gardent ni la question ni son pourquoi, avec ou sans accord pris ;
 * - une question à la seule personne de la conversation garde la question et son pourquoi.
 *
 * Réels : le bureau des relais (`createHandoffDesk`) et les outils (`createCoordinationTools`).
 * Simulés : la file, l'annuaire, le contrôle du partage privé (qui laisse passer, avec ou sans
 * accord à usage unique) et la route d'une question.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RunAssertion } from "../src/agents/callback-token";
import { ESCALATE_TOOL } from "../src/agents/escalation";
import {
  createHandoffDesk,
  type HandoffCaps,
  type HandoffDesk,
} from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDOFF_TOOL,
  type PrivateShareGate,
} from "../src/agents/handoff-tool";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type {
  CheckPrivateShare,
  ShareAudience,
} from "../src/proactive/private-share";
import type { WorkQueue } from "../src/work/queue";
import type { Inscription } from "../src/trace-obligatoire";

const CAPS: HandoffCaps = { maxDepth: 2, maxPerRun: 3 };
const PERSONNE = "personne-1";
const AUTRE = "personne-2";

/** Ce que la conversation privée confie : rien de cela ne doit entrer au registre. */
const TACHE = `Résume la note confidentielle ${randomUUID()}`;
const LIMITES = `Seulement le dossier ${randomUUID()}`;
const ATTENDU = `Trois points sur ${randomUUID()}`;
const QUESTION = `Faut-il envoyer le courrier ${randomUUID()} ?`;
const POURQUOI = `Il cite la négociation ${randomUUID()}`;
/** Escouade (#585) : les décisions d'une question, confiées de même : titre, question, réponse. */
const TITRE = `Dossier ${randomUUID().slice(0, 8)}`;
const DECISION = `Faut-il citer ${randomUUID()} ?`;
const REPONSE = `Citer ${randomUUID()}`;
const PARTS = [
  { header: TITRE, question: DECISION, options: [REPONSE, "Non"] },
];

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

/** Le registre, tel que l'outil et le bureau l'écrivent. */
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
function bureau(destinataire: AgentProfile, store: AuditStore): HandoffDesk {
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
        profil({ id: "assistant", name: "Assistant" }),
        destinataire,
      ],
    } as unknown as AgentProfileStore,
    mayAddress: async () => true,
    actorFor: async (id) => ({ id, role: "user" }),
    auditStore: store,
    caps: CAPS,
  });
}

/** Le contrôle du partage privé, qui laisse passer, avec l'accord à usage unique qu'il a pris ou sans. */
function partageAutorise(accord?: string): CheckPrivateShare {
  return (async () =>
    accord
      ? {
          status: "allowed",
          reason: "Autorisé une fois.",
          claimed: { approvalId: accord },
        }
      : {
          status: "allowed",
          reason: "Règle « Agir sans demander ».",
        }) as CheckPrivateShare;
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

/** Les outils d'un run, avec le relais et la question, et le registre qu'ils écrivent. */
function outils(options: {
  destinataire?: AgentProfile;
  privateShare?: PrivateShareGate;
  route?: Parameters<typeof createCoordinationTools>[0]["route"];
}) {
  const { lignes, store } = registre();
  const destinataire =
    options.destinataire ?? profil({ id: "research", name: "Research" });
  const coordination = createCoordinationTools({
    desk: bureau(destinataire, store),
    caps: CAPS,
    botsReachableFrom: async () => [destinataire.id],
    route: options.route ?? (async () => ({ reached: "the group" })),
    auditStore: store,
    authoriseRun: async () => true,
    ...(options.privateShare ? { privateShare: options.privateShare } : {}),
  });
  return { coordination, lignes };
}

/** Le public d'un relais vers le collègue IA d'une autre personne, tel que `audienceFor` le dit. */
const VERS_AUTRUI: ShareAudience = {
  kind: "handoff",
  id: AUTRE,
  recipientUserIds: [AUTRE],
  label: "Research",
};

/** Rien de ce que la conversation a confié, nulle part dans les lignes écrites. */
function sansContenu(lignes: AuditEventInput[]) {
  const ecrit = JSON.stringify(lignes);
  for (const texte of [
    TACHE,
    LIMITES,
    ATTENDU,
    QUESTION,
    POURQUOI,
    TITRE,
    DECISION,
    REPONSE,
  ])
    expect(ecrit).not.toContain(texte);
}

describe("un relais au registre (#560)", () => {
  test("vers le collègue IA d'une autre personne : ni la tâche ni rien d'autre du texte, l'accord et la longueur", async () => {
    const { coordination, lignes } = outils({
      destinataire: profil({
        id: "research",
        name: "Research",
        ownerUserId: AUTRE,
      }),
      privateShare: {
        check: partageAutorise("accord-1"),
        audienceFor: async () => VERS_AUTRUI,
      },
    });
    const from = run();

    const dit = await coordination.call({
      name: HANDOFF_TOOL,
      args: {
        bot: "Research",
        task: TACHE,
        constraints: LIMITES,
        expecting: ATTENDU,
      },
      run: from,
    });

    expect(dit?.isError).toBe(false);
    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.eventType).toBe("agent.handoff_offered");
    expect(lignes[0]?.payload).toEqual({
      bot: "assistant",
      from: "assistant",
      to: "research",
      run: from.runId,
      depth: 1,
      characters: [TACHE, LIMITES, ATTENDU].join("\n\n").length,
      approval: "accord-1",
    });
    sansContenu(lignes);
  });

  test("vers le collègue IA d'une autre personne, sans accord à usage unique pris : la longueur seule", async () => {
    const { coordination, lignes } = outils({
      destinataire: profil({
        id: "research",
        name: "Research",
        ownerUserId: AUTRE,
      }),
      privateShare: {
        check: partageAutorise(),
        audienceFor: async () => VERS_AUTRUI,
      },
    });
    const from = run();

    await coordination.call({
      name: HANDOFF_TOOL,
      args: { bot: "Research", task: TACHE },
      run: from,
    });

    expect(lignes.map((ligne) => [ligne.eventType, ligne.payload])).toEqual([
      [
        "agent.handoff_offered",
        {
          bot: "assistant",
          from: "assistant",
          to: "research",
          run: from.runId,
          depth: 1,
          characters: TACHE.length,
        },
      ],
    ]);
  });

  /*
   * Dans le doute sur le destinataire, le texte ne reste pas. Le bureau en décide lui-même, sur le
   * collègue IA qu'il a trouvé : un rappel d'un collègue distant, ou un déploiement sans contrôle du
   * partage branché, passe aussi par lui.
   */
  test.each([
    [
      "sans propriétaire (celui du déploiement)",
      profil({ id: "research", name: "Research", visibility: "public" }),
    ],
    [
      "public, même à la même personne",
      profil({
        id: "research",
        name: "Research",
        visibility: "public",
        ownerUserId: PERSONNE,
      }),
    ],
    [
      "à une autre personne, sans contrôle du partage branché",
      profil({ id: "research", name: "Research", ownerUserId: AUTRE }),
    ],
  ])(
    "vers un collègue IA %s : la longueur seule",
    async (_cas, destinataire) => {
      const { coordination, lignes } = outils({ destinataire });
      const from = run();

      await coordination.call({
        name: HANDOFF_TOOL,
        args: { bot: "Research", task: TACHE, expecting: ATTENDU },
        run: from,
      });

      expect(lignes.map((ligne) => ligne.payload)).toEqual([
        {
          bot: "assistant",
          from: "assistant",
          to: "research",
          run: from.runId,
          depth: 1,
          characters: [TACHE, ATTENDU].join("\n\n").length,
        },
      ]);
      sansContenu(lignes);
    },
  );

  test("entre deux collègues IA privés de la même personne : la tâche reste, comme avant", async () => {
    const { coordination, lignes } = outils({
      destinataire: profil({
        id: "research",
        name: "Research",
        ownerUserId: PERSONNE,
      }),
      privateShare: {
        check: partageAutorise("accord-inutile"),
        // Le sien : le partage privé ne le soumet pas.
        audienceFor: async () => null,
      },
    });
    const from = run();

    await coordination.call({
      name: HANDOFF_TOOL,
      args: { bot: "Research", task: TACHE, expecting: ATTENDU },
      run: from,
    });

    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot: "assistant",
        from: "assistant",
        to: "research",
        run: from.runId,
        depth: 1,
        task: TACHE,
      },
    ]);
  });
});

describe("une question au registre (#560)", () => {
  /** Lue par une autre personne du groupe, comme `questionAudience` le dit. */
  const DANS_LE_GROUPE: PrivateShareGate["questionAudience"] = async () => ({
    audience: {
      kind: "group",
      id: "groupe-1",
      recipientUserIds: [PERSONNE, AUTRE],
      label: "le groupe",
    },
    origin: { kind: "private_conversation" },
  });

  test.each([
    ["avec l'accord à usage unique qu'elle a pris", "accord-q"],
    ["sans accord à usage unique (règle, ou canal qui la lit déjà)", undefined],
  ])(
    "posée dans un groupe où une autre personne lit, %s : ni la question ni son pourquoi",
    async (_cas, accord) => {
      const { coordination, lignes } = outils({
        privateShare: {
          check: partageAutorise(accord),
          audienceFor: async () => null,
          questionAudience: DANS_LE_GROUPE,
        },
      });
      const from = run();

      const dit = await coordination.call({
        name: ESCALATE_TOOL,
        args: { question: QUESTION, why: POURQUOI },
        run: from,
      });

      expect(dit?.isError).toBe(false);
      expect(lignes.map((ligne) => [ligne.eventType, ligne.payload])).toEqual([
        [
          "agent.escalated",
          {
            bot: "assistant",
            run: from.runId,
            reached: "the group",
            characters: [QUESTION, POURQUOI].join("\n\n").length,
            ...(accord ? { approval: accord } : {}),
          },
        ],
      ]);
      sansContenu(lignes);
    },
  );

  /*
   * Une route qui tombe sans accord pris (#524 ne couvrait que la route tombée après la prise de
   * l'accord) : la ligne d'échec ne garde pas non plus la question, ni ce que la route a levé.
   */
  test("posée dans un groupe, route tombée sans accord pris : ni la question ni l'erreur levée", async () => {
    const { coordination, lignes } = outils({
      privateShare: {
        check: partageAutorise(),
        audienceFor: async () => null,
        questionAudience: DANS_LE_GROUPE,
      },
      route: async () => {
        throw new Error(`Le guichet a refusé : ${QUESTION}`);
      },
    });
    const from = run();

    await coordination.call({
      name: ESCALATE_TOOL,
      args: { question: QUESTION, why: POURQUOI },
      run: from,
    });

    expect(lignes).toHaveLength(1);
    expect(lignes[0]?.eventType).toBe("agent.escalation_failed");
    expect(Object.keys(lignes[0]?.payload ?? {}).sort()).toEqual([
      "bot",
      "characters",
      "reason",
      "run",
    ]);
    sansContenu(lignes);
  });

  test("posée à la seule personne de la conversation : la question et son pourquoi restent, comme avant", async () => {
    const { coordination, lignes } = outils({
      privateShare: {
        check: partageAutorise(),
        audienceFor: async () => null,
        questionAudience: async () => null,
      },
    });
    const from = run();

    await coordination.call({
      name: ESCALATE_TOOL,
      args: { question: QUESTION, why: POURQUOI },
      run: from,
    });

    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot: "assistant",
        run: from.runId,
        question: QUESTION,
        why: POURQUOI,
        reached: "the group",
        // Escouade (#587) : la marque qui garde le texte à la lecture du registre.
        ownerOnly: true,
      },
    ]);
  });
});

describe("les décisions d'une question au registre (#585)", () => {
  /** Lue par une autre personne du groupe, comme `questionAudience` le dit. */
  const DANS_LE_GROUPE: PrivateShareGate["questionAudience"] = async () => ({
    audience: {
      kind: "group",
      id: "groupe-1",
      recipientUserIds: [PERSONNE, AUTRE],
      label: "le groupe",
    },
    origin: { kind: "private_conversation" },
  });

  test.each([
    ["avec l'accord à usage unique qu'elle a pris", "accord-p"],
    ["sans accord à usage unique", undefined],
  ])(
    "posée dans un groupe, %s : aucune décision dans la ligne, et sa longueur les compte",
    async (_cas, accord) => {
      const { coordination, lignes } = outils({
        privateShare: {
          check: partageAutorise(accord),
          audienceFor: async () => null,
          questionAudience: DANS_LE_GROUPE,
        },
      });
      const from = run();

      const dit = await coordination.call({
        name: ESCALATE_TOOL,
        args: { question: QUESTION, why: POURQUOI, parts: PARTS },
        run: from,
      });

      expect(dit?.isError).toBe(false);
      expect(lignes.map((ligne) => [ligne.eventType, ligne.payload])).toEqual([
        [
          "agent.escalated",
          {
            bot: "assistant",
            run: from.runId,
            reached: "the group",
            // La question, son pourquoi, puis la décision telle que la carte la montre.
            characters: [
              QUESTION,
              POURQUOI,
              `${TITRE}\n${DECISION}\n- ${REPONSE}\n- Non`,
            ].join("\n\n").length,
            ...(accord ? { approval: accord } : {}),
          },
        ],
      ]);
      sansContenu(lignes);
    },
  );

  test("posée dans un groupe, route tombée : aucune décision dans la ligne d'échec, ni dans l'erreur levée", async () => {
    const { coordination, lignes } = outils({
      privateShare: {
        check: partageAutorise(),
        audienceFor: async () => null,
        questionAudience: DANS_LE_GROUPE,
      },
      route: async (question) => {
        throw new Error(`Le guichet a refusé : ${JSON.stringify(question)}`);
      },
    });

    await coordination.call({
      name: ESCALATE_TOOL,
      args: { question: QUESTION, why: POURQUOI, parts: PARTS },
      run: run(),
    });

    expect(lignes.map((ligne) => ligne.eventType)).toEqual([
      "agent.escalation_failed",
    ]);
    sansContenu(lignes);
  });

  test("posée à la seule personne de la conversation : la question et son pourquoi, jamais ses décisions, comme avant", async () => {
    const { coordination, lignes } = outils({
      privateShare: {
        check: partageAutorise(),
        audienceFor: async () => null,
        questionAudience: async () => null,
      },
    });
    const from = run();

    await coordination.call({
      name: ESCALATE_TOOL,
      args: { question: QUESTION, why: POURQUOI, parts: PARTS },
      run: from,
    });

    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot: "assistant",
        run: from.runId,
        question: QUESTION,
        why: POURQUOI,
        reached: "the group",
        // Escouade (#587) : la marque qui garde le texte à la lecture du registre.
        ownerOnly: true,
      },
    ]);
  });
});
