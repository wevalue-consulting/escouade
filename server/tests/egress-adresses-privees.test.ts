// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#112) : la politique que le poste d'un collègue IA reçoit (`botEgressPolicy`), et ce que
 * le filtre du poste en fait.
 *
 * - « Tout autoriser » devient l'internet public, la ligne du navigateur de la personne dans le nuage :
 *   un nom public qui pointe vers une adresse privée est refusé, et une redirection ou une ressource
 *   de la page aussi, puisqu'elle est une nouvelle requête au même filtre.
 * - `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` laisse tout ouvert ; les origines d'OpenBot restent ouvertes
 *   pendant un enregistrement.
 * - Le SearXNG du déploiement est refusé sous toute politique, par son nom et par son adresse.
 *
 * Bout à bout : la politique part par `pushEgressPolicy`, telle que le serveur l'envoie, et arrive au
 * vrai filtre par `handleEgressPolicyRequest`, telle que le poste la lit. Un résolveur de test répond
 * à la place du DNS, et rien ne quitte la boucle locale.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import {
  egressFor,
  handleEgressPolicyRequest,
  setEgressResolver,
  startEgressFilter,
  stopEgressFilter,
} from "../../agent-computer/src/egress";
import {
  botEgressPolicy,
  personBrowserEgressPolicy,
  publicInternetRanges,
  recorderOriginRules,
  withRecorderOrigins,
} from "../src/browser/egress";
import {
  type EgressPolicy,
  egressDecision,
  pushEgressPolicy,
} from "../src/computer/policy-network";

const SEARCH = "http://searxng:8080/search";
const ALLOW_ALL: EgressPolicy = { mode: "allow_all", rules: [] };
const forBot = (
  policy: EgressPolicy,
  options: { allowPrivateHosts?: boolean; searchService?: string | null } = {},
) =>
  botEgressPolicy(policy, {
    allowPrivateHosts: options.allowPrivateHosts ?? false,
    searchService: options.searchService,
  });

