// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2160) : le serveur s'arrête pendant une action que la personne vient d'autoriser. Au
 * retour, le fil le dit, une fois, avec l'action à vérifier. Le collègue IA n'entend plus que l'action
 * est en cours, et rien n'est refait.
 *
 * Réels : le serveur complet, sa base, sa file et la demande de validation. Joués : le modèle, et la
 * reprise tenue par le serveur arrêté, posée par le code de la file, bail de quinze minutes compris.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  APPROVED_IN_PROGRESS,
  RESUME_CUT_OFF_REASON,
} from "@openbot/shared/approval-outcomes";
import { eq } from "drizzle-orm";
import {
  actionAVerifier,
  RESUME_CUT_OFF_LINE,
  RESUME_LEASE_MS,
} from "../src/approvals/resume-sweep";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction } from "../src/approvals/types";
import { DEV_ACTOR } from "../src/auth/dev-actor";
import { createDatabase } from "../src/db/client";
import { workItems } from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL } from "./support/database";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  messages,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

const NOM = "copie-10.md";
const AVIS = `${RESUME_CUT_OFF_LINE} Action autorisée : déposer un fichier dans Fichiers, « ${NOM} ».`;

/** Ce que le modèle a lu, un corps de requête par appel. */
const lus: string[] = [];
const modele = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (new URL(request.url).pathname === "/v1/models")
      return Response.json({
        object: "list",
        data: [{ id: "albert-test", object: "model", owned_by: "test" }],
      });
    lus.push(await request.text());
    const morceau = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({
        id: "c",
        object: "chat.completion.chunk",
        created: 0,
        model: "albert-test",
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`;
    return new Response(
      `${morceau({ role: "assistant", content: "Vu." }, null)}${morceau({}, "stop")}data: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

let base: BootDatabase;
let database: ReturnType<typeof createDatabase>;
let serveur: RunningServer | undefined;
const demarrer = async () => {
  serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
  });
  return serveur;
};
const poster = (port: number, chemin: string, corps: unknown) =>
  fetch(`http://127.0.0.1:${port}${chemin}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream, application/json",
    },
    body: JSON.stringify(corps),
  });
const dire = async (port: number, threadId: string, liste: unknown[]) =>
  (
    await poster(port, `/api/copilotkit/agent/${BOT}/run`, {
      threadId,
      runId: randomUUID(),
      state: {},
      messages: liste,
      tools: [],
      context: [],
      forwardedProps: {},
    })
  ).text();

beforeAll(async () => {
  base = await createBootDatabase();
  database = createDatabase(base.url, TEST_POOL);
}, 90_000);
afterAll(async () => {
  await serveur?.stop();
  await database?.$client.end({ timeout: 5 });
  await base?.drop();
  modele.stop(true);
}, 30_000);

test("coupée pendant l'action autorisée : le fil le dit une fois, avec le document, et le collègue IA ne la croit plus en cours", async () => {
  const avant = await demarrer();
  const { channel } = (await (
    await poster(avant.port, "/api/channels", { agentIds: [BOT] })
  ).json()) as { channel: { threadId: string } };
  const fil = channel.threadId;
  const demande = { id: randomUUID(), role: "user", content: "Dépose tout." };
  await dire(avant.port, fil, [demande]);

  // La personne autorise le dépôt, la reprise le lance, et le serveur meurt pendant l'envoi. Une autre
  // carte du même message attend encore.
  const appel = `call_${randomUUID().slice(0, 8)}`;
  const args = { filename: NOM, content: "Texte" };
  const depots = createApprovalStore(database);
  const runId = randomUUID();
  const ouvrir = (toolCallId: string, args: object) =>
    depots.open(
      approvalAction({
        actorId: DEV_ACTOR.id,
        botId: BOT,
        toolRef: "lasuite-drive/upload_file",
        effect: "write",
        scope: "lasuite-drive",
        args,
        continuation: {
          runId,
          threadId: fil,
          toolCallId,
          toolName: "mcp__lasuite-drive__upload_file",
          args,
          messages: [],
          state: {},
          context: [],
          forwardedProps: {},
        },
      }),
    );
  const carte = await ouvrir(appel, args);
  const autre = await ouvrir(`call_${randomUUID().slice(0, 8)}`, {
    filename: "copie-11.md",
    content: "Texte",
  });
  await avant.tuer();
  await depots.decide(DEV_ACTOR.id, carte.id, "allow_once");
  const file = createWorkQueue(database);
  expect(
    await file.claim({
      kind: "approval.resume",
      owner: "serveur-arrete",
      leaseMs: RESUME_LEASE_MS,
    }),
  ).toHaveLength(1);
  expect(
    await depots.consume(DEV_ACTOR.id, carte.id, carte.action.actionDigest),
  ).toBe(true);

  const apres = await demarrer();
  const lire = async () => (await messages(apres.port, fil)).body;
  const fin = Date.now() + 20_000;
  while (!(await lire()).includes(AVIS)) {
    if (Date.now() > fin) throw new Error(`Aucun avis : ${await lire()}`);
    await Bun.sleep(200);
  }
  const [reprise] = await database
    .select()
    .from(workItems)
    .where(eq(workItems.key, carte.id));
  expect(reprise).toMatchObject({
    lastError: RESUME_CUT_OFF_REASON,
    attempts: 2,
  });

  // L'autre carte attend toujours, et la reprise coupée ne l'a pas répondue.
  expect(await depots.get(DEV_ACTOR.id, autre.id)).toMatchObject({
    status: "pending",
  });

  // « Continuez. », tout de suite : le navigateur renvoie l'appel resté sans réponse.
  lus.length = 0;
  await dire(apres.port, fil, [
    demande,
    {
      id: randomUUID(),
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: appel,
          type: "function",
          function: {
            name: "mcp__lasuite-drive__upload_file",
            arguments: JSON.stringify(args),
          },
        },
      ],
    },
    { id: randomUUID(), role: "user", content: "Continuez." },
  ]);
  const recu = lus.join("\n");
  expect(recu).toContain(JSON.stringify(RESUME_CUT_OFF_REASON).slice(1, -1));
  expect(recu).not.toContain(JSON.stringify(APPROVED_IN_PROGRESS).slice(1, -1));

  // Refusée, l'autre carte relance le tour : l'avis garde sa place, avant la réponse.
  await depots.decide(DEV_ACTOR.id, autre.id, "deny");
  const reponses = async () =>
    (JSON.parse(await lire()) as { messages: { content?: string }[] }).messages
      .map(({ content }) => content)
      .filter((content) => content === AVIS || content === "Vu.");
  const limite = Date.now() + 20_000;
  while ((await reponses()).length < 4) {
    if (Date.now() > limite) throw new Error(`Pas de suite : ${await lire()}`);
    await Bun.sleep(200);
  }
  expect(await reponses()).toEqual(["Vu.", AVIS, "Vu.", "Vu."]);

  // La boucle repasse, puis le serveur redémarre encore : l'avis reste seul.
  await apres.stop();
  const encore = await demarrer();
  await Bun.sleep(5_000);
  expect((await messages(encore.port, fil)).body.split(AVIS)).toHaveLength(2);
}, 180_000);

test("l'avis nomme l'action de la carte, et ne nomme rien après un refus", () => {
  const depot = (args: unknown, decision: "allow_once" | "deny") =>
    actionAVerifier({
      decision,
      action: {
        toolRef: "lasuite-drive/upload_file",
        scope: "lasuite-drive",
        args,
      } as never,
    });
  expect(depot({ filename: " bilan\n 2026.md " }, "allow_once")).toBe(
    " Action autorisée : déposer un fichier dans Fichiers, « bilan 2026.md ».",
  );
  expect(depot(null, "allow_once")).toBe(
    " Action autorisée : déposer un fichier dans Fichiers.",
  );
  expect(depot({ filename: "bilan.md" }, "deny")).toBe("");
});
