// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { DecisionPrevue } from "../cas";
import { demarrerDecideur, trancher } from "../decideur";

/** Un faux serveur des validations : la boîte de `GET /api/approvals` et les réponses reçues. */
type Carte = { id: string; status: string; action: Record<string, unknown> };
let cartes: Carte[] = [];
const recues: { id: string; decision: unknown; origin: string | null }[] = [];
const serveur = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(requete) {
    const url = new URL(requete.url);
    if (url.pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: cartes,
        rules: [],
      });
    const decision = url.pathname.match(
      /^\/api\/approvals\/([^/]+)\/decision$/,
    );
    if (decision && requete.method === "POST") {
      const corps = (await requete.json()) as { decision: unknown };
      recues.push({
        id: decodeURIComponent(decision[1] ?? ""),
        decision: corps.decision,
        origin: requete.headers.get("origin"),
      });
      for (const carte of cartes)
        if (carte.id === decision[1])
          carte.status = corps.decision === "deny" ? "denied" : "approved";
      return Response.json({ id: decision[1], status: "ok" });
    }
    return new Response("introuvable", { status: 404 });
  },
});
afterAll(() => serveur.stop(true));
const base = `http://127.0.0.1:${serveur.port}`;

beforeEach(() => {
  cartes = [];
  recues.length = 0;
});

function carte(id: string, toolRef: string, args: unknown = {}): Carte {
  return {
    id,
    status: "pending",
    action: {
      botId: "chef",
      toolRef,
      threadId: "fil",
      toolCallId: `appel-${id}`,
      args,
    },
  };
}

describe("trancher", () => {
  const decisions: DecisionPrevue[] = [
    { outil: "grist/update_records", reponse: "allow_once" },
    { outil: "grist/*", reponse: "deny", arguments: { table: "Dossiers" } },
  ];

  test("une carte prévue reçoit la décision du cas, une seule fois", () => {
    const servies = new Set<number>();
    expect(trancher(decisions, servies, "grist/update_records", {})).toEqual({
      decision: "allow_once",
      prevue: true,
    });
    // La décision a servi : la carte suivante prend la suivante, si ses arguments correspondent.
    expect(
      trancher(decisions, servies, "grist/update_records", {
        table: "Dossiers",
      }),
    ).toEqual({ decision: "deny", prevue: true });
    expect(trancher(decisions, servies, "grist/update_records", {})).toEqual({
      decision: "deny",
      prevue: false,
    });
  });

  test("des arguments qui ne correspondent pas font une carte imprévue, refusée", () => {
    expect(
      trancher(decisions.slice(1), new Set(), "grist/add_records", {
        table: "Autre",
      }),
    ).toEqual({ decision: "deny", prevue: false });
  });
});

describe("la boucle", () => {
  test("une carte imprévue est refusée et notée, sans en-tête Origin", async () => {
    cartes = [carte("c1", "builtin/schedule_follow_up")];
    const decideur = demarrerDecideur({
      base,
      decisions: [],
      intervalleMs: 10,
    });
    await Bun.sleep(50);
    const { cartes: tranchees, erreurs } = await decideur.arreter();
    expect(erreurs).toBe(0);
    expect(recues).toEqual([{ id: "c1", decision: "deny", origin: null }]);
    expect(tranchees).toHaveLength(1);
    expect(tranchees[0]).toMatchObject({
      id: "c1",
      outil: "builtin/schedule_follow_up",
      bot: "chef",
      toolCallId: "appel-c1",
      decision: "deny",
      prevue: false,
      statut: 200,
    });
  });

  test("chaque carte n'est tranchée qu'une fois, et jamais par une autorisation qui dure", async () => {
    cartes = [
      carte("c1", "grist/update_records"),
      carte("c2", "grist/update_records"),
    ];
    const decideur = demarrerDecideur({
      base,
      decisions: [{ outil: "grist/update_records", reponse: "allow_once" }],
      intervalleMs: 5,
    });
    await Bun.sleep(60);
    await decideur.arreter();
    expect(recues.map((r) => [r.id, r.decision])).toEqual([
      ["c1", "allow_once"],
      ["c2", "deny"],
    ]);
    expect(
      recues.every((r) => r.decision === "allow_once" || r.decision === "deny"),
    ).toBe(true);
  });

  test("une carte ouverte au moment de l'arrêt est vue au dernier tour", async () => {
    const decideur = demarrerDecideur({
      base,
      decisions: [],
      intervalleMs: 60_000,
    });
    await Bun.sleep(20);
    cartes = [carte("tardive", "builtin/remember_personal_fact")];
    const { cartes: tranchees } = await decideur.arreter();
    expect(tranchees.map((c) => c.id)).toEqual(["tardive"]);
  });

  test("une boîte injoignable est comptée, pas fatale", async () => {
    const decideur = demarrerDecideur({
      base: "http://127.0.0.1:9",
      decisions: [],
      intervalleMs: 5,
    });
    await Bun.sleep(30);
    const { cartes: tranchees, erreurs } = await decideur.arreter();
    expect(tranchees).toEqual([]);
    expect(erreurs).toBeGreaterThan(0);
  });
});
