// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { expect, test } from "bun:test";
import { mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Escouade (#550) : le banc Docker de la sortie réseau des ordinateurs des collègues IA.
 *
 * Il lance la vraie composition (`docker-compose.yml`, avec le profil du serveur dedans), à laquelle
 * `tests/fixtures/sortie-banc.compose.yml` ne change que les images : réseaux, variables et réglages
 * sont ceux du fichier livré. Puis il regarde, depuis l'ordinateur, ce qu'une connexion directe obtient,
 * et ce que le mandataire `sortie` admet. « dehors » (nommé dans `SORTIE_HOTES`) et « ailleurs » (pas
 * nommé) tiennent lieu d'Internet, sur un réseau qui sort ; un témoin, sur ce même réseau, montre qu'ils
 * répondent hors de la fermeture. Un faux DNS (#982) tient lieu des résolveurs de l'hôte : il compte
 * les noms que `sortie` fait partir au-delà de la composition, et aucun nom refusé ne doit y arriver.
 *
 * Le job « sortie (banc Docker) » de la CI pose `SORTIE_DOCKER_BENCH=required` : là, un Docker
 * injoignable fait échouer le banc au lieu de le sauter, car un banc sauté passerait pour vert (#392).
 * En local : `SORTIE_DOCKER_BENCH=on bun test tests/sortie-reseau.docker.test.ts`. Sans la variable,
 * il est sauté, et la suite ne le lance pas (`RUN_BY_THEIR_OWN_JOB`, `scripts/test-floor.ts`).
 */

const reglage = process.env.SORTIE_DOCKER_BENCH?.trim() ?? "";
const requis = reglage === "required";
const DEPOT = join(import.meta.dir, "..");
const IMAGE = "oven/bun:1.4.3-slim";

function docker(
  args: string[],
  env: Record<string, string> = {},
): { status: number; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["docker", ...args], {
    cwd: DEPOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: result.exitCode ?? 1,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

test.skipIf(!requis && reglage !== "on")(
  "la composition ferme la sortie réseau des ordinateurs, et sortie n'admet que SORTIE_HOTES",
  async () => {
    const version = docker(["version", "--format", "{{.Server.Version}}"]);
    if (version.status !== 0)
      throw new Error(
        `SORTIE_DOCKER_BENCH=${reglage}, et Docker ne répond pas : ${version.stderr.trim()}`,
      );

    const id = crypto.randomUUID().slice(0, 8);
    const projet = `banc-sortie-${id}`;
    const dossier = mkdtempSync(join(tmpdir(), "escouade-banc-sortie-"));
    // Le port où le service « hote » écoute, dans l'espace réseau de l'hôte Docker : tiré au sort, pour
    // ne rien heurter sur la machine.
    const hotePort = 20_000 + Math.floor(Math.random() * 10_000);
    // Le réseau qui sort, sur un sous-réseau tiré au sort, où « dehors » a une adresse fixe. Elle est
    // privée : `SORTIE_HOTES` l'écrit, avec son port comme la configuration le conseille, sans quoi la
    // garde des adresses de `sortie` la refuserait. « interne », l'autre nom d'« ailleurs », est nommé
    // sans son adresse : refusé par cette garde. « nomme.banc.test » est nommé, et seul le faux DNS du
    // banc (#982), à son adresse fixe, en reçoit la question. Le port 8081 de « dehors » répond un corps
    // découpé au trailer mal formé (#1000).
    const base = `10.${200 + Math.floor(Math.random() * 50)}.${Math.floor(Math.random() * 256)}`;
    const dehorsIpFixe = `${base}.10`;
    const env = {
      // Sans valeur par défaut depuis #1908, et sans quoi les services ne démarrent pas.
      COMPUTER_TOKEN: crypto.randomUUID(),
      COMPUTER_NAMESPACE: projet,
      SORTIE_HOTES: `dehors ${dehorsIpFixe}:8080 ${dehorsIpFixe}:8081 interne nomme.banc.test`,
      BANC_DEPOT: DEPOT,
      BANC_HOTE_PORT: String(hotePort),
      BANC_SOUS_RESEAU: `${base}.0/24`,
      BANC_PLAGE: `${base}.128/25`,
      BANC_DEHORS_IP: dehorsIpFixe,
      BANC_FAUX_DNS_IP: `${base}.11`,
    };
    const compose = (args: string[]) =>
      docker(
        [
          "compose",
          "-p",
          projet,
          "-f",
          join(DEPOT, "docker-compose.yml"),
          "-f",
          join(DEPOT, "tests/fixtures/sortie-banc.compose.yml"),
          "--project-directory",
          dossier,
          "--env-file",
          "/dev/null",
          "--profile",
          "openbot",
          ...args,
        ],
        env,
      );
    const reseau = `${projet}-ordinateurs`;

    try {
      if (docker(["image", "inspect", IMAGE]).status !== 0) {
        const pull = docker(["pull", IMAGE]);
        if (pull.status !== 0) throw new Error(pull.stderr);
      }
      const up = compose([
        "up",
        "-d",
        "--no-build",
        "--wait",
        "sortie",
        "agent-computer",
        "dehors",
        "ailleurs",
        "temoin",
        "hote",
        "faux-dns",
      ]);
      if (up.status !== 0) throw new Error(`${up.stdout}\n${up.stderr}`);

      // Le réseau tel que Docker l'a fait : interne, sans passerelle sur l'hôte.
      const inspect = docker(["network", "inspect", reseau]);
      expect(inspect.status).toBe(0);
      const [vu] = JSON.parse(inspect.stdout) as Array<{
        Internal: boolean;
        EnableIPv6: boolean;
        Options?: Record<string, string>;
        IPAM: { Config?: Array<{ Gateway?: string; Subnet?: string }> };
      }>;
      expect(vu?.Internal).toBe(true);
      expect(vu?.Options?.["com.docker.network.bridge.gateway_mode_ipv4"]).toBe(
        "isolated",
      );
      // L'IPv6 coupée sur ce moteur-ci, quel que soit son défaut, et sa passerelle isolée sinon : une
      // passerelle IPv6 joindrait l'hôte (revue de la PR 553). Chaque entrée d'IPAM est sans
      // passerelle : une seconde, IPv6, ferait échouer la vérification qui suit.
      expect(vu?.EnableIPv6).toBe(false);
      expect(vu?.Options?.["com.docker.network.bridge.gateway_mode_ipv6"]).toBe(
        "isolated",
      );
      expect(
        (vu?.IPAM.Config ?? []).map((config) => config.Gateway ?? ""),
      ).toEqual([""]);

      // L'hôte Docker : par l'adresse de passerelle du réseau des ordinateurs (la première du
      // sous-réseau, que l'hôte prendrait sans `isolated`), et par celle du réseau qui sort.
      const sousReseau = vu?.IPAM.Config?.[0]?.Subnet ?? "";
      expect(sousReseau).toMatch(/^\d+\.\d+\.\d+\.0\/\d+$/);
      const passerelleOrdinateurs = sousReseau.replace(/\.0\/\d+$/, ".1");
      const defaut = docker([
        "network",
        "inspect",
        "-f",
        "{{range .IPAM.Config}}{{.Gateway}}{{end}}",
        `${projet}_default`,
      ]).stdout.trim();
      expect(defaut).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      const dehors = compose(["ps", "-q", "dehors"]).stdout.trim();
      const dehorsIp = docker([
        "inspect",
        "-f",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
        dehors,
      ]).stdout.trim();
      expect(dehorsIp).toBe(dehorsIpFixe);

      const sonde = (service: string, role: string, hoteIps: string[]) => {
        const run = compose([
          "exec",
          "-T",
          "-e",
          `DEHORS_IP=${dehorsIp}`,
          "-e",
          `HOTE_IPS=${hoteIps.join(",")}`,
          "-e",
          `HOTE_PORT=${hotePort}`,
          service,
          "bun",
          "tests/fixtures/sortie-banc-sondes.ts",
          role,
        ]);
        const ligne = run.stdout
          .split("\n")
          .find((line) => line.startsWith("BANC_SORTIE "));
        if (!ligne)
          throw new Error(
            `aucun résultat de ${service} :\n${run.stdout}\n${run.stderr}`,
          );
        return JSON.parse(ligne.slice("BANC_SORTIE ".length)) as Record<
          string,
          string
        >;
      };

      // Le témoin : hors de la fermeture, « dehors » répond, par son nom comme par son adresse.
      // L'hôte aussi : son service répond par la passerelle du réseau qui sort.
      const temoin = sonde("temoin", "temoin", [defaut]);
      expect(temoin.direct_nom).toBe("200:dehors");
      expect(temoin.direct_ip).toBe("joint");
      expect(temoin.resolution_dehors).toBe("resolu");
      expect(temoin.hote_0).toBe("joint");

      const poste = sonde("agent-computer", "ordinateur", [
        passerelleOrdinateurs,
        defaut,
      ]);
      // L'hôte Docker, ni par la passerelle du réseau interne, qu'`isolated` retire, ni par celle de
      // l'autre réseau, vers lequel il n'y a pas de route.
      expect(poste.hote_0).toBeDefined();
      expect(poste.hote_0).not.toBe("joint");
      expect(poste.hote_1).toBeDefined();
      expect(poste.hote_1).not.toBe("joint");
      // Une connexion directe n'a nulle part où aller : ni par adresse, ni par nom, ni par le DNS.
      expect(poste.direct_ip).not.toBe("joint");
      expect(poste.direct_ip_http).toStartWith("echec:");
      expect(poste.direct_nom).toStartWith("echec:");
      expect(poste.resolution_dehors).toStartWith("non:");
      expect(poste.resolution_exterieure).toStartWith("non:");
      // Par le mandataire : l'hôte nommé est joint, l'autre refusé, en clair comme en tunnel.
      expect(poste.sortie_http_nomme).toBe("200:dehors");
      expect(poste.sortie_http_non_nomme).toStartWith("403:");
      expect(poste.sortie_tunnel_nomme).toStartWith("tunnel:");
      expect(poste.sortie_tunnel_nomme).toContain("dehors");
      expect(poste.sortie_tunnel_non_nomme).toStartWith("refus:HTTP/1.1 403");
      // Un nom admis qui se résout en adresse privée que la liste n'écrit pas : refusé (la garde des
      // adresses, revue de la PR 553).
      expect(poste.sortie_tunnel_interne).toStartWith("refus:HTTP/1.1 403");
      expect(poste.sortie_tunnel_interne).toContain(
        "une adresse privée ou réservée",
      );
      // La résolution par le mandataire : le nom nommé seulement.
      expect(poste.resoudre_nomme).toStartWith(
        '200:{"nom":"dehors","adresses":[',
      );
      expect(poste.resoudre_non_nomme).toStartWith("404:");
      // Le filtre du poste, sous une règle de plage, joint l'hôte nommé par le mandataire, et refuse
      // l'autre, que le mandataire ne lui résout pas.
      expect(poste.poste_nomme).toStartWith("tunnel:");
      expect(poste.poste_nomme).toContain("dehors");
      expect(poste.poste_non_nomme).toContain(
        "ailleurs could not be resolved.",
      );

      // Escouade (#982) : un nom absent de la liste est refusé sur chaque voie du mandataire, et rien
      // n'en part au-delà de la composition : le faux DNS, qui tient lieu des résolveurs de l'hôte, ne
      // reçoit aucune question qui le nomme. Le témoin, admis, lui parvient : la mesure voit bien ce
      // que `sortie` demande. Il ne se résout pas (NXDOMAIN), et il est refusé pour cela.
      expect(poste.sortie_fuite_tunnel).toStartWith("refus:HTTP/1.1 403");
      expect(poste.sortie_fuite_tunnel).toContain(
        "fuite-tunnel.attaquant.test:443 is not on this deployment's network allowlist.",
      );
      expect(poste.sortie_fuite_http).toStartWith("403:");
      expect(poste.sortie_fuite_resoudre).toStartWith("404:");
      // Escouade (#1000) : un nom à l'octet nul sous un nom admis n'est pas résolu, et l'URL invalide
      // reçoit un 400 au lieu d'arrêter `sortie` (plus bas, il n'a démarré qu'une fois).
      expect(poste.sortie_octet_nul_resoudre).toStartWith("400:");
      expect(poste.sortie_url_invalide).toBe("HTTP/1.1 400 Bad Request");
      // Un site admis dont le corps découpé finit sur un trailer mal formé : la réponse est coupée, pas
      // finie, au lieu d'arrêter `sortie` ; le témoin, au trailer bien formé, passe entier.
      expect(poste.sortie_trailer_rompu).toStartWith("coupée:");
      expect(poste.sortie_trailer_valide).toBe("finie:HTTP/1.1 200 OK");
      expect(poste.sortie_temoin_dns).toStartWith("refus:HTTP/1.1 403");
      expect(poste.sortie_temoin_dns).toContain(
        "nomme.banc.test could not be resolved.",
      );
      // Le journal du faux DNS, lu jusqu'à ce que la question du témoin y soit : elle est la dernière.
      let questions: string[] = [];
      for (let essai = 0; essai < 20; essai++) {
        questions = compose(["logs", "--no-color", "faux-dns"])
          .stdout.split("\n")
          .filter((ligne) => ligne.includes("FAUX_DNS "))
          .map((ligne) => ligne.slice(ligne.indexOf("FAUX_DNS ") + 9).trim());
        if (questions.some((q) => q.startsWith("nomme.banc.test "))) break;
        await Bun.sleep(250);
      }
      expect(questions.some((q) => q.startsWith("nomme.banc.test "))).toBe(
        true,
      );
      expect(questions.filter((q) => q.includes("attaquant"))).toEqual([]);

      // Ce que l'exploitant voit : ce que le mandataire admet, et chaque refus.
      const journal = compose(["logs", "--no-color", "sortie"]).stdout;
      expect(journal).toContain(
        `Admis : dehors, ${dehorsIpFixe}:8080, ${dehorsIpFixe}:8081, interne, nomme.banc.test.`,
      );
      expect(journal).toContain(
        "sortie : connexion refusée vers fuite-tunnel.attaquant.test:443.",
      );
      expect(journal).toContain(
        "sortie : connexion refusée vers fuite-http.attaquant.test:80.",
      );
      expect(journal).toContain(
        "sortie : résolution refusée pour fuite-resoudre.attaquant.test, absent de SORTIE_HOTES.",
      );
      expect(journal).toContain(
        "sortie : connexion refusée vers ailleurs:8080.",
      );
      expect(journal).toContain(
        "sortie : connexion refusée vers interne:8080. interne se résout en",
      );
      expect(journal).toContain(
        "sortie : résolution refusée pour ailleurs, absent de SORTIE_HOTES.",
      );
      // Escouade (#1000) : aucune requête ne l'a fait tomber. Arrêté, Docker l'aurait relancé
      // (`restart: unless-stopped`), et il aurait écrit de nouveau qu'il écoute.
      expect(journal.match(/sortie : à l'écoute sur le port/g)?.length).toBe(1);
    } finally {
      compose(["down", "-v", "--remove-orphans", "--timeout", "1"]);
      rmdirSync(dossier);
    }
    // Rien ne reste : ni conteneur, ni réseau, ni volume du projet.
    const restes = [
      docker([
        "ps",
        "-aq",
        "--filter",
        `label=com.docker.compose.project=${projet}`,
      ]),
      docker(["network", "ls", "-q", "--filter", `name=${reseau}`]),
      docker([
        "volume",
        "ls",
        "-q",
        "--filter",
        `label=com.docker.compose.project=${projet}`,
      ]),
    ].map((result) => result.stdout.trim());
    expect(restes).toEqual(["", "", ""]);
  },
  240_000,
);
