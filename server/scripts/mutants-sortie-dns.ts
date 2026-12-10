// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #982 : le mandataire `sortie` juge un nom avant de le résoudre, et aucun nom refusé ne
 * part au DNS, quelle que soit la voie.
 *
 * - le mandataire (`agent-computer/src/sortie.ts`) : l'option qu'il pose, et sa route `/resoudre` ;
 * - le filtre (`agent-computer/src/egress.ts`) : le jugement d'avant la résolution dans `decide`, la
 *   règle qu'il applique (`refusalBeforeResolution`), et chaque voie du mandataire (CONNECT, HTTP en
 *   adresse absolue, derrière un proxy amont) ;
 * - et ce qui ne doit pas bouger : le filtre du poste hors du mandataire, et la garde des adresses
 *   d'un nom admis.
 *
 * Depuis #1000, un second tableau, joué en dernier : aucune requête ne fait tomber `sortie`, et un nom
 * mal écrit n'est ni résolu ni joint (`MUTANTS_1000`, plus bas).
 *
 *   bun server/scripts/mutants-sortie-dns.ts         # depuis la racine
 *   bun server/scripts/mutants-sortie-dns.ts 3 7     # seulement ces numéros
 *
 * Chaque mutant modifie un passage, lance la suite, puis remet le fichier octet pour octet. Un mutant
 * est tué quand au moins un test de la suite échoue. Sans base de données : la suite n'en a pas
 * besoin. Le banc Docker (`tests/sortie-reseau.docker.test.ts`), qui le mesure sur la vraie
 * composition par un faux DNS, tourne dans son propre job de la CI.
 */
import { jouerLesMutants } from "./support/mutants";

const SUITE = "agent-computer/tests/sortie.test.ts";
const EGRESS = "agent-computer/src/egress.ts";
const SORTIE = "agent-computer/src/sortie.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  file: string;
  from: string;
  to: string;
};

const MUTANTS: Mutant[] = [
  // La résolution avant la décision.
  {
    name: "sortie : le mandataire ne juge plus un nom avant de le résoudre",
    file: SORTIE,
    from: "    judgeNamesBeforeResolving: true,\n",
    to: "    judgeNamesBeforeResolving: false,\n",
  },
  {
    name: "filtre : le jugement d'avant la résolution n'est plus fait",
    file: EGRESS,
    from: "  if (namesFirst) {\n",
    to: "  if (false) {\n",
  },
  {
    name: "filtre : derrière un proxy amont, le nom part au DNS avant d'être jugé",
    file: EGRESS,
    from: "  if (namesFirst) {\n",
    to: "  if (namesFirst && direct) {\n",
  },
  {
    name: "filtre : le jugement d'avant la résolution s'arrête à la première politique",
    file: EGRESS,
    from: "    for (const [, policy] of judging) {\n      const refusal = refusalBeforeResolution(",
    to: "    for (const [, policy] of judging.slice(0, 1)) {\n      const refusal = refusalBeforeResolution(",
  },
  // Une voie oubliée.
  {
    name: "voie CONNECT : le nom part au DNS avant d'être jugé",
    file: EGRESS,
    from: '    const upstream = upstreamFor(botId ?? "", env);\n    const decision = await judge(botId, host, port, !upstream);',
    to: '    const upstream = upstreamFor(botId ?? "", env);\n    await resolver(normalizeHost(host)).catch(() => []);\n    const decision = await judge(botId, host, port, !upstream);',
  },
  {
    name: "voie HTTP en adresse absolue : le nom part au DNS avant d'être jugé",
    file: EGRESS,
    from: '    const upstream = upstreamFor(botId ?? "", env);\n    const decision = await judge(botId, target.hostname, port, !upstream);',
    to: '    const upstream = upstreamFor(botId ?? "", env);\n    await resolver(normalizeHost(target.hostname)).catch(() => []);\n    const decision = await judge(botId, target.hostname, port, !upstream);',
  },
  {
    name: "voie /resoudre : un nom absent de SORTIE_HOTES est résolu",
    file: SORTIE,
    from: "    if (!admis.toutPublic && !domainNamedBy(admis.policy, nom)) {",
    to: "    if (false) {",
  },
  // La règle : jugée sans adresse, elle ne refuse que ce que la décision refuserait de toute façon.
  {
    name: "règle : une adresse ou une plage écrite n'admet plus un nom qui s'y résout",
    file: EGRESS,
    from: "  return admissibleByItsAddresses ? null : decision;",
    to: "  return decision;",
  },
  {
    name: "règle : une plage sur un autre port fait résoudre le nom",
    file: EGRESS,
    from: '      (rule) => rule.type === "cidr" && portsMatch(rule.ports, port),',
    to: '      (rule) => rule.type === "cidr",',
  },
  {
    name: "règle : sous deny_all, une plage fait résoudre le nom",
    file: EGRESS,
    from: '    policy.mode !== "deny_all" &&\n    !reachesRefusedService(policy, host, [], []) &&',
    to: "    !reachesRefusedService(policy, host, [], []) &&",
  },
  {
    name: "règle : le nom du SearXNG du déploiement part au DNS quand une plage couvre son port",
    file: EGRESS,
    from: "    !reachesRefusedService(policy, host, [], []) &&\n",
    to: "",
  },
  // Ce qui ne doit pas bouger.
  {
    name: "poste : hors du mandataire, le filtre juge aussi les noms d'abord",
    file: EGRESS,
    from: "      options.judgeNamesBeforeResolving === true,\n",
    to: "      true,\n",
  },
  {
    name: "garde : un nom admis passe sans que ses adresses soient jugées",
    file: EGRESS,
    from: "  if (decision.allowed) return null;\n  const admissibleByItsAddresses",
    to: "  if (decision.allowed) return decision;\n  const admissibleByItsAddresses",
  },
];

