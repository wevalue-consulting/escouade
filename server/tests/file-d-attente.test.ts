// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@openbot/shared/attachments";
import {
  type ClaimWire,
  MAX_QUEUED_PER_THREAD,
  MAX_QUEUED_TEXT,
  messagesReunis,
  type QueuedMessageWire,
  TAB_TURN_WINDOW_MS,
} from "@openbot/shared/file-d-attente";
import { personError } from "@openbot/shared/person-messages";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  AlreadyGoneError,
  ABANDONED_TURN_MS,
  createFileDAttenteRoutes,
  type FileDAttente,
  oneMessage,
  parseQueueInput,
  QueueRefusedError,
  recordTurnState,
  tabTurnKey,
} from "../src/channels/file-d-attente";

/*
 * Escouade (#427) : la file des messages écrits pendant un tour, sans base. Ce que la base seule
 * prouve (l'unicité de la prise, l'effacement, le fil d'un autre membre) est dans
 * `file-d-attente.integration.test.ts`.
 */

const ATTACHMENT = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("parseQueueInput", () => {
  test("garde le texte, les compétences / et les pièces jointes", () => {
    const parsed = parseQueueInput({
      threadId: "thread-1",
      text: "Et ajoute le budget",
      commandIds: ["resumer"],
      attachmentIds: [ATTACHMENT(1)],
    });
    expect(parsed).toEqual({
      ok: true,
      value: {
        threadId: "thread-1",
        text: "Et ajoute le budget",
        commandIds: ["resumer"],
        attachmentIds: [ATTACHMENT(1)],
      },
    });
  });

  test("l'identifiant de la page, sous une seule forme ; rien d'autre qu'un UUID (#2116)", () => {
    const id = "ABCDEF00-0000-4000-8000-000000000001";
    const parsed = parseQueueInput({ threadId: "t", text: "Oui", id });
    expect(parsed.ok && parsed.value.id).toBe(id.toLowerCase());
    for (const wrong of ["q1", "", 3, null])
      expect(
        parseQueueInput({ threadId: "t", text: "Oui", id: wrong }).ok,
      ).toBe(false);
  });

  test("accepte un message qui n'a qu'une pièce jointe", () => {
    expect(
      parseQueueInput({ threadId: "t", attachmentIds: [ATTACHMENT(2)] }).ok,
    ).toBe(true);
  });

  test("la longueur d'un message ordinaire, au caractère près (question 8)", () => {
    expect(
      parseQueueInput({ threadId: "t", text: "a".repeat(MAX_QUEUED_TEXT) }).ok,
    ).toBe(true);
    const refused = parseQueueInput({
      threadId: "t",
      text: "a".repeat(MAX_QUEUED_TEXT + 1),
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.status).toBe(400);
    expect(refused.error.body).toEqual(
      personError("queue.too_long", { limit: MAX_QUEUED_TEXT }),
    );
  });

  test("pas plus de pièces jointes qu'un message n'en porte", () => {
    const refused = parseQueueInput({
      threadId: "t",
      attachmentIds: Array.from({ length: 9 }, (_, n) => ATTACHMENT(n)),
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.status).toBe(409);
    expect(refused.error.body.code).toBe("queue.attachment_limit");
  });

  test.each([
    ["un corps qui n'est pas un objet", "texte"],
    ["sans fil", { text: "bonjour" }],
    ["sans mots ni pièce jointe", { threadId: "t", text: "   " }],
    [
      "une pièce jointe nommée deux fois",
      {
        threadId: "t",
        attachmentIds: [ATTACHMENT(1), ATTACHMENT(1)],
      },
    ],
    [
      "une pièce jointe qui n'est pas un identifiant",
      {
        threadId: "t",
        attachmentIds: ["../secret"],
      },
    ],
    [
      "une compétence qui n'est pas un nom",
      {
        threadId: "t",
        text: "x",
        commandIds: [42],
      },
    ],
    [
      "trop de compétences",
      {
        threadId: "t",
        text: "x",
        commandIds: Array.from({ length: 21 }, (_, n) => `c${n}`),
      },
    ],
  ])("refuse %s", (_label, body) => {
    const refused = parseQueueInput(body);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.status).toBe(400);
    expect(refused.error.body.code).toBe("request.invalid");
  });
});

describe("messagesReunis", () => {
  const message = (
    id: string,
    text: string,
    extra: Partial<QueuedMessageWire> = {},
  ): QueuedMessageWire => ({
    id,
    text,
    commandIds: [],
    attachments: [],
    state: "sent",
    createdAt: "2026-12-08T10:00:00.000Z",
    ...extra,
  });

  test("un seul message, dans l'ordre d'arrivée, une ligne par message", () => {
    const file = {
      id: ATTACHMENT(1),
      name: "a.pdf",
      mimeType: "application/pdf",
      sizeBytes: 3,
    };
    const other = { ...file, id: ATTACHMENT(2), name: "b.pdf" };
    expect(
      messagesReunis([
        message("1", "Premier", {
          commandIds: ["resumer"],
          attachments: [file],
        }),
        message("2", "", { attachments: [other] }),
        message("3", "Troisième", { commandIds: ["resumer", "traduire"] }),
      ]),
    ).toEqual({
      text: "Premier\nTroisième",
      commandIds: ["resumer", "traduire"],
      attachments: [file, other],
    });
  });
});

describe("recordTurnState", () => {
  /** Une base qui garde ce qu'on lui demande d'écrire. */
  function recording() {
    const writes: Record<string, unknown>[] = [];
    const database = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          writes.push(values);
          return { where: async () => undefined };
        },
      }),
    };
    return { writes, database: database as never };
  }

  /** Les paramètres de l'expression écrite, tels que Postgres les recevra. */
  const paramsOf = (value: unknown) =>
    new PgDialect().sqlToQuery(sql`${value as SQL}`).params;

  test("un tour du serveur s'inscrit sous son nom, jusqu'à son échéance", async () => {
    const { writes, database } = recording();
    await recordTurnState(database, "thread-1", true, "file:m1");
    expect(Object.keys(writes[0] ?? {})).toEqual([
      "workingTurns",
      "workingUntil",
    ]);
    expect(paramsOf(writes[0]?.workingTurns)).toContain("file:m1");
    expect(paramsOf(writes[0]?.workingTurns)).toContain(
      ABANDONED_TURN_MS / 1000,
    );
  });

  test("le tour d'un onglet, pour la fenêtre courte que son battement repousse", async () => {
    const { writes, database } = recording();
    await recordTurnState(
      database,
      "thread-1",
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    expect(paramsOf(writes[0]?.workingUntil)).toContain(
      TAB_TURN_WINDOW_MS / 1000,
    );
    expect(TAB_TURN_WINDOW_MS).toBeLessThan(ABANDONED_TURN_MS);
  });

  test("un tour qui finit ne retire que lui, et garde l'heure de sa fin", async () => {
    const { writes, database } = recording();
    await recordTurnState(database, "thread-1", false, "onglet:t1");
    // Les autres tours restent : seul celui-ci est mis à part, sans échéance nouvelle.
    expect(paramsOf(writes[0]?.workingTurns)).toEqual(["onglet:t1"]);
    expect(paramsOf(writes[0]?.workingUntil)).toEqual(["onglet:t1"]);
    expect(writes[0]?.turnEndedAt).toBeDefined();
  });

  test("le tour d'un onglet porte le nom qu'il tire, sous un préfixe que les tours du serveur n'ont pas", () => {
    expect(tabTurnKey("a1-B_2")).toBe("onglet:a1-B_2");
    // Un onglet d'une version précédente n'en dit pas ; un nom qui n'en est pas n'est pas repris.
    expect(tabTurnKey(undefined)).toBe("onglet");
    expect(tabTurnKey("file:m1")).toBe("onglet");
    expect(tabTurnKey("x".repeat(65))).toBe("onglet");
  });
});

