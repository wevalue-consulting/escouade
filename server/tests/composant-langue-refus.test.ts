// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { dataFunction, readerLanguage } from "../src/components/functions";
import { createComponentRoutes } from "../src/components/routes";
import type { Database } from "../src/db/client";

/**
 * Escouade (#24) : la raison d'un refus qu'un composant montre à une personne (le rapport des refus,
 * `recentRefusals`) est dite dans la langue de son interface. Le serveur la recevait sans langue et
 * la rendait en anglais : « You declined it. » sous une interface en français.
 *
 * Sans base de données : la requête est remplacée par ses lignes, et la route par une boutique
 * factice qui note ce qu'on lui passe.
 */

/** Une base qui répond par ces lignes à n'importe quelle requête. */
function databaseAnswering(rows: unknown[]): Database {
  return { execute: async () => rows } as unknown as Database;
}

const DECLINED_ROW = {
  at: "2026-12-04T10:00:00.000Z",
  bot: "courrier",
  what: "bot.declined",
  reason: DECLINED_BY_PERSON,
};

describe("le rapport des refus", () => {
  const refusals = dataFunction("recentRefusals");
  if (!refusals) throw new Error("recentRefusals n'existe plus");

  test("dit la raison en français pour une interface en français", async () => {
    expect(
      await refusals.run(
        databaseAnswering([DECLINED_ROW]),
        {},
        { language: "fr" },
      ),
    ).toEqual({ rows: [{ ...DECLINED_ROW, reason: "Vous l'avez refusé." }] });
  });

  test("la dit en anglais quand l'appel ne dit pas de langue, comme avant", async () => {
    expect(await refusals.run(databaseAnswering([DECLINED_ROW]), {})).toEqual({
      rows: [{ ...DECLINED_ROW, reason: "You declined it." }],
    });
  });

  test("n'accepte que fr ou en, et l'anglais pour tout le reste", () => {
    expect(readerLanguage("fr")).toBe("fr");
    expect(readerLanguage("en")).toBe("en");
    for (const other of [undefined, null, "", "FR", "de", 1, { fr: true }])
      expect(readerLanguage(other)).toBe("en");
  });
});

describe("l'appel d'une fonction par un composant", () => {
  function app() {
    const passed: unknown[] = [];
    const store = {
      decide: async () => ({ allowed: true }),
      mayCall: async () => true,
      callFunction: async (
        _functionName: string,
        _args: Record<string, unknown>,
        language?: string,
      ) => {
        passed.push(language);
        return { rows: [] };
      },
    } as never;
    const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: "agente",
        email: "agente@openbot.test",
        role: "user",
      });
      await next();
    };
    return {
      passed,
      hono: new Hono().route(
        "/api/components",
        createComponentRoutes(store, signedIn, undefined, async () => true),
      ),
    };
  }

  async function call(hono: Hono, body: Record<string, unknown>) {
    return hono.request("http://t/api/components/showActivityReport/call", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agentId: "courrier",
        function: "recentRefusals",
        args: {},
        ...body,
      }),
    });
  }

  test("passe la langue de l'interface, hors des arguments du composant", async () => {
    const { hono, passed } = app();
    expect((await call(hono, { language: "fr" })).status).toBe(200);
    expect((await call(hono, {})).status).toBe(200);
    expect((await call(hono, { language: "klingon" })).status).toBe(200);
    expect(passed).toEqual(["fr", "en", "en"]);
  });
});
