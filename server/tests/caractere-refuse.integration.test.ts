// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { eq, sql } from "drizzle-orm";
import { concat, defer, lastValueFrom, mergeMap, of, toArray } from "rxjs";
import { createApprovalStore } from "../src/approvals/store";
import { approvalAction } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { parseQueueInput } from "../src/channels/file-d-attente";
import { pourPostgres } from "../src/db/caracteres-refuses";
import { createDatabase } from "../src/db/client";
import { approvalRequests } from "../src/db/schema/approvals";
import { agents, auditEvents, users } from "../src/db/schema/core";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import { createMemoryStore } from "../src/memory/store";
import { createPasswordStore } from "../src/passwords/store";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import {
  direLesToursCoupes,
  TOUR_COUPE_LINE,
} from "../src/runtime/tour-commence";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#1928) : U+0000 et une moitié de paire UTF-16, que Postgres refuse. Un seul, dans un
 * message, arrêtait l'enregistrement de la conversation : ce message et tous les suivants étaient
 * perdus au redémarrage, sans que rien ne le dise.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const owner = `caractere-refuse-${randomUUID()}`;
const NUL = "\u0000";
const DEMI = "\ud83d";

type Message = { id: string; role: "user"; content: string };
let runner: PostgresAgentRunner | undefined;

/** Répond toujours la même phrase, et rend les événements qu'on lui ajoute. */
class Echo extends AbstractAgent {
  constructor(
    private readonly reply: string,
    private readonly extra: unknown[],
  ) {
    super({ agentId: "echo" });
  }
  run({ runId, threadId }: RunAgentInput) {
    const messageId = randomUUID();
    return of(
      ...([
        { type: EventType.RUN_STARTED, runId, threadId },
        ...this.extra,
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: this.reply,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId },
        { type: EventType.RUN_FINISHED, runId, threadId },
      ] as BaseEvent[]),
    );
  }
}

async function start(
  options: Partial<ConstructorParameters<typeof PostgresAgentRunner>[0]> = {},
) {
  runner?.dispose();
  ɵGLOBAL_STORE.clear({ ownerId: owner });
  runner = new PostgresAgentRunner({ database, ...options });
  return runner;
}

