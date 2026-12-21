// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, onzième lot) : les réponses d'une personne aux demandes, et ses règles qu'elle
 * révoque, suivent la règle de #549.
 *
 * - **Changements**, écrits dans leur transaction, 503 `audit.write_failed` si le registre refuse, et
 *   rien n'est fait : autoriser (une fois, pour la conversation, toujours) ; dire « Je l'ai fait
 *   moi-même » ; révoquer une de ses règles qui demande, laisse la main ou n'autorise que ce qui est
 *   demandé (elle retenait une action) ; remplacer une carte Grist devenue invérifiable (l'outil le
 *   dit au collègue IA).
 * - **Gestes d'arrêt**, faits même registre en panne, leur ligne au mieux
 *   (`approval-audit-write-failed`), comptée dans la réponse (`notRecorded`) : refuser ; révoquer une
 *   de ses règles qui autorise. Une demande retirée dès son ouverture (#1180) aussi, au journal
 *   seulement : personne n'attend de réponse.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne de
 * `PANNE`, les seules lignes `approval.person_decided` de `DECIDE`, et les seules lignes
 * `approval.withdrawn` de `RETRAIT`. `TEMOIN` écrit tout. Il est retiré à la fin.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { GRIST_UPDATE } from "@openbot/shared/grist-update";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { consultationEnCours } from "../src/agents/retrait-consultation";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  type ApprovalPolicyOutcome,
  approvalAction,
  parseApprovalContinuation,
} from "../src/approvals/types";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  approvalConversationGrants,
  approvalPreferences,
  approvalRequests,
  approvalRules,
  auditEvents,
} from "../src/db/schema";
import { workItems } from "../src/db/schema/work";
import { TraceRefuseeError } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909k-panne-${suffixe}`;
/** Le registre ne refuse que ses décisions (`approval.person_decided`). */
const DECIDE = `test909k-decide-${suffixe}`;
/** Le registre ne refuse que ses demandes retirées (`approval.withdrawn`). */
const RETRAIT = `test909k-retrait-${suffixe}`;
/** Le registre écrit tout. */
const TEMOIN = `test909k-temoin-${suffixe}`;
const PERSONNES = [PANNE, DECIDE, RETRAIT, TEMOIN];
const FONCTION = `test909k_registre_${suffixe}`;
/** Une application à soi, que rien d'autre ne vise : ses règles ne touchent aucun autre test. */
const APPLI = `app909k-${suffixe}`;
const OUTIL = `${APPLI}/WRITE_THING`;
const COLLEGUE = "agent-909k";
/** Une clé au format d'un fournisseur, fausse : le registre ne doit jamais la garder. */
const CLE = `api_key=${"a1B2".repeat(8)}`;

const store = createApprovalStore(database);
const service = createApprovalService(store);

function app(qui: string) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: qui,
      email: `${qui}@example.invalid`,
      name: qui,
      image: null,
      role: "user",
    } as never);
    await next();
  };
  return new Hono().route(
    "/api/approvals",
    createApprovalRoutes(service, requireUser),
  );
}

const envoyer = (
  qui: string,
  methode: string,
  chemin: string,
  corps?: unknown,
) =>
  app(qui).request(`http://t/api/approvals${chemin}`, {
    method: methode,
    headers: { "content-type": "application/json" },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => T | Promise<T>,
): Promise<{ resultat: T; lignes: string }> {
  const lignes: string[] = [];
  const avant = console.error;
  console.error = (...args: unknown[]) => {
    lignes.push(args.map(String).join(" "));
  };
  try {
    return { resultat: await geste(), lignes: lignes.join("\n") };
  } finally {
    console.error = avant;
  }
}

/** Ce qu'une promesse lève, ou rien. */
const leve = (promesse: Promise<unknown>) =>
  promesse.then(
    () => undefined,
    (erreur: unknown) => erreur,
  );

function suite(threadId: string): ApprovalContinuation {
  return parseApprovalContinuation({
    runId: randomUUID(),
    threadId,
    toolCallId: randomUUID(),
    toolName: "write_thing",
    args: {},
    messages: [{ id: randomUUID(), role: "user", content: "Écris-le." }],
    state: {},
    context: [],
    forwardedProps: {},
  });
}

