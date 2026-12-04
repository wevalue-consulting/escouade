// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { CONSIGNES } from "../src/apprentissage/modele";
import { createDatabase } from "../src/db/client";
import {
  apprentissageAnalyses,
  apprentissagePropositions,
  apprentissageReglages,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  localThreads,
  users,
} from "../src/db/schema";
import { isLoopback } from "./support/boucle-locale";
import {
  type RefusingProxy,
  startRefusingProxy,
} from "./support/proxy-refusant";
import {
  type BootDatabase,
  createBootDatabase,
  startServer,
} from "./support/serveur-complet";

/**
 * L'apprentissage branché (#61) : une analyse complète dans le serveur complet, sans autre
 * destination que le modèle configuré (`docs/souverainete/apprentissage.md`, section 12).
 *
 * Le harnais de #33 (`egress-copilotkit.integration.test.ts`) : le serveur tourne en sous-processus
 * sous `support/egress-recorder.ts`, qui note et refuse toute connexion hors de la boucle locale, et
 * les voies que ce préchargement ne remplace pas passent par `support/proxy-refusant.ts`. Ici, la base
 * porte avant le démarrage une conversation privée et terminée d'une personne qui a activé
 * l'apprentissage. La première passe de la boucle (`apprentissage/cablage.ts`) l'offre, la prend et
 * l'analyse : un appel au faux modèle, sur la boucle locale, et rien d'autre.
 */

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-apprentissage-"));
const RECORDER = fileURLToPath(
  new URL("./support/egress-recorder.ts", import.meta.url),
);

const PERSONNE = "user_egress_apprentissage";
const FIL = "thread_egress_apprentissage";
const CANAL = "channel_egress_apprentissage";

/** Ce que le faux modèle a reçu : les analyses, reconnues à leurs consignes, et le reste. */
const recus: { chemin: string; analyse: boolean }[] = [];

/**
 * Un faux fournisseur compatible OpenAI : la liste des modèles, une conversation en flux, et l'appel
 * de l'analyse, sans flux, qui attend du JSON et un `usage`.
 */
function startFakeModel(): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const chemin = new URL(request.url).pathname;
      if (request.method === "GET" && chemin === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      if (request.method !== "POST" || chemin !== "/v1/chat/completions")
        return new Response(null, { status: 404 });
      const corps = (await request.json()) as {
        stream?: boolean;
        messages: { role: string; content: unknown }[];
      };
      const analyse = corps.messages[0]?.content === CONSIGNES;
      recus.push({ chemin, analyse });
      if (corps.stream)
        return new Response("data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        });
      return Response.json({
        id: "chatcmpl-analyse",
        object: "chat.completion",
        model: "albert-test",
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: JSON.stringify({
                proposition: {
                  titre: "Préparer un atelier de cadrage",
                  resume: "Une méthode pour cadrer un atelier.",
                  consignes:
                    "1. Fixe l'objectif de {organisation}. 2. Liste les participants. 3. Prépare trois questions.",
                  commande: "atelier-de-cadrage",
                },
              }),
            },
          },
        ],
        usage: { prompt_tokens: 5_000, completion_tokens: 200 },
      });
    },
  });
}

let model: ReturnType<typeof Bun.serve>;
let database: BootDatabase;
let proxy: RefusingProxy;

