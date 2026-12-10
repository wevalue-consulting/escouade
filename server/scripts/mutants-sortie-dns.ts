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
 * Par le banc commun (`support/mutants.ts`) : les textes de tous les mutants vérifiés avant la
 * première suite, une borne par suite, le fichier muté rendu même sur un signal. `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(
  MUTANTS.map((mutant) => ({
    ...mutant,
    group: "sortie et DNS",
    suites: [SUITE],
  })),
  { needsDatabase: new Set() },
);
