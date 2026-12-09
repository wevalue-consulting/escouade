// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#845, relevé par l'autrice de la PR 843) : un instantané lancé dans le même tour qu'une
 * frappe dans « Message » et qu'Entrée sans ref.
 *
 * Une frappe par ref note son champ au focus une fois faite, mais seulement sur l'instantané d'où
 * vient sa ref (`moveFocus`). L'instantané passait hors du tour des frappes et des touches : pris par
 * l'ordinateur avant le `fill`, et gardé entre la lecture de la frappe et sa note, il remplaçait
 * l'instantané d'où venait la ref. La note ne s'appliquait plus, et Entrée se jugeait sur le focus
 * d'avant la frappe : sans élément quand l'instantané n'en marquait aucun, donc sans carte, et
 * l'ordinateur la pressait dans « Message » remplie. Le message partait sans carte.
 *
 * L'instantané prend maintenant son tour (`takeInProcess`, seat-turns.ts). Après la frappe faite et
 * notée, il marque la zone, et Entrée demande. Avant elle, la ref de la frappe, d'un instantané
 * remplacé, est refusée sans atteindre l'ordinateur. Seul, il n'attend rien.
 */
import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { recognizedSend } from "../src/approvals/policy";
import type {
  ApprovalCandidate,
  ApprovalContinuation,
  ApprovalGate,
} from "../src/approvals/types";
import { withApprovalContext } from "../src/approvals/types";
import {
  ComputerStoppedError,
  StaleSnapshotError,
} from "../src/computer/client";
import { botSeat, seatText } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotElement } from "../src/computer/schema";
import { createSeatTurns } from "../src/computer/seat-turns";
import { createInMemorySnapshotStore } from "../src/computer/snapshot-store";

const PAGE = "https://mail.example.org/boite/nouveau";
const SEAT = botSeat("bot-845");
const AUTRE_SIEGE = botSeat("bot-845-autre");
const ACTOR = { id: "personne-845" };
const TEXTE = "Le compte rendu 845 est en ligne.";

const ELEMENTS: SnapshotElement[] = [
  { ref: "e1", role: "textbox", name: "Message" },
  { ref: "e2", role: "textbox", name: "Objet" },
  { ref: "e6", role: "button", name: "Gras" },
  { ref: "e7", role: "textbox", name: "Rechercher un message" },
];

/** Une promesse que le test tient, puis rend. */
function retenue() {
  let rendre = () => {};
  const promesse = new Promise<void>((resolve) => {
    rendre = resolve;
  });
  return { promesse, rendre };
}

/** Laisse passer tout ce qui n'attend pas une promesse retenue. */
const unInstant = () => Bun.sleep(20);

/** La page d'un siège, telle que l'ordinateur la tient. */
type Page = {
  generation: number;
  /** L'élément qui a le focus : aucun au départ, c'est la page elle-même. */
  focus?: string;
  contenu: Map<string, string>;
  /** Ce qu'Entrée a envoyé de « Message ». */
  envoyes: string[];
};

/**
 * Un ordinateur qui tient la page de chaque siège, comme le vrai :
 * - un instantané passe à la génération suivante et marque l'élément au focus ;
 * - une frappe refuse une ref d'un instantané remplacé (409 `stale`), puis remplit son champ et y
 *   met le focus ;
 * - une touche jugée au focus vérifie que l'élément l'a toujours ;
 * - Entrée sans élément presse là où est le focus, et envoie « Message » s'il est rempli.
 *
 * Mais il ne fait pas attendre l'instantané derrière la frappe : il le prend pendant qu'elle est
 * retenue (`retenir.type`), entre la lecture de sa ref et son `fill`. C'est l'ordinateur dont la
 * frappe a passé son plafond (`BROWSER_TURN_LIMIT_MS`), et le cas de l'issue. Avec `frappeDabord`,
 * une frappe lancée avec l'instantané arrive la première chez lui : l'instantané l'attend un instant.
 *
 * La porte demande à la personne pour un envoi reconnu, comme celle d'un déploiement par défaut :
 * la touche attend sa carte (`HeadlessToolSuspension`), et rien ne part.
 */
