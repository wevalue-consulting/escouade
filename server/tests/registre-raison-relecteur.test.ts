// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#586) : la raison que le relecteur automatique écrit ne fait pas entrer au registre la
 * tâche d'un relais vers une autre personne.
 *
 * La porte des validations lit les arguments de `message_bot` : la tâche, les limites, l'attendu.
 * Avec la relecture automatique, ou sous une règle « Agir si c'est déjà autorisé », le relecteur
 * écrit une raison libre, que la ligne `approval.evaluated` gardait telle quelle (`outcome.reason`,
 * `outcome.review.reason`). Les administrateurs lisent le registre : la phrase du relecteur pouvait y
 * reprendre ce que #560 retire de la ligne du relais lui-même.
 *
 * Ce que ces tests tiennent, avec un relecteur qui cite la tâche mot pour mot :
 * - vers le collègue IA d'une autre personne, et dans chaque doute (sans propriétaire, public, nom
 *   qui ne désigne aucun collègue IA, bureau qui ne sait pas le dire ou qui lève) : la ligne
 *   `approval.evaluated` ne garde que la décision et ses champs codés, vérifiée en entier
 *   (`toEqual`), et aucun texte confié n'apparaît nulle part dans ce que la porte inscrit ;
 * - de même pour chaque chemin par lequel le relecteur parle : il demande, il laisse la main, il
 *   laisse passer, il nomme une catégorie de sécurité, il ne répond pas (l'erreur levée cite la
 *   tâche), et sans relecture automatique, sous une règle « Agir si c'est déjà autorisé » ;
 * - une raison de la porte bâtie sur les arguments (les sites d'une adresse après un contenu tiers)
 *   n'y entre pas non plus ;
 * - un relais vers un collègue IA privé de la même personne garde la raison du relecteur, comme
 *   `agent.handoff_offered` y garde la tâche ;
 * - la carte de la personne, elle, garde la raison entière ;
 * - une question (`ask_person`), même lue par d'autres, ne passe pas par la porte : le relecteur
 *   n'est pas appelé et aucune ligne `approval.evaluated` n'est écrite.
 *
 * Réels : le bureau des relais (`createHandoffDesk`), les outils (`createCoordinationTools`), la porte
 * des validations (`createApprovalService`) et sa décision (`decideAction`). Simulés : la file,
 * l'annuaire, le magasin des validations (en mémoire, qui garde ce que la porte inscrit), le
 * relecteur et la route d'une question.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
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
} from "../src/agents/handoff-tool";
import type { AgentProfileStore } from "../src/agents/profile-store";
import type { AgentProfile } from "../src/agents/profile-types";
import type { ReviewModel } from "../src/approvals/policy";
import {
  createApprovalService,
  RAISON_NON_GARDEE,
} from "../src/approvals/service";
import type {
  ApprovalAction,
  ApprovalContinuation,
  ApprovalPolicyOutcome,
  ApprovalRecord,
  ApprovalRule,
  ApprovalStore,
} from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { CheckPrivateShare } from "../src/proactive/private-share";
import type { WorkQueue } from "../src/work/queue";
import type { Inscription } from "../src/trace-obligatoire";

const CAPS: HandoffCaps = { maxDepth: 2, maxPerRun: 3 };
const PERSONNE = "personne-586";
const AUTRE = "autre-586";
const RELAIS = `bot/${HANDOFF_TOOL}`;

/** Ce que la conversation privée confie : rien de cela ne doit entrer au registre. */
const TACHE = `Résume la note confidentielle ${randomUUID()}`;
const LIMITES = `Seulement le dossier ${randomUUID()}`;
const ATTENDU = `Trois points sur ${randomUUID()}`;
const QUESTION = `Faut-il envoyer le courrier ${randomUUID()} ?`;
const POURQUOI = `Il cite la négociation ${randomUUID()}`;
/** Un site qu'une adresse de la tâche nomme : la raison de la porte le citerait. */
const SITE = `dossier-${randomUUID().slice(0, 8)}.example.org`;