/**
 * Escouade (#1000) : aucune requête ne fait tomber `sortie`, et un nom mal écrit n'est ni résolu ni
 * joint. Joués après ceux de #982, sous leurs numéros à la suite (14 et plus).
 *
 * - le rattrapage : d'une cible que `URL` ne lit pas, de toute erreur levée en lisant une requête, et
 *   d'une réponse que `writeHead` refuse (le statut `000` d'un site admis) ;
 * - la syntaxe du nom (`isHostName`) et de la cible CONNECT, sur chaque voie : `/resoudre`, CONNECT,
 *   HTTP en adresse absolue ;
 * - le tunnel par un proxy amont qui ferme sans répondre ;
 * - le mutant A de la revue de la PR 991 : un nom en majuscules ou au point final, qui échappait au
 *   jugement d'avant la résolution sans qu'aucun test le voie ;
 * - la revue de la PR 1013 : une réponse que le site rompt au milieu (un trailer mal formé) est
 *   coupée, pas finie. Finie, elle recevait ensuite une écriture après sa fin, et l'erreur arrêtait le
 *   processus. L'écouteur d'erreur de la réponse (`forwardPlain`) n'a pas de mutant : c'est un
 *   garde-fou, et sans lui, la réponse coupée, rien de connu ne tombe.
 *
 * Les suites lancent `sortie` dans un processus à lui (`agent-computer/tests/fixtures/sortie-sans-dns.ts`) :
 * un mutant qui le fait tomber y est vu, sans DNS.
 */
