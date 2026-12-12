// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { GRIST_ADD, GRIST_UPDATE } from "@openbot/shared/grist-update";
import { sql } from "drizzle-orm";
import { type ApprovalAction, approvalAction } from "../src/approvals/types";
import {
  createAuditStore,
  DEPLOYMENT_INITIATOR,
  recordAuditEvent,
} from "../src/audit";
import { createDatabase, type Database } from "../src/db/client";
import { declareServices } from "../src/identity/service-declaration";
import { writePlan } from "../src/plugins/grist";
import { VERROU_INSTANCE } from "../src/verrou-instance";

type Outil = typeof GRIST_ADD | typeof GRIST_UPDATE;

async function examiner(
  database: Database,
  base: string,
  services: string[],
  outil: Outil,
  reference?: string,
) {
  const ajout = outil === GRIST_ADD;
  const motif = ajout
    ? "L’exploitant a clos cette ancienne demande Grist sans décision de la personne. Aucun ajout envoyé."
    : "L’exploitant a clos cette ancienne demande Grist sans décision de la personne. Aucune modification envoyée.";
  const origine = services.length ? "services" : "instance";
  if (!ajout && origine !== "services") throw new Error();
  return database.transaction(async (tx) => {
    if (!reference)
      await tx.execute(
        sql`set transaction isolation level repeatable read, read only`,
      );
    else await tx.execute(sql`set transaction isolation level read committed`);
    await tx.execute(sql`set local statement_timeout = '15s'`);
    await tx.execute(sql`set local row_security = off`);
    // Ne jamais substituer public à un schéma personnalisé de l’application.
    const [schemas] = await tx.execute(
      sql`select pg_catalog.current_schemas(true) as actifs`,
    );
    if (
      !Array.isArray(schemas?.actifs) ||
      schemas.actifs.length !== 2 ||
      schemas.actifs[0] !== "pg_catalog" ||
      schemas.actifs[1] !== "public"
    )
      throw new Error();
    await tx.execute(sql`set local time zone 'UTC'`);
    const [instance] = await tx.execute(sql`
      select current_database()::text = ${base} and not pg_is_in_recovery()
        and pg_try_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4, ${VERROU_INSTANCE.cle2}::int4) as arret
    `);
    if (instance?.arret !== true) throw new Error();

    // Le verrou du serveur ne couvre pas les traitements isolés. Refuser
    // toute écriture concurrente dès la relecture et jusqu’au journal inclus.
    if (reference)
      await tx.execute(sql`
      lock table enterprise_settings, approval_requests, approval_conversation_grants,
        work_items, routine_runs, responsibility_runs, group_messages, audit_events
      in exclusive mode nowait
    `);
    const [mode] = await tx.execute(sql`
      select 1 from enterprise_settings where key = 'grist_approval_mode'
        and value = jsonb_build_object('mode', ${origine}::text)
        and isfinite(updated_at) and updated_at <= now()
    `);
    if (!mode) throw new Error();

    // #1183. Une ancienne demande d’ajout peut être postérieure à la
    // confirmation du mode. Depuis #1188, l’empreinte porte aussi sur la
    // destination. Enlever cette preuve invalide donc l’empreinte.
    // #1167. Une modification sans organisation peut être légitime en mode
    // instance. Ne retenir que celles d’avant la confirmation des services.
    const ancienne = ajout
      ? sql`a.created_at < now()
        and a.action @> '{"toolRef":"grist/add_records","effect":"write","scope":"grist",
          "target":{"serverId":"grist","toolName":"add_records","effect":"write"},
          "continuation":{"toolName":"mcp__grist__add_records"},"policy":{"behaviour":"ask"}}'
        and not (a.action ? 'gristAddScope')
        and a.action #> '{continuation,args}' = a.action->'args'
        and (a.action->'args') - array['docId','tableId','columns','rows'] = '{}'::jsonb`
      : sql`a.created_at < m.updated_at
        and a.action @> '{"toolRef":"grist/update_records","effect":"write","scope":"grist",
          "target":{"serverId":"grist","toolName":"update_records","effect":"write"},
          "continuation":{"toolName":"mcp__grist__update_records"},"policy":{"behaviour":"ask"}}'
        and a.action #>> '{args,verification,perimetre}' ~ '^[0-9a-f]{64}$'
        and jsonb_typeof(a.action #> '{args,verification,perimetre}') = 'string'
        and jsonb_typeof(a.action #> '{args,verification,cellules,0}') = 'object'
        and jsonb_typeof(a.action #> '{args,updates,0}') = 'object'
        and a.action #> '{args,updates,1}' is null`;

    // Ne jamais afficher un identifiant issu de la base. Lier la référence
    // à cette base, à cette confirmation et à la carte entière, y compris
    // sa continuation, sans charger les messages du fil pour le diagnostic.
    const lignes = await tx.execute(sql`
      select a.id, to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as date,
        encode(sha256(convert_to(jsonb_build_array(current_database(),
          (select oid from pg_database where datname = current_database()),
          ${JSON.stringify(services)}::text, m.updated_at, m.xmin, a.xmin, a)::text, 'UTF8')), 'hex') as reference,
        jsonb_set(a.action, '{continuation}', jsonb_build_object(
          'runId', a.run_id, 'toolCallId', a.tool_call_id, 'threadId', a.action->'threadId')) as action
      from approval_requests a join enterprise_settings m on m.key = 'grist_approval_mode'
      where a.status = 'pending' and a.decision is null and a.decided_at is null
        and a.consumed_at is null and a.result is null and a.completed_at is null
        and isfinite(a.created_at)
        and a.id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        and ${ancienne}
        and not (a.action ?| array['gristOrganizationId','gristInstance','gristClosedByOperator','accordUtilisePar','actionRetenue'])
        and a.action->'actorId' = to_jsonb(a.owner_user_id)
        and a.action->'runId' = to_jsonb(a.run_id)
        and a.action->'toolCallId' = to_jsonb(a.tool_call_id)
        and a.action->'actionDigest' = to_jsonb(a.action_digest)
        and a.action #> '{continuation,runId}' = to_jsonb(a.run_id)
        and a.action #> '{continuation,toolCallId}' = to_jsonb(a.tool_call_id)
        and a.action #> '{continuation,threadId}' = a.action->'threadId'
        and jsonb_typeof(a.action->'threadId') = 'string'
        and jsonb_typeof(a.action #> '{args,columns,0}') = 'string'
        and jsonb_typeof(a.action #> '{args,tableId}') = 'string'
        and jsonb_typeof(a.action #> '{args,docId}') = 'string'
        and not exists (select from approval_requests autre
          where autre.action #>> '{actionRetenue,approvalId}' = a.id)
        and not exists (select from work_items where kind = 'approval.resume'
          and (key = a.id or payload->>'approvalId' = a.id))
        and not exists (select from approval_conversation_grants where approval_id = a.id)
        and not exists (select from audit_events where target_type = 'approval' and target_id = a.id)
        and not exists (select from routine_runs where waiting->>'approvalId' = a.id)
        and not exists (select from responsibility_runs where waiting->>'approvalId' = a.id)
        and not exists (select from group_messages where details->>'approvalId' = a.id)
      order by a.created_at, a.id
    `);
    const eligibles = lignes.filter((ligne) => {
      const action = ligne.action as ApprovalAction;
      try {
        // Vérification locale de la forme des lignes, sans connexion Grist.
        if (ajout)
          writePlan("add_records", action.args as Record<string, unknown>);
        return approvalAction(action).actionDigest === action.actionDigest;
      } catch {
        return false;
      }
    });
    if (!reference)
      return {
        attentes: eligibles.map(({ date, reference }) => ({ date, reference })),
      };

    const choix = eligibles.filter((ligne) => ligne.reference === reference);
    const id = choix[0]?.id;
    if (choix.length !== 1 || typeof id !== "string") throw new Error();
    const fermees = await tx.execute(sql`
      update approval_requests set status = 'completed', completed_at = now(),
        action = action || '{"gristClosedByOperator":true}'::jsonb,
        result = jsonb_build_object('content', ${motif}::text, 'error', ${motif}::text)
      where id = ${id} and status = 'pending' and decision is null and decided_at is null
        and consumed_at is null and result is null and completed_at is null
      returning action->'gristClosedByOperator' = 'true'::jsonb as masquee
    `);
    if (fermees.length !== 1 || fermees[0]?.masquee !== true) throw new Error();
    await recordAuditEvent(createAuditStore(tx as unknown as Database), {
      eventType: "approval.withdrawn",
      targetType: "approval",
      targetId: id,
      initiator: DEPLOYMENT_INITIATOR,
      payload: { reason: motif, tool: outil, reference },
    });
    const [trace] = await tx.execute(sql`
      select 1 from audit_events where target_type = 'approval' and target_id = ${id}
        and event_type = 'approval.withdrawn' and initiator_kind = 'deployment'
        and actor_user_id is null
    `);
    if (!trace) throw new Error();
    return { cloturee: reference };
  });
}