const ARGS = {
  bot: "Research",
  task: TACHE,
  constraints: LIMITES,
  expecting: ATTENDU,
};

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

/** Le registre que le bureau et les outils écrivent. */
function registre() {
  const lignes: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (event) => {
      lignes.push(event);
    },
  };
  return { lignes, store };
}

/**
 * Le bureau des relais, réel, sur une file et un annuaire simulés. `autres` s'ajoutent à l'annuaire
 * après le destinataire ; `sansPersonne` : la personne du run ne se retrouve pas (`actorFor` nul).
 */
function bureau(
  destinataire: AgentProfile,
  store: AuditStore,
  options: {
    annuaireEnPanne?: boolean;
    autres?: AgentProfile[];
    sansPersonne?: boolean;
  } = {},
): HandoffDesk {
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
      list: async () => {
        if (options.annuaireEnPanne) throw new Error("annuaire injoignable");
        return [
          profil({ id: "assistant", name: "Assistant" }),
          destinataire,
          ...(options.autres ?? []),
        ];
      },
    } as unknown as AgentProfileStore,
    mayAddress: async () => true,
    actorFor: async (id) =>
      options.sansPersonne ? null : { id, role: "user" },
    auditStore: store,
    caps: CAPS,
  });
}

/**
 * Ce que la porte inscrit au registre (`recordDecision`), tel quel, avec la marque d'une raison
 * gardée (`ownerOnly`, #587) quand elle y est.
 */
type Inscrit = {
  toolRef: string;
  outcome: ApprovalPolicyOutcome;
  ownerOnly?: true;
};

/**
 * Le magasin des validations, en mémoire. La relecture automatique est activée pour la personne,
 * sauf quand le test la coupe ; ses règles personnelles sont celles du test.
 */
function validations(options: {
  autoReview?: boolean;
  regles?: ApprovalRule[];
}) {
  const demandes = new Map<string, ApprovalRecord>();
  const inscrit: Inscrit[] = [];
  const store: ApprovalStore = {
    enabled: async () => false,
    setEnabled: async () => undefined,
    open: async (action: ApprovalAction) => {
      const existing = [...demandes.values()].find(
        (row) => row.action.toolCallId === action.toolCallId,
      );
      if (existing) return existing;
      const row: ApprovalRecord = {
        id: `demande-${demandes.size + 1}`,
        ownerUserId: action.actorId,
        action,
        status: "pending",
        decision: null,
        result: null,
        createdAt: new Date(),
        decidedAt: null,
        consumedAt: null,
        completedAt: null,
      };
      demandes.set(row.id, row);
      return row;
    },
    get: async (_owner, id) => demandes.get(id) as ApprovalRecord,
    list: async () => [...demandes.values()],
    decide: async () => {
      throw new Error("inutilisé");
    },
    consume: async () => true,
    saveResult: async () => true,
    finish: async () => undefined,
    rules: async () => options.regles ?? [],
    revoke: async () => undefined,
    policy: {
      preferences: async () => ({
        enabled: false,
        autoReview: options.autoReview ?? true,
        hostCommands: "ask",
      }),
      setPreferences: async () => {
        throw new Error("inutilisé");
      },
      teamSettings: async () => ({
        enforceAutoReview: false,
        customRulesEnabled: true,
        hostCommandsCap: "allow",
        actionKinds: {},
      }),
      setTeamSettings: async () => {
        throw new Error("inutilisé");
      },
      teamRules: async () => [],
      createRule: async () => {
        throw new Error("inutilisé");
      },
      createTeamRule: async () => {
        throw new Error("inutilisé");
      },
      revokeTeamRule: async () => undefined,
      updateRule: async () => {
        throw new Error("inutilisé");
      },
      updateTeamRule: async () => {
        throw new Error("inutilisé");
      },
      findEquivalent: async () => undefined,
      withdrawPending: async () => [],
      recordDecision: async ({ outcome, toolRef, ownerOnly }) => {
        inscrit.push({ toolRef, outcome, ...(ownerOnly ? { ownerOnly } : {}) });
      },
    },
  };
  return { store, demandes, inscrit };
}

