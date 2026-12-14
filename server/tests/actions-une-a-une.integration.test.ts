// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AppVariables } from "../src/auth/guards";
import {
  ComputerStoppedError,
  ComputerUnavailableError,
} from "../src/computer/client";
import { createComputerGateway, FOCUS_UNKNOWN } from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";
import type { SnapshotResult } from "../src/computer/schema";
import {
  createSeatTurns,
  SEAT_BUSY,
  type SeatTurns,
} from "../src/computer/seat-turns";
import { createSnapshotStore } from "../src/computer/snapshot-store";
import { createDatabase } from "../src/db/client";
import { computerSnapshot } from "../src/db/schema";
import { approvalRequests } from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#837, relevé par la revue de la PR 836) : une frappe et une touche du même siège, sur
 * deux réplicas qui ne partagent que Postgres, devant la vraie porte des validations et ses réglages
 * par défaut.
 *
 * Le réplica A tape dans « Message » par sa ref, et l'ordinateur prend son temps ; le réplica B reçoit
 * Entrée sans ref au même moment. B jugeait la touche sur « Rechercher », que l'instantané marquait,
 * avant que A note la frappe : ni catégorie ni carte, et l'ordinateur pressait Entrée dans la zone
 * remplie. B attend maintenant le tour du siège, que A tient dans Postgres jusqu'à la note du focus :
 * la touche se juge sur la zone, la porte demande, et rien ne part sans la conversation où demander.
 * Un autre siège n'attend pas ; un réplica qui meurt rend ses tours ; un tour gardé trop longtemps
 * fait refuser l'action, sans la faire.
 *
 * Escouade (#845) : un instantané prend son tour dans la file du réplica, pas le verrou de Postgres.
 *
 * Escouade (#888) : un test lance l'action qui doit attendre quand l'autre tient le tour, à un signal
 * (`arrivee`, `signal`), jamais après un délai. Le verrou de chaque réplica se prend sur sa propre
 * connexion, neuve au premier tour : 30 ms après la frappe de A, il arrivait que A n'ait pas encore le
 * tour. La touche de B le prenait alors la première, et partait avant la frappe, comme elle le doit
 * quand elle arrive la première. Les délais qui restent laissent à un verrou cassé le temps de se
 * montrer : quand il tient, ils ne changent rien à ce que le test voit.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `une-a-une-${randomUUID()}`;
const owner = `${prefix}-personne`;
const botId = `${prefix}-bot`;
const autreBot = `${prefix}-autre-bot`;
const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
const reached: string[] = [];
/** Les instantanés que l'ordinateur a pris, par siège (#845). */
const pris: string[] = [];
const ouvertes: SeatTurns[] = [];

/** Ce que l'ordinateur retient, par chemin, jusqu'à ce que le test le rende. */
const retenues = new Map<string, Promise<void>>();
/** Ce que l'ordinateur fait échouer, par chemin, une fois (#841). */
const echecs = new Set<string>();
/** Ce qu'un test en échec n'a pas rendu, rendu avant le suivant. */
const aRendre = new Set<() => void>();
function retenir(path: string) {
  let rendre = () => {};
  retenues.set(
    path,
    new Promise<void>((resolve) => {
      rendre = resolve;
    }),
  );
  const rendue = () => {
    retenues.delete(path);
    aRendre.delete(rendue);
    rendre();
  };
  aRendre.add(rendue);
  return rendue;
}

/**
 * Escouade (#888) : ce qui attend qu'une action atteigne l'ordinateur, par chemin (« autre /key » pour
 * l'autre siège), à demander avant de la lancer. Une frappe ou une touche arrivée à l'ordinateur
 * tient le tour de son siège : elle l'a pris avant d'être jugée, et ne le rend qu'une fois faite et
 * notée.
 */
const guetteurs = new Map<string, () => void>();
function arrivee(path: string): Promise<void> {
  const { recu, donner } = signal();
  guetteurs.set(path, donner);
  return recu;
}

/** Escouade (#888) : ce qu'un test attend avant d'aller plus loin, au lieu d'un délai. */
function signal() {
  let donner = () => {};
  const recu = new Promise<void>((resolve) => {
    donner = resolve;
  });
  return { recu, donner };
}

const SNAPSHOT: SnapshotResult = {
  snapshotId: 7,
  url: "https://chat.example.org/room/equipe",
  title: "Équipe",
  truncated: false,
  elements: [
    { ref: "e1", role: "textbox", name: "Message" },
    { ref: "e2", role: "textbox", name: "Objet" },
    {
      ref: "e7",
      role: "textbox",
      name: "Rechercher un message",
      focused: true,
    },
  ],
};

/** Les tours d'un réplica : sa propre connexion au verrou, rendue à la fin. */
function tours(options?: { maxWaitMs?: number }): SeatTurns {
  const turns = createSeatTurns(testDatabaseUrl(), options);
  ouvertes.push(turns);
  return turns;
}

/** Un réplica : sa passerelle, ses tours et ses routes, qui ne partagent avec l'autre que la base. */
function replica() {
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => "http://agent-computer:4100",
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      list: async () => [],
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
    },
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
    approvalGate: (candidate) => service.gate(candidate),
    snapshots: createSnapshotStore(database),
    turns: tours(),
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const bot = new Headers(init?.headers).get("x-openbot-bot-id");
      if (path === "/snapshot") {
        pris.push(bot === autreBot ? "autre" : "siège");
        return Response.json(SNAPSHOT);
      }
      const at = `${bot === autreBot ? "autre " : ""}${path}`;
      const line =
        `${at} ${typeof init?.body === "string" ? init.body : ""}`.trim();
      reached.push(line);
      guetteurs.get(at)?.();
      guetteurs.delete(at);
      await retenues.get(at);
      if (echecs.delete(path))
        return Response.json({ error: "The action failed." }, { status: 502 });
      return Response.json({
        action: path.slice(1),
        url: SNAPSHOT.url,
        elapsedMs: 1,
      });
    }) as unknown as typeof fetch,
  });
  const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: owner,
      email: `${owner}@example.test`,
      role: "user",
    });
    await next();
  };
  const app = createComputerRoutes(
    gateway,
    {} as PolicyStore,
    asOwner,
    async () => true,
  );
  return (path: string, body?: unknown, bot = botId) =>
    app.request(`http://openbot.test/${bot}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

const a = replica();
const b = replica();

const forget = () =>
  database
    .delete(computerSnapshot)
    .where(like(computerSnapshot.computerId, `%${prefix}%`));

const marques = async () => {
  const rows = await database
    .select()
    .from(computerSnapshot)
    .where(like(computerSnapshot.computerId, `%/${botId}`));
  return Object.values(
    (rows[0]?.elements ?? {}) as Record<
      string,
      { ref: string; focused?: true }
    >,
  )
    .filter((element) => element.focused)
    .map((element) => element.ref);
};

beforeEach(async () => {
  for (const rendre of [...aRendre]) rendre();
  echecs.clear();
  guetteurs.clear();
  if (
    (await database.select().from(users).where(eq(users.id, owner))).length ===
    0
  )
    await database
      .insert(users)
      .values({ id: owner, email: `${owner}@x.test` });
  await forget();
  // Le réplica A prend l'instantané des deux sièges : « Rechercher » a le focus.
  expect((await a("/snapshot")).status).toBe(200);
  expect((await a("/snapshot", undefined, autreBot)).status).toBe(200);
  reached.length = 0;
  pris.length = 0;
});

afterAll(async () => {
  await Promise.all(ouvertes.map((turns) => turns.close()));
  await forget();
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner]));
  await database.$client.close();
});

describe("une frappe sur un réplica, Entrée sans ref sur l'autre, au même moment (#837)", () => {
  test("la frappe d'abord : la touche attend la note du focus, se juge sur « Message », la porte demande, et rien ne part", async () => {
    const rendre = retenir("/type");
    const frappeArrivee = arrivee("/type");
    const typed = a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 837 est en ligne.",
    });
    // #888 : la frappe à l'ordinateur, A tient le tour du siège.
    await frappeArrivee;
    const pressed = b("/key", { key: "Enter" });
    // Le temps qu'aurait B pour passer si le verrou ne tenait pas : quand il tient, rien ne passe.
    await Bun.sleep(150);
    // B attend le tour du siège : sa touche n'est ni jugée, ni à l'ordinateur.
    expect(reached).toHaveLength(1);
    expect(reached[0]).toStartWith("/type ");
    rendre();

    expect((await typed).status).toBe(200);
    const answer = await pressed;
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({
      needsConversation: true,
      notPerformed: true,
    });
    expect(reached).toHaveLength(1);
    expect(await approvals.list(owner)).toEqual([]);
  });

  test("la touche d'abord : elle part sur « Rechercher » avant la frappe, qui attend son tour et note la zone", async () => {
    const rendre = retenir("/key");
    const toucheArrivee = arrivee("/key");
    const pressed = a("/key", { key: "Enter" });
    // #888 : la touche à l'ordinateur, A tient le tour du siège.
    await toucheArrivee;
    const typed = b("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 837 est en ligne.",
    });
    await Bun.sleep(150);
    expect(reached).toEqual(['/key {"key":"Enter"}']);
    rendre();

    expect((await pressed).status).toBe(200);
    expect((await typed).status).toBe(200);
    expect(reached).toHaveLength(2);
    expect(reached[1]).toStartWith("/type ");
    expect(await marques()).toEqual(["e1"]);
  });

  test("un autre siège n'attend pas : sa touche part sur l'autre réplica pendant la frappe", async () => {
    const rendre = retenir("/type");
    const frappeArrivee = arrivee("/type");
    const typed = a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Bonjour",
    });
    await frappeArrivee;
    const pressed = await b("/key", { key: "Enter" }, autreBot);
    expect(pressed.status).toBe(200);
    expect(reached.at(-1)).toBe('autre /key {"key":"Enter"}');
    rendre();
    expect((await typed).status).toBe(200);
  });
});

describe("une frappe en échec et Entrée sans ref sur un réplica, avec la base et les tours d'un déploiement (#841)", () => {
  test("la frappe atteint l'ordinateur puis échoue : Entrée sans ref, lancée avec elle, est refusée sans être faite, et la marque d'avant reste", async () => {
    const rendre = retenir("/type");
    const frappeArrivee = arrivee("/type");
    echecs.add("/type");
    const typed = a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 841 est en ligne.",
    });
    await frappeArrivee;
    const pressed = a("/key", { key: "Enter" });
    await Bun.sleep(150);
    expect(reached).toHaveLength(1);
    expect(reached[0]).toStartWith("/type ");
    rendre();

    expect((await typed).status).not.toBe(200);
    const answer = await pressed;
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({
      stale: true,
      error: FOCUS_UNKNOWN,
    });
    expect(reached).toHaveLength(1);
    expect(await marques()).toEqual(["e7"]);
    expect(await approvals.list(owner)).toEqual([]);
  });

  test("un nouvel instantané rend le focus connu : la touche se juge sur l'élément qu'il marque", async () => {
    echecs.add("/type");
    const typed = await a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Bonjour",
    });
    expect(typed.status).not.toBe(200);
    expect((await a("/key", { key: "Enter" })).status).toBe(409);
    expect((await a("/snapshot")).status).toBe(200);
    expect((await a("/key", { key: "Enter" })).status).toBe(200);
    expect(reached.at(-1)).toBe('/key {"key":"Enter"}');
  });
});

describe("un instantané pendant une frappe, avec la base et les tours d'un déploiement (#845)", () => {
  test("sur le même réplica, il attend que la frappe soit faite et notée, et Entrée lancée après lui l'attend aussi : elle se juge sur « Message », et rien ne part", async () => {
    const rendre = retenir("/type");
    const frappeArrivee = arrivee("/type");
    const typed = a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Le compte rendu 845 est en ligne.",
    });
    await frappeArrivee;
    const vue = a("/snapshot");
    // L'instantané entre dans la file du réplica sans entrée-sortie, avant la fin de ce délai.
    await Bun.sleep(30);
    const pressed = a("/key", { key: "Enter" });
    await Bun.sleep(150);
    // L'ordinateur n'a rien pris pendant la frappe.
    expect(pris).toEqual([]);
    expect(reached).toHaveLength(1);
    rendre();

    expect((await typed).status).toBe(200);
    expect((await vue).status).toBe(200);
    expect(pris).toEqual(["siège"]);
    const answer = await pressed;
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({
      needsConversation: true,
      notPerformed: true,
    });
    expect(reached).toHaveLength(1);
    expect(await marques()).toEqual(["e1"]);
  });

  test("sur l'autre réplica, il ne prend pas le verrou du siège : il n'attend pas la frappe de l'autre réplica (#13)", async () => {
    const rendre = retenir("/type");
    const frappeArrivee = arrivee("/type");
    const typed = a("/type", {
      ref: "e1",
      snapshotId: SNAPSHOT.snapshotId,
      text: "Bonjour",
    });
    await frappeArrivee;
    // #888 : il répond pendant que A tient le tour, sans délai pour borner son attente. S'il attendait
    // la frappe, qui n'est rendue qu'après, il ne répondrait qu'au délai du test.
    const vue = await b("/snapshot");
    expect(vue.status).toBe(200);
    expect(pris).toEqual(["siège"]);
    rendre();
    expect((await typed).status).toBe(200);
  });
});

describe("le verrou d'un siège dans Postgres (#837)", () => {
  test("pris par un réplica, il fait attendre l'autre, qui le prend dès qu'il est rendu", async () => {
    const [premier, second] = [tours(), tours()];
    const siege = `${prefix}/siege-rendu`;
    const vus: string[] = [];
    let rendre = () => {};
    const pris = signal();
    const tenu = premier.take(siege, async () => {
      vus.push("premier");
      pris.donner();
      await new Promise<void>((resolve) => {
        rendre = resolve;
      });
    });
    await pris.recu;
    const attend = second.take(siege, async () => void vus.push("second"));
    await Bun.sleep(100);
    expect(vus).toEqual(["premier"]);
    rendre();
    await Promise.all([tenu, attend]);
    expect(vus).toEqual(["premier", "second"]);
  });

  test("un réplica qui meurt en le tenant le rend : sa connexion fermée, l'autre passe", async () => {
    const mourant = createSeatTurns(testDatabaseUrl());
    const survivant = tours();
    const siege = `${prefix}/siege-mort`;
    let rendre = () => {};
    const pris = signal();
    const tenu = mourant
      .take(siege, () => {
        pris.donner();
        return new Promise<void>((resolve) => {
          rendre = resolve;
        });
      })
      .catch(() => undefined);
    await pris.recu;
    let passe = false;
    const attend = survivant.take(siege, async () => {
      passe = true;
    });
    await Bun.sleep(100);
    expect(passe).toBe(false);
    await mourant.close();
    await attend;
    expect(passe).toBe(true);
    rendre();
    await tenu;
  });

  test("gardé trop longtemps par un autre réplica, l'action est refusée sans être faite", async () => {
    const premier = tours();
    const presse = tours({ maxWaitMs: 100 });
    const siege = `${prefix}/siege-garde`;
    let rendre = () => {};
    const pris = signal();
    const tenu = premier.take(siege, () => {
      pris.donner();
      return new Promise<void>((resolve) => {
        rendre = resolve;
      });
    });
    await pris.recu;
    let fait = false;
    const refuse = await presse
      .take(siege, async () => {
        fait = true;
      })
      .catch((error: unknown) => error);
    expect(refuse).toBeInstanceOf(ComputerUnavailableError);
    expect((refuse as Error).message).toBe(SEAT_BUSY);
    expect(fait).toBe(false);
    rendre();
    await tenu;
  });

  test("sur un même réplica, un appel arrêté en attendant ne laisse pas passer le suivant pendant celui qui tient le tour : le verrou de session, que la connexion du réplica tient déjà, ne l'arrêterait pas (revue de la PR 840)", async () => {
    const turns = tours();
    const siege = `${prefix}/siege-arret`;
    const vus: string[] = [];
    let rendre = () => {};
    const pris = signal();
    const tenu = turns.take(siege, async () => {
      vus.push("a début");
      pris.donner();
      await new Promise<void>((resolve) => {
        rendre = resolve;
      });
      vus.push("a fin");
    });
    await pris.recu;
    const arret = new AbortController();
    const arrete = turns
      .take(siege, async () => void vus.push("b"), arret.signal)
      .catch((error: unknown) => error);
    await Bun.sleep(20);
    arret.abort();
    expect(await arrete).toBeInstanceOf(ComputerStoppedError);
    const suivant = turns.take(siege, async () => void vus.push("d"));
    await Bun.sleep(100);
    expect(vus).toEqual(["a début"]);
    rendre();
    await Promise.all([tenu, suivant]);
    expect(vus).toEqual(["a début", "a fin", "d"]);
  });

  test("la connexion du verrou qui tombe se dit au journal, et le tour suivant passe sur une nouvelle (revue de la PR 840)", async () => {
    const turns = tours();
    const siege = `${prefix}/siege-coupe`;
    const cle = `escouade-tour-du-siege\u001f${siege}`;
    const journal: string[] = [];
    const coupee = signal();
    const avant = console.error;
    console.error = (line: unknown) => {
      journal.push(String(line));
      if (String(line).includes("connection-closed")) coupee.donner();
    };
    try {
      await turns.take(siege, async () => {
        await database.$client`
          select pg_terminate_backend(pid) from pg_locks
          where locktype = 'advisory' and objsubid = 1
            and classid::bigint = (hashtextextended(${cle}, 0) >> 32) & 4294967295
            and objid::bigint = hashtextextended(${cle}, 0) & 4294967295
        `;
        // #888 : la coupure vue par le réplica pendant qu'il tient le tour, pas après 100 ms.
        await coupee.recu;
      });
      expect(
        journal.some((line) =>
          line.includes('"type":"computer-seat-turn-connection-closed"'),
        ),
      ).toBe(true);
      expect(
        journal.find((line) => line.includes("connection-closed")),
      ).toContain('"turnsHeld":1');
      expect(await turns.take(siege, async () => "passé")).toBe("passé");
    } finally {
      console.error = avant;
    }
  });

  test("une prise réentrante compte un seul tour au journal (revue de la PR 840)", async () => {
    const turns = tours();
    const siege = `${prefix}/siege-reentrant`;
    const cle = `escouade-tour-du-siege\u001f${siege}`;
    const journal: string[] = [];
    const coupee = signal();
    const avant = console.error;
    console.error = (line: unknown) => {
      journal.push(String(line));
      if (String(line).includes("connection-closed")) coupee.donner();
    };
    try {
      await turns.take(siege, () =>
        turns.take(siege, async () => {
          await database.$client`
            select pg_terminate_backend(pid) from pg_locks
            where locktype = 'advisory' and objsubid = 1
              and classid::bigint = (hashtextextended(${cle}, 0) >> 32) & 4294967295
              and objid::bigint = hashtextextended(${cle}, 0) & 4294967295
          `;
          // #888 : la coupure vue par le réplica pendant qu'il tient le tour, pas après 100 ms.
          await coupee.recu;
        }),
      );
      expect(
        journal.find((line) => line.includes("connection-closed")),
      ).toContain('"turnsHeld":1');
    } finally {
      console.error = avant;
    }
  });

  test("deux sièges ne se gênent pas d'un réplica à l'autre", async () => {
    const [premier, second] = [tours(), tours()];
    let rendre = () => {};
    const pris = signal();
    const tenu = premier.take(`${prefix}/siege-un`, () => {
      pris.donner();
      return new Promise<void>((resolve) => {
        rendre = resolve;
      });
    });
    await pris.recu;
    expect(await second.take(`${prefix}/siege-deux`, async () => "passé")).toBe(
      "passé",
    );
    rendre();
    await tenu;
  });
});