const DEMANDE: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "default",
  reason: "Vous demandez une confirmation avant chaque changement.",
};
const LAISSE_LA_MAIN: ApprovalPolicyOutcome = {
  behaviour: "hand_off",
  source: "personal_rule",
  reason: "Cette action vous revient.",
};

/** Une demande en attente, posée sans la porte, avec la ligne de son refus quand on la donne. */
async function demandeEnAttente(
  qui: string,
  {
    policy = DEMANDE,
    refus = false,
    scope = APPLI,
  }: { policy?: ApprovalPolicyOutcome; refus?: boolean; scope?: string } = {},
) {
  const id = randomUUID();
  const action = {
    ...approvalAction({
      actorId: qui,
      botId: COLLEGUE,
      toolRef: OUTIL,
      effect: "write",
      scope,
      args: {},
      target: { serverId: APPLI },
      continuation: suite(`fil-909k-${id}`),
    }),
    policy,
    ...(refus
      ? {
          declined: {
            eventType: "mcp.call_rejected" as const,
            targetType: "mcp_tool",
            targetId: OUTIL,
            actorUserId: qui,
            payload: { bot: COLLEGUE, essai: id },
          },
        }
      : {}),
  };
  await database.insert(approvalRequests).values({
    id,
    ownerUserId: qui,
    runId: action.runId,
    toolCallId: action.toolCallId,
    actionDigest: action.actionDigest,
    action,
    status: "pending",
  });
  return { id, digest: action.actionDigest };
}

const demandeLue = async (id: string) =>
  (
    await database
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.id, id))
  )[0];

const reprises = (id: string) =>
  database
    .select({ key: workItems.key })
    .from(workItems)
    .where(and(eq(workItems.kind, "approval.resume"), eq(workItems.key, id)));

async function reglePersonnelle(
  qui: string,
  behaviour: "allow" | "ask" | "hand_off" | "pre_approved",
  scope = APPLI,
) {
  const id = randomUUID();
  await database.insert(approvalRules).values({
    id,
    ownerUserId: qui,
    botId: "*",
    toolRef: OUTIL,
    effect: "write",
    scope,
    behaviour,
  });
  return id;
}

const regleLue = async (id: string) =>
  (
    await database.select().from(approvalRules).where(eq(approvalRules.id, id))
  )[0];

const reglesDe = (qui: string) =>
  database
    .select({ id: approvalRules.id })
    .from(approvalRules)
    .where(eq(approvalRules.ownerUserId, qui));

const accordsDe = (qui: string) =>
  database
    .select({ id: approvalConversationGrants.id })
    .from(approvalConversationGrants)
    .where(eq(approvalConversationGrants.ownerUserId, qui));

/** Les lignes du registre sur cette cible, de ce type. */
const lignesSur = (targetId: string, eventType: string) =>
  database
    .select({
      payload: auditEvents.payload,
      actorUserId: auditEvents.actorUserId,
      targetType: auditEvents.targetType,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetId, targetId),
        eq(auditEvents.eventType, eventType),
      ),
    );

async function refusee(reponse: Response) {
  expect(reponse.status).toBe(503);
  expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
}

const vigilance = (qui: string, enabled: boolean) =>
  database
    .insert(approvalPreferences)
    .values({
      ownerUserId: qui,
      enabled,
      autoReview: false,
      hostCommands: "ask",
    })
    .onConflictDoUpdate({
      target: approvalPreferences.ownerUserId,
      set: { enabled },
    });

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}'
          or (new.actor_user_id = '${DECIDE}' and new.event_type = 'approval.person_decided')
          or (new.actor_user_id = '${RETRAIT}' and new.event_type = 'approval.withdrawn')
        then
          raise exception 'registre en panne (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
});

afterAll(async () => {
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  const demandes = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, PERSONNES));
  if (demandes.length)
    await database.delete(workItems).where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(
          workItems.key,
          demandes.map(({ id }) => id),
        ),
      ),
    );
  // Les préférences, règles, accords et demandes partent avec leurs personnes (cascade).
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

