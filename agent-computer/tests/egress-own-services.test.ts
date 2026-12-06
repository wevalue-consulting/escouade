// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#112) : les services du déploiement qu'une politique refuse (`refusedServices`, le SearXNG
 * du déploiement pour un collègue IA), refusés par le filtre du poste quelle que soit la politique,
 * une règle de plage comprise, par leur nom et par l'adresse où un autre nom se résout. Et les
 * adresses IPv6 qui portent une IPv4 (mappée, NAT64), jugées par l'IPv4 qu'elles joignent.
 *
 * Sans navigateur ni DNS : un résolveur de test répond à la place du système.
 *
 * Escouade (#333, 6 décembre 2026) : les noms en `svc.cluster.local` sont ceux des services de
 * Kubernetes. Kubernetes n'est pas pris en charge aujourd'hui (chart Helm retiré le 6 décembre 2026,
 * #105), mais ces noms restent des noms internes, refusés où que tourne le déploiement : les tests
 * les gardent (voir `INTERNAL_NAME_SUFFIXES`, src/egress.ts).
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  createServer as createHttpServer,
  type IncomingMessage,
} from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import {
  type EgressPolicy,
  egressDecision,
  egressFor,
  egressPolicyFor,
  handleEgressPolicyRequest,
  isAlwaysDenied,
  parseEgressPolicy,
  setEgressPolicy,
  setEgressResolver,
  startEgressFilter,
  stopEgressFilter,
} from "../src/egress";

const SERVICE = "172.18.0.4";
const OWN_SERVICE = (host: string) =>
  `${host} is one of this deployment's own services, which no Bot may reach. Bots search with their search tool.`;

describe("ce qu'une poussée porte", () => {
  test("les services refusés sont lus en forme canonique, sans doublon", () => {
    expect(
      parseEgressPolicy({
        mode: "allow_all",
        rules: [],
        refusedServices: ["SearXNG.", "searxng", "[::1]", "my_searxng"],
      }),
    ).toEqual({
      ok: true,
      policy: {
        mode: "allow_all",
        rules: [],
        refusedServices: ["searxng", "::1", "my_searxng"],
      },
    });
  });

  test("sans services refusés, la politique est celle d'avant", () => {
    for (const refusedServices of [undefined, null, []])
      expect(
        parseEgressPolicy({ mode: "deny_all", rules: [], refusedServices }),
      ).toEqual({ ok: true, policy: { mode: "deny_all", rules: [] } });
  });

  test("une liste mal formée est refusée, et ne change rien", async () => {
    for (const refusedServices of [
      "searxng",
      [42],
      [""],
      ["a b"],
      ["searxng/search"],
    ])
      expect(
        parseEgressPolicy({ mode: "allow_all", rules: [], refusedServices }).ok,
      ).toBe(false);
    setEgressPolicy("veille", { mode: "deny_all", rules: [] });
    const answer = await handleEgressPolicyRequest(
      "veille",
      new Request("http://computer/egress-policy", {
        method: "PUT",
        body: JSON.stringify({
          policy: { mode: "allow_all", rules: [], refusedServices: [7] },
        }),
      }),
    );
    expect(answer.status).toBe(400);
    expect(egressPolicyFor("veille")).toEqual({ mode: "deny_all", rules: [] });
    setEgressPolicy("veille", null);
  });
});

/** Toute politique, chacune avec des règles qui admettraient SearXNG sans le refus. */
const POLICIES: EgressPolicy[] = [
  { mode: "allow_all", rules: [] },
  {
    mode: "allowlist_only",
    rules: [
      { type: "cidr", value: "172.16.0.0/12" },
      { type: "cidr", value: "0.0.0.0/0" },
      { type: "domain", value: "searxng" },
      { type: "domain", value: "svc.cluster.local" },
      { type: "domain", value: "internal" },
      { type: "domain", value: "escouade" },
      { type: "domain", value: "nip.io" },
    ],
  },
  {
    mode: "defaults_plus_allowlist",
    rules: [{ type: "cidr", value: "172.16.0.0/12" }],
  },
];

describe("un service refusé l'est sous toute politique", () => {
  const refusing = (policy: EgressPolicy, services = ["searxng"]) => ({
    ...policy,
    refusedServices: services,
  });

  test("par son nom, les noms en dessous et ses noms internes de même premier mot", () => {
    for (const policy of POLICIES) {
      for (const host of [
        "searxng",
        "SearXNG.",
        "www.searxng",
        "searxng.escouade.svc",
        "searxng.escouade.svc.cluster.local",
        "searxng.internal",
      ]) {
        const decision = egressDecision(refusing(policy), host, 8080);
        expect([policy.mode, host, decision.allowed]).toEqual([
          policy.mode,
          host,
          false,
        ]);
      }
    }
    expect(
      egressDecision(refusing(POLICIES[0] as EgressPolicy), "searxng", 8080)
        .reason,
    ).toBe(OWN_SERVICE("searxng"));
  });

  test("par l'adresse où un autre nom se résout, sur tout port, sous toutes ses écritures", () => {
    for (const policy of POLICIES) {
      for (const [host, resolved] of [
        ["172.18.0.4.nip.io", [SERVICE]],
        ["searxng.escouade", [SERVICE]],
        ["rebind.example.test", ["93.184.215.14", SERVICE]],
        ["mapped.example.test", ["::ffff:172.18.0.4"]],
        ["hex.example.test", ["::ffff:ac12:4"]],
        ["nat64.example.test", ["64:ff9b::ac12:4"]],
        [SERVICE, []],
        ["[::ffff:ac12:4]", []],
      ] as const) {
        const decision = egressDecision(
          refusing(policy),
          host,
          443,
          resolved,
          "bot",
          [SERVICE],
        );
        expect([policy.mode, host, decision.allowed]).toEqual([
          policy.mode,
          host,
          false,
        ]);
        expect(decision.reason).toContain("this deployment's own services");
      }
    }
  });

  test("une adresse de service écrite telle quelle est refusée sans résolution", () => {
    const policy = refusing(POLICIES[1] as EgressPolicy, ["172.18.0.4"]);
    expect(egressDecision(policy, SERVICE, 8080).allowed).toBe(false);
    expect(egressDecision(policy, "[::ffff:172.18.0.4]", 80).allowed).toBe(
      false,
    );
    expect(egressDecision(policy, "x.nip.io", 80, ["172.18.0.4"]).allowed).toBe(
      false,
    );
    // L'adresse du service écrite ou résolue en IPv6 mappée retient aussi l'IPv4 qu'elle porte.
    for (const mapped of ["::ffff:172.18.0.4", "::ffff:ac12:4"]) {
      const byAddress = egressDecision(
        refusing(POLICIES[1] as EgressPolicy, [mapped]),
        SERVICE,
        8080,
      );
      const byResolution = egressDecision(
        refusing(POLICIES[1] as EgressPolicy),
        "x.nip.io",
        443,
        [SERVICE],
        "bot",
        [mapped],
      );
      expect([mapped, byAddress.allowed, byResolution.allowed]).toEqual([
        mapped,
        false,
        false,
      ]);
    }
    // Une adresse n'a pas de nom en dessous ni de premier mot : `172.lan` n'est pas elle.
    expect(
      egressDecision(
        { mode: "allow_all", rules: [], refusedServices: ["172.18.0.4"] },
        "172.lan",
        80,
      ).allowed,
    ).toBe(true);
  });

  test("le reste passe : un nom public de même premier mot, une autre adresse, et sans service rien ne change", () => {
    const allowAll = refusing({ mode: "allow_all", rules: [] });
    for (const [host, resolved] of [
      ["searxng.org", ["93.184.215.14"]],
      ["notsearxng", []],
      ["searxng.example.com", ["93.184.215.15"]],
      ["172.18.0.5.nip.io", ["172.18.0.5"]],
    ] as const)
      expect([
        host,
        egressDecision(allowAll, host, 443, resolved, "bot", [SERVICE]).allowed,
      ]).toEqual([host, true]);
    // Les mêmes règles, sans le refus, admettent ce qu'il retient : c'est bien lui qui refuse.
    for (const policy of POLICIES) {
      expect(
        egressDecision(policy, "172.18.0.4.nip.io", 443, [SERVICE]).allowed,
      ).toBe(true);
      expect(
        egressDecision(policy, "172.18.0.4.nip.io", 443, [SERVICE], "bot", [
          SERVICE,
        ]).allowed,
      ).toBe(true);
    }
  });

  test("worded for whoever is refused", () => {
    const policy = refusing({ mode: "allow_all", rules: [] });
    expect(egressDecision(policy, "searxng", 80, [], "anyone").reason).toBe(
      "searxng is one of this deployment's own services, which no Bot may reach.",
    );
    expect(egressDecision(policy, "searxng", 80, [], "person").reason).toBe(
      "This browser never opens searxng: it is one of this deployment's own services.",
    );
  });
});

describe("une adresse qui porte une IPv4 est jugée par l'IPv4 qu'elle joint", () => {
  test("une règle de plage IPv4 admet sa forme NAT64 et sa forme mappée, et rien d'autre", () => {
    const publicOnly: EgressPolicy = {
      mode: "allowlist_only",
      rules: [{ type: "cidr", value: "8.0.0.0/8" }],
    };
    for (const address of [
      "64:ff9b::808:808",
      "::ffff:808:808",
      "::ffff:8.8.8.8",
    ])
      expect([
        address,
        egressDecision(publicOnly, "dns64.example.test", 443, [address])
          .allowed,
      ]).toEqual([address, true]);
    for (const address of ["64:ff9b::a00:5", "::ffff:a00:5", "2001:db8::1"])
      expect([
        address,
        egressDecision(publicOnly, "dns64.example.test", 443, [address])
          .allowed,
      ]).toEqual([address, false]);
  });

  test("la forme mappée en hexadécimal des métadonnées est refusée sous « tout autoriser »", () => {
    // Le `BlockList` lit lui-même la forme mappée, en toute écriture (celle que `new URL` donne
    // comprise) : ce test tient ce comportement, dont le filtre dépend.
    expect(isAlwaysDenied("::ffff:a9fe:a9fe")).toBe(true);
    expect(isAlwaysDenied("[::ffff:a9fe:a9fe]")).toBe(true);
    expect(isAlwaysDenied("::ffff:808:808")).toBe(false);
    expect(
      egressDecision({ mode: "allow_all", rules: [] }, "[::ffff:a9fe:a9fe]", 80)
        .allowed,
    ).toBe(false);
  });
});

describe("le filtre résout le service et le nom demandé", () => {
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

  /** Un serveur TCP sur la boucle locale, qui accepte et referme. */
  async function listening(): Promise<number> {
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.end();
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as { port: number }).port;
  }

  /** Un CONNECT par le filtre, au nom du collègue IA : la tête de la réponse, et la raison d'un refus. */
  function connectAs(filterPort: number, target: string): Promise<string> {
    const secret = egressFor("veille", {})?.password ?? "";
    return new Promise((resolve, reject) => {
      const socket: Socket = connect(filterPort, "127.0.0.1", () => {
        socket.write(
          `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(`veille:${secret}`).toString("base64")}\r\n\r\n`,
        );
      });
      let seen = "";
      socket.setTimeout(5_000, () => socket.destroy(new Error("timed out")));
      socket.on("data", (chunk) => {
        seen += chunk.toString();
        if (seen.includes("\r\n\r\n") && !seen.startsWith("HTTP/1.1 403")) {
          socket.destroy();
          resolve(seen);
        }
      });
      socket.on("end", () => resolve(seen));
      socket.on("error", reject);
    });
  }

  test("en direct : un nom qui se résout vers l'adresse du service est refusé, même sous une règle de plage qui la contient", async () => {
    const origin = await listening();
    const filter = await startEgressFilter({ env: {} });
    let service = ["127.0.0.3"];
    setEgressResolver(async (host) => {
      if (host === "searxng") return service;
      if (host === "rebind.example.test") return ["127.0.0.3"];
      if (host === "moved.example.test") return ["127.0.0.1"];
      if (host === "site.example.test") return ["127.0.0.1"];
      throw new Error(`no answer for ${host}`);
    });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "cidr", value: "127.0.0.0/8" }],
      refusedServices: ["searxng"],
    });
    expect(await connectAs(filter.port, "rebind.example.test:8080")).toContain(
      OWN_SERVICE("rebind.example.test"),
    );
    expect(await connectAs(filter.port, "127.0.0.3:8080")).toContain(
      OWN_SERVICE("127.0.0.3"),
    );
    expect(await connectAs(filter.port, "[::ffff:7f00:3]:8080")).toContain(
      "403",
    );
    // La règle de plage admet le reste : c'est le refus du service qui retient les deux premiers.
    expect(
      await connectAs(filter.port, `site.example.test:${origin}`),
    ).toContain("200");
    // Le service a changé d'adresse : il est résolu à chaque connexion.
    expect(
      await connectAs(filter.port, `moved.example.test:${origin}`),
    ).toContain("200");
    service = ["127.0.0.1"];
    expect(
      await connectAs(filter.port, `moved.example.test:${origin}`),
    ).toContain(OWN_SERVICE("moved.example.test"));
  });

  test("en direct : un service que le poste ne résout pas reste refusé par son nom", async () => {
    const filter = await startEgressFilter({ env: {} });
    setEgressResolver(async (host) => {
      if (host === "searxng.escouade.svc.cluster.local") return ["127.0.0.3"];
      throw new Error(`no answer for ${host}`);
    });
    setEgressPolicy("veille", {
      mode: "allow_all",
      rules: [],
      refusedServices: ["searxng"],
    });
    expect(
      await connectAs(filter.port, "searxng.escouade.svc.cluster.local:8080"),
    ).toContain(OWN_SERVICE("searxng.escouade.svc.cluster.local"));
  });

  test("derrière un proxy amont : le nom est résolu pour être comparé, et un nom que le poste ne résout pas part au proxy amont", async () => {
    const asked: string[] = [];
    const upstream = createHttpServer((_request, response) =>
      response.end("reached"),
    );
    upstream.on("connect", (request: IncomingMessage, socket: Socket) => {
      asked.push(request.url ?? "");
      socket.end("HTTP/1.1 200 Connection Established\r\n\r\nreached");
    });
    servers.push(upstream as unknown as Server);
    await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done));
    const upstreamPort = (upstream.address() as { port: number }).port;
    const filter = await startEgressFilter({
      env: { EGRESS_PROXY_DEFAULT: `http://127.0.0.1:${upstreamPort}` },
    });
    const lookedUp: string[] = [];
    setEgressResolver(async (host) => {
      lookedUp.push(host);
      if (host === "searxng") return ["10.0.0.7"];
      if (host === "rebind.example.test") return ["10.0.0.7"];
      throw new Error(`only the upstream proxy resolves ${host}`);
    });
    // Une règle de domaine seule : sans service refusé, le poste ne résoudrait rien.
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "example.test" }],
      refusedServices: ["searxng"],
    });
    expect(await connectAs(filter.port, "rebind.example.test:443")).toContain(
      OWN_SERVICE("rebind.example.test"),
    );
    expect(await connectAs(filter.port, "site.example.test:443")).toContain(
      "200",
    );
    expect(asked).toEqual(["site.example.test:443"]);
    expect(lookedUp).toContain("rebind.example.test");

    // Sans service refusé, rien n'est résolu derrière le proxy amont, comme avant.
    lookedUp.length = 0;
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "example.test" }],
    });
    expect(await connectAs(filter.port, "rebind.example.test:443")).toContain(
      "200",
    );
    expect(lookedUp).toEqual([]);
  });

  test("une commande du terminal, sans identifiant, est jugée par toutes les politiques, le refus du service compris", async () => {
    const filter = await startEgressFilter({ env: {} });
    setEgressResolver(async (host) =>
      host === "searxng" || host === "rebind.example.test" ? ["127.0.0.3"] : [],
    );
    setEgressPolicy("veille", {
      mode: "allow_all",
      rules: [],
      refusedServices: ["searxng"],
    });
    setEgressPolicy("person-0123456789abcdef0123456789abcdef", {
      mode: "allow_all",
      rules: [],
    });
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(filter.port, "127.0.0.1", () => {
        socket.write(
          "CONNECT rebind.example.test:8080 HTTP/1.1\r\nHost: rebind.example.test:8080\r\n\r\n",
        );
      });
      let seen = "";
      socket.setTimeout(5_000, () => socket.destroy(new Error("timed out")));
      socket.on("data", (chunk) => {
        seen += chunk.toString();
      });
      socket.on("end", () => resolve(seen));
      socket.on("error", reject);
    });
    expect(answer).toContain(
      "rebind.example.test is one of this deployment's own services",
    );
  });
});