async function lancer(outil: Outil) {
  const [, , commande, reference] = process.argv;
  if (
    !(
      (commande === "--diagnostic" && process.argv.length === 3) ||
      (commande === "--clore" &&
        process.argv.length === 4 &&
        reference &&
        /^[a-f0-9]{64}$/.test(reference))
    )
  )
    throw new Error();
  const url = process.env.DATABASE_URL?.trim();
  const services = declareServices(process.env.OPENBOT_SERVICES, false).sort();
  if (!url) throw new Error();
  const adresse = new URL(url);
  const base = decodeURIComponent(adresse.pathname.slice(1));
  if (!base || !/^postgres(ql)?:$/.test(adresse.protocol)) throw new Error();
  const db = createDatabase(url, { max: 1 });
  try {
    return await examiner(db, base, services, outil, reference);
  } finally {
    await db.$client.end({ timeout: 5 });
  }
}

export async function cloreAttenteGrist(outil: Outil) {
  try {
    console.log(JSON.stringify(await lancer(outil)));
  } catch {
    // Une erreur SQL ou un argument invalide peut contenir des données privées.
    console.error(
      "Contrôle de clôture Grist impossible. Gardez les traitements arrêtés. Vérifiez la base principale, les droits et le mode d’origine, puis refaites --diagnostic (docs/grist.md).",
    );
    process.exitCode = 2;
  }
}

if (import.meta.main) await cloreAttenteGrist(GRIST_UPDATE);