const MUTANTS_1000: Mutant[] = [
  // Le rattrapage.
  {
    name: "sortie : une cible que URL ne lit pas lève dans routesDeSortie, au lieu de rendre la main au filtre",
    file: SORTIE,
    from: '      return false;\n    }\n    if (request.method !== "GET") return false;',
    to: '      throw new Error("URL illisible");\n    }\n    if (request.method !== "GET") return false;',
  },
  {
    name: "filtre : une erreur levée en lisant une requête en clair n'est plus rattrapée",
    file: EGRESS,
    from: "      handlePlain(request, response, asks).catch(() =>\n        answerOrClose(response, 400, UNREADABLE),\n      );",
    to: "      void handlePlain(request, response, asks);",
  },
  {
    name: "filtre : une erreur levée en lisant un CONNECT n'est plus rattrapée",
    file: EGRESS,
    from: "        handleConnect(request, client, head, asks).catch(() =>\n          refuseUnreadable(client, UNREADABLE),\n        );",
    to: "        void handleConnect(request, client, head, asks);",
  },
  {
    name: "filtre : une réponse que writeHead refuse (statut 000) fait tomber le processus",
    file: EGRESS,
    from: "      try {\n        response.writeHead(answer.statusCode ?? 502, answer.headers);\n      } catch {",
    to: "      {\n        response.writeHead(answer.statusCode ?? 502, answer.headers);\n      }\n      if (false) {",
  },
  // La vérification du nom, voie par voie.
  {
    name: "/resoudre : un nom mal écrit est résolu",
    file: SORTIE,
    from: "    if (isIP(demande) !== 0 || !isHostName(demande)) {",
    to: "    if (!demande || isIP(demande) !== 0) {",
  },
  {
    name: "CONNECT : un nom mal écrit est jugé et résolu",
    file: EGRESS,
    from: "      : isIP(host) !== 4 && !isHostName(host)",
    to: "      : isIP(host) !== 4 && false",
  },
  {
    name: "HTTP en adresse absolue : un nom mal écrit est jugé et résolu",
    file: EGRESS,
    from: "        !isHostName(target.hostname)) ||",
    to: "        false) ||",
  },
  // La syntaxe du nom.
  {
    name: "nom : l'octet nul est accepté",
    file: EGRESS,
    from: "const HOST_LABEL = /^[A-Za-z0-9_-]{1,63}$/;",
    to: "const HOST_LABEL = /^[A-Za-z0-9_\\0-]{1,63}$/;",
  },
  {
    name: "nom : une étiquette vide est acceptée",
    file: EGRESS,
    from: "const HOST_LABEL = /^[A-Za-z0-9_-]{1,63}$/;",
    to: "const HOST_LABEL = /^[A-Za-z0-9_-]{0,63}$/;",
  },
  {
    name: "nom : une étiquette de 64 octets est acceptée",
    file: EGRESS,
    from: "const HOST_LABEL = /^[A-Za-z0-9_-]{1,63}$/;",
    to: "const HOST_LABEL = /^[A-Za-z0-9_-]{1,64}$/;",
  },
  {
    name: "nom : un nom de 254 octets est accepté",
    file: EGRESS,
    from: "    name.length <= 253 &&",
    to: "    name.length <= 254 &&",
  },
  // La cible CONNECT et le port.
  {
    name: "CONNECT : le port se lit par Number (0x1bb, +443, 1e2)",
    file: EGRESS,
    from: String.raw`(?::(\d{1,5}))?$/.exec(raw);`,
    to: "(?::([^:]*))?$/.exec(raw);",
  },
  {
    name: "CONNECT : le port 0 est jugé",
    file: EGRESS,
    from: "  if (port < 1 || port > 65535) return null;",
    to: "  if (port > 65535) return null;",
  },
  {
    name: "CONNECT : un nom entre crochets est lu comme un nom",
    file: EGRESS,
    from: "      ? isIP(host) !== 6\n",
    to: "      ? isIP(host) === 0 && !isHostName(host)\n",
  },
  {
    name: "HTTP en adresse absolue : le port 0 est jugé",
    file: EGRESS,
    from: "      port < 1\n    ) {",
    to: "      false\n    ) {",
  },
  // Le proxy amont.
  {
    name: "tunnel : un proxy amont qui ferme sans répondre laisse le CONNECT sans réponse",
    file: EGRESS,
    from: '  socket.once("close", () =>\n    fail(new Error("The upstream proxy closed without answering the tunnel.")),\n  );\n',
    to: "",
  },
  // Le mutant A de la revue de la PR 991.
  {
    name: "règle : un nom en majuscules ou au point final échappe au jugement d'avant la résolution",
    file: EGRESS,
    from: "  if (isIP(host) !== 0) return null;\n  const decision = egressDecision(policy, hostInput, port, [], audience);",
    to: "  if (isIP(host) !== 0 || host !== hostInput) return null;\n  const decision = egressDecision(policy, hostInput, port, [], audience);",
  },
  // La revue de la PR 1013 : un site qui rompt sa réponse au milieu.
  {
    name: "filtre : une réponse que le site rompt au milieu (trailer mal formé) est finie au lieu d'être coupée, et le client la prend pour entière",
    file: EGRESS,
    from: "    if (!response.headersSent) response.writeHead(502).end();\n    else response.destroy();",
    to: "    if (!response.headersSent) response.writeHead(502).end();\n    else response.end();",
  },
];

/**
 * Par le banc commun (`support/mutants.ts`) : les textes de tous les mutants vérifiés avant la
 * première suite, une borne par suite, le fichier muté rendu même sur un signal. `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(
  [
    ...MUTANTS.map((mutant) => ({ ...mutant, group: "sortie et DNS" })),
    ...MUTANTS_1000.map((mutant) => ({
      ...mutant,
      group: "requêtes illisibles (#1000)",
    })),
  ].map((mutant) => ({ ...mutant, suites: [SUITE] })),
  { needsDatabase: new Set() },
);
