// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #430 (spec 14 §6) : un message de Slack ou de Teams envoyé pendant un tour est accusé
 * tout de suite, attend en file, et part dans un tour à lui quand la conversation est libre ; sa
 * réponse part par l'envoi après coup.
 *
 * - le routeur (`server/src/delivery/router.ts`) : l'attente en direct, celle d'un message de la
 *   file, l'ordre d'arrivée, l'attente qui ne compte pas d'essai, l'arrêt pour une validation, et
 *   l'avis d'un tour qui échoue ;
 * - les messages reçus de plusieurs personnes en même temps (#1034) : combien partent à la fois ;
 * - la file des messages reçus, en base (`server/src/delivery/store.ts`) : la mise en attente, et
 *   ce qui retient un message derrière un autre ;
 * - le tour d'un message reçu (`server/src/delivery/turn.ts`) : un tour refusé par le verrou
 *   n'éteint pas l'état « travaille » du tour qui tient la conversation ;
 * - l'accusé dans Slack et Teams (`server/src/delivery/opentag-agent.ts`) : où arrivera la réponse.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-message-pendant-tour.ts      # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-message-pendant-tour.ts 3 7  # ces numéros
 *
 * Chaque mutant modifie un passage, lance ses suites, puis remet le fichier octet pour octet. Un
 * mutant est tué quand au moins un test de ses suites échoue. Sans `TEST_DATABASE_URL`, les mutants
 * que seule la suite d'intégration voit sont annoncés non mesurés.
 *
 * Non muté : le câblage de `server/src/index.ts` (`threadBusy` lu sur `FileDAttente.working`,
 * `deliveryTurn` et son `forgetTurn`), qu'aucune suite ne démarre.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const ROUTER = "server/src/delivery/router.ts";
const STORE = "server/src/delivery/store.ts";
const TURN = "server/src/delivery/turn.ts";
const CHAT_AGENT = "server/src/delivery/opentag-agent.ts";

const ROUTER_SUITE = "server/tests/delivery-router.test.ts";
const TURN_SUITE = "server/tests/delivery-turn.test.ts";
const CHAT_SUITE = "server/tests/delivery-routes.test.ts";
const INTEGRATION = "server/tests/message-pendant-un-tour.integration.test.ts";

/**
 * Le texte du code tel qu'il est écrit dans le fichier, gabarits SQL compris : `#{` y tient la place
 * de `${`, qu'une chaîne ordinaire ne peut pas porter sans que Biome la prenne pour un gabarit oublié.
 */
const code = (texte: string) => texte.replaceAll("#{", "${");

const MUTANTS: Omit<Mutant, "group">[] = [
  // Le message en direct, pendant un tour.
  {
    name: "en direct : pendant un tour, le message lance le sien, qui échoue sur le verrou",
    file: ROUTER,
    from: "    if (await waitsItsTurn(row.id, scope.threadId))\n      return parked(binding, row.id);\n",
    to: "",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "en direct : refusé par le verrou d'un tour qui vient de commencer, il échoue au lieu d'attendre",
    file: ROUTER,
    from: "      if (isThreadBusy(error)) return parked(binding, row.id);\n",
    to: "",
    suites: [ROUTER_SUITE],
  },
  {
    name: "ordre : un message passe devant celui, arrivé avant lui, qui attend encore",
    file: ROUTER,
    from: "      (await deps.threadBusy(threadId)) ||\n      (await deps.store.earlierWaiting(inboxId))\n",
    to: "      await deps.threadBusy(threadId)\n",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "état « travaille » ignoré : seul le verrou arrête le message",
    file: ROUTER,
    from: "      (await deps.threadBusy(threadId)) ||\n      (await deps.store.earlierWaiting(inboxId))\n",
    to: "      await deps.store.earlierWaiting(inboxId)\n",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "une ligne qui n'a pas pu passer en attente est annoncée en attente quand même",
    file: ROUTER,
    from: "    if (!(await deps.store.waitInbox(inboxId))) {\n",
    to: "    if ((await deps.store.waitInbox(inboxId)) === undefined) {\n",
    suites: [ROUTER_SUITE],
  },
  {
    name: "l'accusé annonce la réponse ici malgré les préférences de la personne",
    file: ROUTER,
    from: '        deps.providers[binding.transport] !== undefined &&\n        route.allows(\n          binding.transport === "teams" ? "slack" : binding.transport,\n        ),\n',
    to: "        deps.providers[binding.transport] !== undefined,\n",
    suites: [ROUTER_SUITE],
  },
  {
    name: "l'accusé annonce la réponse ici sans transport pour cette messagerie",
    file: ROUTER,
    from: "        deps.providers[binding.transport] !== undefined &&\n",
    to: "",
    suites: [ROUTER_SUITE],
  },
  {
    name: "Teams ne lit plus la préférence de Slack",
    file: ROUTER,
    from: '        route.allows(\n          binding.transport === "teams" ? "slack" : binding.transport,\n        ),\n    };\n',
    to: "        route.allows(binding.transport),\n    };\n",
    suites: [ROUTER_SUITE],
  },
  {
    name: "un message arrivé pendant un tour en direct lui prend ses validations",
    file: ROUTER,
    from: "    if (!inline.has(binding.id)) inline.set(binding.id, extras);\n",
    to: "    inline.set(binding.id, extras);\n",
    suites: [ROUTER_SUITE],
  },
  // Le message en file.
  {
    name: "en file : il part pendant le tour, et échoue sur le verrou",
    file: ROUTER,
    from: '      if (await waitsItsTurn(row.id, row.threadId)) return "wait";\n',
    to: "",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "en file : refusé par le verrou, il échoue au lieu d'attendre",
    file: ROUTER,
    from: '        if (isThreadBusy(error)) {\n          await deps.store.setInbox(row.id, "queued");\n          return "wait";\n        }\n',
    to: "",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "en file : refusé par le verrou, il reste « running » et ne repart plus",
    file: ROUTER,
    from: '          await deps.store.setInbox(row.id, "queued");\n          return "wait";\n',
    to: '          return "wait";\n',
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "l'attente compte un essai : cinq tours longs, et le message est abandonné",
    file: ROUTER,
    from: "          uncounted: true,\n",
    to: "",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "l'attente regarde de nouveau sans délai : le balayage tourne en boucle",
    file: ROUTER,
    from: "          delayMs: WAIT_FOR_TURN_MS,\n",
    to: "          delayMs: 0,\n",
    suites: [ROUTER_SUITE],
  },
  {
    name: "l'attente clôt le travail : le message ne part jamais",
    file: ROUTER,
    from: '      if (!lost && outcome === "wait")\n',
    to: '      if (!lost && outcome === "jamais")\n',
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  // #1034 : plusieurs messages reçus à la fois.
  {
    name: "#1034 : un seul tour à la fois, les autres personnes attendent sa fin",
    file: ROUTER,
    from: "      const free = MAX_INBOUND_TURNS - inboundTurns.size;\n",
    to: "      const free = 1 - inboundTurns.size;\n",
    suites: [INTEGRATION],
  },
  {
    name: "#1034 : le passage attend la fin du tour qu'il lance",
    file: ROUTER,
    from: "        inboundTurns.add(item.key);\n",
    to: "        inboundTurns.add(item.key);\n        await work(kind, item).catch(failed);\n        continue;\n",
    suites: [INTEGRATION],
  },
  {
    name: "#1034 : les tours ne sont plus comptés, et leur nombre n'a plus de borne",
    file: ROUTER,
    from: "        inboundTurns.add(item.key);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "#1034 : un tour fini ne rend pas sa place",
    file: ROUTER,
    from: "          .finally(() => inboundTurns.delete(item.key));\n",
    to: "          .finally(() => undefined);\n",
    suites: [INTEGRATION],
  },
  {
    name: "#1034 : un processus gelé plus longtemps que son bail relance son propre tour en cours",
    file: ROUTER,
    from: "        if (inboundTurns.has(item.key)) continue;\n",
    to: "",
    suites: [INTEGRATION],
  },
  // Après son tour.
  {
    name: "un tour arrêté pour une validation est compté comme un échec",
    file: ROUTER,
    from: "        if (suspensionOf(error)) {\n",
    to: "        if (false) {\n",
    suites: [ROUTER_SUITE],
  },
  {
    name: "un message qui attend une validation est relancé à la reprise du travail",
    file: ROUTER,
    from: '        row.state === "accepted" ||\n',
    to: "",
    suites: [ROUTER_SUITE],
  },
  {
    name: "son tour échoue sans que la personne de Slack l'apprenne",
    file: ROUTER,
    from: "          await tellUnanswered(row, error);\n",
    to: "",
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "un SMS dont le tour échoue reçoit l'avis prévu pour Slack et Teams",
    file: ROUTER,
    from: '        if (row.source === "slack" || row.source === "teams")\n',
    to: "        if (true)\n",
    suites: [ROUTER_SUITE],
  },
  // Revue de la PR 1028 : Teams a son avis, comme Slack.
  {
    name: "son tour échoue sans que la personne de Teams l'apprenne",
    file: ROUTER,
    from: '        if (row.source === "slack" || row.source === "teams")\n',
    to: '        if (row.source === "slack")\n',
    suites: [ROUTER_SUITE, INTEGRATION],
  },
  {
    name: "l'avis d'un tour refusé par le budget ne nomme plus le plafond",
    file: ROUTER,
    from: "          error instanceof TourRefuseParLeBudget\n            ? error.message\n            : `${bot?.name",
    to: "          false\n            ? error.message\n            : `${bot?.name",
    suites: [ROUTER_SUITE],
  },
  {
    name: "l'avis qui ne part pas remplace l'échec du tour",
    file: ROUTER,
    from: "    } catch (notice) {\n",
    to: "    } catch (notice) {\n      throw notice;\n",
    suites: [ROUTER_SUITE],
  },
  // La file des messages reçus, en base.
  {
    name: "mise en attente : une ligne déjà finie repasse en file",
    file: STORE,
    from: '            and(eq(deliveryInbox.id, id), eq(deliveryInbox.state, "running")),\n',
    to: "            eq(deliveryInbox.id, id),\n",
    suites: [INTEGRATION],
  },
  {
    name: "mise en attente : la ligne attend sans travail dans la file, et ne part jamais",
    file: STORE,
    from: '        await enqueue(tx, "delivery.inbound", id);\n',
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "ordre : un message retient ceux arrivés avant lui",
    file: STORE,
    from: code(
      "            sql`(#{deliveryInbox.createdAt}, #{deliveryInbox.id}) < (#{self.createdAt}, #{self.id})`,\n",
    ),
    to: code(
      "            sql`(#{deliveryInbox.createdAt}, #{deliveryInbox.id}) <> (#{self.createdAt}, #{self.id})`,\n",
    ),
    suites: [INTEGRATION],
  },
  {
    name: "ordre : deux messages de la même microseconde ne se départagent plus",
    file: STORE,
    from: code(
      "            sql`(#{deliveryInbox.createdAt}, #{deliveryInbox.id}) < (#{self.createdAt}, #{self.id})`,\n",
    ),
    to: code(
      "            sql`#{deliveryInbox.createdAt} < #{self.createdAt}`,\n",
    ),
    suites: [INTEGRATION],
  },
  {
    name: "un message d'une autre conversation de la personne retient celui-ci",
    file: STORE,
    from: "            eq(deliveryInbox.threadId, self.threadId),\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "un message en échec retient les suivants",
    file: STORE,
    from: '            inArray(deliveryInbox.state, ["queued", "running"]),\n',
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "un message en direct, sans travail dans la file, retient les suivants",
    file: STORE,
    from: code(
      "            sql`exists (select 1 from #{workItems} where #{workItems.kind} = 'delivery.inbound' and #{workItems.key} = #{deliveryInbox.id} and #{workItems.finishedAt} is null and (#{workItems.attempts} < #{DEFAULT_MAX_ATTEMPTS} or #{workItems.leaseUntil} > now()))`,\n",
    ),
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "un message dont le travail est fini retient les suivants",
    file: STORE,
    from: code(" and #{workItems.finishedAt} is null and "),
    to: " and ",
    suites: [INTEGRATION],
  },
  {
    name: "un message que la file a abandonné retient les suivants pour toujours",
    file: STORE,
    from: code(
      " and (#{workItems.attempts} < #{DEFAULT_MAX_ATTEMPTS} or #{workItems.leaseUntil} > now()))`",
    ),
    to: ")`",
    suites: [INTEGRATION],
  },
  // Le tour d'un message reçu.
  {
    name: "refusé par le verrou, il annonce « a fini » et éteint le point du tour qui tient la conversation",
    file: TURN,
    from: "      if (refused) await deps.forgetTurn(input.threadId, busyTurn);\n      else await",
    to: "      await",
    suites: [TURN_SUITE],
  },
  {
    name: "un tour qui échoue autrement n'annonce plus « a fini »",
    file: TURN,
    from: "      refused = isThreadBusy(error);\n",
    to: "      refused = true;\n",
    suites: [TURN_SUITE],
  },
  // L'accusé dans Slack et Teams.
  {
    name: "l'accusé est remplacé par une réponse vide",
    file: CHAT_AGENT,
    from: '  if (result.kind === "queued") {\n',
    to: '  if (result.kind === "queued" && false) {\n',
    suites: [CHAT_SUITE],
  },
  {
    name: "sans envoi après coup configuré, l'accusé promet la réponse ici",
    file: CHAT_AGENT,
    from: "        !result.replyHere || !deps.opentag.config.url\n",
    to: "        !result.replyHere\n",
    suites: [CHAT_SUITE],
  },
  {
    name: "l'accusé promet la réponse ici malgré les préférences de la personne",
    file: CHAT_AGENT,
    from: "        !result.replyHere || !deps.opentag.config.url\n",
    to: "        !deps.opentag.config.url\n",
    suites: [CHAT_SUITE],
  },
  {
    name: "dans une conversation que d'autres lisent, l'accusé promet la réponse ici",
    file: CHAT_AGENT,
    from: '          : sender.private\n            ? "here"\n            : "direct",\n',
    to: '          : "here",\n',
    suites: [CHAT_SUITE],
  },
];

/**
 * Par le banc commun (`support/mutants.ts`) : les textes de tous les mutants vérifiés avant la
 * première suite, une borne par suite, le fichier muté rendu même sur un signal. `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(
  MUTANTS.map((mutant) => ({ ...mutant, group: "message pendant un tour" })),
  { needsDatabase: new Set([INTEGRATION]) },
);
