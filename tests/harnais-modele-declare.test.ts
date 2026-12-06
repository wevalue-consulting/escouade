// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { join } from "node:path";

/*
 * Escouade (#352), restes de la PR 320 : la porte des modèles ne lit le modèle d'un collègue IA
 * distant qu'à deux endroits de son flux, dont l'usage qu'il déclare à la fin de son tour (AG-UI).
 * Les deux harnais livrés n'y déclaraient rien : liste activée, chacun de leurs tours lancés depuis
 * le navigateur était compté hors liste. Leur vrai point d'entrée tourne ici, devant un faux
 * `/v1/chat/completions` sur la boucle locale, et déclare son modèle, tour fini ou en erreur.
 */

/** Un faux fournisseur compatible OpenAI : une réponse en flux, ou un refus quand `refuse` est vrai. */
function fauxFournisseur() {
  const etat = { refuse: false };
  const serveur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/chat/completions"))
        return new Response("Not found.", { status: 404 });
      if (etat.refuse)
        return Response.json(
          { error: { message: "The model is unavailable." } },
          { status: 400 },
        );
      const morceau = {
        id: "c",
        object: "chat.completion.chunk",
        created: 0,
        model: "gpt-5.5",
        choices: [
          { index: 0, delta: { content: "Bonjour." }, finish_reason: null },
        ],
      };
      const fin = {
        ...morceau,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      };
      return new Response(
        `data: ${JSON.stringify(morceau)}\n\ndata: ${JSON.stringify(fin)}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { serveur, etat };
}

/** Un port où rien n'écoute, pris au système puis rendu. */
function portLibre(): number {
  const sonde = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(),
  });
  const port = sonde.port;
  sonde.stop(true);
  return port;
}

/** Le dernier événement d'un tour lancé sur `/ag-ui`, comme le serveur l'appelle. */
async function finDuTour(base: string, runId: string) {
  const reponse = await fetch(`${base}/ag-ui`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-openbot-agent-token": "jeton-de-test",
    },
    body: JSON.stringify({
      threadId: "t",
      runId,
      messages: [{ id: "m", role: "user", content: "Bonjour ?" }],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    }),
  });
  const evenements = (await reponse.text())
    .split("\n")
    .filter((ligne) => ligne.startsWith("data: "))
    .map((ligne) => JSON.parse(ligne.slice(6)) as Record<string, unknown>);
  return evenements.at(-1);
}

async function verifierLeModeleDeclare(
  dossier: "agent-bot" | "agent-langgraph",
) {
  const { serveur, etat } = fauxFournisseur();
  const port = portLibre();
  const harnais = Bun.spawn(
    ["bun", join(import.meta.dir, "..", dossier, "src", "index.ts")],
    {
      // Chaque variable que le `.env` du dépôt pourrait apporter est nommée : bun le charge.
      env: {
        PATH: process.env.PATH ?? "",
        PORT: String(port),
        MANAGED_AGENT_TOKEN: "jeton-de-test",
        BOT_PROVIDER: "openai",
        BOT_MODEL: "gpt-5.5",
        BOT_RESPONSES_API: "false",
        BOT_REASONING_EFFORT: "",
        OPENAI_API_KEY: "sk-test",
        OPENAI_BASE_URL: `http://127.0.0.1:${serveur.port}/v1`,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  try {
    const base = `http://127.0.0.1:${port}`;
    for (let essai = 0; ; essai++) {
      const pret = await fetch(`${base}/health`).catch(() => null);
      if (pret?.ok) break;
      if (essai > 200)
        throw new Error(
          `${dossier} n'a pas démarré : ${await new Response(harnais.stderr).text()}`,
        );
      await Bun.sleep(50);
    }
    const declare = [{ provider: "openai", model: "gpt-5.5" }];
    expect(await finDuTour(base, "r-fini")).toMatchObject({
      type: "RUN_FINISHED",
      usage: declare,
    });
    etat.refuse = true;
    expect(await finDuTour(base, "r-erreur")).toMatchObject({
      type: "RUN_ERROR",
      usage: declare,
    });
  } finally {
    harnais.kill();
    await harnais.exited;
    serveur.stop(true);
  }
}

test("agent-bot déclare le modèle sur lequel il répond, à la fin de chaque tour", async () => {
  await verifierLeModeleDeclare("agent-bot");
}, 30_000);

test("agent-langgraph déclare le modèle sur lequel il répond, à la fin de chaque tour", async () => {
  await verifierLeModeleDeclare("agent-langgraph");
}, 30_000);