/** Un tour tel que l'écran l'envoie : tout l'historique qu'il a, puis le message. */
async function say(
  target: PostgresAgentRunner,
  threadId: string,
  content: string,
  options: {
    id?: string;
    runId?: string;
    extra?: unknown[];
    /** « Régénérer » : l'écran ne renvoie que ce message, déjà dit. */
    seul?: true;
  } = {},
) {
  const message: Message = {
    id: options.id ?? randomUUID(),
    role: "user",
    content,
  };
  const messages = [
    ...(options.seul
      ? []
      : target.getThreadMessages(threadId, { ownerId: owner })),
    message,
  ];
  const agent = new Echo(`Réponse à : ${content}`, options.extra ?? []);
  agent.messages = [...messages];
  await lastValueFrom(
    target
      .run({
        threadId,
        ownerId: owner,
        agent,
        input: {
          runId: options.runId ?? randomUUID(),
          threadId,
          messages,
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
  await target.flush();
  // Deux tours finis dans la même milliseconde se relisent dans un ordre quelconque (#774).
  await Bun.sleep(2);
}

/** Ce qu'un redémarrage rend : les textes des messages, et ceux des réponses que les événements rejouent. */
async function afterRestart(threadId: string) {
  const target = await start();
  expect(await target.ensureLoaded(threadId)).toBe("loaded");
  const scope = { ownerId: owner };
  return {
    messages: target
      .getThreadMessages(threadId, scope)
      .map((message) => message.content),
    replies: target
      .getThreadEvents(threadId, scope)
      .flatMap((event) =>
        event.type === EventType.TEXT_MESSAGE_CONTENT
          ? [(event as unknown as { delta: string }).delta]
          : [],
      ),
  };
}

const reply = (text: string) => `Réponse à : ${text}`;
const exchange = (...texts: string[]) => ({
  messages: texts.flatMap((text) => [text, reply(text)]),
  replies: texts.map(reply),
});

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  await database
    .insert(agents)
    .values({ id: owner, name: "Écho", type: "built_in", configuration: {} });
});
afterEach(async () => {
  runner?.dispose();
  runner = undefined;
  ɵGLOBAL_STORE.clear({ ownerId: owner });
  await database.delete(localThreads).where(eq(localThreads.ownerId, owner));
});
afterAll(async () => {
  await database.delete(users).where(eq(users.id, owner));
  await database.delete(agents).where(eq(agents.id, owner));
  await database.$client.close();
});

test("`pourPostgres` ne change que les deux caractères refusés, clés comprises", () => {
  class Etiquette {
    constructor(readonly nom: string) {}
  }
  const sale = {
    [`cle${NUL}`]: [`a${NUL}b`, `${DEMI}c`, "🙂", 1, null, true],
    objet: new Etiquette(`n${NUL}`),
    json: { toJSON: () => `j${DEMI}` },
    date: new Date(0),
    // Le caractère écrit en toutes lettres n'est pas le caractère.
    lettres: "\\u0000 \\ud83d \\\\u0000",
  };
  expect(pourPostgres<unknown>(sale)).toEqual({
    "cle\ufffd": ["a\ufffdb", "\ufffdc", "🙂", 1, null, true],
    objet: { nom: "n\ufffd" },
    json: "j\ufffd",
    date: "1970-01-01T00:00:00.000Z",
    lettres: "\\u0000 \\ud83d \\\\u0000",
  });
  expect(pourPostgres(`${NUL}${DEMI}🙂`)).toBe("\ufffd\ufffd🙂");
  const propre = { textes: ["é", "🙂"], date: new Date(0), rien: undefined };
  expect(pourPostgres(propre)).toBe(propre);
  // `toJSON` se lit une fois, même quand il rend l'objet lui-même.
  const luiMeme = (nom: string) => ({
    nom,
    toJSON() {
      return this;
    },
  });
  const net = luiMeme("Ada");
  expect(pourPostgres(net)).toBe(net);
  expect(pourPostgres<unknown>(luiMeme(NUL))).toEqual({ nom: "\ufffd" });
});

for (const [nom, caractere] of [
  ["un caractère nul", NUL],
  ["une moitié de paire UTF-16", DEMI],
] as const)
  test(`${nom} dans un message : la conversation se relit entière après un redémarrage`, async () => {
    const erreurs: unknown[] = [];
    const target = await start({
      onWriteError: (error) => erreurs.push(error),
    });
    const threadId = `t-${randomUUID()}`;
    await say(target, threadId, "Première");
    // Aussi dans les identifiants, une clé et un objet qui n'est pas un simple objet.
    await say(target, threadId, `Collé${caractere}`, {
      id: `m${caractere}${randomUUID()}`,
      runId: `r${caractere}${randomUUID()}`,
      extra: [
        {
          type: EventType.CUSTOM,
          name: "essai",
          value: { [`k${caractere}`]: new URL("https://exemple.test/") },
        },
      ],
    });
    // L'écran renvoie le message avec son caractère : la base le reconnaît, sans doublon.
    await say(target, threadId, "Troisième");
    expect(erreurs).toEqual([]);
    expect(await afterRestart(threadId)).toEqual(
      exchange("Première", "Collé\ufffd", "Troisième"),
    );
  });

test("« Régénérer » remplace la réponse d'un message qui porte le caractère", async () => {
  const target = await start();
  const threadId = `t-${randomUUID()}`;
  const id = `m${NUL}${randomUUID()}`;
  await say(target, threadId, "Collé", { id });
  await say(target, threadId, "Collé", { id, seul: true });
  expect((await afterRestart(threadId)).messages).toEqual(
    exchange("Collé").messages,
  );
});

/** Une base dont les transactions échouent tant que `panne` est vraie. */
function baseEnPanne() {
  const etat = { panne: false };
  const base = new Proxy(database, {
    get(cible, nom, recepteur) {
      if (nom === "transaction" && etat.panne)
        return async () => {
          throw new Error("Écriture indisponible.");
        };
      return Reflect.get(cible, nom, recepteur);
    },
  });
  return { etat, base };
}

for (const premier of [true, false])
  test(`une conversation bloquée ${premier ? "dès son premier tour" : "en cours de route"} s'enregistre entière au tour suivant`, async () => {
    const { etat, base } = baseEnPanne();
    const erreurs: unknown[] = [];
    const target = await start({
      database: base,
      onWriteError: (error) => erreurs.push(error),
    });
    const threadId = `t-${randomUUID()}`;
    const dits = premier ? [] : ["Avant"];
    for (const dit of dits) await say(target, threadId, dit);
    etat.panne = true;
    await say(target, threadId, "Manqué un");
    await say(target, threadId, "Manqué deux");
    expect(erreurs).toHaveLength(2);
    etat.panne = false;
    await say(target, threadId, "Suivant");
    await say(target, threadId, "Dernier");
    expect(erreurs).toHaveLength(2);
    expect(await afterRestart(threadId)).toEqual(
      exchange(...dits, "Manqué un", "Manqué deux", "Suivant", "Dernier"),
    );
  });

for (const avant of ["le tour suivant", "un avis du serveur"])
  test(`un tour que la base refuse toujours est abandonné par ${avant}, et n'arrête pas les suivants`, async () => {
    const erreurs: unknown[] = [];
    const target = await start({
      onWriteError: (error) => erreurs.push(error),
    });
    const threadId = `t-${randomUUID()}`;
    await say(target, threadId, "Avant");
    const journal = spyOn(console, "error").mockImplementation(() => {});
    // Un nombre que JSON ne sait pas écrire : ces événements ne s'écriront jamais.
    await say(target, threadId, "Illisible", {
      extra: [{ type: EventType.CUSTOM, name: "essai", value: 1n }],
    });
    expect(erreurs).toHaveLength(1);
    if (avant === "un avis du serveur") {
      await target.recordDeadlineLine({
        ownerUserId: owner,
        threadId,
        agentId: "echo",
        id: `avis-${randomUUID()}`,
        text: "Avis",
      });
      expect(journal).toHaveBeenCalledTimes(1);
    }
    await say(target, threadId, "Suivant");
    await say(target, threadId, "Dernier");
    // L'abandon se dit une fois, avec ses propres mots : rien n'attend plus en mémoire.
    expect(erreurs).toHaveLength(1);
    expect(journal.mock.calls.map(([ligne]) => ligne)).toEqual([
      expect.stringContaining("la base a refusé deux fois le tour"),
    ]);
    journal.mockRestore();
    const relu = await afterRestart(threadId);
    expect(relu.messages.filter((texte) => texte !== "Avis")).toEqual(
      exchange("Avant", "Illisible", "Suivant", "Dernier").messages,
    );
    expect(relu.replies).toEqual(["Avant", "Suivant", "Dernier"].map(reply));
  });

for (const premier of [true, false])
  test(`un avis du serveur ne retire pas de la mémoire des tours pas encore écrits, et garde sa place (${premier ? "rien en base" : "un tour en base"})`, async () => {
    const { etat, base } = baseEnPanne();
    const target = await start({ database: base, onWriteError: () => {} });
    const threadId = `t-${randomUUID()}`;
    const dits = premier ? [] : ["Avant"];
    for (const dit of dits) await say(target, threadId, dit);
    etat.panne = true;
    await say(target, threadId, "Manqué");
    etat.panne = false;
    const avis = {
      ownerUserId: owner,
      threadId,
      agentId: "echo",
      id: `avis-${randomUUID()}`,
      text: `Délai dépassé${NUL}`,
    };
    await target.recordDeadlineLine(avis);
    // Remis une deuxième fois après un autre tour manqué : ni doublon, ni perte.
    etat.panne = true;
    await say(target, threadId, `Manqué${NUL} encore`);
    etat.panne = false;
    await target.recordDeadlineLine(avis);
    // Un redémarrage à cet instant ne perdrait rien.
    const [enBase] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(enBase?.messages).toHaveLength(2 * dits.length + 5);
    await say(target, threadId, "Suivant");
    const attendu = [
      ...exchange(...dits, "Manqué").messages,
      "Délai dépassé\ufffd",
      ...exchange("Manqué\ufffd encore", "Suivant").messages,
    ];
    expect(
      target
        .getThreadMessages(threadId, { ownerId: owner })
        // La mémoire garde le texte reçu.
        .map(({ content }) => String(content).replaceAll(NUL, "\ufffd")),
    ).toEqual(attendu);
    expect(await afterRestart(threadId)).toEqual({
      messages: attendu,
      replies: [...dits, "Manqué", "Manqué\ufffd encore", "Suivant"].map(reply),
    });
  });

test("des tours manqués à la même milliseconde, ou pendant que l'horloge recule, reviennent dans leur ordre", async () => {
  const { etat, base } = baseEnPanne();
  const target = await start({ database: base, onWriteError: () => {} });
  const threadId = `t-${randomUUID()}`;
  const debut = Date.now();
  const dire = async (dit: string, decalage: number) => {
    const horloge = spyOn(Date, "now").mockReturnValue(debut + decalage);
    try {
      await say(target, threadId, dit);
    } finally {
      horloge.mockRestore();
    }
  };
  await dire("Avant", 0);
  etat.panne = true;
  await dire("Même milliseconde", 0);
  await dire("Même encore", 0);
  await dire("Horloge en recul", -1_000);
  etat.panne = false;
  await dire("Suivant", 1_000);
  const heures = await database
    .select({ heure: sql<string>`${localThreadRuns.createdAt}::text` })
    .from(localThreadRuns)
    .where(eq(localThreadRuns.threadId, threadId));
  expect(new Set(heures.map(({ heure }) => heure)).size).toBe(5);
  expect((await afterRestart(threadId)).replies).toEqual(
    [
      "Avant",
      "Même milliseconde",
      "Même encore",
      "Horloge en recul",
      "Suivant",
    ].map(reply),
  );
});

test("seuls les tours manqués que la mémoire garde encore sont rattrapés", async () => {
  const bornes = { ...ɵGLOBAL_STORE.ɵlimits };
  const { etat, base } = baseEnPanne();
  const erreurs: unknown[] = [];
  const target = await start({
    database: base,
    maxRunsPerThread: 2,
    onWriteError: (error) => erreurs.push(error),
  });
  try {
    const threadId = `t-${randomUUID()}`;
    etat.panne = true;
    for (const dit of ["Un", "Deux", "Trois"]) await say(target, threadId, dit);
    etat.panne = false;
    await say(target, threadId, "Quatre");
    const { length } = await database
      .select()
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId));
    expect(length).toBe(2);
    expect(erreurs).toHaveLength(3);
    // Les messages, eux, sont tous là.
    expect(await afterRestart(threadId)).toEqual({
      messages: exchange("Un", "Deux", "Trois", "Quatre").messages,
      replies: ["Trois", "Quatre"].map(reply),
    });
  } finally {
    ɵGLOBAL_STORE.setLimits(bornes);
  }
});

