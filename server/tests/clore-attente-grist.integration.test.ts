// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { verifierBascule } from "../scripts/verifier-bascule-grist";
import { controlerModeGrist } from "../src/approvals/bascule-grist";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { ApprovalRefusedError, approvalAction } from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { VERROU_INSTANCE } from "../src/verrou-instance";
import {
  createBootDatabase,
  SERVER_DIRECTORY,
} from "./support/serveur-complet";

async function scenario() {
  const base = await createBootDatabase();
  const db = createDatabase(base.url, { max: 1 });
  const sql = db.$client;
  await sql`insert into users(id, email) values ('a','a@atlas.test'), ('b','b@atlas.test')`;
  async function ouvrir(
    actorId = "a",
    extra: Record<string, unknown> = {},
    id: string = crypto.randomUUID(),
    ajout = false,
  ) {
    const outil = ajout ? "add_records" : "update_records";
    const args = ajout
      ? {
          docId: "confidentiel",
          tableId: "Atlas",
          columns: ["Nom"],
          rows: [["confidentiel"]],
        }
      : {
          docId: "confidentiel",
          tableId: "Atlas",
          columns: ["Nom"],
          updates: [{ id: 1, values: ["confidentiel"] }],
          verification: {
            perimetre: "a".repeat(64),
            cellules: [
              {
                colonne: "Nom",
                type: "Text",
                avant: "A",
                apres: "confidentiel",
              },
            ],
          },
        };
    const action = approvalAction({
      actorId,
      ...(ajout ? extra : {}),
      botId: "agent",
      toolRef: `grist/${outil}`,
      effect: "write",
      scope: "grist",
      args,
      target: {
        serverId: "grist",
        toolName: outil,
        effect: "write",
      },
      continuation: {
        runId: "tour",
        threadId: "fil",
        toolCallId: crypto.randomUUID(),
        toolName: `mcp__grist__${outil}`,
        args,
        messages: [],
        state: {},
        context: [],
        forwardedProps: {},
      },
    });
    const carte = { ...action, policy: { behaviour: "ask" }, ...extra };
    await sql`insert into approval_requests(id,owner_user_id,run_id,tool_call_id,action_digest,action)
      values (${id},${actorId},${action.runId},${action.toolCallId},${action.actionDigest},${carte})`;
    return id;
  }
  async function commande(
    args: string[],
    code: 0 | 2 | "concurrence" = 0,
    services = "RH",
    url = base.url,
    script = "scripts/clore-attente-grist.ts",
  ) {
    const enfant = Bun.spawn(["bun", "--no-env-file", script, ...args], {
      cwd: SERVER_DIRECTORY,
      env: {
        PATH: process.env.PATH ?? "",
        DATABASE_URL: url,
        OPENBOT_SERVICES: services,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [sortie, erreur] = await Promise.all([
      new Response(enfant.stdout).text(),
      new Response(enfant.stderr).text(),
    ]);
    const obtenu = await enfant.exited;
    if (code === "concurrence") expect([0, 2]).toContain(obtenu);
    else expect(obtenu, erreur).toBe(code);
    expect(sortie + erreur).not.toContain("confidentiel");
    expect(sortie + erreur).not.toContain("@atlas.test");
    if (obtenu) {
      expect(sortie).toBe("");
      expect(erreur).toContain("--diagnostic");
      return;
    }
    expect(erreur).toBe("");
    return JSON.parse(sortie);
  }
  const diagnostic = async () => {
    const resultat = await commande(["--diagnostic"]);
    expect(resultat).toEqual({ attentes: expect.any(Array) });
    for (const ligne of resultat.attentes)
      expect(ligne).toEqual({
        date: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/),
        reference: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    return resultat.attentes as { date: string; reference: string }[];
  };
  return {
    db,
    sql,
    ouvrir,
    commande,
    diagnostic,
    url: base.url,
    fermer: async () => {
      await db.$client.close();
      await base.drop();
    },
  };
}

test("à l’arrêt, une attente Grist sans décision peut être close une fois, même après interruption", async () => {
  const { db, sql, ouvrir, commande, diagnostic, fermer, url } =
    await scenario();
  try {
    const id = await ouvrir();
    const [carte] = await sql`select * from approval_requests`;
    const services = createApprovalService(
      createApprovalStore(db, { servicesEnabled: true }),
      undefined,
      undefined,
      {
        gristOrganizationsOf: async () => ["RH"],
      },
    );
    const instance = createApprovalService(
      createApprovalStore(db),
      undefined,
      undefined,
      {
        gristOrganizationsOf: async () => null,
      },
    );
    const ancienne = (await services.store.get("a", id)).action;
    expect((await services.inbox("a")).requests).toEqual([]);
    await commande(["--diagnostic"], 2);
    expect(
      await controlerModeGrist(sql, "services", "confirmation"),
    ).toBeNull();
    await commande(["--diagnostic"], 2, "instance");
    await commande(["--diagnostic"], 2, "");
    await commande(["--diagnostic"], 2, "RH", `${url}?search_path=pg_catalog`);
    await commande(["--clore", "confidentiel"], 2);
    await commande(["--diagnostic", id], 2);
    const attentes = await diagnostic();
    expect(attentes).toHaveLength(1);
    const ref = attentes[0]?.reference ?? "";
    expect(ref).not.toBe(carte.action_digest);
    await commande(
      ["--clore", ref],
      2,
      "RH",
      `${url}?default_transaction_read_only=on`,
    );
    await commande(["--clore", ref, ref], 2);
    await commande(["--clore", ref], 2, "instance");
    await commande(["--clore", ref], 2, "Finances");
    expect(await controlerModeGrist(sql, "instance", "demarrage")).toContain(
      "suspendue",
    );
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4,${VERROU_INSTANCE.cle2}::int4)`;
      await commande(["--diagnostic"], 2);
      await commande(["--clore", ref], 2);
    });
    await sql.begin(async (tx) => {
      await tx`lock table work_items in row exclusive mode`;
      await commande(["--clore", ref], 2);
    });
    // Perte du journal entre la mise à jour et la validation de la transaction.
    await sql`create function refuser_trace() returns trigger language plpgsql as $$
      begin raise exception 'confidentiel'; end $$`;
    await sql`create trigger refus before insert on audit_events for each row execute function refuser_trace()`;
    await commande(["--clore", ref], 2);
    await sql`drop trigger refus on audit_events`;
    const apresInterruption = await sql`select * from approval_requests`;
    expect(apresInterruption).toHaveLength(1);
    expect(apresInterruption[0]).toEqual(carte);
    expect(await verifierBascule(sql)).toMatchObject({ total: 1, attentes: 1 });
    expect(await diagnostic()).toEqual(attentes);
    expect(await commande(["--clore", ref])).toEqual({ cloturee: ref });
    await commande(["--clore", ref], 2);
    const [terminee] = await sql`select * from approval_requests`;
    expect(terminee).toEqual({
      ...carte,
      action: { ...carte.action, gristClosedByOperator: true },
      status: "completed",
      completed_at: expect.any(Date),
      result: {
        content: expect.stringContaining("sans décision"),
        error: expect.stringContaining("sans décision"),
      },
    });
    const journal =
      await sql`select * from audit_events where target_type='approval'`;
    expect(journal).toHaveLength(1);
    expect(journal[0]).toMatchObject({
      target_id: id,
      event_type: "approval.withdrawn",
      actor_user_id: null,
      initiator_kind: "deployment",
      payload: { reference: ref, tool: "grist/update_records" },
    });
    expect(JSON.stringify(journal)).not.toContain("confidentiel");
    expect(
      await sql`select * from work_items where kind='approval.resume'`,
    ).toHaveLength(0);
    expect(await diagnostic()).toEqual([]);
    expect((await verifierBascule(sql)).total).toBe(0);
    const apresCloture = await services.inbox("a");
    expect(apresCloture.requests).toEqual([]);
    expect(apresCloture).not.toHaveProperty("gristHistoryUnavailableCount");
    expect(await controlerModeGrist(sql, "instance", "demarrage")).toBeNull();
    for (const mode of [
      instance,
      createApprovalService(createApprovalStore(db)),
    ]) {
      const boite = await mode.inbox("a");
      expect(boite.requests).toEqual([]);
      expect(boite).not.toHaveProperty("gristHistoryUnavailableCount");
      await expect(mode.decide("a", id, "allow_once")).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      await expect(mode.store.open(ancienne)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
    }
    const normale = await ouvrir();
    expect((await instance.inbox("a")).requests.map((r) => r.id)).toEqual([
      normale,
    ]);
  } finally {
    await fermer();
  }
}, 30000);

test("une clôture Grist laisse intacts les accords, reçus, reprises et cartes douteuses ou récentes", async () => {
  const { sql, ouvrir, commande, diagnostic, fermer } = await scenario();
  try {
    await ouvrir("a", { gristOrganizationId: "b".repeat(64) });
    await ouvrir("a", { gristOrganizationId: null });
    await ouvrir("a", { gristInstance: true });
    await ouvrir("a", { gristInstance: null });
    await ouvrir("a", { gristClosedByOperator: true });
    await ouvrir("a", { actorId: "b" });
    await ouvrir("a", { toolRef: "grist/add_records" });
    await ouvrir("a", { args: { docId: "confidentiel" } });
    await ouvrir("a", {}, "confidentiel");
    const falsifiee = await ouvrir();
    await sql`update approval_requests set action=jsonb_set(action,'{args,docId}','"autre"') where id=${falsifiee}`;
    const retenue = await ouvrir();
    await ouvrir("b", { actionRetenue: { approvalId: retenue } });
    const groupe = await ouvrir();
    await sql`insert into channels(id,name,description) values ('atlas','atlas','atlas')`;
    await sql`insert into group_messages(id,channel_id,owner_user_id,text,status,details) values ('msg','atlas','a','confidentiel','waiting',${{ approvalId: groupe }})`;
    const accord = await ouvrir("b");
    const recu = await ouvrir("b");
    const decision = await ouvrir();
    const date = await ouvrir();
    const consommee = await ouvrir();
    const resultat = await ouvrir();
    const trace = await ouvrir();
    const cle = await ouvrir();
    const charge = await ouvrir();
    const finie = await ouvrir();
    const cible = await ouvrir();
    await sql`update approval_requests set decision='allow_once', status='approved' where id=${accord}`;
    await sql`update approval_requests set decision='allow_once', status='consumed',result='{"content":"confidentiel"}' where id=${recu}`;
    await sql`update approval_requests set decision='deny' where id=${decision}`;
    await sql`update approval_requests set decided_at=now() where id=${date}`;
    await sql`update approval_requests set consumed_at=now() where id=${consommee}`;
    await sql`update approval_requests set result='{"content":"confidentiel"}' where id=${resultat}`;
    await sql`insert into audit_events(event_type,target_type,target_id,payload)
      values ('approval.person_decided','approval',${trace},'{}')`;
    await sql`insert into work_items(kind,key,payload,finished_at) values
      ('approval.resume',${cle},${{ approvalId: charge }},null),
      ('approval.resume',${finie},${{ approvalId: finie }},now())`;
    expect(
      await controlerModeGrist(sql, "instance", "confirmation"),
    ).toBeNull();
    await commande(["--diagnostic"], 2);
    // Autre configuration de la seule base jetable.
    await sql`update enterprise_settings set value='{"mode":"services"}' where key='grist_approval_mode'`;
    await ouvrir();
    const attentes = await diagnostic();
    expect(attentes).toHaveLength(1);
    await sql`update approval_requests set action=action || '{"userTurns":2}' where id=${cible}`;
    await commande(["--clore", attentes[0]?.reference ?? ""], 2);
    const [nouvelle] = await diagnostic();
    expect(nouvelle?.reference).not.toBe(attentes[0]?.reference);
    const autres = async () => [
      await sql`select * from approval_requests where id<>${cible} order by id`,
      await sql`select * from work_items order by key`,
      await sql`select * from group_messages order by id`,
      await sql`select * from enterprise_settings where key='grist_approval_mode'`,
    ];
    const avant = await autres();
    const total = (await verifierBascule(sql)).total;
    await commande(["--clore", nouvelle?.reference ?? ""]);
    expect(await autres()).toEqual(avant);
    expect((await verifierBascule(sql)).total).toBe(total - 1);
    expect(await diagnostic()).toEqual([]);
    expect(await controlerModeGrist(sql, "instance", "demarrage")).toContain(
      "suspendue",
    );
  } finally {
    await fermer();
  }
}, 30000);

test("une décision intervenue depuis le diagnostic prime et deux clôtures concurrentes ne produisent qu’une trace", async () => {
  const { sql, ouvrir, commande, diagnostic, fermer } = await scenario();
  try {
    const premier = await ouvrir();
    const second = await ouvrir("b");
    expect(
      await controlerModeGrist(sql, "services", "confirmation"),
    ).toBeNull();
    const attentes = await diagnostic();
    expect(attentes).toHaveLength(2);
    const ref1 = attentes[0]?.reference ?? "";
    const ref2 = attentes[1]?.reference ?? "";
    await sql`update approval_requests set decision='allow_once',decided_at=now(),status='approved' where id=${premier}`;
    await sql`insert into work_items(kind,key,payload) values ('approval.resume',${premier},${{ ownerUserId: "a", approvalId: premier }})`;
    await commande(["--clore", ref1], 2);
    const resultats = await Promise.all([
      commande(["--clore", ref2], "concurrence"),
      commande(["--clore", ref2], "concurrence"),
    ]);
    expect(resultats.filter(Boolean)).toEqual([{ cloturee: ref2 }]);
    const journal =
      await sql`select target_id from audit_events where event_type='approval.withdrawn'`;
    expect(journal).toHaveLength(1);
    expect(journal[0]?.target_id).toBe(second);
    expect(await verifierBascule(sql)).toMatchObject({
      total: 1,
      attentes: 0,
      accords: 1,
      reprises: 1,
    });
  } finally {
    await fermer();
  }
}, 30000);

for (const mode of ["services", "instance"] as const) {
  test(`#1183, ${mode} : seule la commande des ajouts retire une attente historique sans décision, reçu ni reprise`, async () => {
    const { sql, db, ouvrir, commande, url, fermer } = await scenario();
    const services = mode === "instance" ? "instance" : "RH";
    const autre = mode === "instance" ? "services" : "instance";
    const ajout = (args: string[], code: 0 | 2 = 0, configuration = services) =>
      commande(args, code, configuration, url, "scripts/clore-ajout-grist.ts");
    const creer = (extra = {}) => ouvrir("a", extra, crypto.randomUUID(), true);
    try {
      expect(await controlerModeGrist(sql, mode, "demarrage")).toBeNull();
      // Les versions antérieures à #1188 créaient encore ces demandes après
      // enregistrement du mode. Leur auteur ne peut désormais plus les refuser.
      const id = await creer();
      const boite = createApprovalService(
        createApprovalStore(db, { servicesEnabled: mode === "services" }),
      );
      await expect(boite.decide("a", id, "deny")).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      expect(await controlerModeGrist(sql, autre, "demarrage")).toContain(
        "suspendue",
      );
      await ajout(["--diagnostic"], 2, mode === "services" ? "instance" : "RH");
      const { attentes } = await ajout(["--diagnostic"]);
      expect(attentes).toHaveLength(1);
      const ref = attentes[0].reference;
      expect(ref).toMatch(/^[a-f0-9]{64}$/);
      await commande(["--clore", ref], 2, services);
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4,${VERROU_INSTANCE.cle2}::int4)`;
        await ajout(["--clore", ref], 2);
      });
      expect(await ajout(["--clore", ref])).toEqual({ cloturee: ref });
      await ajout(["--clore", ref], 2);
      const demandes =
        await sql`select status, decision, consumed_at, action->'gristClosedByOperator' as marque from approval_requests`;
      expect([...demandes]).toEqual([
        {
          status: "completed",
          decision: null,
          consumed_at: null,
          marque: true,
        },
      ]);
      expect(
        await sql`select * from work_items where kind='approval.resume'`,
      ).toHaveLength(0);
      const traces =
        await sql`select * from audit_events where target_type='approval'`;
      expect(traces).toHaveLength(1);
      expect(traces[0]).toMatchObject({
        event_type: "approval.withdrawn",
        target_id: id,
        initiator_kind: "deployment",
        actor_user_id: null,
        payload: { tool: "grist/add_records", reference: ref },
      });
      expect(JSON.stringify(traces)).not.toContain("confidentiel");
      expect((await verifierBascule(sql, true)).total).toBe(0);
      expect(await controlerModeGrist(sql, autre, "demarrage")).toBeNull();
      expect((await boite.inbox("a")).requests).toEqual([]);
      expect(await boite.inbox("a")).not.toHaveProperty(
        "gristHistoryUnavailableCount",
      );
    } finally {
      await fermer();
    }
  }, 30000);
}

test("#1183 : la clôture écarte les modifications et les ajouts déjà traités, récents ou douteux", async () => {
  const { sql, ouvrir, commande, url, fermer } = await scenario();
  const ajout = (args: string[], code: 0 | 2 = 0) =>
    commande(args, code, "RH", url, "scripts/clore-ajout-grist.ts");
  const creer = (extra = {}) => ouvrir("a", extra, crypto.randomUUID(), true);
  try {
    await ouvrir();
    const reprise = await creer();
    await ajout(["--diagnostic"], 2);
    expect(
      await controlerModeGrist(sql, "services", "confirmation"),
    ).toBeNull();
    const { attentes } = await ajout(["--diagnostic"]);
    expect(attentes).toHaveLength(1);
    const [modification] = (await commande(["--diagnostic"])).attentes;
    await ajout(["--clore", modification.reference], 2);
    const accord = await creer();
    const recu = await creer();
    const trace = await creer();
    await sql`update approval_requests set decision='allow_once' where id=${accord}`;
    await sql`update approval_requests set result='{"content":"confidentiel"}' where id=${recu}`;
    await sql`insert into work_items(kind,key,payload,finished_at) values
      ('approval.resume',${reprise},${{ approvalId: trace }},now())`;
    await creer({ gristAddScope: null });
    const recente = {
      gristAddScope: {
        mode: "services",
        organizationId: "a".repeat(64),
        destinationId: "b".repeat(64),
      },
    };
    await creer(recente);
    // Retirer la preuve d’une carte récente ne recrée pas l’empreinte historique.
    const alteree = await creer(recente);
    await sql`update approval_requests set action=action-'gristAddScope' where id=${alteree}`;
    const avant = await sql`select * from approval_requests order by id`;
    expect(await ajout(["--diagnostic"])).toEqual({ attentes: [] });
    await ajout(["--clore", attentes[0].reference], 2);
    expect(await sql`select * from approval_requests order by id`).toEqual(
      avant,
    );
    expect(
      await sql`select * from audit_events where target_type='approval'`,
    ).toHaveLength(0);
  } finally {
    await fermer();
  }
}, 30000);