describe("autoriser une demande (#909, onzième lot)", () => {
  for (const decision of [
    "allow_once",
    "allow_conversation",
    "allow_always",
    "handled",
  ] as const)
    test(`« ${decision} », registre en panne : 503 audit.write_failed, et la demande attend toujours`, async () => {
      const { id, digest } = await demandeEnAttente(PANNE, {
        policy: decision === "handled" ? LAISSE_LA_MAIN : DEMANDE,
      });
      const { resultat: reponse, lignes } = await journal(() =>
        envoyer(PANNE, "POST", `/${id}/decision`, { decision }),
      );
      // Avant (onzième lot) : 500, rien d'enregistré non plus.
      await refusee(reponse);
      expect(await demandeLue(id)).toMatchObject({
        status: "pending",
        decision: null,
        decidedAt: null,
      });
      expect(await reglesDe(PANNE)).toEqual([]);
      expect(await accordsDe(PANNE)).toEqual([]);
      expect(await reprises(id)).toEqual([]);
      expect(await store.consume(PANNE, id, digest)).toBe(false);
      expect(lignes).toContain("changement-refuse-sans-trace");
      expect(lignes).toContain("approval.person_decided");
      expect(lignes).not.toContain("insert into");
    });

  test("registre en marche : autorisée, avec sa ligne, et la reprise en file", async () => {
    const { id } = await demandeEnAttente(TEMOIN);
    const reponse = await envoyer(TEMOIN, "POST", `/${id}/decision`, {
      decision: "allow_once",
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ id, status: "approved" });
    expect(await reprises(id)).toHaveLength(1);
    expect(await lignesSur(id, "approval.person_decided")).toEqual([
      {
        actorUserId: TEMOIN,
        targetType: "approval",
        payload: expect.objectContaining({
          decidedBy: "person",
          decision: "allow_once",
        }),
      },
    ]);
  });
});

describe("refuser une demande (#909, onzième lot)", () => {
  test("registre en panne : refusée, la ligne manquée comptée, et l'action ne part pas", async () => {
    const { id, digest } = await demandeEnAttente(PANNE);
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "POST", `/${id}/decision`, { decision: "deny" }),
    );
    // Avant (onzième lot) : 500, et la demande attendait encore, le « Non » perdu.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({
      id,
      status: "denied",
      notRecorded: 1,
    });
    expect(await demandeLue(id)).toMatchObject({
      status: "denied",
      decision: "deny",
      result: null,
    });
    // La réponse part au collègue IA, qui n'attend plus ; l'action, elle, ne se prend plus.
    expect(await reprises(id)).toHaveLength(1);
    expect(await store.consume(PANNE, id, digest)).toBe(false);
    expect(lignes).toContain("approval-audit-write-failed");
    expect(lignes).toContain("approval.person_decided");
    expect(lignes).not.toContain("insert into");
    expect(lignes).not.toContain("changement-refuse-sans-trace");
  });

  test("ne pas faire une action confiée, registre en panne : refusée, comptée", async () => {
    const { id } = await demandeEnAttente(PANNE, { policy: LAISSE_LA_MAIN });
    const { resultat: reponse } = await journal(() =>
      envoyer(PANNE, "POST", `/${id}/decision`, { decision: "deny" }),
    );
    expect(await reponse.json()).toEqual({
      id,
      status: "denied",
      notRecorded: 1,
    });
    expect((await demandeLue(id))?.decision).toBe("deny");
  });

  test("les deux lignes d'un refus se comptent chacune", async () => {
    // Le registre refuse tout : la décision et la ligne de l'action refusée.
    const tout = await demandeEnAttente(PANNE, { refus: true });
    const deux = await journal(() =>
      envoyer(PANNE, "POST", `/${tout.id}/decision`, { decision: "deny" }),
    );
    expect(await deux.resultat.json()).toMatchObject({ notRecorded: 2 });
    expect(deux.lignes).toContain("mcp.call_rejected");

    // Il ne refuse que la décision : la ligne de l'action s'écrit, avec le refus.
    const une = await demandeEnAttente(DECIDE, { refus: true });
    const reponse = await journal(() =>
      envoyer(DECIDE, "POST", `/${une.id}/decision`, { decision: "deny" }),
    );
    expect(await reponse.resultat.json()).toMatchObject({
      status: "denied",
      notRecorded: 1,
    });
    expect(await lignesSur(une.id, "approval.person_decided")).toEqual([]);
    expect(
      (await lignesSur(OUTIL, "mcp.call_rejected")).map(
        ({ payload }) => payload.essai,
      ),
    ).toEqual([une.id]);
  });

  test("un « Non » que le registre n'a pas inscrit retient encore l'action, la vigilance coupée ensuite", async () => {
    await vigilance(DECIDE, true);
    const fil = `fil-909k-non-${suffixe}`;
    const demander = () =>
      leve(
        service.gate({
          actorId: DECIDE,
          botId: COLLEGUE,
          toolRef: OUTIL,
          effect: "write",
          scope: APPLI,
          args: { texte: "le même" },
          target: { serverId: APPLI },
          continuation: suite(fil),
        }),
      );
    expect(await demander()).toBeInstanceOf(HeadlessToolSuspension);
    const [demande] = await database
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, DECIDE),
          eq(approvalRequests.status, "pending"),
        ),
      );
    if (!demande) throw new Error("aucune demande ouverte");
    const { resultat: reponse } = await journal(() =>
      envoyer(DECIDE, "POST", `/${demande.id}/decision`, { decision: "deny" }),
    );
    expect(reponse.status).toBe(200);
    // Avant (onzième lot) : la demande attendait encore ; couper la vigilance la retirait, et le
    // collègue IA refaisait l'action sans la redemander.
    expect(
      (await envoyer(DECIDE, "PATCH", "/preferences", { enabled: false }))
        .status,
    ).toBe(200);
    expect(await demander()).toMatchObject({ message: DECLINED_BY_PERSON });
  });

  test("registre en marche : refusée, avec ses deux lignes, sans rien compter", async () => {
    const { id } = await demandeEnAttente(TEMOIN, { refus: true });
    const reponse = await envoyer(TEMOIN, "POST", `/${id}/decision`, {
      decision: "deny",
    });
    expect(await reponse.json()).toEqual({ id, status: "denied" });
    expect(await lignesSur(id, "approval.person_decided")).toHaveLength(1);
    expect(
      (await lignesSur(OUTIL, "mcp.call_rejected")).filter(
        ({ payload }) => payload.essai === id,
      ),
    ).toHaveLength(1);
  });
});

