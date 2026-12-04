// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un collègue IA n'ouvre pas un nom du réseau interne par sa navigation (#63).
 *
 * Le plancher de navigation (`checkNavigationTarget`) ne résout pas le DNS : il refusait `localhost`
 * et les adresses privées écrites en chiffres, mais un nom à un seul mot, comme un service Docker
 * Compose (`http://searxng:8080/search?q=!go…`), passait. Sous la politique réseau par défaut
 * (« tout autoriser »), rien d'autre ne le retenait : le collègue IA ouvrait SearXNG lui-même, hors du
 * budget et de la syntaxe désarmée de l'outil de recherche.
 *
 * Ce qui est tenu ici :
 * - un nom interne (un seul mot, même avec un point au bout ou devant ; `.local`, `.internal`,
 *   `.lan`, `.home.arpa`) est refusé avant que rien ne parte vers le poste, sous « tout autoriser »,
 *   sans politique connue, ou quand la lecture de la politique échoue ;
 * - il passe quand la politique du collègue IA restreint ses destinations : un administrateur qui
 *   liste `erp.internal` pour ses collègues IA l'a voulu, et la politique refuse le reste ;
 * - l'option des postes de développement (`allowPrivateHosts`) le laisse passer, jamais les
 *   métadonnées du nuage ;
 * - un lien suivi est jugé comme une adresse tapée.
 */
import { describe, expect, test } from "bun:test";
import type { AuditStore } from "../src/audit";
import {
  type ComputerTransportOptions,
  createComputerTransport,
  INTERNAL_NAME_REFUSAL,
  NavigationRefusedError,
  type SeatAddress,
} from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { EgressPolicy } from "../src/computer/policy-network";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";
import { isInternalName } from "../src/computer/target";

const COMPUTER = "http://agent-computer:4100";

const ALLOW_ALL: EgressPolicy = { mode: "allow_all", rules: [] };
const ERP_LISTED: EgressPolicy = {
  mode: "allowlist_only",
  rules: [{ type: "domain", value: "erp.internal", ports: "8080" }],
};

/** Ce que la navigation d'un collègue IA envoie au poste, sous la politique que `policyFor` donne. */
function navigation(
  policyFor?: ComputerTransportOptions["networkPolicyFor"],
  allowPrivateHosts = false,
) {
  const sent: string[] = [];
  const transport = createComputerTransport({
    allowPrivateHosts,
    ...(policyFor ? { networkPolicyFor: policyFor } : {}),
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { url: string };
      sent.push(body.url);
      return Response.json({ url: body.url, title: "Page", elapsedMs: 1 });
    }) as unknown as typeof fetch,
  });
  return {
    sent,
    navigate: (url: string, seat: SeatAddress = "bot-1") =>
      transport.navigate(COMPUTER, seat, url),
  };
}

/** Les noms internes, tels qu'une page lue par le collègue IA pourrait les lui souffler. */
const INTERNAL = [
  "http://searxng:8080/search?q=!go%20march%C3%A9s",
  "http://SEARXNG:8080/",
  "http://searxng.:8080/",
  "http://.searxng:8080/",
  "http://searxng..:8080/",
  "http://searxng.escouade.svc.cluster.local:8080/",
  "http://erp.internal:8080/invoices",
  "http://erp.internal.:8080/invoices",
  "http://nas.lan/",
  "http://box.home.arpa/",
  "http://imprimante.local/",
];

describe("isInternalName", () => {
  test("reconnaît un nom à un seul mot et les suffixes réservés à un réseau privé", () => {
    for (const name of [
      "searxng",
      "SEARXNG",
      "searxng.",
      ".searxng",
      "agent-computer",
      "x.svc.cluster.local",
      "erp.internal",
      "erp.internal.",
      "nas.lan",
      "box.home.arpa",
      "imprimante.local",
    ])
      expect({ name, internal: isInternalName(name) }).toEqual({
        name,
        internal: true,
      });
  });

  test("laisse les noms publics, les adresses IP et un suffixe qui n'est pas le dernier mot", () => {
    for (const name of [
      "service-public.fr",
      "exemple.test",
      "intranet.example.com",
      "local.example.com",
      "x.notlocal",
      "mylan.fr",
      "10.0.0.5",
      "127.0.0.1",
      "[::1]",
      "::1",
      // Un service et son espace de noms Kubernetes : rien dans l'écriture ne le distingue d'un site.
      "searxng.escouade",
    ])
      expect({ name, internal: isInternalName(name) }).toEqual({
        name,
        internal: false,
      });
  });
});