beforeAll(async () => {
  model = startFakeModel();
  proxy = startRefusingProxy();
  database = await createBootDatabase();
  const base = createDatabase(database.url, { max: 1 });
  try {
    const ilYA = (ms: number) => new Date(Date.now() - ms);
    const phrase = (n: number) =>
      `Message ${n} : je prépare un atelier de cadrage avec une équipe et je veux une méthode claire, avec un objectif, des participants et des questions précises pour la séance.`;
    await base.insert(users).values({
      id: PERSONNE,
      email: "personne@egress.test",
      name: "Personne",
    });
    await base.insert(apprentissageReglages).values({
      userId: PERSONNE,
      actif: true,
      actifDepuis: ilYA(24 * 60 * 60_000),
    });
    await base
      .insert(channels)
      .values({ id: CANAL, name: "Atelier", description: "" });
    await base
      .insert(channelMemberships)
      .values({ channelId: CANAL, userId: PERSONNE });
    await base
      .insert(intelligenceChannelMappings)
      .values({ userId: PERSONNE, channelId: CANAL, threadId: FIL });
    await base.insert(localThreads).values({
      id: FIL,
      ownerId: PERSONNE,
      agentId: "general-assistant",
      messages: [
        { id: "m1", role: "user", content: phrase(1) },
        { id: "m2", role: "assistant", content: "Voici une proposition." },
        { id: "m3", role: "user", content: phrase(2) },
        { id: "m4", role: "assistant", content: "Je complète." },
        { id: "m5", role: "user", content: phrase(3) },
      ],
      createdAt: ilYA(3 * 60 * 60_000),
      updatedAt: ilYA(2 * 60 * 60_000),
    });
  } finally {
    await base.$client.close();
  }
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  proxy?.stop();
  await database?.drop();
  rmSync(RELEVE, { recursive: true, force: true });
});

/** Une connexion (`host`) ou un processus lancé (`command`). */
type Entry = { api: string; host?: string; command?: string };

function entries(log: string): Entry[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

async function analysesNotees() {
  const base = createDatabase(database.url, { max: 1 });
  try {
    return await base
      .select()
      .from(apprentissageAnalyses)
      .where(eq(apprentissageAnalyses.userId, PERSONNE));
  } finally {
    await base.$client.close();
  }
}

describe("l'apprentissage branché", () => {
  test("une analyse complète dans le serveur : un appel au modèle configuré, rien hors de la boucle locale", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      preload: RECORDER,
      extraEnv: {
        APPRENTISSAGE_INACTIVITE_MINUTES: "60",
        ...proxy.env,
        ESCOUADE_EGRESS_LOG: log,
      },
    });
    let notees: Awaited<ReturnType<typeof analysesNotees>> = [];
    try {
      // La première passe part cinq secondes après le démarrage ; une minute au plus.
      const limite = Date.now() + 60_000;
      while (notees.length === 0 && Date.now() < limite) {
        await Bun.sleep(500);
        notees = await analysesNotees();
      }
    } finally {
      await server.stop();
    }

    // Ce que le serveur a tenté, d'abord : une destination nouvelle est nommée avant tout le reste.
    const vues: Entry[] = [...entries(log), ...proxy.attempts.slice(from)];
    const connexions = vues.filter((entry) => entry.command === undefined);
    expect(connexions.filter((entry) => !isLoopback(entry.host ?? ""))).toEqual(
      [],
    );
    expect(vues.filter((entry) => entry.command !== undefined)).toEqual([]);
    // Le relevé a bien tourné : il a vu l'appel au faux modèle.
    expect(connexions).toContainEqual({ api: "fetch", host: "127.0.0.1" });

    expect(recus.filter((recu) => recu.analyse)).toEqual([
      { chemin: "/v1/chat/completions", analyse: true },
    ]);
    expect(notees.map((analyse) => analyse.issue)).toEqual(["proposee"]);
    expect(notees[0]?.jetonsEntree).toBe(5_000);
    expect(notees[0]?.jetonsSortie).toBe(200);

    const base = createDatabase(database.url, { max: 1 });
    try {
      const propositions = await base
        .select()
        .from(apprentissagePropositions)
        .where(eq(apprentissagePropositions.userId, PERSONNE));
      expect(propositions.map((p) => [p.titre, p.statut])).toEqual([
        ["Préparer un atelier de cadrage", "en_attente"],
      ]);
    } finally {
      await base.$client.close();
    }
  }, 180_000);
});