describe("révoquer une de ses règles (#909, onzième lot)", () => {
  test("une règle qui autorise, registre en panne : révoquée, la ligne manquée comptée", async () => {
    const id = await reglePersonnelle(PANNE, "allow");
    const { resultat: reponse, lignes } = await journal(() =>
      envoyer(PANNE, "DELETE", `/rules/${id}`),
    );
    expect(reponse.status).toBe(200);
    // Avant (onzième lot) : `{revoked: true}`, sans aucune ligne, ni au registre ni au journal.
    expect(await reponse.json()).toEqual({ revoked: true, notRecorded: 1 });
    expect((await regleLue(id))?.revokedAt).not.toBeNull();
    expect(lignes).toContain("approval-audit-write-failed");
  });

  for (const behaviour of ["ask", "hand_off", "pre_approved"] as const)
    test(`une règle qui retient (${behaviour}), registre en panne : 503, et elle tient`, async () => {
      const id = await reglePersonnelle(PANNE, behaviour);
      const { resultat: reponse } = await journal(() =>
        envoyer(PANNE, "DELETE", `/rules/${id}`),
      );
      // Avant (onzième lot) : 200, la règle révoquée sans aucune ligne.
      await refusee(reponse);
      expect((await regleLue(id))?.revokedAt).toBeNull();
    });

  test("registre en marche : révoquée avec sa ligne, la portée masquée", async () => {
    for (const behaviour of ["allow", "ask"] as const) {
      const id = await reglePersonnelle(TEMOIN, behaviour, `exports/${CLE}`);
      const reponse = await envoyer(TEMOIN, "DELETE", `/rules/${id}`);
      expect(await reponse.json()).toEqual({ revoked: true });
      const lignes = await lignesSur(id, "approval.rule_changed");
      expect(lignes).toEqual([
        {
          actorUserId: TEMOIN,
          targetType: "approval_rule",
          payload: {
            change: "revoked",
            layer: "personal",
            rule: {
              botId: "*",
              toolRef: OUTIL,
              effect: "write",
              scope: expect.stringContaining("exports/"),
              behaviour,
            },
          },
        },
      ]);
      expect(JSON.stringify(lignes)).not.toContain(CLE);
    }
  });

  test("la règle d'une autre personne : 404, et elle tient", async () => {
    const id = await reglePersonnelle(TEMOIN, "allow");
    expect((await envoyer(DECIDE, "DELETE", `/rules/${id}`)).status).toBe(404);
    expect((await regleLue(id))?.revokedAt).toBeNull();
    expect(await lignesSur(id, "approval.rule_changed")).toEqual([]);
  });
});

