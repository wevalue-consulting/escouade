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
 * Ce qui est tenu ici (décision de Félix, 2026-12-04, options b et c de la revue de la PR #107) :
 * - un nom interne écrit tel quel (un seul mot, même avec un point au bout ou devant ; `.local`,
 *   `.svc`, `.internal`, `.lan`, `.home.arpa`, `.localdomain`) est refusé avant que rien ne parte vers
 *   le poste, sous « tout autoriser », sous `deny_all`, sans politique connue, quand la lecture de la
 *   politique échoue, ou quand seule une règle de plage (`10.0.0.0/8`) pourrait le couvrir ;
 * - il ne passe que si une règle de domaine de la politique du collègue IA le couvre, sur ce port :
 *   un administrateur qui liste `erp.internal 8080` pour ses collègues IA l'a voulu ;
 * - le nom de `SEARXNG_URL`, les noms en dessous et les noms internes qui commencent par le même mot
 *   sont toujours refusés à un collègue IA, quelle que soit sa politique et même sur un poste de
 *   développement ; un nom public ou `searxng.<espace>` ne le sont pas (rien ne les distingue d'un
 *   site) ;
 * - l'option des postes de développement (`allowPrivateHosts`) laisse passer un autre nom interne,
 *   jamais les métadonnées du nuage ;
 * - un lien suivi est jugé comme une adresse tapée ;
 * - le branchement de `index.ts` (`computerNavigationOptions`) donne à chaque poste sa politique.
 */
import { describe, expect, test } from "bun:test";
import type { AuditStore } from "../src/audit";
import { computerNavigationOptions } from "../src/computer/bot-navigation";
import {
  type ComputerTransportOptions,
  createComputerTransport,
  INTERNAL_NAME_REFUSAL,
  NavigationRefusedError,
  SEARCH_SERVICE_REFUSAL,
  type SeatAddress,
} from "../src/computer/client";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { EgressPolicy } from "../src/computer/policy-network";
import type { ComputerProvider } from "../src/computer/provider";
import type { SnapshotResult } from "../src/computer/schema";
import { isInternalName, isServiceHost } from "../src/computer/target";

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
  searchService?: ComputerTransportOptions["searchService"],
) {
  const sent: string[] = [];
  const transport = createComputerTransport({
    allowPrivateHosts,
    ...(policyFor ? { networkPolicyFor: policyFor } : {}),
    ...(searchService ? { searchService } : {}),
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
  "http://searxng.escouade.svc:8080/",
  "http://machine.localdomain/",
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
      "searxng.escouade.svc",
      "machine.localdomain",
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

  test("passe seulement quand une règle de domaine de sa politique le couvre, sur ce port", async () => {
    const opened: Array<[EgressPolicy, string]> = [
      [ERP_LISTED, "http://erp.internal:8080/invoices"],
      [
        { ...ERP_LISTED, mode: "defaults_plus_allowlist" },
        "http://erp.internal:8080/invoices",
      ],
      // Une règle couvre les noms en dessous.
      [
        {
          mode: "allowlist_only",
          rules: [{ type: "domain", value: "intranet.lan" }],
        },
        "http://wiki.intranet.lan/accueil",
      ],
      // Sans port écrit, celui du protocole.
      [
        {
          mode: "allowlist_only",
          rules: [{ type: "domain", value: "erp.internal", ports: "443" }],
        },
        "https://erp.internal/factures",
      ],
    ];
    for (const [policy, url] of opened) {
      const bot = navigation(async () => policy);
      await expect(bot.navigate(url)).resolves.toMatchObject({ title: "Page" });
      expect({ url, sent: bot.sent }).toEqual({ url, sent: [url] });
    }
  });

  test("reste refusé sous deny_all, avec une règle de plage, ou hors du port et du nom listés", async () => {
    const refused: Array<[EgressPolicy, string]> = [
      [{ mode: "deny_all", rules: [] }, "http://erp.internal:8080/invoices"],
      // Une règle de plage privée ne s'applique qu'à une adresse : elle n'ouvre aucun nom.
      [
        {
          mode: "allowlist_only",
          rules: [
            { type: "cidr", value: "10.0.0.0/8" },
            { type: "cidr", value: "172.16.0.0/12" },
          ],
        },
        "http://searxng:8080/search?q=x",
      ],
      [
        {
          mode: "allowlist_only",
          rules: [{ type: "cidr", value: "10.0.0.0/8" }],
        },
        "http://erp.internal:8080/invoices",
      ],
      [ERP_LISTED, "http://erp.internal:9090/invoices"],
      [ERP_LISTED, "http://erp.internal/invoices"],
      [ERP_LISTED, "http://autre.internal:8080/"],
      [ERP_LISTED, "http://postgres:5432/"],
      [
        {
          mode: "allowlist_only",
          rules: [{ type: "domain", value: "erp.internal", ports: "443" }],
        },
        "http://erp.internal/factures",
      ],
    ];
    for (const [policy, url] of refused) {
      const bot = navigation(async () => policy);
      await expect(bot.navigate(url)).rejects.toThrow(INTERNAL_NAME_REFUSAL);
      expect({ url, sent: bot.sent }).toEqual({ url, sent: [] });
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

describe("les écritures qui ramènent à une adresse interne", () => {
  test("sont refusées comme l'adresse qu'elles désignent, avant que rien ne parte", async () => {
    const bot = navigation(() => ALLOW_ALL);
    for (const url of [
      // 127.0.0.1 en décimal, et en hexadécimal court : l'analyseur d'adresses les remet en forme.
      "http://2130706433/",
      "http://0x7f.1/",
      // 0.0.0.0.
      "http://0/",
      // L'identifiant ne change pas le nom.
      "http://u:p@searxng:8080/",
      // Une arobase pleine chasse n'est pas une arobase : l'adresse n'en est pas une.
      "http://u:p\uff20searxng:8080/",
      // Un point pleine chasse est un point, après IDNA.
      "http://erp\uff0einternal/",
    ]) {
      const error = await bot.navigate(url).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect({ url, refused: error instanceof NavigationRefusedError }).toEqual(
        { url, refused: true },
      );
    }
    expect(bot.sent).toEqual([]);
  });
});

describe("le SearXNG du déploiement", () => {
  const SEARXNG = "http://searxng:8080/search";
  const EVERYTHING_LISTED: EgressPolicy = {
    mode: "allowlist_only",
    rules: [
      { type: "domain", value: "searxng" },
      { type: "domain", value: "10.0.0.5" },
    ],
  };

  test("est refusé à un collègue IA même quand sa politique le nomme, et même sur un poste de développement", async () => {
    for (const [policy, allowPrivateHosts] of [
      [EVERYTHING_LISTED, false],
      [ALLOW_ALL, true],
      [EVERYTHING_LISTED, true],
    ] as const) {
      const bot = navigation(
        () => policy,
        allowPrivateHosts,
        () => SEARXNG,
      );
      for (const url of [
        "http://searxng:8080/search?q=!go%20x",
        "http://SEARXNG.:8080/",
        "http://searxng:9999/",
        "https://searxng/",
        "http://www.searxng:8080/",
        "http://u:p@searxng:8080/",
      ]) {
        await expect(bot.navigate(url)).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
      }
      expect({
        policy: policy.mode,
        allowPrivateHosts,
        sent: bot.sent,
      }).toEqual({
        policy: policy.mode,
        allowPrivateHosts,
        sent: [],
      });
    }
  });

  test("écrit par son adresse, il est refusé sous toutes ses écritures", async () => {
    const bot = navigation(
      () => ALLOW_ALL,
      true,
      () => "http://10.0.0.5:8080/search",
    );
    for (const url of [
      "http://10.0.0.5:8080/search?q=x",
      "http://[::ffff:10.0.0.5]:8080/",
      "http://167772165:8080/",
    ])
      await expect(bot.navigate(url)).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
    expect(bot.sent).toEqual([]);
  });

  test("ses autres noms internes, qui commencent par le même mot, sont refusés même quand une règle de domaine les couvre", async () => {
    const internalNames: EgressPolicy = {
      mode: "allowlist_only",
      rules: [
        { type: "domain", value: "*.svc.cluster.local" },
        { type: "domain", value: "svc" },
        { type: "domain", value: "internal" },
        { type: "domain", value: "lan" },
      ],
    };
    const bot = navigation(
      () => internalNames,
      false,
      () => SEARXNG,
    );
    for (const url of [
      "http://searxng.escouade.svc:8080/search?q=!go%20x",
      "http://searxng.escouade.svc.cluster.local:8080/search?q=!go%20x",
      "http://searxng.internal:8080/",
      "http://searxng.lan/",
      "http://.searxng.lan/",
    ])
      await expect(bot.navigate(url)).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
    expect(bot.sent).toEqual([]);
    // Un autre service interne que la même règle couvre passe.
    await expect(
      bot.navigate("http://erp.escouade.svc.cluster.local:8080/"),
    ).resolves.toMatchObject({ title: "Page" });
  });

  test("écrit par son nom complet, ses noms courts sont refusés aussi", async () => {
    const bot = navigation(
      () => ALLOW_ALL,
      true,
      () => "http://searxng.escouade.svc.cluster.local:8080/search",
    );
    for (const url of [
      "http://searxng:8080/",
      "http://searxng.escouade.svc:8080/",
      "http://searxng.escouade.svc.cluster.local/",
    ])
      await expect(bot.navigate(url)).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
    expect(bot.sent).toEqual([]);
  });

  test("un nom public qui commence par le même mot n'est pas visé, ni un nom à deux mots non réservé", async () => {
    const bot = navigation(
      () => ALLOW_ALL,
      false,
      () => SEARXNG,
    );
    // `searxng.escouade` (un service et son espace de noms) passe ce contrôle : rien dans l'écriture
    // ne le distingue de `searxng.org`. Seul le filtre du poste peut le retenir (#112).
    for (const url of ["https://searxng.org/", "http://searxng.escouade:8080/"])
      await expect(bot.navigate(url)).resolves.toMatchObject({ title: "Page" });
  });

  test("SEARXNG_URL est mise en forme : casse, point final, port implicite, IPv6 mappée", async () => {
    for (const [service, url] of [
      ["http://SEARXNG.:8080/search", "http://searxng:8080/"],
      ["http://searxng/search", "http://searxng:8080/search?q=x"],
      ["http://[::ffff:10.0.0.5]:8080/search", "http://10.0.0.5:8080/"],
      // Un nom public à plusieurs mots : sans mise en forme, son point final le ferait passer.
      [
        "http://searxng.example.org.:8080/search",
        "http://searxng.example.org:8080/",
      ],
    ] as const) {
      const bot = navigation(
        () => ALLOW_ALL,
        true,
        () => service,
      );
      await expect(bot.navigate(url)).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
      expect({ service, sent: bot.sent }).toEqual({ service, sent: [] });
    }
  });

  test("sans SEARXNG_URL, ou pour un autre nom, rien de plus n'est refusé", async () => {
    const without = navigation(
      () => ALLOW_ALL,
      true,
      () => null,
    );
    await expect(
      without.navigate("http://searxng:8080/"),
    ).resolves.toMatchObject({ title: "Page" });
    const other = navigation(
      () => ALLOW_ALL,
      true,
      () => SEARXNG,
    );
    for (const url of [
      "http://notsearxng:8080/",
      "http://searxng.example.com/",
      "https://www.service-public.fr/",
    ])
      await expect(other.navigate(url)).resolves.toMatchObject({
        title: "Page",
      });
    expect(isServiceHost("searxng", "pas une adresse")).toBe(false);
  });
});

describe("computerNavigationOptions, le branchement de index.ts", () => {
  const PERSON_POLICY: EgressPolicy = {
    mode: "allowlist_only",
    rules: [{ type: "domain", value: "searxng", ports: "8080" }],
  };
  const PERSON = `person-${"a".repeat(32)}`;

  test("donne à un collègue IA sa propre politique, et au navigateur d'une personne la sienne", async () => {
    const asked: string[] = [];
    const options = computerNavigationOptions({
      personBrowserPolicy: PERSON_POLICY,
      controls: () => ({
        policyForBot: async (botId) => {
          asked.push(botId);
          return ALLOW_ALL;
        },
      }),
      environment: {},
    });
    expect(await options.networkPolicyFor("bot-1")).toEqual(ALLOW_ALL);
    expect(await options.networkPolicyFor(PERSON)).toEqual(PERSON_POLICY);
    expect(asked).toEqual(["bot-1"]);
  });

  test("sans contrôles d'entreprise, un collègue IA n'a pas de politique, et un nom interne est refusé", async () => {
    const options = computerNavigationOptions({
      personBrowserPolicy: PERSON_POLICY,
      controls: () => undefined,
      environment: {},
    });
    expect(await options.networkPolicyFor("bot-1")).toBeUndefined();
    const bot = navigation(options.networkPolicyFor);
    await expect(bot.navigate("http://erp.internal:8080/")).rejects.toThrow(
      INTERNAL_NAME_REFUSAL,
    );
  });

  test("sans environnement donné, comme dans index.ts, lit SEARXNG_URL dans process.env", () => {
    const before = process.env.SEARXNG_URL;
    try {
      process.env.SEARXNG_URL = "http://searxng:8080";
      const options = computerNavigationOptions({
        personBrowserPolicy: PERSON_POLICY,
        controls: () => undefined,
      });
      expect(options.searchService()).toBe("http://searxng:8080/search");
      delete process.env.SEARXNG_URL;
      expect(options.searchService()).toBeNull();
    } finally {
      if (before === undefined) delete process.env.SEARXNG_URL;
      else process.env.SEARXNG_URL = before;
    }
  });

  test("lit SEARXNG_URL à chaque appel, et la navigation d'un collègue IA refuse ce SearXNG", async () => {
    const environment: Record<string, string | undefined> = {};
    const options = computerNavigationOptions({
      personBrowserPolicy: PERSON_POLICY,
      controls: () => ({ policyForBot: async () => ALLOW_ALL }),
      environment,
    });
    expect(options.searchService()).toBeNull();
    environment.SEARXNG_URL = "http://searxng:8080";
    expect(options.searchService()).toBe("http://searxng:8080/search");
    const bot = navigation(
      options.networkPolicyFor,
      true,
      options.searchService,
    );
    await expect(
      bot.navigate("http://searxng:8080/search?q=!go"),
    ).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
    expect(bot.sent).toEqual([]);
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
  function gatewayUnder(
    policy: EgressPolicy,
    searchService?: () => string | null,
  ) {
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
      ...(searchService ? { searchService } : {}),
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

  test("vers le SearXNG du déploiement, est refusé même quand sa politique le nomme", async () => {
    const { click, reached } = gatewayUnder(
      {
        mode: "allowlist_only",
        rules: [{ type: "domain", value: "searxng", ports: "8080" }],
      },
      () => "http://searxng:8080/search",
    );
    await expect(click("e1")).rejects.toThrow(SEARCH_SERVICE_REFUSAL);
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
