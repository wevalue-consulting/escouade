// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la file des messages écrits pendant un tour, gardée sur le serveur (#427) : le fil
 * d'un autre membre est refusé ; dix messages en attente au plus, et la longueur d'un message ;
 * l'ordre d'arrivée ; une seule prise, jamais pendant le tour ; **Retirer** tant qu'il attend ; le
 * serveur attend 30 secondes après la fin du tour ; l'application garde sur le serveur et prend à la
 * fin du tour. Depuis la revue : un tour qui a eu lieu ne repart pas (validation, question, arrêt,
 * échéance) ; un onglet fermé ne retient la file que le temps de sa fenêtre, que son battement
 * repousse ; le serveur prend tout ou rien, ne part pas au nom d'une personne écartée, ne bloque pas
 * sur un tour et s'arrête avec le serveur ; un envoi raté de l'onglet attend la personne ; les
 * pièces jointes en attente survivent au ménage. Depuis la seconde revue : un tour ne retire que sa
 * propre échéance, et un tour refusé par le verrou retire la sienne sans éteindre le point de
 * l'autre ; les signaux du tour de l'onglet partent dans l'ordre, sous son nom ; une prise rendue ne
 * fait pas partir plus que ce qu'un message porte.
 *
 *   bun server/scripts/mutants-file-d-attente.ts         # depuis la racine
 *   bun server/scripts/mutants-file-d-attente.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Les suites
 * d'intégration demandent `TEST_DATABASE_URL` ; sans elle, leurs mutants sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const ROUTE = "server/tests/file-d-attente.test.ts";
const BASE = "server/tests/file-d-attente.integration.test.ts";
const BALAYAGE = "server/tests/file-d-attente-serveur.integration.test.ts";
const LANCEUR = "server/tests/file-d-attente-serveur.test.ts";
const ACTIVITE = "server/tests/channel-activity.integration.test.ts";
const ECRAN = "app/tests/file-d-attente-serveur.test.tsx";
const CONVERSATION = "app/tests/channel-failed-run-restore.test.tsx";
const TRAVAIL = "server/tests/channel-work.integration.test.ts";
const NEEDS_DATABASE = new Set([BASE, BALAYAGE, ACTIVITE, TRAVAIL]);

// Les fichiers mutés.
const FILE = "server/src/channels/file-d-attente.ts";
const SERVEUR = "server/src/channels/file-d-attente-serveur.ts";
const VUE = "app/src/components/channels/conversation-view.tsx";
const ROUTES = "server/src/channels/routes.ts";
const MENAGE = "server/scripts/cull-staged-attachments.ts";
const SAISIE = "app/src/components/channels/composer/composer.tsx";
const CHAT = "app/src/components/channels/channel-chat.tsx";
const BATTEMENT = "app/src/components/channels/composer/server-queue.ts";
const LECTURES = "app/src/lib/channels/queries.ts";
const ENVOIS = "app/src/lib/channels/mutations.ts";
const ROUTINE = "server/src/routines/runner.ts";
const RELAIS = "server/src/agents/handoff-wiring.ts";
const EVENEMENTS = "app/src/lib/channels/use-channel-events.ts";

