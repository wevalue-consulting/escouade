// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #2202 : un travail fini, page fermée, se voit au retour. Le vrai serveur, la vraie route des tours du
 * navigateur, un faux modèle. Aucune page n'est là pour rapporter quoi que ce soit.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { TOUR_ARRETE, TOUR_EN_ECHEC } from "@openbot/shared/apercu-du-tour";
import { APERCU_NON_PARTAGE } from "@openbot/shared/conversation-title";
import { SQL } from "bun";
import {
  createApercuDuTour,
  titreDuHtml,
} from "../src/channels/apercu-du-tour";
import { createDatabase } from "../src/db/client";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

const ici = process.env.TEST_DATABASE_URL ? test : test.skip;

let base: BootDatabase;
let serveur: RunningServer;
let modele: ReturnType<typeof Bun.serve>;
let sql: SQL;

/** Un composant du registre, que la page offre au modèle comme un outil. */
const DESSIN = "dessinDEssai";

const morceau = (delta: object, fin: string | null = null) =>
  `data: ${JSON.stringify({
    id: "c",
    object: "chat.completion.chunk",
    created: 0,
    model: "albert-test",
    choices: [{ index: 0, delta, finish_reason: fin }],
  })}\n\n`;

beforeAll(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  modele = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      const corps = (await request.json()) as {
        messages: { role: string; content: unknown }[];
      };
      const demande = JSON.stringify(
        corps.messages.findLast(({ role }) => role === "user")?.content ?? "",
      );
      if (demande.includes("PANNE"))
        return Response.json({ error: { message: "panne" } }, { status: 400 });
      if (demande.includes("DESSIN"))
        return new Response(
          morceau({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "appel-1",
                type: "function",
                function: { name: DESSIN, arguments: "{}" },
              },
            ],
          }) +
            morceau({}, "tool_calls") +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      const lent = demande.includes("LENT");
      return new Response(
        new ReadableStream({
          async start(flux) {
            const dire = (texte: string) =>
              flux.enqueue(new TextEncoder().encode(texte));
            try {
              dire(morceau({ role: "assistant", content: "Je commence. " }));
              await Bun.sleep(lent ? 20_000 : 600);
              dire(morceau({ content: "**Les vingt documents** sont prêts." }));
              dire(morceau({}, "stop"));
              dire("data: [DONE]\n\n");
              flux.close();
            } catch {
              // Le tour a été arrêté : le serveur ne lit plus.
            }
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  base = await createBootDatabase();
  serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
  });
  sql = new SQL(base.url);
}, 120_000);

afterAll(async () => {
  await sql?.end();
  await serveur?.stop();
  modele?.stop(true);
  await base?.drop();
});

const api = async (methode: string, chemin: string, corps?: unknown) => {
  const reponse = await fetch(`http://127.0.0.1:${serveur.port}${chemin}`, {
    method: methode,
    headers: {
      "content-type": "application/json",
      origin: `http://127.0.0.1:${serveur.port}`,
    },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });
  const texte = await reponse.text();
  return {
    status: reponse.status,
    corps: texte ? JSON.parse(texte) : undefined,
  };
};

/** Une conversation, et la demande telle que la page la rapporte au départ du tour. */
async function conversation(demande: string) {
  const creee = await api("POST", "/api/channels", { agentIds: [BOT] });
  const { id, threadId } = creee.corps.channel ?? creee.corps;
  await api("POST", `/api/channels/${id}/activity`, {
    text: demande,
    agentId: null,
    at: new Date().toISOString(),
  });
  return { id: id as string, threadId: threadId as string };
}

/** Lance le tour comme la page, puis ferme la page dès les premiers mots. */
async function lancerPuisFermer(threadId: string, demande: string) {
  const page = new AbortController();
  const reponse = await fetch(
    `http://127.0.0.1:${serveur.port}/api/copilotkit/agent/${BOT}/run`,
    {
      method: "POST",
      signal: page.signal,
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId: randomUUID(),
        state: {},
        messages: [{ id: randomUUID(), role: "user", content: demande }],
        tools: [
          {
            name: DESSIN,
            description: "Dessine un graphique.",
            parameters: { type: "object", properties: {} },
          },
        ],
        context: [],
        forwardedProps: {},
      }),
    },
  );
  await reponse.body?.getReader().read();
  page.abort();
}

const ligne = async (id: string) => {
  const [lu] = await sql`
    select c.last_message as texte, c.last_message_agent_id as agent,
      (c.last_message_agent_id is not null
        and (m.last_read_at is null or c.last_message_at > m.last_read_at)) as non_lu
    from channels c join channel_memberships m on m.channel_id = c.id
    where c.id = ${id}`;
  return lu as { texte: string; agent: string | null; non_lu: boolean };
};

async function attendre(id: string, texte: string) {
  const limite = Date.now() + 15_000;
  while ((await ligne(id)).texte !== texte) {
    if (Date.now() > limite) throw new Error(JSON.stringify(await ligne(id)));
    await Bun.sleep(50);
  }
  return ligne(id);
}

