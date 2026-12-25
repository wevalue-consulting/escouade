// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import { SQL } from "bun";
import { avecLeurJour } from "../src/channels/jour-des-messages";
import {
  type BootDatabase,
  createBootDatabase,
  type RunningServer,
  say,
  startServer,
} from "./support/serveur-complet";

/**
 * #2238 : dans une conversation reprise un autre jour, « demain » écrit la veille se compte depuis la
 * veille. Le vrai serveur, une base neuve, et un faux modèle qui garde ce qu'il reçoit. Un tour de la
 * veille est un tour d'aujourd'hui dont la date en base recule d'un jour.
 */
type Recu = { role: string; content: unknown }[];
let recus: Recu[] = [];
const modele = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(requete) {
    if (new URL(requete.url).pathname !== "/v1/chat/completions")
      return Response.json({ object: "list", data: [{ id: "albert-test" }] });
    const corps = (await requete.json()) as {
      messages: Recu;
      stream?: boolean;
    };
    if (corps.stream) recus.push(corps.messages);
    const morceau = (delta: unknown, fin: string | null = null) =>
      `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "albert-test", choices: [{ index: 0, delta, finish_reason: fin }] })}\n\n`;
    return corps.stream
      ? new Response(
          `${morceau({ role: "assistant", content: "Noté." })}${morceau({}, "stop")}data: [DONE]\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        )
      : Response.json({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Titre" },
              finish_reason: "stop",
            },
          ],
        });
  },
});
let base: BootDatabase;
let serveur: RunningServer;
let sql: SQL;

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
  });
}, 90_000);

afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
});

/** Ce que le modèle lit des messages de la personne, au dernier tour. */
const lus = () =>
  (recus.at(-1) ?? [])
    .filter(({ role }) => role === "user")
    .map(({ content }) =>
      typeof content === "string"
        ? content
        : (content as { text?: string }[]).map((p) => p.text ?? "").join("\n"),
    );

/** Un message de la personne, avec le fil relu en base, que le navigateur renvoie en entier. */
async function dire(fil: string, texte: string) {
  const [avant] =
    await sql`SELECT messages FROM local_threads WHERE id = ${fil}`;
  const { status } = await say(
    serveur.port,
    fil,
    texte,
    (avant?.messages as unknown[] | undefined) ?? [],
  );
  expect(status).toBe(200);
}

/** L'écriture d'un tour en base suit sa réponse. */
async function attendre(fil: string, tours: number) {
  const limite = Date.now() + 10_000;
  for (;;) {
    const [{ n }] =
      await sql`SELECT count(*)::int AS n FROM local_thread_runs WHERE thread_id = ${fil}`;
    if (n === tours) return;
    if (Date.now() > limite) throw new Error(`${n} tours écrits sur ${tours}`);
    await Bun.sleep(50);
  }
}

test("reprise le lendemain : le message de la veille porte son jour, la demande du jour n'en porte pas, et la conversation gardée ne change pas", async () => {
  const fil = `t-${randomUUID()}`;
  recus = [];
  await dire(fil, "Je transmets la grille demain.");
  await attendre(fil, 1);
  await dire(fil, "Et le budget dans deux semaines.");
  await attendre(fil, 2);
  // Le même jour, rien n'est ajouté.
  expect(lus().join("\n")).not.toContain("[sent on");
  await sql`UPDATE local_thread_runs SET created_at = created_at - interval '1 day' WHERE thread_id = ${fil}`;
  await dire(fil, "Inscris ces échéances.");
  await attendre(fil, 3);
  const [veille, suite, demande] = lus();
  const jour = (
    await sql`SELECT min(created_at) AS m FROM local_thread_runs WHERE thread_id = ${fil}`
  )[0].m as Date;
  const iso = jour.toISOString().slice(0, 10);
  expect(veille).toMatch(
    new RegExp(
      `^\\[sent on [A-Z][a-z]+day ${iso}, not today: a word such as "tomorrow" [^\\]]+\\]\\n\\nJe transmets la grille demain\\.$`,
    ),
  );
  expect(suite).toMatch(
    new RegExp(
      `^\\[sent on [A-Z][a-z]+day ${iso}, not today\\]\\n\\nEt le budget dans deux semaines\\.$`,
    ),
  );
  expect(demande).toBe("Inscris ces échéances.");
  const [garde] =
    await sql`SELECT messages::text AS m FROM local_threads WHERE id = ${fil}`;
  expect(garde.m).toContain("Je transmets la grille demain.");
  expect(garde.m).not.toContain("[sent on");
}, 60_000);

describe("le jour devant chaque message", () => {
  // 23 h 30 UTC le 24 : déjà le 25 à Paris.
  const tard = new Date("2026-12-24T23:30:00Z");
  const maintenant = new Date("2026-12-25T09:00:00Z");
  const message = (id: string, content: Message["content"], role = "user") =>
    ({ id, role, content }) as Message;

  test("le jour est celui du fuseau de la personne", () => {
    const fil = [message("a", "demain")];
    const moments = new Map([["a", tard]]);
    expect(avecLeurJour(fil, moments, maintenant, "Europe/Paris")).toEqual(fil);
    expect(avecLeurJour(fil, moments, maintenant)[0]?.content).toStartWith(
      "[sent on Thursday 2026-12-24, not today: ",
    );
  });

  test("une pièce jointe garde ses parties ; une réponse et un message sans moment connu ne changent pas", () => {
    const parties = [{ type: "text", text: "demain" }] as Message["content"];
    const fil = [
      message("a", parties),
      message("b", "Noté.", "assistant"),
      message("c", "demain"),
    ];
    const vus = avecLeurJour(
      fil,
      new Map([
        ["a", tard],
        ["b", tard],
      ]),
      maintenant,
    );
    expect(vus[0]?.content).toEqual([
      { type: "text", text: expect.stringContaining("Thursday 2026-12-24") },
      { type: "text", text: "demain" },
    ] as never);
    expect(vus.slice(1)).toEqual(fil.slice(1));
  });
});