async function setup(
  options: {
    frappeDabord?: boolean;
    /** Ce que la porte fait en plus, pendant qu'elle juge. */
    porte?: (candidate: ApprovalCandidate) => Promise<void>;
  } = {},
) {
  const pages = new Map<string, Page>();
  const pageDe = (seat: string) => {
    const page = pages.get(seat) ?? {
      generation: 6,
      contenu: new Map<string, string>(),
      envoyes: [],
    };
    pages.set(seat, page);
    return page;
  };
  const arrivees: string[] = [];
  const asked: ApprovalCandidate[] = [];
  const retenir: Partial<Record<string, Promise<void>>> = {};
  const frappeArrivee = retenue();
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.slice(1);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const seat = new Headers(init?.headers).get("x-openbot-bot-id") ?? "";
    const page = pageDe(seat);
    const nom = seat === SEAT.botId ? path : `${path} (autre siège)`;
    if (path === "snapshot") {
      if (options.frappeDabord && seat === SEAT.botId)
        await Promise.race([frappeArrivee.promesse, Bun.sleep(50)]);
      arrivees.push(nom);
      page.generation += 1;
      return Response.json({
        snapshotId: page.generation,
        url: PAGE,
        title: "Nouveau message",
        truncated: false,
        elements: ELEMENTS.map((element) =>
          element.ref === page.focus
            ? { ...element, focused: true as const }
            : element,
        ),
      });
    }
    arrivees.push(nom);
    const perimee = () =>
      Response.json(
        { error: "That list of elements is out of date.", stale: true },
        { status: 409 },
      );
    if (path === "type") {
      if (body.snapshotId !== page.generation) return perimee();
      if (seat === SEAT.botId) frappeArrivee.rendre();
      await retenir.type;
      page.focus = String(body.ref);
      page.contenu.set(String(body.ref), String(body.text));
      return Response.json({
        action: "type",
        ref: body.ref,
        characters: String(body.text).length,
        submitted: false,
        url: PAGE,
        elapsedMs: 1,
      });
    }
    await retenir[path];
    if (path === "key") {
      if (
        typeof body.focused === "string" &&
        (body.snapshotId !== page.generation || page.focus !== body.focused)
      )
        return perimee();
      const cible = typeof body.ref === "string" ? body.ref : page.focus;
      const message = page.contenu.get("e1");
      if (body.key === "Enter" && cible === "e1" && message)
        page.envoyes.push(message);
      return Response.json({
        action: "key",
        key: body.key,
        url: PAGE,
        elapsedMs: 1,
      });
    }
    return Response.json({ action: path, url: PAGE, elapsedMs: 1 });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    await options.porte?.(candidate);
    if (recognizedSend(candidate) === "sending")
      throw new HeadlessToolSuspension(
        "This action is waiting for your approval.",
        { kind: "approval", requestId: `demande-${asked.length}` },
      );
    return undefined;
  };
  const store = createInMemorySnapshotStore();
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async () => {} },
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate,
    snapshots: store,
  });
  // L'instantané d'où viennent les refs : la septième génération, sans élément au focus.
  await gateway.snapshot(SEAT);
  await gateway.snapshot(AUTRE_SIEGE);
  arrivees.length = 0;
  return {
    gateway,
    page: pageDe(SEAT.botId),
    arrivees,
    asked,
    retenir,
    store,
  };
}

type Monte = Awaited<ReturnType<typeof setup>>;

function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-845",
    threadId: "thread-845",
    toolCallId: `call-${toolName}-${JSON.stringify(args)}`,
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

function taper(monte: Monte) {
  const input = { ref: "e1", snapshotId: 7, text: TEXTE };
  return withApprovalContext(continuation("computer_type", input), () =>
    monte.gateway.type(SEAT, ACTOR, input),
  );
}

function presser(monte: Monte) {
  const input = { key: "Enter" };
  return withApprovalContext(continuation("computer_key", input), () =>
    monte.gateway.key(SEAT, ACTOR, input),
  );
}

type Appel = "instantané" | "frappe" | "touche";

function lancer(monte: Monte, appel: Appel): Promise<unknown> {
  if (appel === "instantané") return monte.gateway.snapshot(SEAT);
  return appel === "frappe" ? taper(monte) : presser(monte);
}

const elementOf = (candidate: ApprovalCandidate | undefined) =>
  (candidate?.target as { element?: SnapshotElement } | undefined)?.element;

const touches = (asked: ApprovalCandidate[]) =>
  asked.filter((each) => each.toolRef === "computer_key");

