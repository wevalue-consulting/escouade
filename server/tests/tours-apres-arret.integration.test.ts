// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2113) : le serveur s'arrête en plein tour. Au retour, la conversation n'est plus « En
 * cours », et le message suivant part tout de suite, une seule fois.
 *
 * Réels : le serveur complet, relancé sur la même base, son verrou d'instance, ses routes et sa file
 * de messages. Joués : la page, par les requêtes qu'elle envoie, et le modèle, qui ne finit pas.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SQL } from "bun";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer | undefined;
let appels = 0;

/** Il commence à répondre, puis se tait : le tour ne finit que par l'arrêt du serveur. */
const modele = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 120,
  fetch(request) {
    if (new URL(request.url).pathname === "/v1/models")
      return Response.json({
        object: "list",
        data: [{ id: "albert-test", object: "model", owned_by: "test" }],
      });
    appels += 1;
    return new Response(
      new ReadableStream({
        start(flux) {
          flux.enqueue(
            new TextEncoder().encode(
              `data: ${JSON.stringify({
                id: "c",
                object: "chat.completion.chunk",
                created: 0,
                model: "albert-test",
                choices: [
                  {
                    index: 0,
                    delta: { role: "assistant", content: "Je regarde." },
                    finish_reason: null,
                  },
                ],
              })}\n\n`,
            ),
          );
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const CLE = randomBytes(32).toString("base64");
const lancer = () =>
  startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
    extraEnv: { KEY_ENCRYPTION_KEY: CLE },
  });
const demarrer = async () => {
  serveur = await lancer();
};
const appeler = (chemin: string, corps?: unknown) =>
  fetch(`http://127.0.0.1:${serveur?.port}${chemin}`, {
    method: corps === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });
const lire = async <T>(chemin: string, corps?: unknown): Promise<T> => {
  const reponse = await appeler(chemin, corps);
  if (!reponse.ok) throw new Error(`${chemin} : ${await reponse.text()}`);
  return (await reponse.json()) as T;
};
type Prise = { claimed: { messages: { text: string }[] } | null };
type File = { messages: { text: string }[]; working: boolean };
const prendre = (canal: string) =>
  lire<Prise>(`/api/channels/${canal}/queue/claim`, {});
const file = (canal: string) => lire<File>(`/api/channels/${canal}/queue`);

/** Une conversation dont la page est en plein tour, et où la personne a écrit la suite. */
const enPleinTour = async () => {
  const { channel } = await lire<{ channel: { id: string } }>("/api/channels", {
    agentIds: [BOT],
  });
  const canal = channel.id;
  const [ligne] =
    await sql`select thread_id from channel_threads where channel_id = ${canal}`;
  const fil = ligne.thread_id as string;
  await appeler(`/api/channels/${canal}/busy`, {
    busy: true,
    turn: randomUUID(),
  });
  const avant = appels;
  void appeler(`/api/copilotkit/agent/${BOT}/run`, {
    threadId: fil,
    runId: randomUUID(),
    state: {},
    messages: [{ id: `m-${randomUUID()}`, role: "user", content: "Range." }],
    tools: [],
    context: [],
    forwardedProps: {},
  })
    .then((reponse) => reponse.text())
    .catch(() => undefined);
  const fin = Date.now() + 25_000;
  while (appels === avant) {
    if (Date.now() > fin) throw new Error("Le modèle n'a pas été appelé");
    await Bun.sleep(50);
  }
  await lire(`/api/channels/${canal}/queue`, { threadId: fil, text: "Et ?" });
  return canal;
};

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  await demarrer();
}, 90_000);
afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
}, 30_000);

test.each(["propre", "brutal"] as const)(
  "arrêt %s en plein tour : au retour, le message suivant part tout de suite, une seule fois",
  async (arret) => {
    const canal = await enPleinTour();
    // Le tour tient la conversation : rien ne part au milieu.
    expect((await file(canal)).working).toBe(true);
    expect((await prendre(canal)).claimed).toBeNull();

    await (arret === "propre" ? serveur?.stop() : serveur?.tuer());
    const avant = appels;
    await demarrer();

    const retour = await file(canal);
    expect(retour.working).toBe(false);
    expect(retour.messages.map(({ text }) => text)).toEqual(["Et ?"]);
    // Le serveur laisse d'abord ses 30 secondes à la page : elles comptent depuis le démarrage.
    expect(appels).toBe(avant);
    const [fini] =
      await sql`select turn_ended_at > now() - interval '30 seconds' as tout_juste from channel_threads where channel_id = ${canal}`;
    expect(fini.tout_juste).toBe(true);
    // Deux pages rouvertes en même temps : une seule l'obtient.
    const prises = await Promise.all([prendre(canal), prendre(canal)]);
    expect(
      prises.flatMap(({ claimed }) =>
        (claimed?.messages ?? []).map(({ text }) => text),
      ),
    ).toEqual(["Et ?"]);
  },
  90_000,
);

test.each(["read", "sent"])(
  "un message %s que l'arrêt laisse en suspens : le suivant ne passe pas devant, et rien ne repart plus tôt",
  async (etat) => {
    const canal = await enPleinTour();
    // Le tour coupé avait lu ce message entre deux étapes, ou le portait.
    await sql`update queued_messages set state = ${etat}, claimed_at = now(), message_id = ${randomUUID()} where channel_id = ${canal}`;
    const inscrit = async () =>
      (
        await sql`select working_until, working_turns, turn_ended_at from channel_threads where channel_id = ${canal}`
      )[0];
    const avant = await inscrit();
    await serveur?.tuer();
    await demarrer();
    expect(await inscrit()).toEqual(avant);
    const [fil] =
      await sql`select thread_id from channel_threads where channel_id = ${canal}`;
    await lire(`/api/channels/${canal}/queue`, {
      threadId: fil.thread_id,
      text: "Et après ?",
    });
    expect((await prendre(canal)).claimed).toBeNull();
  },
  90_000,
);

test("un second serveur, refusé par le verrou d'instance, laisse la conversation à celui qui répond", async () => {
  const canal = await enPleinTour();
  const refus = await lancer().then(
    () => undefined,
    (error: unknown) => String(error),
  );
  expect(refus).toContain('"type":"serveur-deja-lance"');
  expect((await file(canal)).working).toBe(true);
  expect((await prendre(canal)).claimed).toBeNull();
  const [tours] =
    await sql`select working_until > now() as tenu from channel_threads where channel_id = ${canal}`;
  expect(tours.tenu).toBe(true);
}, 90_000);