test("le coût : un long historique propre se lit pour bien moins que son écriture", () => {
  // 2 000 messages, dont 500 résultats d'outil de 20 000 caractères : onze millions de caractères.
  const resultat = "Une ligne d'un résultat d'outil, accentuée é à ç.\n".repeat(
    400,
  );
  const historique = Array.from({ length: 2_000 }, (_, index) => ({
    id: `m${index}`,
    role: index % 4 === 2 ? "tool" : "user",
    content: index % 4 === 2 ? resultat : "Une question courte.",
  }));
  const debut = performance.now();
  // Rendu tel quel : aucune copie. La borne est mille fois la mesure (moins de 1 ms).
  expect(pourPostgres(historique)).toBe(historique);
  expect(performance.now() - debut).toBeLessThan(1_000);
});

test("une ligne du registre ne manque pas", async () => {
  const targetId = `cible-${randomUUID()}`;
  await createAuditStore(database).insert({
    eventType: "mcp.call_failed",
    targetType: "mcp_tool",
    targetId: `${targetId}${NUL}`,
    payload: { failure: `Refusé${NUL}${DEMI}` },
  });
  const [ligne] = await database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(auditEvents.targetId, `${targetId}\ufffd`));
  expect(ligne?.payload).toEqual({ failure: "Refusé\ufffd\ufffd" });
});

