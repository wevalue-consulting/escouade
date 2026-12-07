// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#432) : un refus du propriétaire tient au rejeu du même appel.
 *
 * Un relais vers le collègue IA d'une autre personne, ou une question posée à un groupe, emporte la
 * conversation privée de son propriétaire : il doit l'avoir permis (`proactive/private-share.ts`).
 * Le propriétaire refuse ; la demande est reprise, ce qui la passe à `completed` ; puis le même appel
 * est rejoué (même run, même identifiant d'appel, même contenu), par exemple par le rappel d'un
 * collègue distant. Sur `main`, validations coupées, le contrôle lisait toute demande close comme un
 * accord : le relais partait, la question était posée. Validations activées (#409), rien ne partait,
 * mais le rejeu rendait encore la réponse gardée par l'accord du relais, « Waiting for permission… ».
 *
 * Ce que ces tests tiennent, validations coupées comme activées, pour le relais et pour la question :
 * - après le refus, rejoué avant comme après la reprise, deux fois : rien ne part ;
 * - la ligne de refus (`agent.handoff_refused` ou `agent.escalation_refused`,
 *   `private_share_denied`) est écrite une fois, à la décision, et pas à chaque rejeu ;
 * - le collègue IA lit que le partage a été refusé, et non qu'il attend.
 * Et, autour :
 * - seule une demande accordée vaut accord : chaque état de fin d'une demande, en base, avec le vrai
 *   magasin (refusée, retirée sans décision, faite par la personne ; accordée pour témoin) ;
 * - la réponse de la demande de cet appel passe avant la fenêtre d'« Autoriser une fois » : de deux
 *   appels identiques, l'un autorisé, l'autre refusé, le refusé rejoué ne part pas ;
 * - validations activées, le rejeu d'un relais déjà parti rend son départ, sans repartir, et le
 *   partage retrouvé pour le rejeu est celui qui nomme cet accord, à son empreinte, pour ce même
 *   appel (cas falsifiés en base).
 *
 * Escouade (#458) : un « Autoriser une fois » fait partir un envoi, une fois. Sur `main`, il pouvait
 * en faire partir deux : l'appel autorisé, rejoué avant sa reprise, partait, puis la reprise disait
 * de renvoyer, et le renvoi passait par la fenêtre de 30 minutes ; un appel identique en attente,
 * rejoué, partait sur l'accord d'un autre ; et un refus plus récent ne fermait pas la fenêtre. Les
 * trois cas sont rejoués plus bas, validations coupées, avec ce que le registre en garde.
 *
 * Escouade (#471) : ce que disent un accord déjà pris et un envoi déjà parti. L'accord est inscrit au
 * nom de l'appel avant l'envoi : si le bureau ou la route tombe ensuite, rien ne part, et le contrôle
 * ne peut pas le savoir. Rejoués, l'appel et le renvoi lisent donc « peut-être parti », jamais « déjà
 * parti » ni « non envoyé », et rien ne repart. Dans le tour d'une personne, un appel déjà autorisé,
 * rejoué avant la reprise, ne lui dit plus qu'il attend sa permission. Et la carte d'un envoi
 * identique dont l'accord a servi à un autre appel le dit à la personne.
 *
 * Réels : le magasin des validations, sa porte et sa reprise (`service.resume`, avec le re-contrôle
 * `validateReentry`), l'exécuteur des actions validées, le contrôle du partage privé, le registre,
 * et les outils de `createCoordinationTools`. Simulés : le bureau des relais et la route de la
 * question, qui comptent ce qu'on leur confie, et le public (un autre collègue IA, un groupe).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { RunAssertion } from "../src/agents/callback-token";
import {
  noticeToOwner,
  wireCoordination,
} from "../src/agents/coordination-wiring";
import { ESCALATE_TOOL, PUT_TO } from "../src/agents/escalation";
import type { HandoffDesk } from "../src/agents/handoff";
import {
  createCoordinationTools,
  HANDED_OVER,
  accordSpent,
  HANDOFF_LOST_AFTER_ACCORD,
  HANDOFF_LOST_NOT_TOLD,
  HANDOFF_TOOL,
  lostAfterAccordNotice,
} from "../src/agents/handoff-tool";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  type ApprovalRecord,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { approvalRequests, auditEvents } from "../src/db/schema";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import type { DeliveryScope } from "../src/delivery/types";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_POLICY,
  PRIVATE_SHARE_SEND_AGAIN,
  PRIVATE_SHARE_TOOL_REF,
  PRIVATE_SHARE_USED_BEFORE,
  type PrivateShareInput,
  type PrivateShareVerdict,
} from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `refus-rejeu-${randomUUID().slice(0, 8)}`;
/** Le propriétaire dont les validations sont coupées, et celui dont elles sont activées. */
const PROPRIETAIRES = {
  coupees: `${prefix}-coupees`,
  activees: `${prefix}-activees`,
} as const;
type Mode = keyof typeof PROPRIETAIRES;
/** La personne à qui appartient « Research », et qui est aussi dans le groupe. */
const other = `${prefix}-autre`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const check = createPrivateShareCheck({ approvals: service.store });
/** Le même contrôle, quand la demande de l'appel n'est plus dans les lignes que rend `list`. */
const horsDeLaListe = createPrivateShareCheck({
  approvals: { ...service.store, list: async () => [] },
});

/** Ce que le bureau a reçu, et ce que la route a posé, par collègue IA. */
const envoyes: { from: string; task: string }[] = [];
const posees: string[] = [];
/** Escouade (#471) : le bureau et la route tombent, sans rien envoyer ni poser, tant que c'est vrai. */
const panne = { active: false };
/** Escouade (#524, point 2) : le bureau refuse, sans rien envoyer, tant que c'est vrai. */
const refusDuBureau = { active: false };
const REFUS_DU_BUREAU =
  "This turn has already asked 3 Bots, which is as many as this deployment allows. Answer with what you have, or ask the person.";
/** Escouade (#511, point 1) : les avis au propriétaire d'un envoi tombé après la prise de son accord. */
const avis: { bot: string; run: string; id: string; text: string }[] = [];
/**
 * Escouade (#524, point 3) : ce que fait l'avis. `parti` : écrit dans la conversation ; `perdu` : la
 * conversation n'est plus là ; `leve` : l'écriture lève.
 */
const sortDeLAvis: { valeur: "parti" | "perdu" | "leve" } = {
  valeur: "parti",
};
const desk: HandoffDesk = {
  send: async (input) => {
    if (panne.active) throw new Error("bureau des relais en panne");
    if (refusDuBureau.active) return { ok: false, refusal: REFUS_DU_BUREAU };
    envoyes.push({ from: input.from.botId, task: input.envelope.task });
    return { ok: true, to: "research", toName: "Research" };
  },
};
const coordination = createCoordinationTools({
  desk,
  caps: { maxDepth: 2, maxPerRun: 3 },
  botsReachableFrom: async () => ["research"],
  route: async (input) => {
    if (panne.active) throw new Error("route des questions en panne");
    posees.push(input.botId);
    return { reached: "the group" };
  },
  auditStore: createAuditStore(database),
  authoriseRun: async () => true,
  approvalGate: (candidate) => service.gate(candidate),
  privateShare: {
    check,
    audienceFor: async (_from, target) =>
      target === "Research"
        ? {
            kind: "handoff",
            id: other,
            recipientUserIds: [other],
            label: "Research",
          }
        : null,
    questionAudience: async (from) => ({
      audience: {
        kind: "group",
        id: `${prefix}-groupe`,
        recipientUserIds: [from.actorId, other],
        label: "le groupe",
      },
      origin: { kind: "private_conversation" },
    }),
    avertirLeProprietaire: async (from, notice) => {
      if (sortDeLAvis.valeur === "leve")
        throw new Error("la conversation ne répond pas");
      if (sortDeLAvis.valeur === "perdu") return false;
      avis.push({ bot: from.botId, run: from.runId, ...notice });
      return true;
    },
  },
});

/** L'exécuteur des actions validées, branché comme dans `index.ts` pour un relais. */
const execute = createApprovedActionExecutor({
  sourceFor: async () => ({ channelId: "conversation" }),
  gate: service.gate,
  computerTools: async () => [],
  hostTools: () => [],
  callTool: async () => {
    throw new Error("un relais n'est pas un appel d'application");
  },
  credentialActorFor: async (actorId) => actorId,
  spendOneTimeConsent: async () => {},
  coordinationCall: (input) => coordination.call(input),
  answer: (result) => result.text,
  privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
});

/** Les deux envois qui emportent la conversation privée, tels que ces tests les rejouent. */
const ENVOIS = {
  relais: {
    tool: HANDOFF_TOOL,
    args: { bot: "Research", task: `Résume la note ${randomUUID()}` },
    refuse: "That handoff was not sent: ",
    ligne: "agent.handoff_refused",
  },
  question: {
    tool: ESCALATE_TOOL,
    args: {
      question: `Faut-il envoyer la note ${randomUUID()} ?`,
      why: "Elle est confidentielle",
    },
    refuse: "That was not put to anybody: ",
    ligne: "agent.escalation_refused",
  },
} as const;
type Envoi = keyof typeof ENVOIS;

function nouveauRun(mode: Mode, bot: string): RunAssertion {
  return {
    actorId: PROPRIETAIRES[mode],
    botId: bot,
    runId: randomUUID(),
    threadId: `${prefix}-thread-${randomUUID()}`,
    depth: 0,
    // Un tour que personne ne regarde : une attente suspend le run, qui reprend à la décision.
    initiator: { kind: "routine", id: `${prefix}-tache` },
  };
}

/** Un appel de l'outil dans cette conversation, tel que le run le porte. */
function appel(
  run: RunAssertion,
  envoi: Envoi,
  toolCallId: string = randomUUID(),
): ApprovalContinuation {
  const { tool, args } = ENVOIS[envoi];
  return {
    runId: run.runId,
    threadId: run.threadId as string,
    toolCallId,
    toolName: tool,
    args,
    messages: [
      { id: "u1", role: "user", content: "Fais-le" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
    ...(run.initiator ? { initiator: run.initiator } : {}),
  };
}

/** L'appel, joué ou rejoué : ce que lit le collègue IA, ou l'attente qui suspend son tour. */
async function jouer(
  run: RunAssertion,
  continuation: ApprovalContinuation,
): Promise<string> {
  const tool = (await coordination.toolsForRun(run)).find(
    (candidate) => candidate.name === continuation.toolName,
  );
  if (!tool) throw new Error(`${continuation.toolName} n'est pas offert`);
  try {
    const text = await withApprovalContext(continuation, () =>
      tool.execute(continuation.args),
    );
    return typeof text === "string" ? text : JSON.stringify(text);
  } catch (error) {
    if (error instanceof HeadlessToolSuspension)
      return `[suspendu] ${error.message}`;
    throw error;
  }
}

/** La reprise d'une demande décidée, comme le balayage des reprises la fait. */
async function reprendre(owner: string, id: string) {
  const continued: { content: string; error?: string }[] = [];
  await service.resume(owner, id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  return continued;
}

/** Les demandes de cet appel, par ce qu'elles demandent. */
async function demandesDe(
  owner: string,
  continuation: ApprovalContinuation,
  toolRef: string,
) {
  return (await store.list(owner)).filter(
    (row) =>
      row.action.toolRef === toolRef &&
      row.action.continuation?.toolCallId === continuation.toolCallId,
  );
}
async function seule(
  owner: string,
  continuation: ApprovalContinuation,
  toolRef: string,
): Promise<ApprovalRecord> {
  const [demande, ...deTrop] = await demandesDe(owner, continuation, toolRef);
  expect(deTrop).toEqual([]);
  if (!demande) throw new Error(`${toolRef} n'a pas été demandé`);
  return demande;
}

/** Les lignes de refus de ce collègue IA, les plus anciennes d'abord. */
async function lignesDeRefus(envoi: Envoi, bot: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, ENVOIS[envoi].ligne),
        eq(auditEvents.targetId, bot),
      ),
    )
    .orderBy(asc(auditEvents.createdAt));
}

/**
 * Jusqu'à la carte du partage, pour cet appel : validations coupées, l'appel l'ouvre ; activées, le
 * relais est d'abord demandé, autorisé une fois et repris (#409), et c'est sa reprise qui l'ouvre.
 */
async function jusquAuPartage(mode: Mode, envoi: Envoi, bot: string) {
  const owner = PROPRIETAIRES[mode];
  const run = nouveauRun(mode, bot);
  const continuation = appel(run, envoi);
  const premier = await jouer(run, continuation);
  expect(premier).toStartWith("[suspendu] ");
  let accord: ApprovalRecord | undefined;
  if (mode === "activees" && envoi === "relais") {
    accord = await seule(owner, continuation, `bot/${HANDOFF_TOOL}`);
    await service.decide(owner, accord.id, "allow_once");
    const reprise = await reprendre(owner, accord.id);
    expect(reprise.map((result) => result.content)).toEqual([
      expect.stringContaining("Waiting for permission"),
    ]);
  }
  const partage = await seule(owner, continuation, PRIVATE_SHARE_TOOL_REF);
  expect(partage.status).toBe("pending");
  return { owner, run, continuation, partage, accord };
}

/** Ce que le collègue IA lit d'un envoi refusé : un refus, jamais une attente. */
function litUnRefus(envoi: Envoi, texte: string) {
  expect(texte).toStartWith(ENVOIS[envoi].refuse);
  expect(texte).toContain("declined");
  expect(texte).not.toContain("Waiting for permission");
}

/** Ce que ce collègue IA a envoyé ou posé, par le bureau ou la route. */
function partis(envoi: Envoi, bot: string) {
  return envoi === "relais"
    ? envoyes.filter((envoye) => envoye.from === bot)
    : posees.filter((pose) => pose === bot);
}

beforeAll(async () => {
  for (const owner of Object.values(PROPRIETAIRES))
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` });
  await store.setEnabled(PROPRIETAIRES.coupees, false);
  await store.setEnabled(PROPRIETAIRES.activees, true);
});

afterAll(async () => {
  for (const owner of Object.values(PROPRIETAIRES)) {
    const ids = (await store.list(owner)).map((request) => request.id);
    if (ids.length)
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            inArray(workItems.key, ids),
          ),
        );
    await database.delete(users).where(eq(users.id, owner));
  }
  await database.$client.close();
});

for (const mode of ["coupees", "activees"] as const)
  describe(`#432 : validations ${mode === "coupees" ? "coupées" : "activées"}, un refus du propriétaire tient au rejeu du même appel`, () => {
    for (const envoi of ["relais", "question"] as const)
      test(`${envoi} : refusé, rejoué avant et après la reprise, rien ne part, une seule ligne, et le collègue IA lit le refus`, async () => {
        const bot = `${prefix}-${mode}-${envoi}`;
        const { owner, run, continuation, partage } = await jusquAuPartage(
          mode,
          envoi,
          bot,
        );
        await service.decide(owner, partage.id, "deny");

        // Rejoué avant la reprise : la décision est prise.
        litUnRefus(envoi, await jouer(run, continuation));
        // La reprise rend le refus à la conversation, et passe la demande à `completed`.
        expect(await reprendre(owner, partage.id)).toEqual([
          { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
        ]);
        expect((await store.get(owner, partage.id)).status).toBe("completed");
        // Rejoué après la reprise, deux fois : le refus tient.
        litUnRefus(envoi, await jouer(run, continuation));
        litUnRefus(envoi, await jouer(run, continuation));

        expect(partis(envoi, bot)).toEqual([]);
        expect(
          (await lignesDeRefus(envoi, bot)).map(
            (ligne) => (ligne.payload as { reason?: string }).reason,
          ),
        ).toEqual(["private_share_denied"]);
      });
  });

type Attendu =
  | "refus"
  | "close"
  | "accord"
  | "attente"
  | "deja"
  | "peut-etre"
  | "echec";
/** Escouade (#471) : ce que lit le collègue IA quand on ne sait pas si l'envoi a abouti. */
const PEUT_ETRE_PARTI = "This may already have been shared";
/** Le verdict attendu du contrôle, pour une demande de cet appel. */
function verdictAttendu(attendu: Attendu, approvalId: string) {
  switch (attendu) {
    case "accord":
      return { status: "allowed", reason: "You allowed this share." };
    case "refus":
      return {
        status: "denied",
        message: "You declined sharing this with them. It was not sent.",
      };
    case "close":
      return {
        status: "denied",
        message:
          "This share was not allowed: its request was closed before anyone allowed it. It was not sent.",
      };
    case "attente":
      return { status: "pending", approvalId };
    case "deja":
      return {
        status: "sent",
        message:
          "This was already shared once, with the owner's permission. It was not sent again, and is not to be sent again.",
      };
    case "peut-etre":
      return {
        status: "sent",
        message: expect.stringMatching(new RegExp(`^${PEUT_ETRE_PARTI}`)),
      };
    case "echec":
      return {
        status: "denied",
        message:
          "The permission for this share could not be carried out, and it is not used again. Nothing was sent.",
      };
  }
}

describe("#432 : seule une demande accordée vaut accord", () => {
  /** L'état de fin d'une demande, posé en base, et ce que le contrôle doit en dire au rejeu. */
  const ETATS: {
    nom: string;
    status: ApprovalRecord["status"];
    decision: ApprovalRecord["decision"];
    result: ApprovalRecord["result"];
    /**
     * Ce que le contrôle rend, lu par la liste puis au-delà d'elle. Escouade (#458) : un « Autoriser
     * une fois » ne fait partir qu'un envoi, et seulement une fois sa reprise passée.
     */
    attendu: [Attendu, Attendu];
  }[] = [
    {
      nom: "refusée, pas encore reprise",
      status: "denied",
      decision: "deny",
      result: null,
      attendu: ["refus", "refus"],
    },
    {
      nom: "refusée puis reprise",
      status: "completed",
      decision: "deny",
      result: { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
      attendu: ["refus", "refus"],
    },
    {
      nom: "retirée sans décision (`withdrawPending`), pas encore reprise",
      status: "denied",
      decision: null,
      result: { content: "Retirée.", error: "Retirée." },
      attendu: ["close", "close"],
    },
    {
      nom: "retirée sans décision, puis reprise",
      status: "completed",
      decision: null,
      result: { content: "Retirée.", error: "Retirée." },
      attendu: ["close", "close"],
    },
    {
      nom: "marquée faite par la personne",
      status: "completed",
      decision: "handled",
      result: { content: "Fait." },
      attendu: ["close", "close"],
    },
    {
      nom: "autorisée une fois, pas encore reprise",
      status: "approved",
      decision: "allow_once",
      result: null,
      // Escouade (#458) : l'envoi attend la reprise, il ne part pas du rejeu.
      attendu: ["attente", "attente"],
    },
    {
      nom: "autorisée une fois, en cours de reprise",
      status: "consumed",
      decision: "allow_once",
      result: null,
      attendu: ["attente", "attente"],
    },
    {
      nom: "autorisée une fois, reprise (elle demande de renvoyer)",
      status: "completed",
      decision: "allow_once",
      result: { content: PRIVATE_SHARE_SEND_AGAIN },
      // Escouade (#458) : le premier rejeu part, le suivant non. Escouade (#471) : le suivant ne
      // sait pas si le premier a abouti.
      attendu: ["accord", "peut-etre"],
    },
    {
      nom: "autorisée une fois, envoyée par sa reprise même (#409)",
      status: "completed",
      decision: "allow_once",
      result: { content: "Handed to Research." },
      attendu: ["deja", "deja"],
    },
    {
      nom: "autorisée une fois, reprise sans aboutir",
      status: "completed",
      decision: "allow_once",
      result: { content: "Échec.", error: "Échec." },
      attendu: ["echec", "echec"],
    },
  ];

  for (const etat of ETATS)
    test(`${etat.nom} : ${etat.attendu[0] === "accord" ? "le même appel rejoué part, une fois" : "le même appel rejoué ne part pas"}`, async () => {
      const owner = PROPRIETAIRES.coupees;
      const run = nouveauRun("coupees", `${prefix}-etat`);
      const continuation = appel(run, "relais");
      const input: PrivateShareInput = {
        ownerUserId: owner,
        botId: run.botId,
        audience: {
          kind: "handoff",
          id: other,
          recipientUserIds: [other],
          label: "Research",
        },
        content: ENVOIS.relais.args.task,
        origin: { kind: "private_conversation" },
        continuation,
      };
      const demandee = await check(input);
      if (demandee.status !== "pending")
        throw new Error("le partage n'a pas été demandé");

      // Décidée il y a deux heures : hors de la fenêtre d'« Autoriser une fois », seule la demande
      // de cet appel répond.
      await database
        .update(approvalRequests)
        .set({
          status: etat.status,
          decision: etat.decision,
          result: etat.result,
          decidedAt: new Date(Date.now() - 2 * 60 * 60_000),
        })
        .where(eq(approvalRequests.id, demandee.approvalId));

      // La demande de cet appel, lue dans la liste des demandes du propriétaire.
      expect(await check(input)).toMatchObject(
        verdictAttendu(etat.attendu[0], demandee.approvalId),
      );
      // Au-delà des lignes que rend la liste : `open` retrouve la même demande, et la lit de même.
      expect(await horsDeLaListe(input)).toMatchObject(
        verdictAttendu(etat.attendu[1], demandee.approvalId),
      );
    });

  test("autorisé une fois, puis le même appel rejoué pour un public élargi : refusé comme une autre action, jamais accordé", async () => {
    const owner = PROPRIETAIRES.coupees;
    const run = nouveauRun("coupees", `${prefix}-elargi`);
    const continuation = appel(run, "relais");
    const input: PrivateShareInput = {
      ownerUserId: owner,
      botId: run.botId,
      audience: {
        kind: "handoff",
        id: other,
        recipientUserIds: [other],
        label: "Research",
      },
      content: ENVOIS.relais.args.task,
      origin: { kind: "private_conversation" },
      continuation,
    };
    const demandee = await check(input);
    if (demandee.status !== "pending")
      throw new Error("le partage n'a pas été demandé");
    await service.decide(owner, demandee.approvalId, "allow_once");
    // Escouade (#458) : repris, l'accord demande de renvoyer, et sert une fois.
    await reprendre(owner, demandee.approvalId);

    // Une personne de plus lirait ce partage : ce n'est plus l'action que le propriétaire a vue.
    const elargi: PrivateShareInput = {
      ...input,
      audience: {
        ...input.audience,
        recipientUserIds: [other, `${prefix}-arrivee`],
      },
    };
    await expect(check(elargi)).rejects.toThrow(
      "The approved action has changed.",
    );
    await expect(horsDeLaListe(elargi)).rejects.toThrow(
      "The approved action has changed.",
    );
    // Témoin : le même appel, inchangé, est accordé, une fois (#458), sur l'accord qu'il prend (#511).
    const accorde: PrivateShareVerdict = {
      status: "allowed",
      reason: "You allowed this share.",
      claimed: { approvalId: demandee.approvalId },
    };
    expect(await check(input)).toEqual(accorde);
    expect(await horsDeLaListe(input)).toMatchObject({ status: "sent" });
  });

  test("deux appels identiques en attente, l'un autorisé, l'autre refusé : le refusé rejoué ne part pas sur l'accord de l'autre", async () => {
    const owner = PROPRIETAIRES.coupees;
    const bot = `${prefix}-jumeaux`;
    const run = nouveauRun("coupees", bot);
    const autorise = appel(run, "relais");
    const refuse = appel(run, "relais");
    expect(await jouer(run, autorise)).toStartWith("[suspendu] ");
    expect(await jouer(run, refuse)).toStartWith("[suspendu] ");
    const demandeAutorisee = await seule(
      owner,
      autorise,
      PRIVATE_SHARE_TOOL_REF,
    );
    const demandeRefusee = await seule(owner, refuse, PRIVATE_SHARE_TOOL_REF);
    // Même contenu, même public, même conversation : la même empreinte.
    expect(demandeRefusee.action.actionDigest).toBe(
      demandeAutorisee.action.actionDigest,
    );
    await service.decide(owner, demandeAutorisee.id, "allow_once");
    await service.decide(owner, demandeRefusee.id, "deny");

    litUnRefus("relais", await jouer(run, refuse));
    expect(partis("relais", bot)).toEqual([]);
    // Témoin : l'appel autorisé part, une fois. Escouade (#458) : rejoué avant sa reprise, il
    // l'attend ; reprise faite, rejoué, il part ; rejoué encore, il ne repart pas.
    expect(await jouer(run, autorise)).toStartWith("[suspendu] ");
    expect(partis("relais", bot)).toEqual([]);
    await reprendre(owner, demandeAutorisee.id);
    expect(await jouer(run, autorise)).toStartWith(HANDED_OVER);
    expect(partis("relais", bot)).toHaveLength(1);
    expect(await jouer(run, autorise)).not.toStartWith(HANDED_OVER);
    expect(partis("relais", bot)).toHaveLength(1);
  });
});

describe("#432 : validations activées, le rejeu d'un relais rend ce qu'est devenu son partage", () => {
  test("le partage en attente : le rejeu attend encore, et rien ne part", async () => {
    const bot = `${prefix}-attente`;
    const { run, continuation } = await jusquAuPartage(
      "activees",
      "relais",
      bot,
    );
    const texte = await jouer(run, continuation);
    expect(texte).toStartWith(ENVOIS.relais.refuse);
    expect(texte).toContain("Waiting for permission");
    expect(partis("relais", bot)).toEqual([]);
  });

  test("le relais parti à l'accord du partage : rejoué deux fois, il rend son départ, sans repartir", async () => {
    const bot = `${prefix}-parti`;
    const { owner, run, continuation, partage } = await jusquAuPartage(
      "activees",
      "relais",
      bot,
    );
    await service.decide(owner, partage.id, "allow_once");
    await reprendre(owner, partage.id);
    expect(partis("relais", bot)).toHaveLength(1);

    for (const _ of [1, 2]) {
      const texte = await jouer(run, continuation);
      expect(texte).toStartWith(HANDED_OVER);
      expect(texte).not.toContain("Waiting for permission");
    }
    expect(partis("relais", bot)).toHaveLength(1);
  });

  test("le partage retrouvé est celui qui nomme cet accord, à son empreinte, pour ce même run et ce même appel", async () => {
    const bot = `${prefix}-falsifie`;
    const { owner, run, continuation, partage, accord } = await jusquAuPartage(
      "activees",
      "relais",
      bot,
    );
    if (!accord) throw new Error("le relais n'a pas été demandé");
    await service.decide(owner, partage.id, "deny");
    await reprendre(owner, partage.id);
    const original = (await store.get(owner, partage.id)).action;
    const ecrire = (action: ApprovalAction) =>
      database
        .update(approvalRequests)
        .set({ action })
        .where(eq(approvalRequests.id, partage.id));
    const retenue = original.actionRetenue;
    const suite = original.continuation;
    if (!retenue || !suite) throw new Error("le partage ne retient rien");

    const falsifies: [string, ApprovalAction][] = [
      [
        "un autre accord",
        {
          ...original,
          actionRetenue: { ...retenue, approvalId: randomUUID() },
        },
      ],
      [
        "une autre empreinte",
        {
          ...original,
          actionRetenue: { ...retenue, actionDigest: "0".repeat(64) },
        },
      ],
      ["un autre run", { ...original, runId: randomUUID() }],
      [
        "un autre appel",
        { ...original, continuation: { ...suite, toolCallId: randomUUID() } },
      ],
      ["une autre action", { ...original, toolRef: "bot/autre_chose" }],
    ];
    for (const [nom, action] of falsifies) {
      await ecrire(action);
      const texte = await jouer(run, continuation);
      // Rien ne part, et le rejeu garde la réponse de l'accord : celle-ci n'est pas son partage.
      expect([nom, texte.includes("Waiting for permission")]).toEqual([
        nom,
        true,
      ]);
      await ecrire(original);
    }
    // Témoin : remis tel quel, le partage est retrouvé, et son refus se lit.
    litUnRefus("relais", await jouer(run, continuation));
    expect(partis("relais", bot)).toEqual([]);
  });
});

/** Un nouveau tour dans la même conversation, comme celui que la reprise continue. */
function memeFil(run: RunAssertion): RunAssertion {
  return { ...run, runId: randomUUID() };
}

/**
 * Ce que le collègue IA lit d'un envoi dont l'accord a déjà servi : ni un refus, ni une attente.
 * Escouade (#471) : « peut-être parti », car l'accord est pris avant l'envoi, qui a pu ne pas aboutir.
 */
function litPeutEtreParti(texte: string) {
  expect(texte).toStartWith(PEUT_ETRE_PARTI);
  expect(texte).not.toContain("already shared once");
  expect(texte).not.toContain("declined");
  expect(texte).not.toContain("Waiting for permission");
}

describe("#458 : validations coupées, un « Autoriser une fois » fait partir un envoi, une fois", () => {
  for (const envoi of ["relais", "question"] as const)
    test(`${envoi} : rejoué avant la reprise, il attend ; le renvoi part une fois ; rejoués ensuite, ni l'appel ni le renvoi ne repartent`, async () => {
      const bot = `${prefix}-une-fois-${envoi}`;
      const { owner, run, continuation, partage } = await jusquAuPartage(
        "coupees",
        envoi,
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");

      // Rejoué avant la reprise : l'envoi attend la reprise, rien ne part d'ici.
      expect(await jouer(run, continuation)).toStartWith("[suspendu] ");
      expect(partis(envoi, bot)).toEqual([]);

      // La reprise demande de renvoyer ; le renvoi, un nouvel appel du tour repris, part une fois.
      expect(await reprendre(owner, partage.id)).toEqual([
        { content: PRIVATE_SHARE_SEND_AGAIN },
      ]);
      const repris = memeFil(run);
      const renvoi = appel(repris, envoi);
      expect(await jouer(repris, renvoi)).not.toStartWith("[suspendu] ");
      expect(partis(envoi, bot)).toHaveLength(1);

      // Rejoués, l'appel d'origine comme le renvoi lisent qu'il est peut-être parti (#471), et rien
      // ne repart.
      for (const [tour, rejoue] of [
        [run, continuation],
        [repris, renvoi],
        [run, continuation],
      ] as const)
        litPeutEtreParti(await jouer(tour, rejoue));
      expect(partis(envoi, bot)).toHaveLength(1);

      // Un autre appel identique, l'accord utilisé : une carte, et rien ne part.
      const encore = memeFil(run);
      const autre = appel(encore, envoi);
      expect(await jouer(encore, autre)).toStartWith("[suspendu] ");
      expect(partis(envoi, bot)).toHaveLength(1);
      // Rien n'a été refusé : aucune ligne de refus pour un contenu parti.
      expect(await lignesDeRefus(envoi, bot)).toEqual([]);

      // Cet autre appel refusé ferme la fenêtre. Rejoué ensuite, le renvoi lit encore qu'il est
      // peut-être parti, sans nouvelle carte : il a utilisé l'accord.
      const carte = await seule(owner, autre, PRIVATE_SHARE_TOOL_REF);
      await service.decide(owner, carte.id, "deny");
      litPeutEtreParti(await jouer(repris, renvoi));
      expect(partis(envoi, bot)).toHaveLength(1);
      expect(await demandesDe(owner, renvoi, PRIVATE_SHARE_TOOL_REF)).toEqual(
        [],
      );
    });

  test("deux appels identiques : celui qui attend sa carte ne part pas sur l'accord de l'autre, et son refus vise un contenu qui n'est pas parti", async () => {
    const owner = PROPRIETAIRES.coupees;
    const bot = `${prefix}-une-fois-jumeaux`;
    const run = nouveauRun("coupees", bot);
    const autorise = appel(run, "relais");
    const enAttente = appel(run, "relais");
    expect(await jouer(run, autorise)).toStartWith("[suspendu] ");
    expect(await jouer(run, enAttente)).toStartWith("[suspendu] ");
    const demandeAutorisee = await seule(
      owner,
      autorise,
      PRIVATE_SHARE_TOOL_REF,
    );
    const demandeEnAttente = await seule(
      owner,
      enAttente,
      PRIVATE_SHARE_TOOL_REF,
    );
    await service.decide(owner, demandeAutorisee.id, "allow_once");
    await reprendre(owner, demandeAutorisee.id);

    // Rejoué, l'appel dont la carte attend encore ne part pas sur l'accord de l'autre.
    expect(await jouer(run, enAttente)).toStartWith("[suspendu] ");
    expect(partis("relais", bot)).toEqual([]);
    expect((await store.get(owner, demandeEnAttente.id)).status).toBe(
      "pending",
    );

    // L'appel autorisé part, une fois.
    expect(await jouer(run, autorise)).toStartWith(HANDED_OVER);
    litPeutEtreParti(await jouer(run, autorise));
    expect(partis("relais", bot)).toHaveLength(1);

    // Refusé ensuite, l'appel en attente n'est pas parti : sa ligne de refus dit vrai.
    await service.decide(owner, demandeEnAttente.id, "deny");
    litUnRefus("relais", await jouer(run, enAttente));
    expect(partis("relais", bot)).toHaveLength(1);
    expect(
      (await lignesDeRefus("relais", bot)).map(
        (ligne) => (ligne.payload as { reason?: string }).reason,
      ),
    ).toEqual(["private_share_denied"]);
  });

  for (const quand of ["plus récent", "à la même heure"] as const)
    test(`un refus ${quand} ferme la fenêtre d'« Autoriser une fois » : le renvoi identique redemande, et rien ne part`, async () => {
      const owner = PROPRIETAIRES.coupees;
      const bot = `${prefix}-une-fois-refus-${quand === "plus récent" ? "recent" : "meme-heure"}`;
      const run = nouveauRun("coupees", bot);
      // Deux demandes du même contenu, en attente ensemble : le propriétaire autorise l'une, puis
      // refuse l'autre. Sa décision la plus récente est un refus.
      const autorise = appel(run, "relais");
      const refuse = appel(run, "relais");
      expect(await jouer(run, autorise)).toStartWith("[suspendu] ");
      expect(await jouer(run, refuse)).toStartWith("[suspendu] ");
      const demandeAutorisee = await seule(
        owner,
        autorise,
        PRIVATE_SHARE_TOOL_REF,
      );
      const demandeRefusee = await seule(owner, refuse, PRIVATE_SHARE_TOOL_REF);
      await service.decide(owner, demandeAutorisee.id, "allow_once");
      await service.decide(owner, demandeRefusee.id, "deny");
      if (quand === "à la même heure") {
        // Une égalité d'horodatage ne départage rien : le refus l'emporte.
        const accordee = await store.get(owner, demandeAutorisee.id);
        await database
          .update(approvalRequests)
          .set({ decidedAt: accordee.decidedAt })
          .where(eq(approvalRequests.id, demandeRefusee.id));
      }

      // La reprise de l'accord demande de renvoyer ; le renvoi ne passe pas par la fenêtre.
      await reprendre(owner, demandeAutorisee.id);
      const repris = memeFil(run);
      expect(await jouer(repris, appel(repris, "relais"))).toStartWith(
        "[suspendu] ",
      );
      expect(partis("relais", bot)).toEqual([]);
    });

  test("utilisé en même temps par plusieurs appels, un « Autoriser une fois » ne sert qu'à l'un d'eux", async () => {
    const bot = `${prefix}-une-fois-concurrents`;
    const { owner, partage } = await jusquAuPartage("coupees", "relais", bot);
    await service.decide(owner, partage.id, "allow_once");
    await reprendre(owner, partage.id);
    const utilisable = (record: ApprovalRecord) =>
      record.result?.content === PRIVATE_SHARE_SEND_AGAIN;
    const { useOnce } = store;
    if (!useOnce) throw new Error("le magasin n'a pas useOnce");
    const appels = Array.from({ length: 6 }, (_, rang) => ({
      runId: `${prefix}-concurrent-${rang}`,
      toolCallId: `appel-${rang}`,
    }));
    const issues = await Promise.all(
      appels.map((un) => useOnce(owner, partage.id, un, utilisable)),
    );
    expect(issues.filter((issue) => issue === "claimed")).toHaveLength(1);
    expect(issues.filter((issue) => issue === "other")).toHaveLength(5);
    // L'appel inscrit est celui qui l'a obtenu ; rejoué, il le retrouve comme le sien.
    const gagnant = appels[issues.indexOf("claimed")];
    expect(
      (await store.get(owner, partage.id)).action.accordUtilisePar,
    ).toEqual(gagnant);
    expect(await useOnce(owner, partage.id, gagnant as never, utilisable)).toBe(
      "same",
    );
  });
});

describe("#471 : ce que disent un accord déjà pris et un envoi déjà parti", () => {
  /*
   * Point 1. L'accord est inscrit au nom du renvoi avant l'envoi (`useOnce`), puis le bureau des
   * relais tombe, ou la route de la question : rien ne part. Sur `main`, le renvoi et l'appel
   * d'origine, rejoués, lisaient « déjà parti ». Ils lisent « peut-être parti », et rien ne repart.
   */
  for (const envoi of ["relais", "question"] as const)
    test(`${envoi} : l'accord pris, puis ${envoi === "relais" ? "le bureau des relais" : "la route de la question"} en panne avant l'envoi : rejoués, le renvoi et l'appel d'origine lisent « peut-être parti », et rien ne repart`, async () => {
      const bot = `${prefix}-panne-${envoi}`;
      const { owner, run, continuation, partage } = await jusquAuPartage(
        "coupees",
        envoi,
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");
      expect(await reprendre(owner, partage.id)).toEqual([
        { content: PRIVATE_SHARE_SEND_AGAIN },
      ]);
      const repris = memeFil(run);
      const renvoi = appel(repris, envoi);

      // Le renvoi prend l'accord, puis tombe avant d'avoir rien envoyé.
      panne.active = true;
      try {
        const tombe = await jouer(repris, renvoi).catch((error: unknown) =>
          String(error),
        );
        expect(tombe).not.toStartWith("[suspendu] ");
      } finally {
        panne.active = false;
      }
      expect(partis(envoi, bot)).toEqual([]);
      expect(
        (await store.get(owner, partage.id)).action.accordUtilisePar,
      ).toEqual({ runId: repris.runId, toolCallId: renvoi.toolCallId });

      // Rejoués, ni l'un ni l'autre ne lit « déjà parti », ni « non envoyé » : « peut-être parti ».
      for (const [tour, rejoue] of [
        [repris, renvoi],
        [run, continuation],
        [repris, renvoi],
      ] as const) {
        const texte = await jouer(tour, rejoue);
        litPeutEtreParti(texte);
        expect(texte).not.toContain("It was not sent.");
        expect(texte).not.toContain("Nothing was sent.");
      }
      // Rien ne repart sur cet accord, et rien n'a été refusé.
      expect(partis(envoi, bot)).toEqual([]);
      expect(await lignesDeRefus(envoi, bot)).toEqual([]);

      // Le même renvoi, quand la liste des demandes a été lue avant que l'accord soit inscrit à son
      // nom (deux passages du même appel en même temps) : la fenêtre le retrouve sous verrou
      // (`same`), et il lit de même « peut-être parti ».
      if (envoi === "relais") {
        const listeLueAvant = createPrivateShareCheck({
          approvals: {
            ...service.store,
            list: async (proprietaire) =>
              (await service.store.list(proprietaire)).map((demande) => {
                const { accordUtilisePar: _inscrit, ...action } =
                  demande.action;
                return { ...demande, action };
              }),
          },
        });
        expect(
          await listeLueAvant({
            ownerUserId: owner,
            botId: bot,
            audience: {
              kind: "handoff",
              id: other,
              recipientUserIds: [other],
              label: "Research",
            },
            content: ENVOIS.relais.args.task,
            origin: { kind: "private_conversation" },
            continuation: renvoi,
          }),
        ).toMatchObject(verdictAttendu("peut-etre", partage.id));
      }
    });

  /*
   * Point 2. Dans le tour d'une personne, l'appel autorisé, rejoué avant la reprise de son accord,
   * finissait par « Tell the person you are waiting for their permission… », alors qu'elle l'avait
   * donnée.
   */
  for (const envoi of ["relais", "question"] as const)
    test(`${envoi} : dans le tour d'une personne, autorisé puis rejoué avant la reprise, le collègue IA ne lui dit pas qu'il attend sa permission`, async () => {
      const bot = `${prefix}-personne-${envoi}`;
      const owner = PROPRIETAIRES.coupees;
      const run: RunAssertion = {
        ...nouveauRun("coupees", bot),
        initiator: PERSON_INITIATOR,
      };
      const continuation = appel(run, envoi);
      const enAttente = ENVOIS[envoi].refuse.replace(/: $/, " yet: ");

      // Témoin : avant sa décision, la personne est attendue, et le collègue IA le lui dit.
      const avant = await jouer(run, continuation);
      expect(avant).toStartWith(enAttente);
      expect(avant).toContain(
        "Tell the person you are waiting for their permission",
      );

      const partage = await seule(owner, continuation, PRIVATE_SHARE_TOOL_REF);
      await service.decide(owner, partage.id, "allow_once");
      const apres = await jouer(run, continuation);
      expect(apres).toStartWith(enAttente);
      expect(apres).not.toContain("waiting for their permission");
      expect(apres).toContain("The person has already allowed it");
      expect(partis(envoi, bot)).toEqual([]);
    });

  /*
   * Point 4. L'appel d'origine, rejoué après la reprise, prend l'accord avant le renvoi que la reprise
   * demande. Le renvoi ouvre une carte, comme tout second envoi identique : sur `main`, rien sur elle
   * ne disait que ce contenu était déjà parti.
   */
  test("le renvoi après un rejeu qui a pris l'accord : sa carte dit à la personne que ce contenu est peut-être déjà parti", async () => {
    const bot = `${prefix}-carte-deja`;
    const { owner, run, continuation, partage } = await jusquAuPartage(
      "coupees",
      "relais",
      bot,
    );
    const raisonMontree = async (id: string) =>
      (await service.inbox(owner)).requests.find((request) => request.id === id)
        ?.action.policy?.reason;
    // Témoin : la carte d'un premier envoi dit sa raison, sans rien de plus.
    expect(await raisonMontree(partage.id)).toBe(PRIVATE_SHARE_POLICY.reason);

    await service.decide(owner, partage.id, "allow_once");
    await reprendre(owner, partage.id);
    // L'appel d'origine, rejoué, prend l'accord avant le renvoi, et part.
    expect(await jouer(run, continuation)).toStartWith(HANDED_OVER);
    expect(partis("relais", bot)).toHaveLength(1);

    // Le renvoi ouvre sa carte, qui le dit à la personne ; le collègue IA le lit aussi.
    const repris = memeFil(run);
    const renvoi = appel(repris, "relais");
    const texte = await jouer(repris, renvoi);
    expect(texte).toStartWith("[suspendu] ");
    expect(texte).toContain(
      "The same content may already have been shared with them once in this conversation",
    );
    const carte = await seule(owner, renvoi, PRIVATE_SHARE_TOOL_REF);
    expect(await raisonMontree(carte.id)).toBe(
      `${PRIVATE_SHARE_POLICY.reason} ${PRIVATE_SHARE_USED_BEFORE}`,
    );
    expect(PRIVATE_SHARE_USED_BEFORE).toContain("peut-être déjà été envoyé");
    // La carte garde son empreinte : la raison n'en fait pas partie.
    expect(carte.action.actionDigest).toBe(partage.action.actionDigest);
    // Rejoué, le renvoi retrouve sa carte, et rien ne part.
    expect(await jouer(repris, renvoi)).toStartWith("[suspendu] ");
    expect(partis("relais", bot)).toHaveLength(1);
  });
});

describe("#511 : les suites de #471", () => {
  /** Les lignes « ne s'est pas fait » de ce collègue IA, les plus anciennes d'abord. */
  const lignesDEchec = (eventType: string, bot: string) =>
    database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, eventType),
          eq(auditEvents.targetId, bot),
        ),
      )
      .orderBy(asc(auditEvents.createdAt));

  /*
   * Point 1. Le renvoi prend l'accord (`useOnce`), puis le bureau des relais ou la route de la
   * question tombe. Sur `main`, rien n'était inscrit pour le relais, dont l'erreur remontait, et le
   * propriétaire n'en apprenait rien, pour l'un comme pour l'autre.
   */
  for (const envoi of ["relais", "question"] as const)
    test(`point 1, ${envoi} : tombé après la prise de l'accord, l'envoi est inscrit au registre et le propriétaire averti, sans rien du contenu`, async () => {
      const bot = `${prefix}-perdu-${envoi}`;
      const { owner, run, partage } = await jusquAuPartage(
        "coupees",
        envoi,
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");
      await reprendre(owner, partage.id);
      const repris = memeFil(run);
      const renvoi = appel(repris, envoi);

      panne.active = true;
      let texte: string;
      try {
        texte = await jouer(repris, renvoi);
      } finally {
        panne.active = false;
      }
      expect(partis(envoi, bot)).toEqual([]);
      // Le collègue IA lit ce qu'il en est, au lieu d'une erreur qui arrête son tour.
      if (envoi === "relais") expect(texte).toBe(HANDOFF_LOST_AFTER_ACCORD);
      else expect(texte).toStartWith("That did not reach anybody");

      // Un avis au propriétaire, un seul, qui ne dit rien du contenu.
      const lesSiens = avis.filter((un) => un.bot === bot);
      expect(lesSiens).toEqual([
        {
          bot,
          run: repris.runId,
          id: `partage-perdu:${partage.id}:${repris.runId}`,
          text: lostAfterAccordNotice(
            envoi === "relais"
              ? { kind: "handoff", label: "Research" }
              : { kind: "question" },
          ),
        },
      ]);
      expect(lesSiens[0]?.text).toContain(
        envoi === "relais"
          ? "n'est peut-être pas parti"
          : "n'a peut-être été posée à personne",
      );
      const contenu =
        envoi === "relais"
          ? ENVOIS.relais.args.task
          : ENVOIS.question.args.question;
      expect(lesSiens[0]?.text).not.toContain(contenu);

      // Au registre : une ligne « ne s'est pas fait ».
      if (envoi === "relais") {
        const lignes = await lignesDEchec("agent.handoff_failed", bot);
        expect(lignes.map((ligne) => ligne.payload)).toEqual([
          {
            bot,
            from: bot,
            target: "Research",
            run: repris.runId,
            depth: 0,
            reason: "private_share_send_failed",
            approval: partage.id,
          },
        ]);
        expect(JSON.stringify(lignes)).not.toContain(contenu);
        expect(JSON.stringify(lignes)).not.toContain("en panne");
      } else {
        /*
         * Escouade (#524, point 1) : la ligne d'une question tombée après la prise de l'accord ne
         * garde que ce que garde celle d'un relais : ni la question, ni son pourquoi, ni l'erreur.
         */
        const lignes = await lignesDEchec("agent.escalation_failed", bot);
        expect(lignes.map((ligne) => ligne.payload)).toEqual([
          {
            bot,
            run: repris.runId,
            reason: "private_share_send_failed",
            approval: partage.id,
          },
        ]);
        expect(JSON.stringify(lignes)).not.toContain(contenu);
        expect(JSON.stringify(lignes)).not.toContain(ENVOIS.question.args.why);
        expect(JSON.stringify(lignes)).not.toContain("en panne");
      }

      // Rejoué, le renvoi lit « peut-être parti », ne repart pas, et n'avertit pas une seconde fois.
      litPeutEtreParti(await jouer(repris, renvoi));
      expect(partis(envoi, bot)).toEqual([]);
      expect(avis.filter((un) => un.bot === bot)).toHaveLength(1);
    });

  /*
   * Point 1, témoin. Sans accord pris (le collègue IA de la même personne, que le partage privé ne
   * voit pas), une panne du bureau remonte comme avant, sans ligne ni avis de ce contrôle.
   */
  test("point 1, témoin : sans accord pris, la panne du bureau remonte comme avant, sans avis", async () => {
    const bot = `${prefix}-perdu-sans-accord`;
    const run = nouveauRun("coupees", bot);
    const continuation: ApprovalContinuation = {
      ...appel(run, "relais"),
      args: { bot: "Notes", task: "Range la note." },
    };
    panne.active = true;
    try {
      await expect(jouer(run, continuation)).rejects.toThrow(
        "bureau des relais en panne",
      );
    } finally {
      panne.active = false;
    }
    expect(avis.filter((un) => un.bot === bot)).toEqual([]);
    expect(await lignesDEchec("agent.handoff_failed", bot)).toEqual([]);
  });

  /*
   * Point 1, l'avis lui-même, tel que `wireCoordination` le branche : une ligne de la conversation
   * du run, puis Slack ou Teams si elle y est liée, sous l'identifiant de l'avis.
   */
  test("point 1 : l'avis au propriétaire va dans la conversation du run, puis dans sa messagerie", async () => {
    const ecrit: unknown[] = [];
    const notifie: unknown[] = [];
    const avertir = noticeToOwner({
      sourceForCoordinationRun: async (from) =>
        from.threadId === "perdu"
          ? null
          : { channelId: `canal-${from.threadId}`, botId: "bot-du-fil" },
      channelStore: {
        recordActivity: async (actor, channelId, activity, options) => {
          ecrit.push({ actor, channelId, activity, options });
          return undefined as never;
        },
      },
      actorFor: async (id) => ({ id, role: "user" as const }),
      notify: async (scope: DeliveryScope, input) => {
        notifie.push({ scope, input });
      },
    });
    const from: RunAssertion = {
      actorId: "proprietaire",
      botId: "bot",
      runId: "run",
      threadId: "fil",
      depth: 0,
    };
    // Escouade (#524, point 3) : écrit dans la conversation, l'avis est parti.
    expect(
      await avertir(from, {
        id: "avis-1",
        text: "Le relais n'est peut-être pas parti.",
      }),
    ).toBe(true);
    expect(ecrit).toEqual([
      {
        actor: { id: "proprietaire", role: "user" },
        channelId: "canal-fil",
        activity: {
          text: "Le relais n'est peut-être pas parti.",
          agentId: "bot-du-fil",
          at: expect.any(Date),
        },
        options: { id: "avis-1" },
      },
    ]);
    expect(notifie).toEqual([
      {
        scope: {
          ownerUserId: "proprietaire",
          channelId: "canal-fil",
          agentId: "bot-du-fil",
          threadId: "fil",
        },
        input: {
          id: "avis-1",
          text: "Le relais n'est peut-être pas parti.",
          kind: "reply",
        },
      },
    ]);
    // La conversation n'est plus là : rien, et l'avis n'est pas parti.
    expect(
      await avertir(
        { ...from, threadId: "perdu" },
        { id: "avis-2", text: "…" },
      ),
    ).toBe(false);
    expect(ecrit).toHaveLength(1);
    expect(notifie).toHaveLength(1);
  });

  /*
   * Point 1, branché comme `index.ts` le branche (`wireCoordination`) : le vrai contrôle, le vrai
   * magasin des validations, et l'outil tel qu'un run le reçoit. Simulés : le bureau, l'annuaire, la
   * conversation et la messagerie, qui comptent ce qu'on leur confie.
   */
  test("point 1 : branché par wireCoordination, le relais tombé après l'accord avertit le propriétaire dans sa conversation et sa messagerie", async () => {
    const owner = PROPRIETAIRES.coupees;
    const bot = `${prefix}-branche`;
    const threadId = `${prefix}-fil-branche`;
    const ecrit: unknown[] = [];
    const notifie: unknown[] = [];
    let tombe = false;
    const { coordinationForActor } = wireCoordination({
      handoffDesk: {
        send: async () => {
          if (tombe) throw new Error("bureau des relais en panne");
          return { ok: true, to: "research", toName: "Research" };
        },
      },
      config: {
        handoff: { maxDepth: 2, maxPerRun: 3 },
        keyEncryptionKey: "x".repeat(44),
      } as DeploymentConfig,
      approvalService: service,
      // Research est le collègue IA d'une autre personne : le relais emporte la conversation privée.
      agentProfileStore: {
        list: async () => [
          {
            id: "research",
            name: "Research",
            ownerUserId: other,
            hidden: false,
            deletedAt: null,
          },
        ],
        get: async () => ({ id: bot }),
      } as never,
      actorFor: async (id) => ({ id, role: "user" as const }),
      channelSourceForRun: async () => null,
      database,
      pluginStore: { botsReachableFrom: async () => ["research"] } as never,
      bootAuditStore: createAuditStore(database),
      peopleStore: {
        find: async (id: string) => ({ id, revoked: false }),
      } as never,
      sourceForCoordinationRun: async (run) => ({
        channelId: `canal-${run.threadId}`,
        botId: run.botId,
      }),
      channelStore: {
        recordActivity: async (...activite: unknown[]) => {
          ecrit.push(activite);
        },
      } as never,
      notify: async (scope, input) => {
        notifie.push({ scope, input });
      },
    });
    const routine = { kind: "routine" as const, id: `${prefix}-tache` };
    /** Un tour de ce collègue IA dans cette conversation, et l'appel du relais qu'il y fait. */
    const relayer = async () => {
      const runId = randomUUID();
      const outils = await coordinationForActor(owner, routine)(bot, {
        threadId,
        runId,
        messages: [],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      });
      const relais = outils.find((outil) => outil.name === HANDOFF_TOOL);
      if (!relais) throw new Error("le relais n'est pas offert");
      const continuation = appel(
        { actorId: owner, botId: bot, runId, threadId, initiator: routine },
        "relais",
      );
      return withApprovalContext(continuation, () =>
        relais.execute(continuation.args),
      );
    };

    // La carte s'ouvre ; la personne autorise une fois ; la reprise demande de renvoyer.
    await expect(relayer()).rejects.toBeInstanceOf(HeadlessToolSuspension);
    const [demande] = (await store.list(owner)).filter(
      (row) =>
        row.action.toolRef === PRIVATE_SHARE_TOOL_REF &&
        row.action.threadId === threadId,
    );
    if (!demande) throw new Error("la carte du partage ne s'est pas ouverte");
    await service.decide(owner, demande.id, "allow_once");
    await store.saveResult(owner, demande.id, {
      content: PRIVATE_SHARE_SEND_AGAIN,
    });

    // Le renvoi prend l'accord, puis le bureau tombe.
    tombe = true;
    const texte = String(await relayer());
    expect(texte).toContain(HANDOFF_LOST_AFTER_ACCORD);
    const avisAttendu = lostAfterAccordNotice({
      kind: "handoff",
      label: "Research",
    });
    expect(ecrit).toEqual([
      [
        { id: owner, role: "user" },
        `canal-${threadId}`,
        { text: avisAttendu, agentId: bot, at: expect.any(Date) },
        {
          id: expect.stringMatching(
            new RegExp(`^partage-perdu:${demande.id}:`),
          ),
        },
      ],
    ]);
    expect(notifie).toEqual([
      {
        scope: {
          ownerUserId: owner,
          channelId: `canal-${threadId}`,
          agentId: bot,
          threadId,
        },
        input: {
          id: expect.stringMatching(
            new RegExp(`^partage-perdu:${demande.id}:`),
          ),
          text: avisAttendu,
          kind: "reply",
        },
      },
    ]);
  });

  /*
   * Point 1, témoin. Un envoi qui part sur l'accord qu'il vient de prendre n'avertit personne.
   */
  for (const envoi of ["relais", "question"] as const)
    test(`point 1, témoin, ${envoi} : parti sur l'accord pris, aucun avis`, async () => {
      const bot = `${prefix}-parti-sans-avis-${envoi}`;
      const { owner, run, partage } = await jusquAuPartage(
        "coupees",
        envoi,
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");
      await reprendre(owner, partage.id);
      const repris = memeFil(run);
      expect(await jouer(repris, appel(repris, envoi))).toStartWith(
        envoi === "relais" ? HANDED_OVER : PUT_TO,
      );
      expect(partis(envoi, bot)).toHaveLength(1);
      expect(avis.filter((un) => un.bot === bot)).toEqual([]);
    });

  /*
   * Point 3. Deux appels identiques attendent ensemble. L'un est autorisé, repris, et part. La carte
   * de l'autre, ouverte avant, n'avertissait pas : elle avertit dès que l'accord du premier a servi,
   * dans Escouade, sans que la demande soit réécrite.
   */
  test("point 3 : la carte d'un appel identique ouverte avant le départ de l'autre avertit dès qu'il est parti", async () => {
    const owner = PROPRIETAIRES.coupees;
    const bot = `${prefix}-avertie-apres`;
    const run = nouveauRun("coupees", bot);
    const premier = appel(run, "relais");
    const second = appel(run, "relais");
    expect(await jouer(run, premier)).toStartWith("[suspendu] ");
    expect(await jouer(run, second)).toStartWith("[suspendu] ");
    const demandePremier = await seule(owner, premier, PRIVATE_SHARE_TOOL_REF);
    const demandeSecond = await seule(owner, second, PRIVATE_SHARE_TOOL_REF);
    const carte = async (id: string) =>
      (await service.inbox(owner)).requests.find((request) => request.id === id)
        ?.action.policy?.reason;

    // Témoin : autorisé et repris, l'accord du premier n'a encore rien fait partir.
    await service.decide(owner, demandePremier.id, "allow_once");
    await reprendre(owner, demandePremier.id);
    expect(await carte(demandeSecond.id)).toBe(PRIVATE_SHARE_POLICY.reason);

    // Le premier, rejoué, prend son accord et part.
    expect(await jouer(run, premier)).toStartWith(HANDED_OVER);
    expect(partis("relais", bot)).toHaveLength(1);
    expect(await carte(demandeSecond.id)).toBe(
      `${PRIVATE_SHARE_POLICY.reason} ${PRIVATE_SHARE_USED_BEFORE}`,
    );
    // Lu, pas écrit : la demande garde ce qu'elle était à son ouverture.
    expect((await store.get(owner, demandeSecond.id)).action.policy).toEqual(
      demandeSecond.action.policy,
    );
    // La carte d'une autre conversation n'en dit rien.
    const ailleurs = nouveauRun("coupees", bot);
    const troisieme = appel(ailleurs, "relais");
    expect(await jouer(ailleurs, troisieme)).toStartWith("[suspendu] ");
    const demandeAilleurs = await seule(
      owner,
      troisieme,
      PRIVATE_SHARE_TOOL_REF,
    );
    expect(await carte(demandeAilleurs.id)).toBe(PRIVATE_SHARE_POLICY.reason);
  });

  /*
   * Point 3, témoin. Un accord dont la reprise a échoué n'a rien fait partir : la carte d'un envoi
   * identique, dans la même conversation, n'avertit pas.
   */
  test("point 3, témoin : après un accord dont la reprise a échoué, la carte d'un envoi identique n'avertit pas", async () => {
    const owner = PROPRIETAIRES.coupees;
    const bot = `${prefix}-reprise-en-echec`;
    const run = nouveauRun("coupees", bot);
    const premier = appel(run, "relais");
    expect(await jouer(run, premier)).toStartWith("[suspendu] ");
    const demandePremier = await seule(owner, premier, PRIVATE_SHARE_TOOL_REF);
    await service.decide(owner, demandePremier.id, "allow_once");
    await store.saveResult(owner, demandePremier.id, {
      content: "Échec.",
      error: "Échec.",
    });
    const repris = memeFil(run);
    const second = appel(repris, "relais");
    const texte = await jouer(repris, second);
    expect(texte).toStartWith("[suspendu] ");
    expect(texte).not.toContain("may already have been shared");
    const demandeSecond = await seule(owner, second, PRIVATE_SHARE_TOOL_REF);
    expect(
      (await service.inbox(owner)).requests.find(
        (request) => request.id === demandeSecond.id,
      )?.action.policy?.reason,
    ).toBe(PRIVATE_SHARE_POLICY.reason);
    expect(partis("relais", bot)).toEqual([]);
  });

  /*
   * Point 7. Validations activées, la reprise de l'accord du partage fait partir le relais elle-même
   * (#409). Sur `main`, la fenêtre sautait cet accord sans le compter : la carte du partage d'un
   * second relais identique, dans la même conversation, n'avertissait pas.
   */
  test("point 7 : un relais parti par sa propre reprise, puis un relais identique : la carte de son partage avertit", async () => {
    const bot = `${prefix}-parti-par-reprise`;
    const { owner, run, partage } = await jusquAuPartage(
      "activees",
      "relais",
      bot,
    );
    await service.decide(owner, partage.id, "allow_once");
    await reprendre(owner, partage.id);
    expect(partis("relais", bot)).toHaveLength(1);

    // Le second relais, identique, dans la même conversation : son accord, puis sa reprise.
    const repris = memeFil(run);
    const second = appel(repris, "relais");
    expect(await jouer(repris, second)).toStartWith("[suspendu] ");
    const accord = await seule(owner, second, `bot/${HANDOFF_TOOL}`);
    await service.decide(owner, accord.id, "allow_once");
    const reprise = await reprendre(owner, accord.id);
    expect(reprise.map((result) => result.content)).toEqual([
      expect.stringContaining(
        "The same content may already have been shared with them once in this conversation",
      ),
    ]);
    const carte = await seule(owner, second, PRIVATE_SHARE_TOOL_REF);
    expect(carte.action.policy?.reason).toBe(
      `${PRIVATE_SHARE_POLICY.reason} ${PRIVATE_SHARE_USED_BEFORE}`,
    );
    expect(carte.action.policy?.readReasonFirst).toBe(true);
    expect(partis("relais", bot)).toHaveLength(1);
  });
});

describe("#524 : les suites de #511", () => {
  /** Une personne à elle, pour ce test seul : ses demandes, son nombre de demandes. */
  async function unePersonne(nom: string) {
    const owner = `${prefix}-${nom}`;
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@example.test` });
    await store.setEnabled(owner, false);
    return owner;
  }
  async function sansElle(owner: string) {
    const ids = (
      await database
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, owner))
    ).map((row) => row.id);
    if (ids.length)
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            inArray(workItems.key, ids),
          ),
        );
    await database.delete(users).where(eq(users.id, owner));
  }
  /** Les lignes « ne s'est pas fait » de ce collègue IA, les plus anciennes d'abord. */
  const lignesDEchec = (eventType: string, bot: string) =>
    database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, eventType),
          eq(auditEvents.targetId, bot),
        ),
      )
      .orderBy(asc(auditEvents.createdAt));

  /*
   * Point 2. Le renvoi prend l'accord, puis le bureau des relais le refuse (`ok: false`), par exemple
   * parce que le tour a déjà sollicité autant de collègues IA que permis. Sur `main`, l'accord était
   * dépensé sans ligne au registre ni avis au propriétaire, et le collègue IA ne lisait que le refus.
   */
  test("point 2 : refusé par le bureau après la prise de l'accord, l'envoi est inscrit au registre et le propriétaire averti, comme une panne", async () => {
    const bot = `${prefix}-refus-du-bureau`;
    const { owner, run, partage } = await jusquAuPartage(
      "coupees",
      "relais",
      bot,
    );
    await service.decide(owner, partage.id, "allow_once");
    await reprendre(owner, partage.id);
    const repris = memeFil(run);
    const renvoi = appel(repris, "relais");

    refusDuBureau.active = true;
    let texte: string;
    try {
      texte = await jouer(repris, renvoi);
    } finally {
      refusDuBureau.active = false;
    }
    expect(partis("relais", bot)).toEqual([]);
    // Le refus du bureau, puis ce qu'il en est de l'accord.
    expect(texte).toBe(`${REFUS_DU_BUREAU} ${accordSpent(true)}`);
    // Le même avis, et la même ligne, que pour une panne du bureau.
    expect(avis.filter((un) => un.bot === bot)).toEqual([
      {
        bot,
        run: repris.runId,
        id: `partage-perdu:${partage.id}:${repris.runId}`,
        text: lostAfterAccordNotice({ kind: "handoff", label: "Research" }),
      },
    ]);
    const lignes = await lignesDEchec("agent.handoff_failed", bot);
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot,
        from: bot,
        target: "Research",
        run: repris.runId,
        depth: 0,
        reason: "private_share_send_failed",
        approval: partage.id,
      },
    ]);
    expect(JSON.stringify(lignes)).not.toContain(ENVOIS.relais.args.task);

    // L'accord n'est pas rendu : rejoué, le renvoi lit « peut-être parti », et rien ne part.
    litPeutEtreParti(await jouer(repris, renvoi));
    expect(partis("relais", bot)).toEqual([]);
    expect(avis.filter((un) => un.bot === bot)).toHaveLength(1);
  });

  /*
   * Point 3. « The owner has been told » n'est dit que si l'avis est parti. Sur `main`, le collègue
   * IA le lisait aussi quand la conversation du run n'était plus là, ou quand l'avis levait.
   */
  for (const sort of ["perdu", "leve"] as const)
    test(`point 3 : l'avis au propriétaire n'est pas parti (${sort}), le collègue IA ne lit pas qu'il est averti`, async () => {
      const bot = `${prefix}-pas-averti-${sort}`;
      const { owner, run, partage } = await jusquAuPartage(
        "coupees",
        "relais",
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");
      await reprendre(owner, partage.id);
      const repris = memeFil(run);

      panne.active = true;
      sortDeLAvis.valeur = sort;
      let texte: string;
      try {
        texte = await jouer(repris, appel(repris, "relais"));
      } finally {
        panne.active = false;
        sortDeLAvis.valeur = "parti";
      }
      expect(texte).toBe(HANDOFF_LOST_NOT_TOLD);
      expect(texte).not.toContain("has been told");
      expect(texte).toContain("tell them");
      // La ligne au registre est écrite quand même.
      expect(await lignesDEchec("agent.handoff_failed", bot)).toHaveLength(1);
      expect(partis("relais", bot)).toEqual([]);
    });

  /*
   * Point 3, sur le chemin du refus du point 2 : le bureau refuse après la prise de l'accord, et
   * l'avis au propriétaire ne part pas. Le collègue IA lit le refus et l'accord dépensé, jamais que
   * le propriétaire est averti.
   */
  for (const sort of ["perdu", "leve"] as const)
    test(`point 3, refus du bureau : l'avis au propriétaire n'est pas parti (${sort}), le collègue IA ne lit pas qu'il est averti`, async () => {
      const bot = `${prefix}-refus-pas-averti-${sort}`;
      const { owner, run, partage } = await jusquAuPartage(
        "coupees",
        "relais",
        bot,
      );
      await service.decide(owner, partage.id, "allow_once");
      await reprendre(owner, partage.id);
      const repris = memeFil(run);

      refusDuBureau.active = true;
      sortDeLAvis.valeur = sort;
      let texte: string;
      try {
        texte = await jouer(repris, appel(repris, "relais"));
      } finally {
        refusDuBureau.active = false;
        sortDeLAvis.valeur = "parti";
      }
      expect(texte).toBe(`${REFUS_DU_BUREAU} ${accordSpent(false)}`);
      expect(texte).not.toContain("has been told");
      expect(texte).toContain("tell them");
      // La ligne au registre est écrite quand même.
      expect(await lignesDEchec("agent.handoff_failed", bot)).toHaveLength(1);
      expect(partis("relais", bot)).toEqual([]);
    });

  /*
   * Point 3, l'avis tel que `wireCoordination` le branche. Slack ou Teams qui lève après l'écriture
   * dans la conversation ne défait pas l'avis : la personne l'a dans Escouade. L'écriture qui lève
   * remonte, et le relais la lit comme un avis qui n'est pas parti.
   */
  test("point 3 : l'avis écrit dans la conversation est parti, même si la messagerie lève ensuite", async () => {
    let ecritureEnPanne = false;
    const avertir = noticeToOwner({
      sourceForCoordinationRun: async () => ({
        channelId: "canal",
        botId: "bot-du-fil",
      }),
      channelStore: {
        recordActivity: async () => {
          if (ecritureEnPanne) throw new Error("conversation en panne");
          return undefined as never;
        },
      },
      actorFor: async (id) => ({ id, role: "user" as const }),
      notify: async () => {
        throw new Error("messagerie en panne");
      },
    });
    const from: RunAssertion = {
      actorId: "proprietaire",
      botId: "bot",
      runId: "run",
      threadId: "fil",
      depth: 0,
    };
    expect(await avertir(from, { id: "avis", text: "…" })).toBe(true);
    ecritureEnPanne = true;
    await expect(avertir(from, { id: "avis", text: "…" })).rejects.toThrow(
      "conversation en panne",
    );
  });

  /*
   * Point 4. L'avertissement « peut-être déjà envoyé » ne lisait que les 100 dernières demandes de la
   * personne (`list`). Un envoi A part ; ses collègues IA ouvrent ensuite 100 autres demandes ; A sort
   * de la liste. Sur `main`, la carte d'un envoi identique B, en attente, n'avertissait plus, ni dans
   * Escouade ni dans Slack ou Teams, et la carte d'un envoi identique ouvert ensuite non plus. Le
   * magasin retrouve l'accord de A par son index (`servedLike`).
   */
  test("point 4 : un envoi parti, puis cent autres demandes de la personne : la carte d'un envoi identique avertit encore", async () => {
    const owner = await unePersonne("cent-demandes");
    try {
      const bot = `${prefix}-cent`;
      const run: RunAssertion = {
        actorId: owner,
        botId: bot,
        runId: randomUUID(),
        threadId: `${prefix}-fil-cent`,
        depth: 0,
        initiator: { kind: "routine", id: `${prefix}-tache` },
      };
      const carte = async (id: string) =>
        (await service.inbox(owner)).requests.find(
          (request) => request.id === id,
        )?.action.policy;

      // A : la carte s'ouvre, la personne l'autorise une fois, la reprise demande de renvoyer.
      const premier = appel(run, "relais");
      expect(await jouer(run, premier)).toStartWith("[suspendu] ");
      const demandeA = await seule(owner, premier, PRIVATE_SHARE_TOOL_REF);
      await service.decide(owner, demandeA.id, "allow_once");
      await reprendre(owner, demandeA.id);

      // Cent autres demandes de la personne, des actions d'ordinateur par exemple : A sort de `list`.
      const { policy: _policy, ...autre } = demandeA.action;
      for (let index = 0; index < 100; index += 1)
        await store.open({
          ...autre,
          toolRef: "computer_navigate",
          runId: randomUUID(),
          toolCallId: randomUUID(),
          actionDigest: randomUUID(),
        });
      expect(
        (await store.list(owner)).some((row) => row.id === demandeA.id),
      ).toBe(false);

      // B, un appel identique, attend sa carte. A n'est pas encore parti : elle n'avertit pas.
      const second = appel(run, "relais");
      expect(await jouer(run, second)).toStartWith("[suspendu] ");
      const demandeB = await seule(owner, second, PRIVATE_SHARE_TOOL_REF);
      expect(await carte(demandeB.id)).toMatchObject({
        reason: PRIVATE_SHARE_POLICY.reason,
      });

      // A, rejoué, prend son accord et part.
      expect(await jouer(run, premier)).toStartWith(HANDED_OVER);
      expect(partis("relais", bot)).toHaveLength(1);

      // La carte de B avertit, dans Escouade ; Slack et Teams la lisent de même (`decidedNow`).
      expect(await carte(demandeB.id)).toMatchObject({
        reason: `${PRIVATE_SHARE_POLICY.reason} ${PRIVATE_SHARE_USED_BEFORE}`,
      });

      // C, un appel identique ouvert maintenant : sa carte avertit dès son ouverture.
      const troisieme = appel(memeFil(run), "relais");
      const texte = await jouer(memeFil(run), troisieme);
      expect(texte).toStartWith("[suspendu] ");
      expect(texte).toContain("may already have been shared");
      const demandeC = await seule(owner, troisieme, PRIVATE_SHARE_TOOL_REF);
      expect(demandeC.action.policy?.readReasonFirst).toBe(true);

      // Témoin : un appel identique dans une autre conversation n'avertit pas.
      const ailleurs: RunAssertion = {
        ...run,
        runId: randomUUID(),
        threadId: `${prefix}-fil-cent-ailleurs`,
      };
      const quatrieme = appel(ailleurs, "relais");
      const lu = await jouer(ailleurs, quatrieme);
      expect(lu).toStartWith("[suspendu] ");
      expect(lu).not.toContain("may already have been shared");
      const demandeD = await seule(owner, quatrieme, PRIVATE_SHARE_TOOL_REF);
      expect(await carte(demandeD.id)).toMatchObject({
        reason: PRIVATE_SHARE_POLICY.reason,
      });

      // Rien d'autre n'est parti.
      expect(partis("relais", bot)).toHaveLength(1);
    } finally {
      await sansElle(owner);
    }
  });
});