/** La touche attend sa carte : un envoi reconnu dans « Message », que l'ordinateur n'a pas reçu. */
function carteDEnvoi(monte: Monte, touche: PromiseSettledResult<unknown>) {
  expect(touche.status).toBe("rejected");
  expect((touche as PromiseRejectedResult).reason).toBeInstanceOf(
    HeadlessToolSuspension,
  );
  const jugee = touches(monte.asked).at(-1);
  expect(elementOf(jugee)?.name).toBe("Message");
  expect(recognizedSend(jugee as ApprovalCandidate)).toBe("sending");
  expect(monte.arrivees).not.toContain("key");
}

const ORDRES: Appel[][] = [
  ["instantané", "frappe", "touche"],
  ["instantané", "touche", "frappe"],
  ["frappe", "instantané", "touche"],
  ["frappe", "touche", "instantané"],
  ["touche", "instantané", "frappe"],
  ["touche", "frappe", "instantané"],
];

describe("un instantané, une frappe dans « Message » et Entrée sans ref, lancés dans le même tour (#845)", () => {
  test("le cas de l'issue : la frappe est chez l'ordinateur, l'instantané et Entrée la suivent ; l'instantané attend qu'elle soit faite et notée, marque la zone, et Entrée demande", async () => {
    const monte = await setup();
    const frappe = retenue();
    monte.retenir.type = frappe.promesse;
    const tapee = taper(monte);
    await unInstant();
    expect(monte.arrivees).toEqual(["type"]);
    const lances = Promise.allSettled([
      monte.gateway.snapshot(SEAT),
      presser(monte),
    ]);
    await unInstant();
    // Ni l'instantané ni la touche ne sont partis : l'ordinateur n'a rien pris avant le `fill`.
    expect(monte.arrivees).toEqual(["type"]);
    expect(touches(monte.asked)).toEqual([]);
    frappe.rendre();
    await tapee;
    const [vue, touche] = await lances;

    expect(monte.arrivees).toEqual(["type", "snapshot"]);
    expect(vue?.status).toBe("fulfilled");
    expect(
      (vue as PromiseFulfilledResult<{ snapshotId: number }>).value,
    ).toMatchObject({ snapshotId: 8 });
    // L'instantané, pris après le `fill`, marque la zone : la note de la frappe n'est pas perdue.
    const gardee = await monte.store.load(seatText(SEAT));
    expect(gardee?.snapshotId).toBe(8);
    expect(gardee?.elements.get("e1")?.focused).toBe(true);
    carteDEnvoi(monte, touche as PromiseSettledResult<unknown>);
    expect(monte.page.envoyes).toEqual([]);
  });

  test.each(
    ORDRES.flatMap((ordre) => [
      [ordre.join(", "), "où la frappe arrive avant l'instantané", ordre, true],
      [ordre.join(", "), "qui les prend comme elles arrivent", ordre, false],
    ]) as [string, string, Appel[], boolean][],
  )(
    "en appels parallèles (%s), chez un ordinateur %s : rien ne part sans carte",
    async (_nom, _ordinateur, ordre, frappeDabord) => {
      const monte = await setup({ frappeDabord });
      const frappe = retenue();
      monte.retenir.type = frappe.promesse;
      const lances = Promise.allSettled(
        ordre.map((appel) => lancer(monte, appel)),
      );
      await unInstant();
      frappe.rendre();
      const reglees = await lances;
      const resultat = (appel: Appel) =>
        reglees[ordre.indexOf(appel)] as PromiseSettledResult<unknown>;
      const avant = (premier: Appel, second: Appel) =>
        ordre.indexOf(premier) < ordre.indexOf(second);

      // Entrée n'a jamais été pressée dans « Message » remplie sans que la personne l'ait vue.
      expect(monte.page.envoyes).toEqual([]);
      expect(resultat("instantané").status).toBe("fulfilled");
      if (avant("instantané", "frappe")) {
        // Sa ref vient d'un instantané remplacé : refusée sans atteindre l'ordinateur.
        expect(resultat("frappe").status).toBe("rejected");
        expect(
          (resultat("frappe") as PromiseRejectedResult).reason,
        ).toBeInstanceOf(StaleSnapshotError);
        expect(monte.arrivees).not.toContain("type");
      } else expect(resultat("frappe").status).toBe("fulfilled");
      if (avant("frappe", "touche") && avant("frappe", "instantané"))
        carteDEnvoi(monte, resultat("touche"));
      else {
        // Lancée avant la frappe, ou après une frappe refusée : elle part sur la page d'avant,
        // quand « Message » est encore vide.
        expect(resultat("touche").status).toBe("fulfilled");
        expect(elementOf(touches(monte.asked).at(-1))).toBeUndefined();
      }
    },
  );
});