test("une demande de validation s'ouvre dans une conversation qui porte le caractère, et garde son résultat", async () => {
  const store = createApprovalStore(database);
  const args = { path: "notes.txt" };
  const action = approvalAction({
    actorId: owner,
    botId: "echo",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "projet",
    args,
    target: { filePath: "notes.txt" },
    continuation: {
      runId: randomUUID(),
      threadId: `t-${randomUUID()}`,
      toolCallId: randomUUID(),
      toolName: "computer_write_file",
      args,
      messages: [{ id: "m", role: "user", content: `Collé${NUL}` }],
      state: {},
      context: [],
      forwardedProps: {},
    },
  });
  const { id } = await store.open(action);
  await store.saveResult(owner, id, { content: `Fait${DEMI}` });
  const [demande] = await database
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, id));
  expect(demande?.action.continuation?.messages[0]?.content).toBe(
    "Collé\ufffd",
  );
  expect(demande?.action.actionDigest).toBe(action.actionDigest);
  expect(demande?.result).toEqual({ content: "Fait\ufffd" });
});

test("un message mis en file garde ses mots", () => {
  expect(
    parseQueueInput({ threadId: "t", text: `Ensuite${NUL}` }),
  ).toMatchObject({ ok: true, value: { text: "Ensuite\ufffd" } });
});

