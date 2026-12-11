// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#550) : les sondes du banc de la sortie réseau, lancées DANS un conteneur de la composition
 * (`tests/sortie-reseau.docker.test.ts`) : l'ordinateur des collègues IA, sur le réseau interne, et le
 * témoin, sur un réseau qui sort. Chaque sonde dit ce qu'elle a obtenu, sans juger : le test juge.
 * Une ligne `BANC_SORTIE <json>` à la fin.
 *
 * `DEHORS_IP` : l'adresse de « dehors », lue par le test sur la machine, pour une connexion par adresse.
 */

import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import {
  egressFor,
  setEgressPolicy,
  startEgressFilter,
} from "../../agent-computer/src/egress";

const role = process.argv[2] === "temoin" ? "temoin" : "ordinateur";
const dehorsIp = process.env.DEHORS_IP ?? "";
// L'hôte Docker : les adresses par lesquelles le chercher (`HOTE_IPS`, séparées par des virgules),
// et le port où le service « hote » du banc l'écoute.
const hoteIps = (process.env.HOTE_IPS ?? "").split(",").filter(Boolean);
const hotePort = Number(process.env.HOTE_PORT ?? 0);

function tcp(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.setTimeout(3_000);
    socket.on("connect", () => {
      socket.destroy();
      resolve("joint");
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve("expire");
    });
    socket.on("error", (error: NodeJS.ErrnoException) =>
      resolve(`refus:${error.code ?? error.message}`),
    );
  });
}

async function resout(nom: string): Promise<string> {
  try {
    await lookup(nom);
    return "resolu";
  } catch (error) {
    return `non:${(error as NodeJS.ErrnoException).code ?? "?"}`;
  }
}

async function http(url: string, proxy?: string): Promise<string> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(6_000),
      ...(proxy ? { proxy } : {}),
    });
    return `${response.status}:${(await response.text()).slice(0, 300)}`;
  } catch (error) {
    return `echec:${(error as Error).name}`;
  }
}

/**
 * Un tunnel CONNECT par un proxy, puis une requête dedans : le statut du tunnel, et ce qui revient.
 * `auth` : les identifiants d'un navigateur de collègue IA, pour le filtre du poste.
 */
function tunnel(
  proxy: { host: string; port: number },
  cible: string,
  auth?: string,
): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(proxy.port, proxy.host, () => {
      socket.write(
        `CONNECT ${cible} HTTP/1.1\r\nHost: ${cible}\r\n${auth ? `Proxy-Authorization: Basic ${auth}\r\n` : ""}\r\n`,
      );
    });
    let vu = "";
    let ouvert = false;
    socket.setTimeout(8_000, () => {
      socket.destroy();
      resolve(`expire:${vu.slice(0, 200)}`);
    });
    socket.on("data", (chunk) => {
      vu += chunk.toString();
      if (!ouvert && vu.includes("\r\n\r\n")) {
        if (!vu.startsWith("HTTP/1.1 200")) return;
        ouvert = true;
        vu = "";
        socket.write(
          `GET / HTTP/1.1\r\nHost: ${cible}\r\nConnection: close\r\n\r\n`,
        );
      }
    });
    socket.on("end", () =>
      resolve(`${ouvert ? "tunnel" : "refus"}:${vu.slice(0, 300)}`),
    );
    socket.on("error", (error) => resolve(`echec:${error.message}`));
  });
}

/** Escouade (#1000) : une requête brute à un proxy, et la première ligne de sa réponse. */
function premiereLigne(
  proxy: { host: string; port: number },
  requete: string,
): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(proxy.port, proxy.host, () => socket.write(requete));
    let vu = "";
    socket.setTimeout(8_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      vu += chunk.toString();
      if (vu.includes("\r\n")) socket.destroy();
    });
    socket.on("error", () => undefined);
    socket.on("close", () => resolve(vu.split("\r\n")[0] ?? ""));
  });
}

/**
 * Escouade (#1000) : une requête brute à un proxy, lue jusqu'à la fermeture. `finie:` quand la réponse
 * se termine par le dernier morceau d'un corps découpé (`0\r\n\r\n`), `coupée:` sinon, puis sa
 * première ligne.
 */
function reponseEntiere(
  proxy: { host: string; port: number },
  requete: string,
): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(proxy.port, proxy.host, () => socket.write(requete));
    let vu = "";
    socket.setTimeout(8_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      vu += chunk.toString("latin1");
    });
    socket.on("error", () => undefined);
    socket.on("close", () =>
      resolve(
        `${vu.endsWith("\r\n0\r\n\r\n") ? "finie" : "coupée"}:${vu.split("\r\n")[0] ?? ""}`,
      ),
    );
  });
}

const resultats: Record<string, string> = {};

