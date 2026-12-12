// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { controlerModeGrist } from "../src/approvals/bascule-grist";
import { GRIST_RECEIPT_UNAVAILABLE } from "../src/approvals/grist-update";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { ApprovalRefusedError, approvalAction } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { createBootDatabase } from "./support/serveur-complet";

// #1175. Une confirmation de mode n'a jamais porté sur les cartes déjà
// terminées et les refus sans reprise. Même une base sans bascule en contient.
test("les anciennes décisions Grist sans preuve restent privées dans les deux modes, sans modifier les reçus", async () => {
  const base = await createBootDatabase();
  const db = createDatabase(base.url, { max: 1 });
  const sql = db.$client;
  const instance = createApprovalService(
    createApprovalStore(db),
    undefined,
    undefined,
    { gristOrganizationsOf: async () => null },
  );
  const services = createApprovalService(
    createApprovalStore(db, { servicesEnabled: true }),
    undefined,
    undefined,
    { gristOrganizationsOf: async () => ["RH"] },
  );
  const cartes = async () => sql`select * from approval_requests order by id`;
  async function creer(id: string, source: Record<string, unknown> = {}) {
    const args = {
      docId: "confidentiel",
      tableId: "Dossiers",
      columns: ["Montant"],
      updates: [{ id: 1, values: [35.25] }],
    };
    const action = approvalAction({
      actorId: "a",
      botId: "agent",
      toolRef: "grist/update_records",
      scope: "grist",
      effect: "write",
      args,
      continuation: {
        runId: "tour",
        threadId: "fil",
        toolCallId: id,
        toolName: "mcp__grist__update_records",
        args,
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    });
    await sql`insert into approval_requests(id,owner_user_id,run_id,tool_call_id,action_digest,action,status,decision,decided_at,consumed_at,completed_at,result)
      values (${id},'a','tour',${id},${action.actionDigest},${{ ...action, ...source }},'completed','allow_once',now(),now(),now(),
        '{"content":"reçu confidentiel","gristUpdate":"confirmed"}')`;
    return action;
  }
  try {
    await sql`insert into users(id,email) values ('a','a@atlas.test')`;
    const vide = await instance.inbox("a");
    expect(vide).not.toHaveProperty("gristHistoryUnavailableCount");
    const ancienne = await creer("historique");
    await creer("refus");
    await creer("bloquee");
    await creer("remplacee");
    await creer("illisible", { gristInstance: "true" });
    await creer("mauvais-acteur", { actorId: "b" });
    await creer("autre-service", { gristOrganizationId: "autre" });
    await creer("cloture", { gristClosedByOperator: true });
    await sql`update approval_requests set decision=null,decided_at=null,consumed_at=null,result='{"content":"clôture","error":"clôture"}' where id='cloture'`;
    await creer("contradictoire", {
      gristInstance: true,
      gristOrganizationId: "RH",
    });
    await sql`update approval_requests set status='denied',decision='deny',consumed_at=null,completed_at=null,result=null where id='refus'`;
    await sql`update approval_requests set consumed_at=null,result='{"content":"refus","error":"refus","gristUpdate":"blocked"}' where id='bloquee'`;
    await sql`update approval_requests set decision=null,consumed_at=null,result='{"content":"remplacée","error":"remplacée"}' where id='remplacee'`;
    const avant = await cartes();
    const inattendu = async (): Promise<never> => {
      throw new Error("Une carte terminée ne doit pas reprendre");
    };
    const operations = {
      validate: inattendu,
      execute: inattendu,
      continue: inattendu,
    };
    // Aucun accord en file lors du premier démarrage. Il n'y a pas de mode à confirmer.
    for (const mode of ["instance", "services", "instance"] as const) {
      expect(await controlerModeGrist(sql, mode, "demarrage")).toBeNull();
      const service = mode === "services" ? services : instance;
      const routes = createApprovalRoutes(service, async (ctx, next) => {
        ctx.set("actor", { id: "a", email: "a@atlas.test", role: "user" });
        await next();
      });
      const boite = await routes.request("/");
      expect(boite.status).toBe(200);
      // Seul le nombre des quatre demandes sans provenance peut sortir.
      // Aucun identifiant, date, service, détail de carte, statut ou reçu.
      expect(await boite.json()).toEqual({
        ...vide,
        gristHistoryUnavailableCount: 4,
      });
      expect(await service.inbox("b")).not.toHaveProperty(
        "gristHistoryUnavailableCount",
      );
      const decision = await routes.request("/historique/decision", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "allow_once" }),
      });
      expect(decision.status).toBe(400);
      expect(await decision.text()).not.toContain("confidentiel");
      await expect(service.store.open(ancienne)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      await service.resume("a", "historique", operations);
      expect(await cartes()).toEqual(avant);
    }
    const sansResolution = createApprovalService(createApprovalStore(db));
    expect(await sansResolution.inbox("a")).toEqual({
      ...vide,
      gristHistoryUnavailableCount: 4,
    });
    // Dans le même fil, les décisions dont on connaît l'origine restent consultables.
    await creer("instance", { gristInstance: true });
    await creer("service", { gristOrganizationId: "RH" });
    const visibles = async (service: typeof instance) =>
      (await service.inbox("a")).requests.map((r) => r.id);
    expect(await visibles(instance)).toEqual(["instance"]);
    expect(await controlerModeGrist(sql, "services", "demarrage")).toBeNull();
    expect(await visibles(services)).toEqual(["service"]);

    // Un refus sans preuve ne doit jamais redonner son ancien contenu au fil.
    await sql`update approval_requests set result='{"content":"confidentiel"}' where id='refus'`;
    const remis: unknown[] = [];
    await services.resume("a", "refus", {
      ...operations,
      continue: async ({ result }) => {
        remis.push(result);
      },
    });
    expect(remis).toEqual([
      { content: GRIST_RECEIPT_UNAVAILABLE, error: GRIST_RECEIPT_UNAVAILABLE },
    ]);
    expect((await services.store.get("a", "refus")).result).toEqual({
      content: "confidentiel",
    });
  } finally {
    await db.$client.close();
    await base.drop();
  }
}, 30000);