test("un enregistrement au texte refusé n'empêche pas les autres d'entrer en mémoire", async () => {
  const memoire = createMemoryStore(database);
  const source = await memoire.createSource(owner, {
    agentId: owner,
    toolRef: "essai/lire",
    title: "Essai",
    args: {},
  });
  await memoire.completeSync(
    owner,
    source.id,
    ["Propre", `Sale${NUL}`].map((content) => ({
      externalId: content,
      content,
      provenance: "Essai",
      digest: content,
    })),
  );
  const souvenirs = await memoire.list(owner);
  expect(souvenirs.map((souvenir) => souvenir.content).sort()).toEqual([
    "Propre",
    "Sale\ufffd",
  ]);
});

test("une demande de connexion garde la conversation qu'elle reprendra", async () => {
  const demande = await createPasswordStore(database).createRequest({
    id: randomUUID(),
    ownerUserId: owner,
    botId: owner,
    origin: "https://exemple.test",
    expiresAt: new Date(Date.now() + 60_000),
    continuation: { messages: [{ content: `Collé${NUL}` }] },
  } as never);
  expect(demande.continuation).toEqual({
    messages: [{ content: "Collé\ufffd" }],
  });
});

test("Escouade (#2151) : un tour qui ne peut pas s'écrire est abandonné par le nouvel essai, sans attendre un autre tour", async () => {
  const journal = spyOn(console, "error").mockImplementation(() => {});
  const passage = spyOn(console, "info").mockImplementation(() => {});
  const target = await start({ onWriteError: () => {} });
  const threadId = `t-${randomUUID()}`;
  await say(target, threadId, "Avant");
  await say(target, threadId, "Illisible", {
    extra: [{ type: EventType.CUSTOM, name: "essai", value: 1n }],
  });
  expect(target.enRetard(threadId)).toBe(true);
  await target.retenterLesRetards();
  expect(target.enRetard(threadId)).toBe(false);
  expect(journal).toHaveBeenCalledTimes(1);
  journal.mockRestore();
  passage.mockRestore();
  expect((await afterRestart(threadId)).messages).toEqual(
    exchange("Avant", "Illisible").messages,
  );
});

test("Escouade (#2151) : une conversation retirée de la mémoire avant d'être enregistrée garde ses tours, dans l'ordre", async () => {
  const { etat, base } = baseEnPanne();
  const target = await start({
    database: base,
    onWriteError: () => {},
    onReadError: () => {},
  });
  const threadId = `t-${randomUUID()}`;
  await say(target, threadId, "Avant");
  etat.panne = true;
  await say(target, threadId, "Manqué");
  // Les bornes de la mémoire : la conversation la moins récente en sort.
  ɵGLOBAL_STORE.clear({ ownerId: owner });
  // Jamais servie sans sa fin.
  expect(await target.ensureLoaded(threadId)).toBe("failed");
  etat.panne = false;
  expect(await target.ensureLoaded(threadId)).toBe("loaded");
  await say(target, threadId, "Suivant");
  expect(target.enRetard(threadId)).toBe(false);
  expect((await afterRestart(threadId)).messages).toEqual(
    exchange("Avant", "Manqué", "Suivant").messages,
  );
});