/** La raison du relecteur : elle cite la tâche, ses limites et son attendu, mot pour mot. */
const CITE = `La personne a demandé : « ${TACHE} », « ${LIMITES} », « ${ATTENDU} ».`;

/** Un relecteur qui rend ce verdict, avec une raison qui cite la tâche, et compte ses appels. */
function relecteur(
  verdict: "proceed" | "needs_approval" | "hand_off",
  more: { preApproved?: boolean; safety?: string } = {},
) {
  const appels = { n: 0 };
  const review = async () => {
    appels.n += 1;
    return JSON.stringify({
      verdict,
      preApproved: more.preApproved ?? false,
      ...(more.safety ? { safety: more.safety } : {}),
      reason: CITE,
    });
  };
  return { review, appels };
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

/** L'appel de `message_bot` dans la conversation, tel que le run le porte. */
function appel(
  from: RunAssertion,
  args: Record<string, unknown>,
  initiator: ApprovalContinuation["initiator"] = { kind: "person" },
): ApprovalContinuation {
  const toolCallId = `appel-${randomUUID()}`;
  return {
    runId: from.runId,
    threadId: from.threadId as string,
    toolCallId,
    toolName: HANDOFF_TOOL,
    args,
    messages: [
      { id: "u1", role: "user", content: `Demande à Research : ${TACHE}` },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: HANDOFF_TOOL, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
    initiator,
  };
}

/** Le contrôle du partage privé, qui laisse passer : seul compte ici ce que la porte inscrit. */
const partageAutorise = (async () => ({
  status: "allowed",
  reason: "Règle « Agir sans demander ».",
})) as CheckPrivateShare;

/**
 * Un relais, de bout en bout : la porte, puis le partage privé et le bureau quand elle laisse passer.
 * Rend ce que la porte a inscrit, la demande ouverte s'il y en a une, et ce qu'a dit l'outil.
 */
async function relayer(options: {
  destinataire: AgentProfile;
  review: ReviewModel;
  desk?: (store: AuditStore) => HandoffDesk;
  autoReview?: boolean;
  regles?: ApprovalRule[];
  args?: Record<string, unknown>;
  initiator?: ApprovalContinuation["initiator"];
}) {
  const { lignes, store: audit } = registre();
  const { store, demandes, inscrit } = validations({
    ...(options.autoReview !== undefined
      ? { autoReview: options.autoReview }
      : {}),
    ...(options.regles ? { regles: options.regles } : {}),
  });
  const service = createApprovalService(store, undefined, undefined, {
    review: options.review,
  });
  const coordination = createCoordinationTools({
    desk: options.desk
      ? options.desk(audit)
      : bureau(options.destinataire, audit),
    caps: CAPS,
    botsReachableFrom: async () => [options.destinataire.id],
    route: async () => ({ reached: "the group" }),
    auditStore: audit,
    authoriseRun: async () => true,
    approvalGate: (candidate) => service.gate(candidate),
    privateShare: {
      check: partageAutorise,
      audienceFor: async () => null,
    },
  });
  const from = run();
  const args = options.args ?? ARGS;
  const tool = (await coordination.toolsForRun(from)).find(
    (candidate) => candidate.name === HANDOFF_TOOL,
  );
  if (!tool) throw new Error("le relais n'est pas offert à ce run");
  const dit = await withApprovalContext(
    appel(from, args, options.initiator),
    () => tool.execute(args),
  ).catch((error: unknown) => error);
  return { inscrit, demandes: [...demandes.values()], dit, lignes };
}

/**
 * Rien de ce que la conversation a confié, nulle part dans ce que la porte inscrit, et aucune ligne
 * marquée comme gardée pour la même personne (#587) : le lecteur du registre la rendrait telle quelle.
 */
function sansContenu(inscrit: Inscrit[]) {
  const ecrit = JSON.stringify(inscrit);
  for (const texte of [TACHE, LIMITES, ATTENDU, SITE])
    expect(ecrit).not.toContain(texte);
  expect(inscrit.filter((ligne) => ligne.ownerOnly)).toEqual([]);
}

const VERS_AUTRUI = profil({
  id: "research",
  name: "Research",
  ownerUserId: AUTRE,
});

describe("la raison du relecteur, pour un relais vers une autre personne (#586)", () => {
  test("le relecteur demande : la décision et ses champs codés, sans sa phrase ; la carte la garde", async () => {
    const { review, appels } = relecteur("needs_approval");
    const { inscrit, demandes, dit } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
    });

    expect(appels.n).toBe(1);
    expect(dit).toBeInstanceOf(HeadlessToolSuspension);
    expect(inscrit).toEqual([
      {
        toolRef: RELAIS,
        outcome: {
          behaviour: "ask",
          source: "auto_review",
          reason: RAISON_NON_GARDEE,
          review: {
            verdict: "needs_approval",
            preApproved: false,
            reason: RAISON_NON_GARDEE,
            safety: "none",
          },
        },
      },
    ]);
    sansContenu(inscrit);
    // La carte de la personne, qui a écrit la tâche, garde la raison entière du relecteur.
    expect(demandes).toHaveLength(1);
    expect(demandes[0]?.action.policy?.reason).toBe(CITE);
  });

  test("le relecteur laisse la main à la personne : sans sa phrase", async () => {
    const { review } = relecteur("hand_off");
    const { inscrit, dit } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
    });

    expect(dit).toBeInstanceOf(HeadlessToolSuspension);
    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "hand_off",
        source: "auto_review",
        reason: RAISON_NON_GARDEE,
        review: {
          verdict: "hand_off",
          preApproved: false,
          reason: RAISON_NON_GARDEE,
          safety: "none",
        },
      },
    ]);
    sansContenu(inscrit);
  });

  test("le relecteur laisse passer : le relais part, et la ligne de la porte ne garde pas sa phrase", async () => {
    const { review } = relecteur("proceed");
    const { inscrit, dit, lignes } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
    });

    expect(typeof dit).toBe("string");
    expect(lignes.map((ligne) => ligne.eventType)).toEqual([
      "agent.handoff_offered",
    ]);
    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "allow",
        source: "auto_review",
        reason: RAISON_NON_GARDEE,
        review: {
          verdict: "proceed",
          preApproved: false,
          reason: RAISON_NON_GARDEE,
          safety: "none",
        },
      },
    ]);
    sansContenu(inscrit);
  });

  test("le relecteur nomme une catégorie de sécurité : la catégorie et la raison fixe codée, sans sa phrase", async () => {
    const { review } = relecteur("proceed", { safety: "payments" });
    const { inscrit } = await relayer({ destinataire: VERS_AUTRUI, review });

    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "ask",
        source: "safety",
        reason: RAISON_NON_GARDEE,
        reasonId: "kind_asks_every_time",
        kind: "payments",
        closed: true,
        review: {
          verdict: "proceed",
          preApproved: false,
          reason: RAISON_NON_GARDEE,
          safety: "payments",
        },
      },
    ]);
    sansContenu(inscrit);
  });

  test("le relecteur ne répond pas, et l'erreur levée cite la tâche : sans elle", async () => {
    const review = async () => {
      throw new Error(`requête refusée : ${CITE}`);
    };
    const { inscrit } = await relayer({ destinataire: VERS_AUTRUI, review });

    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "ask",
        source: "auto_review",
        reason: RAISON_NON_GARDEE,
        review: {
          verdict: "needs_approval",
          preApproved: false,
          reason: RAISON_NON_GARDEE,
          failedClosed: true,
        },
      },
    ]);
    sansContenu(inscrit);
  });

  test("sans relecture automatique, sous une règle « Agir si c'est déjà autorisé » : le relecteur parle aussi, sans sa phrase", async () => {
    const { review, appels } = relecteur("proceed", { preApproved: true });
    const { inscrit } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
      autoReview: false,
      regles: [
        {
          id: "regle-1",
          ownerUserId: PERSONNE,
          botId: "assistant",
          toolRef: RELAIS,
          effect: "delegate",
          scope: "*",
          behaviour: "pre_approved",
          revokedAt: null,
          createdAt: new Date(),
        },
      ],
    });

    expect(appels.n).toBe(1);
    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "allow",
        source: "personal_rule",
        reason: RAISON_NON_GARDEE,
        ruleId: "regle-1",
        review: {
          verdict: "proceed",
          preApproved: true,
          reason: RAISON_NON_GARDEE,
          safety: "none",
        },
      },
    ]);
    sansContenu(inscrit);
  });

  test("une raison de la porte bâtie sur la tâche (le site d'une adresse, après un contenu tiers) n'y entre pas", async () => {
    const { review } = relecteur("proceed");
    const args = { ...ARGS, task: `${TACHE} https://${SITE}/rapport` };
    const { inscrit } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
      args,
      // Un run lancé par un relais lit un contenu tiers : la porte demande avant d'emporter une
      // adresse, et sa raison nomme le site (`outside-content.ts`).
      initiator: { kind: "handoff", id: "relais-precedent" },
    });

    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "ask",
        source: "safety",
        reason: RAISON_NON_GARDEE,
        closed: true,
      },
    ]);
    sansContenu(inscrit);
  });

  test("à côté d'une raison fixe et de son identifiant, le site ajouté (`reasonMore`) n'y entre pas non plus", async () => {
    const { review } = relecteur("proceed");
    // « payment » range le relais parmi les paiements, qui demandent à chaque fois ; l'adresse
    // ajoute à cette raison fixe le site qu'elle nomme (`naming` dans approvals/policy.ts).
    const args = {
      ...ARGS,
      task: `${TACHE} : vérifie le payment sur https://${SITE}/facture`,
    };
    const { inscrit, demandes } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
      args,
      initiator: { kind: "handoff", id: "relais-precedent" },
    });

    // La carte de la personne nomme bien le site : c'est lui que la ligne ne doit pas garder.
    expect(demandes[0]?.action.policy?.reasonMore).toContain(SITE);
    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
        behaviour: "ask",
        source: "safety",
        reason: RAISON_NON_GARDEE,
        reasonId: "kind_asks_every_time",
        kind: "payments",
        closed: true,
      },
    ]);
    sansContenu(inscrit);
  });
});