test("le titre d'une interface dessinée se lit dans son texte, comme sur la page", () => {
  expect(
    titreDuHtml(
      "<title>P</title><div><h2>Budget <b>du</b> mois &amp; suite</h2><h1>x</h1></div>",
    ),
  ).toBe("Budget du mois & suite");
  expect(titreDuHtml("<title>Page</title><h2> </h2><p>a</p>")).toBe("Page");
  expect(titreDuHtml("<p>rien</p>")).toBeNull();
  expect(titreDuHtml("")).toBeNull();
});

const PRETS = "Je commence. Les vingt documents sont prêts.";

ici(
  "page fermée : l'aperçu dit la réponse, et la conversation est non lue",
  async () => {
    const { id, threadId } = await conversation("Mettez à jour les vingt.");
    expect(await ligne(id)).toMatchObject({ agent: null, non_lu: false });
    await lancerPuisFermer(threadId, "Mettez à jour les vingt.");
    expect(await attendre(id, PRETS)).toEqual({
      texte: PRETS,
      agent: BOT,
      non_lu: true,
    });
    const { corps } = await api("GET", "/api/bots/attention");
    expect(corps.bots).toContainEqual(
      expect.objectContaining({ agentId: BOT, unread: 1 }),
    );
    // Lue, elle le reste : une page d'avant la mise à jour qui rapporte la réponse ne la rallume pas.
    await api("PUT", `/api/channels/${id}/read`);
    const rapport = await api("POST", `/api/channels/${id}/activity`, {
      text: "Autre texte",
      agentId: BOT,
      at: new Date().toISOString(),
    });
    expect(rapport.status).toBe(204);
    expect(await ligne(id)).toEqual({
      texte: PRETS,
      agent: BOT,
      non_lu: false,
    });
  },
  60_000,
);

ici(
  "une réponse seulement dessinée se dit par le titre du composant",
  async () => {
    await sql`insert into components (name, title, kind, draft_description)
      values (${DESSIN}, 'Graphique du mois', 'chart', 'x')`;
    const { id, threadId } = await conversation("DESSIN");
    await lancerPuisFermer(threadId, "DESSIN");
    expect(await attendre(id, "Graphique du mois")).toMatchObject({
      agent: BOT,
      non_lu: true,
    });
  },
  60_000,
);

ici(
  "après un appel rendu par le navigateur, seule la suite se dit ; un tour muet n'écrit rien",
  async () => {
    const { id, threadId } = await conversation("Envoyez la réponse.");
    const [{ user_id: ownerId }] =
      await sql`select user_id from channel_threads where thread_id = ${threadId}`;
    const database = createDatabase(base.url);
    try {
      const ecrits: { id: string; text: string; at: Date; tour?: string }[] =
        [];
      const dire = createApercuDuTour({
        database,
        channels: {
          recordActivity: async (_, canal, { text, at }, source) => {
            ecrits.push({ id: canal, text, at, tour: source?.tour });
          },
        },
        actorFor: async () => ({ id: ownerId }) as never,
      });
      const avant = { id: "a", role: "assistant", content: "Je regarde." };
      const tour = {
        threadId,
        runId: "r1",
        ownerId,
        agentId: BOT,
        messages: [avant] as never[],
        fini: new Date("2026-12-24T10:00:00.000Z"),
        recus: new Set(["a"]),
        arrete: false,
        enEchec: false,
      };
      await dire(tour);
      expect(ecrits).toEqual([]);
      await dire({
        ...tour,
        messages: [
          avant,
          { id: "b", role: "assistant", content: "Envoyée." },
        ] as never[],
      });
      // La conversation d'une autre personne n'est jamais trouvée par ce tour.
      await dire({ ...tour, ownerId: randomUUID(), arrete: true });
      expect(ecrits).toEqual([
        { id, text: "Envoyée.", at: tour.fini, tour: "r1" },
      ]);
    } finally {
      await database.$client.close?.();
    }
  },
  60_000,
);

ici(
  "un travail en échec dit qu'il s'est arrêté, pas la demande",
  async () => {
    const { id, threadId } = await conversation("PANNE");
    await lancerPuisFermer(threadId, "PANNE");
    expect(await attendre(id, TOUR_EN_ECHEC)).toMatchObject({
      agent: BOT,
      non_lu: true,
    });
  },
  60_000,
);

ici(
  "un travail arrêté le dit, même avec un début de réponse",
  async () => {
    const { id, threadId } = await conversation("LENT");
    await lancerPuisFermer(threadId, "LENT");
    await Bun.sleep(500);
    const arret = await api(
      "POST",
      `/api/copilotkit/agent/${BOT}/stop/${threadId}`,
      {},
    );
    expect(arret.status).toBe(200);
    expect(await attendre(id, TOUR_ARRETE)).toMatchObject({ agent: BOT });
  },
  60_000,
);

ici(
  "à plusieurs, l'aperçu ne montre pas une réponse que l'autre ne peut pas lire",
  async () => {
    const { id, threadId } = await conversation("À deux");
    const autre = randomUUID();
    await sql`insert into users (id, name, email) values (${autre}, 'Autre', ${`${autre}@exemple.fr`})`;
    await sql`insert into channel_memberships (channel_id, user_id) values (${id}, ${autre})`;
    await lancerPuisFermer(threadId, "À deux");
    await attendre(id, APERCU_NON_PARTAGE);
    const lignes =
      await sql`select last_read_at from channel_memberships where channel_id = ${id}`;
    expect(lignes).toHaveLength(2);
  },
  60_000,
);
