// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { createEnterpriseStore } from "../src/admin/settings-store";
import { controlerModeGrist } from "../src/approvals/bascule-grist";
import { createDatabase } from "../src/db/client";
import {
  createBootDatabase,
  SERVER_DIRECTORY,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

// De vraies entrées de file, immédiatement disponibles pendant les refus.
// Seule une demande sans décision reste ouverte lors d'un démarrage autorisé.
test("le serveur vérifie le mode Grist avant toute reprise, dans les deux sens", async () => {
  const base = await createBootDatabase();
  const modele = startFakeModel();
  const db = createDatabase(base.url, { max: 1 });
  const sql = db.$client;
  const mode = async () =>
    (
      await sql`select value from enterprise_settings where key = 'grist_approval_mode'`
    )[0]?.value;
  const etat = async () => [
    await sql`select * from enterprise_settings where key = 'grist_approval_mode'`,
    await sql`select * from approval_requests order by id`,
    await sql`select * from work_items where kind = 'approval.resume' order by key`,
  ];
  const lancer = (services: string) =>
    startServer({
      databaseUrl: base.url,
      modelPort: modele.port as number,
      extraEnv: { OPENBOT_SERVICES: services },
    });
  const refuser = async (services: string, raison: string) => {
    const avant = await etat();
    const erreur = await lancer(services).then(
      async (server) => {
        await server.stop();
        throw new Error("Démarrage autorisé à tort.");
      },
      (error: Error) => error.message,
    );
    expect(erreur).toContain("code de sortie : 78");
    expect(erreur).toContain("mode-grist-refuse");
    expect(erreur).toContain(raison);
    expect(erreur).not.toContain("confidentiel");
    expect(erreur).not.toContain("@atlas.test");
    expect(await etat()).toEqual(avant);
  };
  const confirmer = async (origine: string, code: number) => {
    const commande = Bun.spawn(
      ["bun", "--no-env-file", "scripts/confirmer-mode-grist.ts", origine],
      {
        cwd: SERVER_DIRECTORY,
        env: { PATH: process.env.PATH ?? "", DATABASE_URL: base.url },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const sortie = await new Response(commande.stderr).text();
    expect(await commande.exited, sortie).toBe(code);
    expect(sortie).not.toContain("confidentiel");
    return sortie;
  };
  try {
    await confirmer("services", 2);
    expect(await mode()).toBeUndefined();
    await sql`insert into users(id, email) values ('a','a@atlas.test'), ('b','b@atlas.test')`;
    await sql`insert into approval_requests(id, owner_user_id, run_id, tool_call_id, action_digest, action, status, decision, result) values
      ('ancienne','a','run','1','test','{"toolRef":"grist/update_records","args":"confidentiel"}','approved','allow_once',null),
      ('demande','b','run','2','test','{"toolRef":"grist/add_records"}','pending',null,null),
      ('recu','b','run','3','test','{"toolRef":"grist/update_records","gristOrganizationId":"finances"}','consumed','allow_once','{"content":"confidentiel"}')`;
    await sql`insert into work_items(kind,key,payload) values
      ('approval.resume','ancienne','{"approvalId":"ancienne"}'),
      ('approval.resume','recu','{"approvalId":"recu"}')`;
    await refuser("instance", "confirmez");
    await refuser("Finances", "confirmez");
    await confirmer("Finances", 2);
    expect(await mode()).toBeUndefined();
    const avant = await etat();
    await confirmer("services", 0);
    expect((await etat()).slice(1)).toEqual(avant.slice(1));
    expect(await mode()).toEqual({ mode: "services" });
    await confirmer("instance", 2);
    await refuser("instance", "Bascule Grist suspendue");

    // État de test distinct : aucune reprise à exécuter. Ne pas traiter les
    // anciennes cartes par cette méthode en exploitation.
    await sql`update work_items set finished_at = now() where kind = 'approval.resume'`;
    await sql`update approval_requests set status = 'completed' where id in ('ancienne','recu')`;
    const normal = await lancer("Finances,RH");
    try {
      expect(await confirmer("services", 2)).toContain("Un autre serveur");
      await createEnterpriseStore(db).setSetting("ssoRequired", false, "test");
      expect(await mode()).toEqual({ mode: "services" });
    } finally {
      await normal.stop();
    }
    await refuser("instance", "Bascule Grist suspendue");
    await sql`update approval_requests set status = 'denied', decision = 'deny' where id = 'demande'`;
    await (await lancer("instance")).stop();
    expect(await mode()).toEqual({ mode: "instance" });
    await sql`insert into approval_requests(id, owner_user_id, run_id, tool_call_id, action_digest, action, status)
      values ('instance','a','run','4','test','{"toolRef":"grist/update_records"}','pending')`;
    await refuser("RH", "Bascule Grist suspendue");
    await (await lancer("instance")).stop();
    await sql`update approval_requests set status = 'denied', decision = 'deny' where id = 'instance'`;
    await (await lancer("RH")).stop();
    expect(await mode()).toEqual({ mode: "services" });
    await sql`update enterprise_settings set value = '{"mode":"services","extra":"confidentiel"}' where key='grist_approval_mode'`;
    await refuser("RH", "illisible");
    expect(await confirmer("services", 2)).toContain("illisible");
  } finally {
    modele.stop(true);
    await db.$client.close();
    await base.drop();
  }
}, 240_000);

test("une base neuve enregistre le mode automatiquement et refuse ensuite tout marqueur invalide", async () => {
  const base = await createBootDatabase();
  const modele = startFakeModel();
  const db = createDatabase(base.url, { max: 1 });
  const sql = db.$client;
  try {
    const server = await startServer({
      databaseUrl: base.url,
      modelPort: modele.port as number,
    });
    try {
      const [ligne] =
        await sql`select value from enterprise_settings where key = 'grist_approval_mode'`;
      expect(ligne?.value).toEqual({ mode: "instance" });
    } finally {
      await server.stop();
    }
    for (const valeur of [
      '{"mode":"inconnu"}',
      '"instance"',
      '{"mode":true}',
      "null",
    ]) {
      await sql`update enterprise_settings set value = ${valeur}::text::jsonb where key = 'grist_approval_mode'`;
      expect(await controlerModeGrist(sql, "instance", "demarrage")).toContain(
        "illisible",
      );
      const [ligne] =
        await sql`select value from enterprise_settings where key = 'grist_approval_mode'`;
      expect(ligne?.value).toEqual(JSON.parse(valeur));
    }
  } finally {
    modele.stop(true);
    await db.$client.close();
    await base.drop();
  }
}, 120_000);