const MUTANTS: Mutant[] = [
  {
    name: "un membre écrit dans le fil d'un autre membre",
    group: "droits",
    file: FILE,
    from: "      if (!thread || thread.threadId !== input.threadId) throw notFound();",
    to: "      if (!thread) throw notFound();",
    suites: [BASE],
  },
  {
    name: "un onzième message attend",
    group: "limites",
    file: FILE,
    from: "        if (waiting.length >= MAX_QUEUED_PER_THREAD)",
    to: "        if (waiting.length > MAX_QUEUED_PER_THREAD)",
    suites: [BASE],
  },
  {
    name: "un message plus long qu'un message ordinaire attend",
    group: "limites",
    file: FILE,
    from: "  if (text.length > MAX_QUEUED_TEXT)",
    to: "  if (text.length > MAX_QUEUED_TEXT + 1)",
    suites: [ROUTE],
  },
  {
    name: "les messages pris partent dans l'ordre inverse de leur arrivée",
    group: "ordre",
    file: FILE,
    from: "  return [...rows].sort((left, right) => left.arrival - right.arrival);",
    to: "  return [...rows].sort((left, right) => right.arrival - left.arrival);",
    suites: [BASE],
  },
  {
    name: "les messages pris se rangent à la milliseconde, puis par identifiant",
    group: "ordre",
    file: FILE,
    from: "  return [...rows].sort((left, right) => left.arrival - right.arrival);",
    to: "  return [...rows].sort(\n    (left, right) =>\n      left.createdAt.getTime() - right.createdAt.getTime() ||\n      left.id.localeCompare(right.id),\n  );",
    suites: [BASE],
  },
  {
    name: "une seconde prise reprend des messages déjà partis",
    group: "une seule fois",
    file: FILE,
    from: '            eq(queuedMessages.threadId, thread.threadId),\n            eq(queuedMessages.state, "pending"),\n          ),\n        )\n        .orderBy(',
    to: "            eq(queuedMessages.threadId, thread.threadId),\n          ),\n        )\n        .orderBy(",
    suites: [BASE],
  },
  {
    name: "l'onglet prend les messages entre deux exécutions du tour",
    group: "une seule fois",
    file: FILE,
    from: "      if (!state || state.working) return [];",
    to: "      if (!state) return [];",
    suites: [BASE, BALAYAGE],
  },
  {
    name: "Retirer retire un message déjà parti",
    group: "retirer",
    file: FILE,
    from: '              eq(queuedMessages.id, id),\n              eq(queuedMessages.threadId, thread.threadId),\n              eq(queuedMessages.state, "pending"),',
    to: "              eq(queuedMessages.id, id),\n              eq(queuedMessages.threadId, thread.threadId),",
    suites: [BASE],
  },
  {
    name: "le serveur prend les messages sans attendre 30 secondes",
    group: "serveur",
    file: SERVEUR,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "< now() - make_interval(secs => ${SERVER_DRAIN_DELAY_MS / 1000})`",
    to: "< now()`",
    suites: [BALAYAGE],
  },
  {
    name: "un message écrit pendant un tour attend dans l'onglet",
    group: "écran",
    file: VUE,
    from: "                onQueueToServer: queueOnServer,\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "l'onglet prend la file pendant un tour du serveur",
    group: "écran",
    file: VUE,
    from: "    if (inFlight || serverWorking || !online || disabled || !serverWaiting) {",
    to: "    if (inFlight || !online || disabled || !serverWaiting) {",
    suites: [ECRAN],
  },
  {
    name: "Retirer laisse le message sur le serveur",
    group: "écran",
    file: VUE,
    from: "void serverQueue.remove(id)",
    to: "void Promise.resolve()",
    suites: [ECRAN],
  },

  // Bloquant 1 : un tour qui a eu lieu ne repart pas.
  {
    name: "une validation demandée par un tour du serveur est une erreur du tour",
    group: "tour",
    file: SERVEUR,
    from: "      if (!(error instanceof HeadlessToolSuspension)) throw error;",
    to: "      throw error;",
    suites: [LANCEUR, BALAYAGE],
  },
  {
    name: "un tour fini en erreur, dont le message est entré dans le fil, repart",
    group: "tour",
    file: FILE,
    from: "    if (await delivered(thread, messageId)) {",
    to: "    if (false) {",
    suites: [BASE, BALAYAGE],
  },
  {
    name: "l'historique du fil n'est pas relu pour savoir si le message y est entré",
    group: "tour",
    file: FILE,
    from: "jsonb_build_object('id', ",
    to: "jsonb_build_object('identifiant', ",
    suites: [BASE, BALAYAGE],
  },
  {
    name: "un tour refusé parce qu'un autre tournait compte un essai",
    group: "tour",
    file: SERVEUR,
    from: '        isThreadBusy(error) ? "same" : "counted",',
    to: '        "counted",',
    suites: [BALAYAGE],
  },

  // Bloquant 2 : un onglet fermé ne retient la file que le temps de sa fenêtre.
  {
    name: "« travaille » ne passe jamais tout seul",
    group: "onglet fermé",
    file: FILE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: " is not null and ${channelThreads.workingUntil} > now())`;",
    to: " is not null)`;",
    suites: [BASE, BALAYAGE],
  },
  {
    name: "le tour d'un onglet tient le fil aussi longtemps qu'un tour sans navigateur",
    group: "onglet fermé",
    file: ROUTES,
    from: "            busy,\n            turn,\n            TAB_TURN_WINDOW_MS,\n",
    to: "            busy,\n            turn,\n",
    suites: [ACTIVITE],
  },
  {
    name: "le battement ne repousse ni ne rétablit la fenêtre",
    group: "onglet fermé",
    file: FILE,
    from: "      await recordTurnState(\n        database,\n        thread.threadId,\n        true,\n        turn,\n        TAB_TURN_WINDOW_MS,\n      );\n    },",
    to: "    },",
    suites: [BASE],
  },
  {
    name: "le tour de l'onglet ne bat pas",
    group: "onglet fermé",
    file: BATTEMENT,
    from: "          return send.alive(turn.channelId, turn.turn);",
    to: "          return Promise.resolve();",
    suites: [CONVERSATION, ECRAN],
  },
  {
    name: "le battement continue après la fin du tour",
    group: "onglet fermé",
    file: BATTEMENT,
    from: "      stopBeat?.();\n      stopBeat = undefined;\n      const turn = current;",
    to: "      const turn = current;",
    suites: [CONVERSATION, ECRAN],
  },
  {
    name: "le battement est plus lent que dit",
    group: "onglet fermé",
    file: BATTEMENT,
    from: "  const handle = timers.every(beat, TAB_TURN_HEARTBEAT_MS);",
    to: "  const handle = timers.every(beat, TAB_TURN_HEARTBEAT_MS * 4);",
    suites: [ECRAN],
  },
  {
    name: "l'écran ne relit pas la file pendant un tour",
    group: "onglet fermé",
    file: LECTURES,
    from: "      query.state.data?.working ||\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "l'écran ne relit pas la file au retour de la WebSocket",
    group: "onglet fermé",
    file: EVENEMENTS,
    from: "void queryClient.invalidateQueries({ queryKey: channelKeys.queues() });",
    to: "",
    suites: [ECRAN],
  },

  {
    name: "le ménage rend la prise d'un run qui tourne encore dans ce processus",
    group: "onglet fermé",
    file: SERVEUR,
    from: "      if (!messageId || deps.running(thread.threadId)) continue;",
    to: "      if (!messageId) continue;",
    suites: [BALAYAGE],
  },
  {
    name: "le ménage rend une prise dont le message est déjà dans la mémoire du runner",
    group: "onglet fermé",
    file: SERVEUR,
    from: '      await file.afterFailure(thread, messageId, "same", abandoned);',
    to: '      await file.giveBack(thread, messageId, "same", abandoned);',
    suites: [BALAYAGE],
  },

  // Corrections.
  {
    name: "le serveur fait partir un message plus récent avant un message qui attend la personne",
    group: "ordre",
    file: FILE,
    from: "        waiting.some((row) => row.serverAttempts >= MAX_SERVER_ATTEMPTS)",
    to: "        waiting.some(() => false)",
    suites: [BASE],
  },
  {
    name: "un envoi raté dans l'onglet est repris par le serveur",
    group: "onglet",
    file: FILE,
    from: '      await afterFailure(thread, messageId, "held");',
    to: '      await afterFailure(thread, messageId, "same");',
    suites: [BASE],
  },
  {
    name: "un message part au nom d'une personne écartée",
    group: "serveur",
    file: SERVEUR,
    from: "        const agentId = ecartee ? null : await deps.agentOf(thread.channelId);",
    to: "        const agentId = await deps.agentOf(thread.channelId);",
    suites: [BALAYAGE],
  },
  {
    name: "un passage ne lance qu'un tour à la fois",
    group: "serveur",
    file: SERVEUR,
    from: "        if (signal?.aborted || turns.size >= MAX_SERVER_TURNS) break;",
    to: "        if (signal?.aborted || turns.size >= 1) break;",
    suites: [BALAYAGE],
  },
  {
    name: "l'arrêt du serveur n'arrête pas le passage",
    group: "serveur",
    file: SERVEUR,
    from: "        if (signal?.aborted || turns.size >= MAX_SERVER_TURNS) break;",
    to: "        if (turns.size >= MAX_SERVER_TURNS) break;",
    suites: [BALAYAGE],
  },
  {
    name: "le tour du serveur ne reçoit pas l'arrêt",
    group: "serveur",
    file: SERVEUR,
    from: "      content: turnContent(said, joined.attachments),\n      ...(signal ? { signal } : {}),\n",
    to: "      content: turnContent(said, joined.attachments),\n",
    suites: [BALAYAGE],
  },
  {
    name: "le ménage des pièces jointes efface celles d'un message en attente",
    group: "pièces jointes",
    file: MENAGE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "jsonb_build_array(${attachments.id}::text))`,",
    to: "jsonb_build_array('aucune'))`,",
    suites: [BASE],
  },
  {
    name: "après un envoi raté, ce que la personne écrit part avant ce qui attend",
    group: "écran",
    file: VUE,
    from: "                queueBehindServer: claiming || serverWaiting.length > 0,\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "la zone de saisie n'écoute pas « derrière la file »",
    group: "écran",
    file: SAISIE,
    from: "      if (!answer && (isBusy || (queueBehindServer && onQueueToServer))) {",
    to: "      if (!answer && isBusy) {",
    suites: [ECRAN],
  },
  {
    name: "écrire ne relance pas ce qui attend après un envoi raté",
    group: "écran",
    file: VUE,
    from: "        setServerHeldBack(false);\n      } catch (error) {",
    to: "      } catch (error) {",
    suites: [ECRAN],
  },
  {
    name: "un refus reste dit après la fin du tour",
    group: "écran",
    file: VUE,
    from: "    if (!inFlight && !serverBusy) setQueueRefusal(undefined);",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "le refus de Retirer est tu",
    group: "écran",
    file: VUE,
    from: "                  setQueueRefusal(\n                    error instanceof Error ? error.message : undefined,\n                  );",
    to: "",
    suites: [ECRAN],
  },

  // Seconde revue, bloquant : un tour ne retire que sa propre échéance.
  {
    name: "la fin d'un tour libère le fil des autres tours",
    group: "tour par tour",
    file: FILE,
    from: "            workingUntil: otherTurnsUntil(turn),\n",
    to: "            workingUntil: sql`null`,\n",
    suites: [BASE, BALAYAGE, ACTIVITE],
  },
  {
    name: "la fin d'un tour efface les autres de la liste",
    group: "tour par tour",
    file: FILE,
    from: "            workingTurns: otherTurns(turn),\n",
    to: "            workingTurns: sql`'{}'::jsonb`,\n",
    suites: [BASE],
  },
  {
    name: "un tour qui commence efface l'échéance des autres",
    group: "tour par tour",
    file: FILE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "            workingTurns: sql`${otherTurns(turn)} || jsonb_build_object(",
    to: "            workingTurns: sql`jsonb_build_object(",
    suites: [BASE],
  },
  {
    name: "le tour de l'onglet n'a pas de nom à lui",
    group: "tour par tour",
    file: FILE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "    ? `onglet:${turn}`",
    to: '    ? "onglet"',
    suites: [ROUTE],
  },
  {
    name: "le battement ne dit pas le nom du tour",
    group: "tour par tour",
    file: FILE,
    from: '    await file.alive(\n      context.var.actor.id,\n      context.req.param("channelId"),\n      tabTurnKey(await turnOf(context)),',
    to: '    await file.alive(\n      context.var.actor.id,\n      context.req.param("channelId"),\n      tabTurnKey(undefined),',
    suites: [ROUTE],
  },
  {
    name: "un tour de la file refusé par le verrou éteint le point de l'autre tour",
    group: "tour par tour",
    file: SERVEUR,
    from: "      if (refused) await deps.forgetTurn(turn.threadId, busyTurn);\n      else await",
    to: "      await",
    suites: [LANCEUR],
  },
  {
    name: "un tour de la file refusé par le verrou garde le fil au travail",
    group: "tour par tour",
    file: SERVEUR,
    from: "      if (refused) await deps.forgetTurn(turn.threadId, busyTurn);\n      else await deps.channels.signalBusy(turn.threadId, false, busyTurn);",
    to: "      if (!refused) await deps.channels.signalBusy(turn.threadId, false, busyTurn);",
    suites: [LANCEUR, BALAYAGE],
  },
  {
    name: "une tâche programmée refusée éteint le point de l'autre tour (#743)",
    group: "tour par tour",
    file: ROUTINE,
    from: "refuse = isThreadBusy(error);",
    to: "refuse = false;",
    suites: [TRAVAIL],
  },
  {
    name: "un relais aller qui finit éteint le point de l'autre tour (#743)",
    group: "tour par tour",
    file: RELAIS,
    from: "    return !busy && deps.running(threadId)",
    to: "    return !busy && false",
    suites: [TRAVAIL],
  },
  {
    name: "un relais aller se tait devant l'inscription d'un onglet fermé (#743)",
    group: "tour par tour",
    file: RELAIS,
    from: "    return !busy && deps.running(threadId)",
    to: "    return !busy",
    suites: [TRAVAIL],
  },
  {
    name: "un tour se retire sans éteindre le point que personne d'autre n'éteindra (#743)",
    group: "tour par tour",
    file: FILE,
    from: "    if (fil?.encore) await channels.signalWork(threadId);",
    to: "    if (fil) await channels.signalWork(threadId);",
    suites: [TRAVAIL],
  },
  {
    name: "le dernier tour de l'onglet ne dit pas « a fini »",
    group: "tour par tour",
    file: CHAT,
    from: "      if (turnsRef.current === 0) turnSignals.end();\n",
    to: "",
    suites: [CONVERSATION],
  },
  {
    name: "les signaux du tour de l'onglet partent sans s'attendre",
    group: "tour par tour",
    file: BATTEMENT,
    from: "    chain = chain\n",
    to: "    void Promise.resolve()\n",
    suites: [ECRAN],
  },
  {
    name: "deux battements en attente partent tous les deux",
    group: "tour par tour",
    file: BATTEMENT,
    from: "        if (beatWaiting) return;\n",
    to: "",
    suites: [ECRAN],
  },
  // #1910 : une page qui s'en va retire son tour, sans libérer la file au milieu d'une exécution.
  {
    name: "une page qui s'en va ne le dit pas",
    group: "page partie",
    file: BATTEMENT,
    from: "          void send.leave(turn.channelId, turn.turn).catch(() => undefined);",
    to: "          return;",
    suites: [ECRAN],
  },
  {
    name: "une page qui s'en va libère la file au milieu de l'exécution",
    group: "page partie",
    file: FILE,
    from: "      if (!running(threadId)) return retirer();",
    to: "      return retirer();",
    suites: [BASE],
  },
  {
    name: "une page qui s'en va dit « a fini » pendant un autre tour",
    group: "page partie",
    file: FILE,
    from: "        if (await working(threadId)) return;\n        await (deps.aFini",
    to: "        await (deps.aFini",
    suites: [BASE],
  },

  // Seconde revue, correction : une prise rendue ne fait pas partir plus qu'un message.
  {
    name: "une prise emporte plus de dix messages",
    group: "limites",
    file: FILE,
    from: "    if (ids.length >= MAX_QUEUED_PER_THREAD) break;\n",
    to: "",
    suites: [ROUTE, BASE],
  },
  {
    name: "une prise emporte plus de huit pièces jointes",
    group: "limites",
    file: FILE,
    from: "      files + row.attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE\n",
    to: "      files + row.attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE * 2\n",
    suites: [ROUTE, BASE],
  },

  // #1103 : les messages pris quittent l'attente. Après une coupure, la
  // restitution doit être confirmée avant qu'une relance soit possible.
  {
    name: "un message déjà pris reste affiché en attente",
    group: "prise",
    file: BATTEMENT,
    from: "      remember(claimed);\n",
    to: "",
    suites: [ECRAN],
  },
  {
    name: "la relecture périodique s'arrête pendant une restitution incertaine",
    group: "prise",
    file: LECTURES,
    from: '      query.state.data?.messages?.some((m) => m.state === "sent")',
    to: "      false",
    suites: [ECRAN],
  },
  {
    name: "une réponse 504 vaut accusé de restitution",
    group: "prise",
    file: ENVOIS,
    from: "  return response?.status === 204;",
    to: "  return response !== undefined;",
    suites: [ECRAN],
  },
  {
    name: "une lecture vide suffit à oublier une restitution incertaine",
    group: "prise",
    file: LECTURES,
    from: "      if (!previous?.release) return fresh;",
    to: "      if (!previous?.release || !fresh.messages.length) return fresh;",
    suites: [ECRAN],
  },
  {
    name: "la seconde demande de restitution change de prise",
    group: "prise",
    file: BATTEMENT,
    from: "        const confirmed = await finishQueueClaim(channelId, messageId, false);",
    to: "        const confirmed = await finishQueueClaim(channelId, newId(), false);",
    suites: [ECRAN],
  },
  {
    name: "la prise reste bloquée même après confirmation de la restitution",
    group: "prise",
    file: BATTEMENT,
    from: "            ? { messages: current.messages, working: current.working }",
    to: "            ? current",
    suites: [ECRAN],
  },
  {
    name: "un ancien serveur lance un tour sans réserver sa prise",
    group: "prise",
    file: SERVEUR,
    from: "            await turn.reserve(tx, busyTurn);",
    to: "            await Promise.resolve();",
    suites: [BALAYAGE],
  },
  {
    name: "le départ prolonge une prise expirée pendant l'attente du verrou",
    group: "prise",
    file: SERVEUR,
    from: " >= statement_timestamp() - make_interval(",
    to: " >= now() - make_interval(",
    suites: [BALAYAGE],
  },
  {
    name: "le départ oublie de prolonger la prise",
    group: "prise",
    file: SERVEUR,
    from: "    .set({ claimedAt: sql`statement_timestamp()` })",
    to: "    .set({ claimedAt: queuedMessages.claimedAt })",
    suites: [BALAYAGE],
  },
  {
    name: "un ménage en attente rend une prise sans relire le fil au travail",
    group: "prise",
    file: FILE,
    from: '              .for("no key update");',
    to: "              .limit(1);",
    suites: [BALAYAGE],
  },
  {
    name: "un tour part après une activité qui a épuisé sa fenêtre",
    group: "prise",
    file: SERVEUR,
    from: "const remaining = await turn.remainingMs(busyTurn);",
    to: "const remaining = 600_000;",
    suites: [BALAYAGE],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