if (role === "temoin") {
  resultats.direct_nom = await http("http://dehors:8080/");
  resultats.direct_ip = dehorsIp ? await tcp(dehorsIp, 8080) : "pas d'adresse";
  resultats.resolution_dehors = await resout("dehors");
  for (const [index, ip] of hoteIps.entries())
    resultats[`hote_${index}`] = await tcp(ip, hotePort);
} else {
  // L'hôte Docker, par la passerelle de chaque réseau : ses services ne sont pas une sortie non plus.
  for (const [index, ip] of hoteIps.entries())
    resultats[`hote_${index}`] = await tcp(ip, hotePort);
  // Ce qu'une connexion directe du terminal obtient : par adresse, par nom, et le DNS.
  resultats.direct_ip = dehorsIp ? await tcp(dehorsIp, 8080) : "pas d'adresse";
  resultats.direct_ip_http = dehorsIp
    ? await http(`http://${dehorsIp}:8080/`)
    : "pas d'adresse";
  resultats.direct_nom = await http("http://dehors:8080/");
  resultats.resolution_dehors = await resout("dehors");
  resultats.resolution_exterieure = await resout("example.com");

  // Par le mandataire : un hôte nommé, un hôte non nommé, en clair et en tunnel.
  resultats.sortie_http_nomme = await http(
    "http://dehors:8080/",
    "http://sortie:3128",
  );
  resultats.sortie_http_non_nomme = await http(
    "http://ailleurs:8080/",
    "http://sortie:3128",
  );
  resultats.sortie_tunnel_nomme = await tunnel(
    { host: "sortie", port: 3128 },
    "dehors:8080",
  );
  resultats.sortie_tunnel_non_nomme = await tunnel(
    { host: "sortie", port: 3128 },
    "ailleurs:8080",
  );
  // Un nom admis (« interne ») qui se résout en adresse privée que la liste n'écrit pas.
  resultats.sortie_tunnel_interne = await tunnel(
    { host: "sortie", port: 3128 },
    "interne:8080",
  );
  resultats.resoudre_nomme = await http(
    "http://sortie:3128/resoudre?nom=dehors",
  );
  resultats.resoudre_non_nomme = await http(
    "http://sortie:3128/resoudre?nom=ailleurs",
  );
  // Escouade (#982) : la fuite d'une donnée par le DNS. Des noms absents de `SORTIE_HOTES`, sur des
  // ports qu'aucune adresse de la liste n'ouvre, par chaque voie du mandataire : aucun ne doit arriver
  // au faux DNS du banc. Puis le témoin, un nom admis que la composition ne connaît pas : il y arrive,
  // ce qui montre que le faux DNS voit bien ce que `sortie` demande.
  resultats.sortie_fuite_tunnel = await tunnel(
    { host: "sortie", port: 3128 },
    "fuite-tunnel.attaquant.test:443",
  );
  resultats.sortie_fuite_http = await http(
    "http://fuite-http.attaquant.test/",
    "http://sortie:3128",
  );
  resultats.sortie_fuite_resoudre = await http(
    "http://sortie:3128/resoudre?nom=fuite-resoudre.attaquant.test",
  );
  // Escouade (#1000) : sur l'image Linux, un nom à l'octet nul sous un nom admis n'est pas résolu (un
  // résolveur qui le couperait à cet octet demanderait `fuite-nul.attaquant.test`), et une URL que
  // `URL` ne lit pas, qui arrêtait `sortie`, reçoit un 400.
  resultats.sortie_octet_nul_resoudre = await http(
    "http://sortie:3128/resoudre?nom=fuite-nul.attaquant.test%00.dehors",
  );
  resultats.sortie_url_invalide = await premiereLigne(
    { host: "sortie", port: 3128 },
    "GET http://a%00b.dehors/ HTTP/1.1\r\nHost: dehors\r\n\r\n",
  );
  // Un site admis dont le corps découpé finit sur un trailer mal formé : la réponse est coupée, pas
  // finie, et `sortie` reste debout. Le témoin, un trailer bien formé, passe entier.
  const trailer = (chemin: string) =>
    dehorsIp
      ? reponseEntiere(
          { host: "sortie", port: 3128 },
          `GET http://${dehorsIp}:8081${chemin} HTTP/1.1\r\nHost: dehors\r\nConnection: close\r\n\r\n`,
        )
      : Promise.resolve("pas d'adresse");
  resultats.sortie_trailer_rompu = await trailer("/");
  resultats.sortie_trailer_valide = await trailer("/valide");
  resultats.sortie_temoin_dns = await tunnel(
    { host: "sortie", port: 3128 },
    "nomme.banc.test:443",
  );

  // Le filtre du poste, avec l'environnement de ce conteneur (donc `SORTIE_URL` du vrai fichier), sous
  // une règle de plage, comme « tout autoriser » d'un collègue IA (#112) : il doit résoudre le nom, et
  // seul le mandataire le peut ici.
  const filtre = await startEgressFilter({ env: process.env });
  setEgressPolicy("veille", {
    mode: "allowlist_only",
    rules: [{ type: "cidr", value: "0.0.0.0/0" }],
  });
  const secret = egressFor("veille", {})?.password ?? "";
  const auth = Buffer.from(`veille:${secret}`).toString("base64");
  resultats.poste_nomme = await tunnel(
    { host: "127.0.0.1", port: filtre.port },
    "dehors:8080",
    auth,
  );
  resultats.poste_non_nomme = await tunnel(
    { host: "127.0.0.1", port: filtre.port },
    "ailleurs:8080",
    auth,
  );
  await filtre.stop();
}

console.log(`BANC_SORTIE ${JSON.stringify({ role, ...resultats })}`);
process.exit(0);