describe("oneMessage", () => {
  const row = (id: string, files = 0) => ({
    id,
    attachmentIds: Array.from({ length: files }, (_, n) => `${id}-${n}`),
  });

  test("après une prise rendue, une prise ne joint que ce qui tient dans un message, dans l'ordre", () => {
    const twenty = Array.from({ length: 20 }, (_, n) => row(`m${n}`));
    expect(oneMessage(twenty)).toEqual(
      twenty.slice(0, MAX_QUEUED_PER_THREAD).map((message) => message.id),
    );
    // Huit pièces jointes au plus pour le message ; le suivant attend, et rien ne passe devant lui.
    expect(
      oneMessage([row("a", 4), row("b", 4), row("c", 1), row("d")]),
    ).toEqual(["a", "b"]);
    expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(8);
    expect(oneMessage([row("a", 3), row("b"), row("c", 5)])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  test("le premier part toujours", () => {
    expect(oneMessage([row("a", 8), row("b", 1)])).toEqual(["a"]);
    expect(oneMessage([])).toEqual([]);
  });
});

describe("les routes de la file", () => {
  const actor = {
    id: "user-1",
    email: "personne@example.test",
    role: "user" as const,
  };
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor);
    await next();
  };

  function fakeFile(
    overrides: Partial<FileDAttente> = {},
    personWrote?: Parameters<typeof createFileDAttenteRoutes>[2],
  ) {
    const calls: unknown[][] = [];
    const record =
      (name: string, result: unknown = undefined) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args]);
        return result;
      };
    const file = {
      list: record("list", { messages: [], working: true }),
      add: record("add", { id: "q1" }),
      remove: record("remove"),
      claim: record("claim", null),
      release: record("release"),
      settle: record("settle"),
      alive: record("alive"),
      ...overrides,
    } as unknown as FileDAttente;
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/api/channels",
      createFileDAttenteRoutes(file, requireUser, personWrote),
    );
    return { app, calls };
  }

  const post = (body: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  test("ajoute au nom de la personne connectée, jamais d'un fil qu'elle nommerait autrement", async () => {
    const { app, calls } = fakeFile();
    const response = await app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-1", text: "Et aussi", userId: "user-2" }),
    );
    expect(response.status).toBe(201);
    expect(calls).toEqual([
      [
        "add",
        "user-1",
        "c1",
        {
          threadId: "thread-1",
          text: "Et aussi",
          commandIds: [],
          attachmentIds: [],
        },
      ],
    ]);
  });

  test("un message mis en attente fait de son sujet le sujet en cours (#505), après l'ajout seulement", async () => {
    const wrote: unknown[][] = [];
    const { app, calls } = fakeFile({}, async (who, channelId) => {
      wrote.push([who.id, channelId, calls.length]);
    });
    const response = await app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-1", text: "Et aussi" }),
    );
    expect(response.status).toBe(201);
    // Appelé une fois, pour la personne connectée, après l'ajout (un appel déjà noté).
    expect(wrote).toEqual([["user-1", "c1", 1]]);
  });

  test("un ajout refusé ne déplace pas le sujet en cours, et un pointeur qui échoue ne fait pas échouer l'ajout", async () => {
    const wrote: string[] = [];
    const refused = fakeFile(
      {
        add: async () => {
          throw new QueueRefusedError(
            personError("queue.full", { limit: 10 }),
            409,
          );
        },
      },
      async (_who, channelId) => {
        wrote.push(channelId);
      },
    );
    expect(
      (
        await refused.app.request(
          "/api/channels/c1/queue",
          post({ threadId: "thread-1", text: "Encore" }),
        )
      ).status,
    ).toBe(409);
    expect(wrote).toEqual([]);

    const failing = fakeFile({}, async () => {
      throw new Error("connection reset");
    });
    const response = await failing.app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-1", text: "Encore" }),
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: { id: "q1" } });
  });

  test("un message déjà arrivé et parti n'est pas un refus : la page n'a plus rien à remettre (#2116)", async () => {
    const wrote: string[] = [];
    const { app } = fakeFile(
      {
        add: async () => {
          throw new AlreadyGoneError();
        },
      },
      async (_who, channelId) => {
        wrote.push(channelId);
      },
    );
    const response = await app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-1", text: "Et aussi", id: ATTACHMENT(9) }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ message: null });
    expect(wrote).toEqual([]);
  });

  test("un refus de la file part tel quel, avec son code", async () => {
    const refusal = personError("queue.full", { limit: 10 });
    const { app } = fakeFile({
      add: async () => {
        throw new QueueRefusedError(refusal, 409);
      },
    });
    const response = await app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-1", text: "Encore" }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual(refusal);
  });

  test("le fil d'un autre membre : la même réponse qu'une conversation introuvable", async () => {
    const { app } = fakeFile({
      add: async () => {
        throw new QueueRefusedError(personError("conversation.not_found"), 404);
      },
    });
    const response = await app.request(
      "/api/channels/c1/queue",
      post({ threadId: "thread-de-quelqu-un", text: "Coucou" }),
    );
    expect(response.status).toBe(404);
    expect((await response.json()).code).toBe("conversation.not_found");
  });

  test("une erreur imprévue ne dit rien de la base", async () => {
    const { app } = fakeFile({
      list: async () => {
        throw new Error("relation queued_messages does not exist");
      },
    });
    const response = await app.request("/api/channels/c1/queue");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(personError("queue.failed"));
  });

  test("Retirer, prendre, rendre et solder", async () => {
    const claimed: ClaimWire = { messageId: "m1", messages: [] };
    const { app, calls } = fakeFile({
      claim: async () => claimed,
    });
    expect(
      (await app.request("/api/channels/c1/queue/q1", { method: "DELETE" }))
        .status,
    ).toBe(204);
    const claim = await app.request("/api/channels/c1/queue/claim", post({}));
    expect(await claim.json()).toEqual({ claimed });
    expect(
      (
        await app.request(
          "/api/channels/c1/queue/release",
          post({ messageId: "m1" }),
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await app.request(
          "/api/channels/c1/queue/settle",
          post({ messageId: "m1" }),
        )
      ).status,
    ).toBe(204);
    expect(
      (await app.request("/api/channels/c1/queue/alive", post({ turn: "t1" })))
        .status,
    ).toBe(204);
    expect(
      (await app.request("/api/channels/c1/queue/alive", post({}))).status,
    ).toBe(204);
    expect(calls).toEqual([
      ["remove", "user-1", "c1", "q1"],
      ["release", "user-1", "c1", "m1"],
      ["settle", "user-1", "c1", "m1"],
      ["alive", "user-1", "c1", "onglet:t1"],
      ["alive", "user-1", "c1", "onglet"],
    ]);
  });

  test("rendre sans nommer le message est refusé", async () => {
    const { app } = fakeFile();
    const response = await app.request(
      "/api/channels/c1/queue/release",
      post({}),
    );
    expect(response.status).toBe(400);
  });

  test("la file et l'état « travaille » se lisent", async () => {
    const { app } = fakeFile();
    const response = await app.request("/api/channels/c1/queue");
    expect(await response.json()).toEqual({ messages: [], working: true });
  });
});