describe("ce qui n'attend pas, et ce qui ne se bloque pas (#845)", () => {
  test("un instantané seul passe aussitôt", async () => {
    const monte = await setup();
    const vue = await Promise.race([
      monte.gateway.snapshot(SEAT),
      unInstant().then(() => "attend"),
    ]);
    expect(vue).toMatchObject({ snapshotId: 8 });
    expect(monte.arrivees).toEqual(["snapshot"]);
  });

  test("l'instantané d'un autre siège n'attend pas la frappe en cours", async () => {
    const monte = await setup();
    const frappe = retenue();
    monte.retenir.type = frappe.promesse;
    const tapee = taper(monte);
    await unInstant();
    await monte.gateway.snapshot(AUTRE_SIEGE);
    expect(monte.arrivees).toEqual(["type", "snapshot (autre siège)"]);
    frappe.rendre();
    await tapee;
  });

  test("un clic ou un défilement en cours du même siège ne retiennent pas l'instantané", async () => {
    const monte = await setup();
    const clic = retenue();
    monte.retenir.click = clic.promesse;
    const clique = withApprovalContext(
      continuation("computer_click", { ref: "e6", snapshotId: 7 }),
      () => monte.gateway.click(SEAT, ACTOR, { ref: "e6", snapshotId: 7 }),
    );
    await unInstant();
    await monte.gateway.snapshot(SEAT);
    expect(monte.arrivees).toEqual(["click", "snapshot"]);
    clic.rendre();
    await clique;
  });

  test("une touche qui attend sa carte rend son tour : l'instantané lancé après elle passe aussitôt", async () => {
    const monte = await setup();
    await taper(monte);
    const [touche, vue] = await Promise.allSettled([
      presser(monte),
      monte.gateway.snapshot(SEAT),
    ]);
    carteDEnvoi(monte, touche);
    expect(vue.status).toBe("fulfilled");
    expect(monte.arrivees).toEqual(["type", "snapshot"]);
  });

  test("un instantané demandé pendant la frappe qui tient le tour (par la porte, ici) y passe sans s'attendre lui-même", async () => {
    let vue: Promise<unknown> | undefined;
    const monte = await setup({
      porte: async (candidate) => {
        if (candidate.toolRef === "computer_type")
          vue = monte.gateway.snapshot(SEAT);
        await vue;
      },
    });
    const fin = await Promise.race([
      Promise.allSettled([taper(monte)]).then(() => "fini"),
      Bun.sleep(1_000).then(() => "bloqué"),
    ]);
    expect(fin).toBe("fini");
    expect(await vue).toMatchObject({ snapshotId: 8 });
    // Pris pendant la frappe, avant son envoi : l'ordinateur refuse sa ref, d'un instantané remplacé.
    expect(monte.arrivees).toEqual(["snapshot", "type"]);
  });

  test("Arrêter pendant l'attente : l'instantané n'est pas pris, et la frappe va à son terme", async () => {
    const monte = await setup();
    const frappe = retenue();
    monte.retenir.type = frappe.promesse;
    const tapee = taper(monte);
    await unInstant();
    const arret = new AbortController();
    const vue = monte.gateway
      .snapshot(SEAT, arret.signal)
      .catch((error: unknown) => error);
    await unInstant();
    arret.abort();
    expect(await vue).toBeInstanceOf(ComputerStoppedError);
    frappe.rendre();
    await tapee;
    expect(monte.arrivees).toEqual(["type"]);
  });
});

describe("les tours d'un déploiement : un instantané ne demande rien à Postgres (#845)", () => {
  test("il passe par la file du réplica sans la connexion du verrou, qui ne répond pas ici", async () => {
    const turns = createSeatTurns(
      "postgres://personne:rien@127.0.0.1:1/aucune",
      { maxWaitMs: 100 },
    );
    try {
      expect(await turns.takeInProcess("siege", async () => "passé")).toBe(
        "passé",
      );
    } finally {
      await turns.close();
    }
  });
});
