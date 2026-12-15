// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#549) : l'inscription d'un changement, hors base. La base réelle, et chaque changement
 * et geste d'arrêt, sont éprouvés par `trace-obligatoire.integration.test.ts`.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { AuditEventInput, AuditStore } from "../src/audit";
import {
  auMieux,
  inscription,
  inscriptions,
  refusSansTrace,
  TraceRefuseeError,
} from "../src/trace-obligatoire";

const ligne = (id: string): AuditEventInput => ({
  eventType: "bot.created",
  targetType: "agent",
  targetId: id,
  actorUserId: "person-1",
  payload: { bot: id },
});

describe("inscription", () => {
  test("écrit la ligne sur la transaction du changement, pas à côté", async () => {
    const aCote: AuditEventInput[] = [];
    const dansLaTransaction: AuditEventInput[] = [];
    const transactions: unknown[] = [];
    const registre: AuditStore = {
      insert: async (event) => void aCote.push(event),
      dans: (transaction) => {
        transactions.push(transaction);
        return { insert: async (event) => void dansLaTransaction.push(event) };
      },
    };
    const transaction = { la: "transaction" } as never;

    await inscription(registre, (agent: { id: string }) => ligne(agent.id))(
      transaction,
      { id: "bot-1" },
    );

    expect(transactions).toEqual([transaction]);
    expect(dansLaTransaction.map((event) => event.targetId)).toEqual(["bot-1"]);
    expect(aCote).toEqual([]);
  });

  test("un registre en mémoire, sans transaction, reçoit la ligne tel quel", async () => {
    const lignes: AuditEventInput[] = [];
    await inscription(
      { insert: async (event) => void lignes.push(event) },
      () => ligne("bot-2"),
    )({} as never, undefined);
    expect(lignes.map((event) => event.eventType)).toEqual(["bot.created"]);
  });

  test("sans registre, rien à écrire et rien n'échoue", async () => {
    let demandee = false;
    await inscription(undefined, () => {
      demandee = true;
      return ligne("bot-3");
    })({} as never, undefined);
    expect(demandee).toBe(false);
  });

  test("un refus du registre lève TraceRefuseeError, qui défait la transaction", async () => {
    const cause = new Error("registre en panne");
    const refus = inscription(
      {
        insert: async () => {
          throw cause;
        },
      },
      () => ligne("bot-4"),
    )({} as never, undefined);

    const error = await refus.catch((raised: unknown) => raised);
    expect(error).toBeInstanceOf(TraceRefuseeError);
    expect((error as TraceRefuseeError).eventType).toBe("bot.created");
    expect((error as TraceRefuseeError).cause).toBe(cause);
  });
});

describe("inscriptions (#909)", () => {
  test("écrit chaque ligne sur la transaction du changement, dans l'ordre", async () => {
    const aCote: AuditEventInput[] = [];
    const dansLaTransaction: AuditEventInput[] = [];
    const registre: AuditStore = {
      insert: async (event) => void aCote.push(event),
      dans: () => ({
        insert: async (event) => void dansLaTransaction.push(event),
      }),
    };

    await inscriptions(registre, (ids: string[]) => ids.map(ligne))(
      {} as never,
      ["bot-a", "bot-b"],
    );

    expect(dansLaTransaction.map((event) => event.targetId)).toEqual([
      "bot-a",
      "bot-b",
    ]);
    expect(aCote).toEqual([]);
  });

  test("un refus de l'une lève TraceRefuseeError, qui défait le changement et les autres", async () => {
    const ecrites: string[] = [];
    const refus = inscriptions(
      {
        insert: async (event) => {
          if (event.targetId === "bot-b") throw new Error("registre en panne");
          ecrites.push(event.targetId ?? "");
        },
      },
      () => [ligne("bot-a"), ligne("bot-b"), ligne("bot-c")],
    )({} as never, undefined);

    const error = await refus.catch((raised: unknown) => raised);
    expect(error).toBeInstanceOf(TraceRefuseeError);
    expect(ecrites).toEqual(["bot-a"]);
  });
});

describe("auMieux (#909)", () => {
  test("un refus du registre ne lève rien, et part au journal sous son type, sans la requête", async () => {
    const journal = spyOn(console, "error").mockImplementation(() => {});
    try {
      // Escouade (#909, revue de la PR 1645) : `false`, pour l'appelant qui compte ce qui a manqué.
      const ecrite = await auMieux(
        {
          insert: async () => {
            throw Object.assign(
              new Error(
                'Failed query: insert into "audit_events" params: person-77,{"secret":"x"}',
              ),
              {
                query: 'insert into "audit_events"',
                params: ["person-77", '{"secret":"x"}'],
                cause: new Error("registre en panne (test #909)"),
              },
            );
          },
        },
        "admin-audit-write-failed",
        ligne("bot-5"),
      );
      expect(ecrite).toBe(false);
      const lignes = journal.mock.calls.map((args: unknown[]) =>
        String(args[0]),
      );
      expect(lignes).toHaveLength(1);
      expect(JSON.parse(lignes[0] as string)).toEqual({
        type: "admin-audit-write-failed",
        eventType: "bot.created",
        targetId: "bot-5",
        error: "registre en panne (test #909)",
      });
      expect(lignes[0]).not.toContain("person-77");
    } finally {
      journal.mockRestore();
    }
  });

  test("un registre qui écrit reçoit la ligne, et rien ne part au journal", async () => {
    const lignes: AuditEventInput[] = [];
    const journal = spyOn(console, "error").mockImplementation(() => {});
    try {
      const ecrite = await auMieux(
        { insert: async (event) => void lignes.push(event) },
        "admin-audit-write-failed",
        ligne("bot-6"),
      );
      expect(ecrite).toBe(true);
      expect(lignes.map((event) => event.targetId)).toEqual(["bot-6"]);
      expect(journal).not.toHaveBeenCalled();
    } finally {
      journal.mockRestore();
    }
  });
});

describe("refusSansTrace", () => {
  const route = (error: unknown) =>
    new Hono().get("/", (context) => {
      const reponse = refusSansTrace(context, error);
      return reponse ?? context.json({ autre: true }, 500);
    });

  test("un refus du registre répond 503 audit.write_failed, et part au journal sans la requête", async () => {
    const journal = spyOn(console, "error").mockImplementation(() => {});
    try {
      const reponse = await route(
        new TraceRefuseeError(
          "bot.created",
          // La forme d'un échec de requête de drizzle : la requête et ses valeurs dans le message.
          Object.assign(
            new Error(
              'Failed query: insert into "audit_events" params: person-77,{"secret":"x"}',
            ),
            {
              query: 'insert into "audit_events"',
              params: ["person-77", '{"secret":"x"}'],
              cause: new Error("registre en panne (test #549)"),
            },
          ),
        ),
      ).request("http://t/");

      expect(reponse.status).toBe(503);
      expect(await reponse.json()).toEqual({
        error:
          "This change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.",
        code: "audit.write_failed",
        params: {},
      });
      const lignes = journal.mock.calls.map((args: unknown[]) =>
        String(args[0]),
      );
      expect(lignes).toHaveLength(1);
      expect(JSON.parse(lignes[0] as string)).toMatchObject({
        type: "changement-refuse-sans-trace",
        eventType: "bot.created",
      });
      expect(lignes[0]).not.toContain("person-77");
      expect(lignes[0]).not.toContain("secret");
    } finally {
      journal.mockRestore();
    }
  });

  test("toute autre erreur est laissée à la route", async () => {
    const reponse = await route(new Error("autre chose")).request("http://t/");
    expect(reponse.status).toBe(500);
  });
});