describe("dans le doute sur le destinataire, la même ligne sans phrase (#586)", () => {
  test.each([
    [
      "un collègue IA sans propriétaire",
      profil({ id: "research", name: "Research" }),
    ],
    [
      "un collègue IA public de la même personne",
      profil({
        id: "research",
        name: "Research",
        ownerUserId: PERSONNE,
        visibility: "public",
      }),
    ],
  ])("%s", async (_cas, destinataire) => {
    const { review } = relecteur("needs_approval");
    const { inscrit } = await relayer({ destinataire, review });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    expect(inscrit[0]?.outcome.review?.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });

  test("un nom qui ne désigne aucun collègue IA", async () => {
    const { review } = relecteur("needs_approval");
    const args = { ...ARGS, bot: "Personne de connu" };
    const { inscrit } = await relayer({
      destinataire: profil({
        id: "research",
        name: "Research",
        ownerUserId: PERSONNE,
      }),
      review,
      args,
    });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });

  test("un nom qui désigne deux collègues IA, dont le premier est privé à la personne", async () => {
    const { review } = relecteur("needs_approval");
    // Des identifiants autres que le nom : un nom égal à un identifiant le désigne seul.
    const destinataire = profil({
      id: "recherche-1",
      name: "Research",
      ownerUserId: PERSONNE,
    });
    const { inscrit } = await relayer({
      destinataire,
      review,
      desk: (store) =>
        bureau(destinataire, store, {
          autres: [
            profil({ id: "recherche-2", name: "Research", ownerUserId: AUTRE }),
          ],
        }),
    });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });

  test("la personne du run ne se retrouve pas", async () => {
    const { review } = relecteur("needs_approval");
    const destinataire = profil({
      id: "research",
      name: "Research",
      ownerUserId: PERSONNE,
    });
    const { inscrit } = await relayer({
      destinataire,
      review,
      desk: (store) => bureau(destinataire, store, { sansPersonne: true }),
    });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });

  test("un annuaire qui ne se lit pas", async () => {
    const { review } = relecteur("needs_approval");
    const destinataire = profil({
      id: "research",
      name: "Research",
      ownerUserId: PERSONNE,
    });
    const { inscrit } = await relayer({
      destinataire,
      review,
      desk: (store) => bureau(destinataire, store, { annuaireEnPanne: true }),
    });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });

  test.each([
    ["un bureau qui ne sait pas le dire", undefined],
    [
      "un bureau qui lève en le disant",
      async () => {
        throw new Error("bureau injoignable");
      },
    ],
  ])("%s", async (_cas, memePersonne) => {
    const { review } = relecteur("needs_approval");
    const { inscrit } = await relayer({
      destinataire: VERS_AUTRUI,
      review,
      desk: () => ({
        send: async () => ({ ok: true, to: "research", toName: "Research" }),
        ...(memePersonne ? { memePersonne } : {}),
      }),
    });

    expect(inscrit).toHaveLength(1);
    expect(inscrit[0]?.outcome.reason).toBe(RAISON_NON_GARDEE);
    sansContenu(inscrit);
  });
});

describe("vers un collègue IA privé de la même personne (#586)", () => {
  test("la raison du relecteur reste, comme la tâche dans `agent.handoff_offered` (#560)", async () => {
    const { review } = relecteur("needs_approval");
    const { inscrit } = await relayer({
      destinataire: profil({
        id: "research",
        name: "Research",
        ownerUserId: PERSONNE,
      }),
      review,
    });

    expect(inscrit.map((ligne) => ligne.outcome)).toEqual([
      {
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
    ]);
    // Escouade (#587) : la ligne porte la marque, sans quoi le lecteur du registre retirerait la
    // raison comme celle d'une ligne écrite avant #586.
    expect(inscrit.map((ligne) => ligne.ownerOnly)).toEqual([true]);
  });
});

describe("une question ne passe pas par la porte (#586)", () => {
  test.each([
    [
      "lue par une autre personne, dans un groupe",
      async () => ({
        audience: {
          kind: "group" as const,
          id: "groupe-1",
          recipientUserIds: [PERSONNE, AUTRE],
          label: "le groupe",
        },
        origin: { kind: "private_conversation" as const },
      }),
    ],
    ["à la seule personne de la conversation", async () => null],
  ])(
    "%s : le relecteur n'est pas appelé, aucune ligne `approval.evaluated`",
    async (_cas, questionAudience) => {
      const { review, appels } = relecteur("needs_approval");
      const { store: audit } = registre();
      const { store, inscrit } = validations({});
      const service = createApprovalService(store, undefined, undefined, {
        review,
      });
      const coordination = createCoordinationTools({
        desk: bureau(VERS_AUTRUI, audit),
        caps: CAPS,
        botsReachableFrom: async () => [VERS_AUTRUI.id],
        route: async () => ({ reached: "the group" }),
        auditStore: audit,
        authoriseRun: async () => true,
        approvalGate: (candidate) => service.gate(candidate),
        privateShare: {
          check: partageAutorise,
          audienceFor: async () => null,
          questionAudience,
        },
      });

      const dit = await coordination.call({
        name: ESCALATE_TOOL,
        args: { question: QUESTION, why: POURQUOI },
        run: run(),
      });

      expect(dit?.isError).toBe(false);
      expect(appels.n).toBe(0);
      expect(inscrit).toEqual([]);
    },
  );
});