describe("une demande retirée dès son ouverture (#909, onzième lot)", () => {
  test("le registre refuse sa ligne : le collègue IA consulté s'arrête quand même", async () => {
    await vigilance(RETRAIT, true);
    const continuation = suite(`fil-909k-consulte-${suffixe}`);
    const { resultat: erreur, lignes } = await journal(() =>
      consultationEnCours.run(
        {
          actorId: RETRAIT,
          botId: COLLEGUE,
          runId: continuation.runId,
          threadId: continuation.threadId,
          retrait: "Demande retirée (essai).",
        },
        () =>
          leve(
            service.gate({
              actorId: RETRAIT,
              botId: COLLEGUE,
              toolRef: OUTIL,
              effect: "write",
              scope: APPLI,
              args: {},
              target: { serverId: APPLI },
              continuation,
            }),
          ),
      ),
    );
    // Avant (onzième lot) : l'erreur de la base, et aucune demande gardée.
    expect(erreur).toBeInstanceOf(HeadlessToolSuspension);
    const demandes = await database
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.runId, continuation.runId));
    expect(demandes).toHaveLength(1);
    expect(demandes[0]).toMatchObject({
      status: "denied",
      decision: null,
      result: { error: "Demande retirée (essai)." },
    });
    expect(lignes).toContain("approval-audit-write-failed");
    expect(lignes).toContain("approval.withdrawn");
    expect(lignes).not.toContain("insert into");
  });
});

describe("une carte Grist devenue invérifiable (#909, onzième lot)", () => {
  /** Une ancienne carte liée à une organisation, et la même modification proposée sans elle. */
  async function cartes(qui: string) {
    await vigilance(qui, true);
    const fil = `fil-909k-grist-${qui}`;
    const args = { docId: "d", tableId: "T", updates: [{ id: 1 }] };
    const candidat = (organisation?: string) => ({
      actorId: qui,
      botId: COLLEGUE,
      toolRef: GRIST_UPDATE,
      effect: "write",
      scope: "grist",
      args,
      target: { serverId: "grist" },
      ...(organisation
        ? { gristOrganizationId: organisation }
        : { gristInstance: true as const }),
      continuation: suite(fil),
    });
    await leve(service.gate(candidat("RH")));
    const lire = () =>
      database
        .select({
          id: approvalRequests.id,
          status: approvalRequests.status,
        })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, qui),
            sql`${approvalRequests.action}->>'toolRef' = ${GRIST_UPDATE}`,
          ),
        );
    const [ancienne] = await lire();
    if (!ancienne) throw new Error("aucune ancienne carte");
    return {
      ancienne: ancienne.id,
      lire,
      remplacer: () => journal(() => leve(service.gate(candidat()))),
    };
  }

  test("le registre refuse la ligne du remplacement : l'ancienne attend toujours, la nouvelle n'est pas ouverte", async () => {
    const { ancienne, lire, remplacer } = await cartes(RETRAIT);
    const { resultat: erreur, lignes } = await remplacer();
    // Avant (onzième lot) : l'erreur brute de la base, requête comprise.
    expect(erreur).toBeInstanceOf(TraceRefuseeError);
    expect(await lire()).toEqual([{ id: ancienne, status: "pending" }]);
    expect(lignes).toContain("changement-refuse-sans-trace");
    expect(lignes).toContain("approval.withdrawn");
  });

  test("registre en marche : l'ancienne est close avec sa ligne, la nouvelle attend", async () => {
    const { ancienne, lire, remplacer } = await cartes(TEMOIN);
    expect((await remplacer()).resultat).toBeInstanceOf(HeadlessToolSuspension);
    const cartesLues = await lire();
    expect(cartesLues).toHaveLength(2);
    expect(cartesLues.find(({ id }) => id === ancienne)?.status).toBe(
      "completed",
    );
    expect(await lignesSur(ancienne, "approval.withdrawn")).toHaveLength(1);
  });
});