describe("la navigation d'un collègue IA vers un nom interne", () => {
  test("est refusée sous « tout autoriser », sans politique, ou si la politique ne se lit pas, avant que rien ne parte", async () => {
    const sources: Record<
      string,
      ComputerTransportOptions["networkPolicyFor"] | undefined
    > = {
      "sans lecture de politique": undefined,
      "tout autoriser": () => ALLOW_ALL,
      "tout autoriser, plus tard": async () => ALLOW_ALL,
      "aucune politique": () => undefined,
      "lecture en erreur": () => {
        throw new Error("base indisponible");
      },
      "lecture rejetée": async () => {
        throw new Error("base indisponible");
      },
    };
    for (const [source, policyFor] of Object.entries(sources)) {
      const bot = navigation(policyFor);
      for (const url of INTERNAL) {
        const error = await bot.navigate(url).then(
          () => null,
          (thrown: unknown) => thrown,
        );
        expect({
          source,
          url,
          refused: error instanceof NavigationRefusedError,
        }).toEqual({ source, url, refused: true });
        expect((error as Error).message).toBe(INTERNAL_NAME_REFUSAL);
      }
      expect({ source, sent: bot.sent }).toEqual({ source, sent: [] });
    }
  });

  test("passe quand la politique du collègue IA ne laisse sortir que ce qu'un administrateur a nommé", async () => {
    for (const policy of [
      ERP_LISTED,
      { ...ERP_LISTED, mode: "defaults_plus_allowlist" as const },
      { mode: "deny_all" as const, rules: [] },
    ]) {
      const bot = navigation(async () => policy);
      await expect(
        bot.navigate("http://erp.internal:8080/invoices"),
      ).resolves.toMatchObject({ title: "Page" });
      expect({ mode: policy.mode, sent: bot.sent }).toEqual({
        mode: policy.mode,
        sent: ["http://erp.internal:8080/invoices"],
      });
    }
  });

  test("lit la politique du collègue IA qui navigue, y compris sur une place d'un poste partagé", async () => {
    const asked: string[] = [];
    const bot = navigation((botId) => {
      asked.push(botId);
      return ERP_LISTED;
    });
    await bot.navigate("http://erp.internal:8080/", "bot-7");
    await bot.navigate("http://erp.internal:8080/", {
      botId: "bot-9",
      personId: "person-1",
    });
    expect(asked).toEqual(["bot-7", "bot-9"]);
  });

  test("un nom public ne demande pas la politique et passe, même sous « tout autoriser »", async () => {
    let asked = 0;
    const bot = navigation(() => {
      asked += 1;
      return ALLOW_ALL;
    });
    for (const url of [
      "https://www.service-public.fr/",
      "https://intranet.example.com/hr",
      "https://www.qwant.com/?q=march%C3%A9s",
    ])
      await expect(bot.navigate(url)).resolves.toMatchObject({ title: "Page" });
    expect(asked).toBe(0);
  });

  test("l'option des postes de développement laisse passer un nom interne, jamais les métadonnées du nuage", async () => {
    const bot = navigation(() => ALLOW_ALL, true);
    await expect(
      bot.navigate("http://searxng:8080/search?q=x"),
    ).resolves.toMatchObject({ title: "Page" });
    await expect(
      bot.navigate("http://metadata.google.internal/computeMetadata/v1/"),
    ).rejects.toThrow(NavigationRefusedError);
    expect(bot.sent).toEqual(["http://searxng:8080/search?q=x"]);
  });
});

describe("un lien suivi par un collègue IA vers un nom interne", () => {
  const PAGE = "https://www.exemple.test/veille";
  const SNAPSHOT: SnapshotResult = {
    snapshotId: 5,
    url: PAGE,
    title: "Veille",
    truncated: false,
    elements: [
      {
        ref: "e1",
        role: "link",
        name: "Résultats",
        url: "http://searxng:8080/search?q=!go%20march%C3%A9s",
      },
      {
        ref: "e2",
        role: "link",
        name: "Factures",
        url: "http://erp.internal:8080/factures",
      },
    ],
  };

  /** Un gateway dont la politique réseau des collègues IA est `policy`, et ce qui atteint le poste. */
  function gatewayUnder(policy: EgressPolicy) {
    const reached: { path: string; url?: string }[] = [];
    const provider: ComputerProvider = {
      name: "test",
      isolation: "per-person",
      locate: async () => COMPUTER,
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
      list: async () => [],
    };
    const auditStore: AuditStore = { insert: async () => {} };
    const gateway = createComputerGateway({
      provider,
      auditStore,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      approvalGate: async () => undefined,
      networkPolicyFor: () => policy,
      fetchImpl: (async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        if (path === "/snapshot") return Response.json(SNAPSHOT);
        const body = init?.body
          ? (JSON.parse(String(init.body)) as { url?: string })
          : {};
        reached.push({ path, ...(body.url ? { url: body.url } : {}) });
        if (path === "/navigate")
          return Response.json({
            url: body.url,
            title: "Factures",
            text: "",
            truncated: false,
            elapsedMs: 1,
          });
        return Response.json({ action: "click", url: PAGE, elapsedMs: 1 });
      }) as unknown as typeof fetch,
    });
    const seat = botSeat("bot-1");
    const click = async (ref: string) => {
      await gateway.snapshot(seat);
      return gateway.click(seat, { id: "user-1" }, { ref, snapshotId: 5 });
    };
    return { click, reached };
  }

  test("est refusé comme l'adresse tapée, sans que le poste ne l'ouvre", async () => {
    const { click, reached } = gatewayUnder(ALLOW_ALL);
    await expect(click("e1")).rejects.toThrow(INTERNAL_NAME_REFUSAL);
    expect(reached).toEqual([]);
  });

  test("passe quand la politique réseau du collègue IA liste ce site interne", async () => {
    const { click, reached } = gatewayUnder(ERP_LISTED);
    await click("e2");
    expect(reached).toEqual([
      { path: "/navigate", url: "http://erp.internal:8080/factures" },
    ]);
  });
});