/** Commence un tour qui ne finit que quand on le lâche. */
function commencer(
  target: PostgresAgentRunner,
  threadId: string,
  content: string,
) {
  const lacher = Promise.withResolvers<void>();
  class Lent extends AbstractAgent {
    run({ runId }: RunAgentInput) {
      const messageId = randomUUID();
      return concat(
        of({ type: EventType.RUN_STARTED, runId, threadId } as BaseEvent),
        defer(() => lacher.promise).pipe(
          mergeMap(() =>
            of(
              ...([
                {
                  type: EventType.TEXT_MESSAGE_START,
                  messageId,
                  role: "assistant",
                },
                {
                  type: EventType.TEXT_MESSAGE_CONTENT,
                  messageId,
                  delta: `Réponse à : ${content}`,
                },
                { type: EventType.TEXT_MESSAGE_END, messageId },
                { type: EventType.RUN_FINISHED, runId, threadId },
              ] as BaseEvent[]),
            ),
          ),
        ),
      );
    }
  }
  const messages = [
    ...target.getThreadMessages(threadId, { ownerId: owner }),
    { id: randomUUID(), role: "user" as const, content },
  ];
  const agent = new Lent({ agentId: "echo" });
  agent.messages = [...messages] as never;
  const fini = lastValueFrom(
    target
      .run({
        threadId,
        ownerId: owner,
        agent,
        input: {
          runId: randomUUID(),
          threadId,
          messages,
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
  return async () => {
    lacher.resolve();
    await fini;
  };
}

for (const arret of [false, true])
  test(`Escouade (#2151) : une écriture refaite ${arret ? "à l'arrêt" : "à son heure"} pendant le tour suivant garde la demande et la marque de ce tour`, async () => {
    const { etat, base } = baseEnPanne();
    const target = await start({ database: base, onWriteError: () => {} });
    const threadId = `t-${randomUUID()}`;
    await say(target, threadId, "Avant");
    etat.panne = true;
    const alerte = spyOn(console, "warn").mockImplementation(() => {});
    await say(target, threadId, "Manqué");
    alerte.mockRestore();
    etat.panne = false;
    const finir = commencer(target, threadId, "Suivant");
    const marques = () =>
      database
        .select({ id: localThreadRuns.runId })
        .from(localThreadRuns)
        .where(
          sql`${localThreadRuns.threadId} = ${threadId} and ${localThreadRuns.runId} like 'tour-commence:%'`,
        );
    // Le tour a commencé, et sa demande est en base.
    for (let essai = 0; essai < 200 && !(await marques()).length; essai += 1)
      await Bun.sleep(5);
    expect(await marques()).toHaveLength(1);
    if (arret) await target.viderAvantArret();
    else await target.retenterLesRetards();
    const [ligne] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(
      ((ligne?.messages ?? []) as Message[]).map(({ content }) => content),
    ).toEqual([...exchange("Avant", "Manqué").messages, "Suivant"]);
    expect(await marques()).toHaveLength(1);
    await finir();
    await target.flush();
    expect(target.enRetard(threadId)).toBe(false);
    expect(await afterRestart(threadId)).toEqual(
      exchange("Avant", "Manqué", "Suivant"),
    );
  });

for (const arret of ["propre", "brutal"] as const)
  test(`Escouade (#2151) : arrêt ${arret} pendant un tour qui suit un tour en retard de la même conversation : l'ordre reste, et la coupure est dite`, async () => {
    let aRater = 0;
    const target = await start({
      database: new Proxy(database, {
        get(cible, nom, recepteur) {
          if (nom !== "transaction" || aRater === 0)
            return Reflect.get(cible, nom, recepteur);
          aRater -= 1;
          return async () => {
            throw new Error("Écriture indisponible.");
          };
        },
      }),
      onWriteError: () => {},
    });
    const threadId = `t-${randomUUID()}`;
    const conversation = async () => {
      const [ligne] = await database
        .select({ messages: localThreads.messages })
        .from(localThreads)
        .where(eq(localThreads.id, threadId));
      return ((ligne?.messages ?? []) as Message[]).map(
        ({ content }) => content,
      );
    };
    const demandee = async (demande: string) => {
      for (let essai = 0; essai < 200; essai += 1) {
        if ((await conversation()).includes(demande)) return;
        await Bun.sleep(5);
      }
      throw new Error(`Jamais en base : ${demande}`);
    };
    // La demande s'écrit, pas la réponse ; puis la demande suivante s'écrit avant le rattrapage.
    const finirManque = commencer(target, threadId, "Manqué");
    await demandee("Manqué");
    aRater = 1;
    await finirManque();
    await target.flush();
    expect(target.enRetard(threadId)).toBe(true);
    const finirSuivant = commencer(target, threadId, "Suivant");
    await demandee("Suivant");
    if (arret === "propre") {
      target.arretEnCours = () => true;
      await target.stop({ threadId, ownerId: owner } as never);
      await finirSuivant();
      await target.viderAvantArret();
    } else await target.retenterLesRetards();
    expect(target.enRetard(threadId)).toBe(false);
    // Le démarrage suivant, sur la même base.
    await direLesToursCoupes(database, (error) => {
      throw error;
    });
    expect(await conversation()).toEqual([
      ...exchange("Manqué").messages,
      "Suivant",
      TOUR_COUPE_LINE,
    ]);
    if (arret === "brutal") await finirSuivant();
  });

test("Escouade (#2151) : deux mémoires en retard sur la même conversation : rien de perdu, et chacune refaite une fois par essai", async () => {
  const { etat, base } = baseEnPanne();
  let transactions = 0;
  const comptee = new Proxy(base, {
    get(cible, nom, recepteur) {
      if (nom === "transaction") transactions += 1;
      return Reflect.get(cible, nom, recepteur);
    },
  });
  const target = await start({
    database: comptee,
    onWriteError: () => {},
    onReadError: () => {},
  });
  const muets = (["warn", "info"] as const).map((nom) =>
    spyOn(console, nom).mockImplementation(() => {}),
  );
  const threadId = `t-${randomUUID()}`;
  await say(target, threadId, "Avant");
  etat.panne = true;
  await say(target, threadId, "Manqué");
  ɵGLOBAL_STORE.clear({ ownerId: owner });
  // Un tour du serveur ne s'arrête pas sur une relecture ratée.
  await say(target, threadId, "Routine");
  transactions = 0;
  await target.retenterLesRetards();
  expect(transactions).toBeLessThan(5);
  etat.panne = false;
  await say(target, threadId, "Suite");
  for (const muet of muets) muet.mockRestore();
  expect(target.enRetard(threadId)).toBe(false);
  expect((await afterRestart(threadId)).messages).toEqual(
    exchange("Avant", "Manqué", "Routine", "Suite").messages,
  );
});

test("Escouade (#2151) : l'arrêt est borné, même pendant un essai que la base ne finit pas", async () => {
  const { etat, base } = baseEnPanne();
  let muette = false;
  const target = await start({
    database: new Proxy(base, {
      get(cible, nom, recepteur) {
        if (nom === "transaction" && muette) return () => new Promise(() => {});
        return Reflect.get(cible, nom, recepteur);
      },
    }),
    onWriteError: () => {},
  });
  const threadId = `t-${randomUUID()}`;
  await say(target, threadId, "Avant");
  const alerte = spyOn(console, "warn").mockImplementation(() => {});
  etat.panne = true;
  await say(target, threadId, "Manqué");
  alerte.mockRestore();
  muette = true;
  void target.retenterLesRetards();
  await Bun.sleep(5);
  const debut = performance.now();
  await target.viderAvantArret(200);
  expect(performance.now() - debut).toBeLessThan(1_000);
});