describe("la politique d'un collègue IA", () => {
  test("« tout autoriser » est l'internet public, la ligne du navigateur de la personne dans le nuage", () => {
    const person = personBrowserEgressPolicy({
      native: false,
      allowPrivateHosts: false,
      openbotUrls: [],
    });
    expect(forBot(ALLOW_ALL)).toEqual({
      mode: "allowlist_only",
      rules: person.rules,
    });
    expect(forBot(ALLOW_ALL).rules).toEqual(
      publicInternetRanges().map((value) => ({ type: "cidr", value })),
    );
    // Des règles gardées en base sous « tout autoriser » ne comptaient pas : elles ne rouvrent rien.
    expect(
      forBot({
        mode: "allow_all",
        rules: [{ type: "cidr", value: "10.0.0.0/8" }],
      }),
    ).toEqual(forBot(ALLOW_ALL));
  });

  test("sous AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS, « tout autoriser » reste tout autoriser", () => {
    expect(forBot(ALLOW_ALL, { allowPrivateHosts: true })).toEqual(ALLOW_ALL);
  });

  test("les autres modes ne changent pas", () => {
    for (const policy of [
      {
        mode: "allowlist_only",
        rules: [{ type: "cidr", value: "10.0.0.0/8", ports: "443" }],
      },
      {
        mode: "defaults_plus_allowlist",
        rules: [{ type: "domain", value: "erp.internal", ports: "8080" }],
      },
      { mode: "deny_all", rules: [] },
    ] as EgressPolicy[]) {
      expect(forBot(policy)).toEqual(policy);
      expect(forBot(policy, { allowPrivateHosts: true })).toEqual(policy);
    }
  });

  test("le SearXNG du déploiement est un service refusé, sous toute politique", () => {
    for (const policy of [
      ALLOW_ALL,
      { mode: "allowlist_only", rules: [] },
      { mode: "deny_all", rules: [] },
    ] as EgressPolicy[])
      for (const allowPrivateHosts of [false, true])
        expect(
          forBot(policy, { allowPrivateHosts, searchService: SEARCH })
            .refusedServices,
        ).toEqual(["searxng"]);
    // L'hôte de SEARXNG_URL en forme canonique : casse, point final, crochets d'une IPv6.
    for (const [service, host] of [
      ["http://SearXNG.Example.org.:8080/search", "searxng.example.org"],
      ["http://10.0.0.5:8080/search", "10.0.0.5"],
      ["http://[fd00::5]:8080/search", "fd00::5"],
    ])
      expect(
        forBot(ALLOW_ALL, { searchService: service }).refusedServices,
      ).toEqual([host]);
    // Sans SearXNG, rien.
    for (const none of [undefined, null, "", "pas une adresse"])
      expect(
        "refusedServices" in forBot(ALLOW_ALL, { searchService: none }),
      ).toBe(false);
  });

  test("le navigateur de la personne n'a pas ce refus : sa barre d'adresse ouvre SearXNG", () => {
    const person = personBrowserEgressPolicy({
      native: false,
      allowPrivateHosts: false,
      openbotUrls: [],
      searchPage: "http://searxng:8080/search?q=",
    });
    expect("refusedServices" in person).toBe(false);
    expect(egressDecision(person, "searxng", 8080).allowed).toBe(true);
  });

  test("pendant un enregistrement, les origines d'OpenBot s'ajoutent, et le refus de SearXNG reste", () => {
    const rules = recorderOriginRules({
      openbotUrls: ["http://127.0.0.1:3000", "https://openbot.internal"],
    });
    const recording = withRecorderOrigins(
      forBot(ALLOW_ALL, { searchService: SEARCH }),
      rules,
    );
    expect(recording.mode).toBe("allowlist_only");
    expect(recording.rules).toEqual([...forBot(ALLOW_ALL).rules, ...rules]);
    expect(recording.refusedServices).toEqual(["searxng"]);
    expect(egressDecision(recording, "127.0.0.1", 3000).allowed).toBe(true);
    expect(egressDecision(recording, "127.0.0.1", 5432).allowed).toBe(false);
    expect(
      egressDecision(recording, "openbot.internal", 443, ["10.1.2.3"]).allowed,
    ).toBe(true);
    // Un collègue IA dont le réseau est coupé n'a que ces origines, et garde le refus.
    expect(
      withRecorderOrigins(
        forBot({ mode: "deny_all", rules: [] }, { searchService: SEARCH }),
        rules,
      ),
    ).toEqual({
      mode: "allowlist_only",
      rules,
      refusedServices: ["searxng"],
    });
  });

  test("le filtre admet l'internet public et refuse tout nom dont une adresse est privée ou réservée", () => {
    const policy = forBot(ALLOW_ALL);
    const reaches = (host: string, resolved: string[] = []) =>
      egressDecision(policy, host, 443, resolved).allowed;
    expect(reaches("example.org", ["93.184.215.14"])).toBe(true);
    expect(
      reaches("example.org", ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"]),
    ).toBe(true);
    // Un réseau IPv6 seul avec DNS64 : l'adresse NAT64 d'un site public joint une IPv4 publique.
    expect(reaches("example.org", ["64:ff9b::5db8:d70e"])).toBe(true);
    for (const [host, resolved] of [
      ["172.18.0.4.nip.io", ["172.18.0.4"]],
      ["rebind.example.test", ["93.184.215.14", "10.0.0.5"]],
      ["loopback.example.test", ["127.0.0.1"]],
      ["cgnat.example.test", ["100.64.0.1"]],
      ["ula.example.test", ["fd00::1"]],
      ["mapped.example.test", ["::ffff:a00:5"]],
      ["nat64.example.test", ["64:ff9b::ac12:4"]],
      ["10.0.0.5", []],
      ["[fd00::1]", []],
    ] as const)
      expect([host, reaches(host, [...resolved])]).toEqual([host, false]);
    // Un nom que personne n'a résolu n'est admis par aucune plage.
    expect(reaches("example.org")).toBe(false);
  });
});

describe("bout à bout, par le filtre du poste", () => {
  const BOT = "veille";
  const servers: Server[] = [];
  afterEach(async () => {
    await stopEgressFilter();
    setEgressResolver(null);
    await Promise.all(
      servers
        .splice(0)
        .map((server) => new Promise((done) => server.close(() => done(null)))),
    );
  });

  /** La politique part comme le serveur la pousse, et arrive comme le poste la lit. */
  async function push(policy: EgressPolicy) {
    await pushEgressPolicy("http://computer.test", BOT, policy, {
      fetchImpl: (async (url: string, init: RequestInit) => {
        const request = new Request(url, init);
        expect(request.headers.get("x-openbot-bot-id")).toBe(BOT);
        return handleEgressPolicyRequest(BOT, request);
      }) as unknown as typeof fetch,
    });
  }

  /** Un serveur sur la boucle locale qui compte ses requêtes ; `answer` répond à chacune. */
  async function site(
    answer: (path: string) => {
      status: number;
      headers?: Record<string, string>;
      body?: string;
    },
  ): Promise<{ port: number; hits: string[] }> {
    const hits: string[] = [];
    const server = createServer((request, response) => {
      hits.push(request.url ?? "");
      const { status, headers, body } = answer(request.url ?? "");
      response.writeHead(status, headers).end(body ?? "");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { port: (server.address() as { port: number }).port, hits };
  }

  /** Une requête brute au filtre, au nom du collègue IA : la réponse entière, ou la tête d'un tunnel. */
  function ask(filterPort: number, head: string): Promise<string> {
    const secret = egressFor(BOT, {})?.password ?? "";
    const auth = `Proxy-Authorization: Basic ${Buffer.from(`${BOT}:${secret}`).toString("base64")}\r\n`;
    return new Promise((resolve, reject) => {
      const socket = connect(filterPort, "127.0.0.1", () => {
        socket.write(head.replace("\r\n\r\n", `\r\n${auth}\r\n`));
      });
      let seen = "";
      socket.setTimeout(5_000, () => socket.destroy(new Error("timed out")));
      socket.on("data", (chunk) => {
        seen += chunk.toString();
        if (seen.startsWith("HTTP/1.1 200 Connection Established\r\n\r\n")) {
          socket.destroy();
          resolve(seen);
        }
      });
      socket.on("end", () => resolve(seen));
      socket.on("error", reject);
    });
  }
  const get = (filterPort: number, url: string) =>
    ask(
      filterPort,
      `GET ${url} HTTP/1.1\r\nHost: ${new URL(url).host}\r\nConnection: close\r\n\r\n`,
    );
  const tunnel = (filterPort: number, target: string) =>
    ask(filterPort, `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  const status = (answer: string) => answer.split("\r\n")[0] ?? "";

  test("sous « tout autoriser », un nom public qui pointe vers une adresse privée est refusé, et une adresse privée aussi", async () => {
    const filter = await startEgressFilter({ env: {} });
    await push(forBot(ALLOW_ALL));
    setEgressResolver(async (host) => {
      if (host === "172.18.0.4.nip.io") return ["172.18.0.4"];
      if (host === "rebind.example.test") return ["93.184.215.14", "10.0.0.5"];
      throw new Error(`no answer for ${host}`);
    });
    for (const target of [
      "172.18.0.4.nip.io:8080",
      "rebind.example.test:443",
      "10.0.0.5:443",
      "[fd00::1]:443",
      "127.0.0.1:5432",
    ]) {
      const answer = await tunnel(filter.port, target);
      expect([target, status(answer)]).toEqual([
        target,
        "HTTP/1.1 403 Forbidden",
      ]);
      expect(answer).toContain(
        "is not on this deployment's network allowlist.",
      );
    }
  });

  test("une redirection vers une adresse privée est refusée au pas suivant, et une ressource de la page aussi", async () => {
    const inside = await site(() => ({ status: 200, body: "inside" }));
    const openbot = await site((path) =>
      path === "/start"
        ? {
            status: 302,
            headers: {
              location: `http://rebind.example.test:${inside.port}/landed`,
            },
          }
        : { status: 200, body: "openbot" },
    );
    const filter = await startEgressFilter({ env: {} });
    // OpenBot sur la boucle locale, ouvert au collègue IA pendant un enregistrement seulement.
    const recording = withRecorderOrigins(
      forBot(ALLOW_ALL),
      recorderOriginRules({
        openbotUrls: [`http://127.0.0.1:${openbot.port}`],
      }),
    );
    await push(recording);
    setEgressResolver(async (host) => {
      if (host === "rebind.example.test") return ["127.0.0.1"];
      throw new Error(`no answer for ${host}`);
    });

    // Le filtre rend la redirection telle quelle : il ne la suit pas lui-même.
    const first = await get(
      filter.port,
      `http://127.0.0.1:${openbot.port}/start`,
    );
    expect(status(first)).toBe("HTTP/1.1 302 Found");
    const location = /\r\nlocation: (\S+)/i.exec(first)?.[1] ?? "";
    expect(location).toBe(`http://rebind.example.test:${inside.port}/landed`);
    // Le navigateur, ou `curl -L`, la suit par le même filtre : refusée.
    expect(status(await get(filter.port, location))).toBe(
      "HTTP/1.1 403 Forbidden",
    );
    // Une image, un script ou un `fetch` de la page : la même requête, le même refus, en http comme en https.
    expect(
      status(
        await get(
          filter.port,
          `http://rebind.example.test:${inside.port}/pixel.png`,
        ),
      ),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(
      status(await tunnel(filter.port, `rebind.example.test:${inside.port}`)),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(inside.hits).toEqual([]);
    expect(openbot.hits).toEqual(["/start"]);

    // Sans enregistrement, le collègue IA n'a pas même l'origine d'OpenBot sur la boucle locale.
    await push(forBot(ALLOW_ALL));
    expect(
      status(await get(filter.port, `http://127.0.0.1:${openbot.port}/`)),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(openbot.hits).toEqual(["/start"]);
  });

  test("sous AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS, l'adresse privée s'ouvre, jamais SearXNG", async () => {
    const inside = await site(() => ({ status: 200, body: "inside" }));
    const filter = await startEgressFilter({ env: {} });
    await push(
      forBot(ALLOW_ALL, { allowPrivateHosts: true, searchService: SEARCH }),
    );
    setEgressResolver(async (host) => {
      if (host === "rebind.example.test") return ["127.0.0.1"];
      if (host === "searxng") return ["127.0.0.9"];
      if (host === "172.18.0.4.nip.io") return ["127.0.0.9"];
      // Un autre nom du même service, à une autre adresse : refusé par son nom seul.
      if (host === "searxng.escouade.svc.cluster.local") return ["127.0.0.10"];
      throw new Error(`no answer for ${host}`);
    });
    expect(
      status(await tunnel(filter.port, `rebind.example.test:${inside.port}`)),
    ).toBe("HTTP/1.1 200 Connection Established");
    for (const target of [
      "searxng:8080",
      "searxng.escouade.svc.cluster.local:8080",
      "172.18.0.4.nip.io:8080",
      "127.0.0.9:80",
    ])
      expect([target, await tunnel(filter.port, target)]).toEqual([
        target,
        expect.stringContaining(
          "is one of this deployment's own services, which no Bot may reach.",
        ),
      ]);
  });

  test("SearXNG reste refusé sous une liste qui admet sa plage et ses noms", async () => {
    const filter = await startEgressFilter({ env: {} });
    await push(
      forBot(
        {
          mode: "allowlist_only",
          rules: [
            { type: "cidr", value: "127.0.0.0/8" },
            { type: "domain", value: "svc.cluster.local" },
            { type: "domain", value: "nip.io" },
          ],
        },
        { searchService: SEARCH },
      ),
    );
    setEgressResolver(async (host) =>
      host === "searxng" || host.endsWith(".nip.io") ? ["127.0.0.9"] : [],
    );
    for (const target of [
      "127.0.0.9.nip.io:8080",
      "searxng.escouade.svc.cluster.local:8080",
      "127.0.0.9:8080",
    ])
      expect([target, status(await tunnel(filter.port, target))]).toEqual([
        target,
        "HTTP/1.1 403 Forbidden",
      ]);
  });
});
