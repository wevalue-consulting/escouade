// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du sujet en cours avec un collègue IA (#505, spec 15 §1 et §2) : le pointeur ne se pose
 * que par un message de la personne dans un sujet, dit pendant un appel vocal compris, ou par un
 * sujet qu'elle crée pour y écrire, jamais par la conversation d'une tâche programmée, à l'heure du
 * serveur, et seul un message plus récent le déplace ; un message mis en attente, réponse à une
 * question comprise, le pose quand il est écrit, pas quand l'onglet l'envoie ; jamais sur une tâche
 * confiée, un groupe, ni la conversation d'une autre personne ; un sujet supprimé est ignoré ; sans
 * pointeur, le sujet le plus récent, sans que l'épingle passe devant ; l'adresse et `direct()` lisent
 * la même fonction ; la liste des sujets se lit par récence, sans les groupes.
 *
 * Côté application : l'adresse se remplace par le sujet en cours, relu sur le serveur, ou par une
 * page blanche pour ce collègue IA ; « Écrire à », la fin de la première connexion et les cartes de
 * l'accueil y mènent ; Nouveau sujet n'est proposé que pour un collègue IA actif et lisible ; le point
 * de Sujets ne compte pas le sujet à l'écran, et s'éteint quand un sujet ouvert est lu, où qu'il ait
 * été ouvert ; un nom donné fait relire l'en-tête ; « Pour ce sujet », « Ce sujet » et le refus d'un
 * sujet ne valent que dans un sujet, pas dans un groupe ni dans la conversation d'une tâche confiée,
 * jusque dans l'écran de la conversation (`$channelId.tsx`) ; supprimer un sujet le nomme par son
 * titre et ne parle pas de participants.
 *
 * Escouade (#781) : la WebSocket tient le point de Sujets et le titre de l'en-tête, par la vraie
 * socket ; la conversation d'une tâche confiée garde ses mots jusque dans la boîte de suppression de
 * Sujets ; un refus qui fait échouer la demande du tour parle de sujet dans un sujet. Un sujet défait
 * avant son premier envoi (le modèle choisi ne s'enregistre pas) rend le pointeur que sa création
 * avait remplacé, s'il désigne encore un sujet de la personne avec ce collègue IA, sinon le vide ;
 * jamais pour une suppression ordinaire, une répétition, un sujet qui a déjà un message, ni un
 * pointeur déplacé entre-temps.
 *
 * Escouade (#1019) : un groupe ou la conversation d'une tâche confiée, rapportés comme pointeur
 * d'avant, ne sont jamais repris ; un sujet ainsi défait s'inscrit au registre comme toute
 * suppression.
 *
 *   bun server/scripts/mutants-sujet-en-cours.ts         # depuis la racine
 *   bun server/scripts/mutants-sujet-en-cours.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Les suites
 * d'intégration demandent `TEST_DATABASE_URL` ; sans elle, leurs mutants sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const BASE = "server/tests/sujet-en-cours.integration.test.ts";
/*
 * Escouade (#781) : ses routes tournent sur un faux magasin, mais le fichier ouvre une base dès son
 * chargement (`testDatabaseUrl()`, pour ses tests de magasin) : sans `TEST_DATABASE_URL`, il ne se
 * charge pas, et ses mutants sont annoncés non mesurés, comme ceux de `BASE`.
 */
const ROUTES_SUITE = "server/tests/channel-routes.test.ts";
const GARDE = "server/tests/sujet-en-cours.test.ts";
const FILE_ROUTES = "server/tests/file-d-attente.test.ts";
const APP_SUJET = "app/tests/sujet-en-cours.test.tsx";
const APP_ACCUEIL = "app/tests/onboarding-route.test.tsx";
const APP_ACTIVITE = "app/tests/bot-activity-empty.test.tsx";
const APP_REFUS = "app/tests/channel-failed-run-restore.test.tsx";
const APP_ECRAN = "app/tests/sujet-en-cours-ecran.test.tsx";
const APP_DEPART = "app/tests/start-model.test.ts";
const NEEDS_DATABASE = new Set([BASE, ROUTES_SUITE]);

// Les fichiers mutés.
const SUJET = "server/src/channels/sujet-en-cours.ts";
const ROUTES = "server/src/channels/routes.ts";
const FILE = "server/src/channels/file-d-attente.ts";
const APP = "server/src/app.ts";
const ADRESSE = "app/src/routes/_authed/_app/bots.$agentId.conversation.tsx";
const REQUETES = "app/src/lib/channels/queries.ts";
const PROFIL = "app/src/components/bot-profile/profile.tsx";
const ACCUEIL = "app/src/routes/_authed/_app/index.tsx";
const PREMIERE_CONNEXION = "app/src/routes/_authed/onboarding.tsx";
const ACTIVITE = "app/src/components/bot-profile/activity.tsx";
const SUJET_APP = "app/src/lib/channels/sujet.ts";
const MENU = "app/src/components/channels/subjects-menu.tsx";
const CARTE = "app/src/components/approvals/inline-approval.tsx";
const PANNEAU = "app/src/components/channels/conversation-actions.tsx";
const CHAT = "app/src/components/channels/channel-chat.tsx";
const EVENEMENTS = "app/src/lib/channels/use-channel-events.ts";
const MUTATIONS = "app/src/lib/channels/mutations.ts";
const ROUTINES = "app/src/lib/routines/mutations.ts";
const LU = "app/src/lib/channels/mark-read.ts";
const ECRAN = "app/src/routes/_authed/_app/channel/$channelId.tsx";
const DEPART = "app/src/lib/channels/start.ts";

const MUTANTS: Mutant[] = [
  // Le pointeur ne se pose que par un geste de la personne.
  {
    name: "une réponse du collègue IA rapportée par le navigateur déplace le sujet en cours",
    group: "geste de la personne",
    file: ROUTES,
    from: '    if (parsed.value.agentId === null && !sentFromQueue(body))\n      await markSubject(context, channelId, "channel-activity");',
    to: '    if (!sentFromQueue(body))\n      await markSubject(context, channelId, "channel-activity");',
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "un message de la personne ne pose pas le sujet en cours",
    group: "geste de la personne",
    file: ROUTES,
    from: '    if (parsed.value.agentId === null && !sentFromQueue(body))\n      await markSubject(context, channelId, "channel-activity");',
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "un message pris dans la file reprend le sujet en cours quand l'onglet l'envoie",
    group: "geste de la personne",
    file: ROUTES,
    from: "    if (parsed.value.agentId === null && !sentFromQueue(body))",
    to: "    if (parsed.value.agentId === null)",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "l'onglet rapporte un message pris dans la file comme écrit à l'instant",
    group: "geste de la personne",
    file: CHAT,
    from: "                const queued = draft.messageId !== undefined;",
    to: "                const queued = false;",
    suites: [APP_ECRAN],
  },
  {
    name: "le rapport d'un message pris dans la file ne le dit pas au serveur",
    group: "geste de la personne",
    file: MUTATIONS,
    from: "          ...(variables.queued ? { queued: true } : {}),\n",
    to: "",
    suites: [APP_ECRAN],
  },
  {
    name: "créer un sujet ne le pose pas",
    group: "geste de la personne",
    file: ROUTES,
    from: '      if (writing) await markSubject(context, channel.id, "channel-create");',
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "créer un groupe pose un pointeur",
    group: "geste de la personne",
    file: ROUTES,
    from: "      const writing = channel.agentIds.length === 1 && openedToWrite(body);",
    to: "      const writing = channel.agentIds.length >= 1 && openedToWrite(body);",
    suites: [ROUTES_SUITE],
  },
  {
    name: "la conversation d'une tâche programmée, créée sans y écrire, devient le sujet en cours",
    group: "geste de la personne",
    file: ROUTES,
    from: "      const writing = channel.agentIds.length === 1 && openedToWrite(body);",
    to: "      const writing = channel.agentIds.length === 1;",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "toute valeur de `writing` dit que la personne écrit",
    group: "geste de la personne",
    file: ROUTES,
    from: "    (body as { writing?: unknown }).writing === true",
    to: "    Boolean((body as { writing?: unknown }).writing)",
    suites: [ROUTES_SUITE],
  },
  {
    name: "le premier envoi ne dit pas au serveur que la personne écrit dans le sujet qu'il crée",
    group: "geste de la personne",
    file: MUTATIONS,
    from: "        body: { agentIds, writing: true },",
    to: "        body: { agentIds },",
    suites: [APP_SUJET],
  },
  {
    name: "le formulaire d'une tâche programmée dit que la personne écrit dans sa conversation",
    group: "geste de la personne",
    file: ROUTINES,
    from: "          body: { agentIds: [input.agentId] },",
    to: "          body: { agentIds: [input.agentId], writing: true },",
    suites: [APP_SUJET],
  },
  {
    name: "une réponse à une question, prise dans la file, se rapporte comme écrite à l'instant",
    group: "geste de la personne",
    file: CHAT,
    from: "draft.messageId,\n                      undefined,\n                      draft.onQuestionClosed,",
    to: "undefined,\n                      undefined,\n                      draft.onQuestionClosed,",
    suites: [APP_ECRAN],
  },
  {
    name: "une réponse à une question perd `queued` avant son envoi",
    group: "geste de la personne",
    file: CHAT,
    from: "      await say(text, [], sent, queued, checkAnswer);",
    to: "      await say(text, [], sent, false, checkAnswer);",
    suites: [APP_ECRAN],
  },
  {
    name: "une demande dite pendant un appel vocal se rapporte comme prise dans la file",
    group: "geste de la personne",
    file: CHAT,
    from: "        send: (text) => sayRef.current(text),",
    to: "        send: (text) => sayRef.current(text, [], undefined, true),",
    suites: [APP_ECRAN],
  },
  {
    name: "un message mis en attente ne pose pas le sujet en cours",
    group: "geste de la personne",
    file: FILE,
    from: "    await personWrote?.(context.var.actor, channelId).catch(",
    to: "    await Promise.resolve().catch(",
    suites: [FILE_ROUTES, GARDE],
  },
  {
    name: "la file n'est pas branchée sur le sujet en cours",
    group: "geste de la personne",
    file: APP,
    from: "          ? (actor, channelId) =>\n              channelStore.markCurrentSubject(actor, channelId)\n          : undefined,",
    to: "          ? undefined\n          : undefined,",
    suites: [GARDE],
  },
  {
    name: "un pointeur qui ne s'écrit pas fait échouer le message",
    group: "geste de la personne",
    file: ROUTES,
    from: '      console.error(\n        JSON.stringify({\n          type: "current-subject-write-failed",\n          after,',
    to: '      throw error;\n      console.error(\n        JSON.stringify({\n          type: "current-subject-write-failed",\n          after,',
    suites: [ROUTES_SUITE],
  },
  // À l'heure du serveur, et seul un message plus récent le déplace.
  {
    name: "le pointeur prend une heure qui n'est pas celle du serveur",
    group: "heure du serveur",
    file: SUJET,
    from: "      currentChannelAt: sql`clock_timestamp()`,",
    to: "      currentChannelAt: sql`clock_timestamp() - interval '1 day'`,",
    suites: [BASE],
  },
  {
    name: "un message plus ancien déplace le pointeur",
    group: "heure du serveur",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "      setWhere: sql`${agentPreferences.currentChannelAt} is null or ${agentPreferences.currentChannelAt} <= excluded.current_channel_at`,\n",
    to: "",
    suites: [BASE],
  },
  // Seulement sur un sujet.
  {
    name: "la conversation d'une tâche confiée devient le sujet en cours",
    group: "un sujet",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "\n  and not exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`;",
    to: "`;",
    suites: [BASE],
  },
  {
    name: "un groupe devient le sujet en cours",
    group: "un sujet",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "where ${channelAgents.channelId} = ${channels.id}) = 1\n  and not exists",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "where ${channelAgents.channelId} = ${channels.id}) >= 1\n  and not exists",
    suites: [BASE],
  },
  {
    name: "le pointeur se pose dans la conversation d'une autre personne",
    group: "un sujet",
    file: SUJET,
    from: "    .select({ agentId: channelAgents.agentId })\n    .from(channels)\n    .innerJoin(\n      channelMemberships,\n      and(\n        eq(channelMemberships.channelId, channels.id),\n        eq(channelMemberships.userId, userId),\n      ),",
    to: "    .select({ agentId: channelAgents.agentId })\n    .from(channels)\n    .innerJoin(\n      channelMemberships,\n      and(\n        eq(channelMemberships.channelId, channels.id),\n      ),",
    suites: [BASE],
  },
  {
    name: "l'adresse, direct() et une relance rendent la conversation d'une autre personne",
    group: "un sujet",
    file: SUJET,
    // Escouade (#506) : la règle unique lit tous les collègues IA d'un coup (`currentSubjects`).
    from: "      id: channels.id,\n    })\n    .from(channels)\n    .innerJoin(\n      channelMemberships,\n      and(\n        eq(channelMemberships.channelId, channels.id),\n        eq(channelMemberships.userId, userId),\n      ),",
    to: "      id: channels.id,\n    })\n    .from(channels)\n    .innerJoin(\n      channelMemberships,\n      and(\n        eq(channelMemberships.channelId, channels.id),\n      ),",
    suites: [BASE],
  },
  // Un sujet supprimé est ignoré.
  {
    name: "un pointeur vers un sujet supprimé est suivi",
    group: "supprimé",
    file: SUJET,
    from: "        isNull(channels.deletedAt),\n        IS_SUBJECT,\n        horsDuGroupe",
    to: "        IS_SUBJECT,\n        horsDuGroupe",
    suites: [BASE],
  },
  // Escouade (#781) : un sujet défait avant son premier envoi rend le pointeur d'avant.
  {
    name: "la création ne rend pas le pointeur qu'elle remplace",
    group: "pointeur rendu",
    file: ROUTES,
    from: "          ...(replaced === undefined ? {} : { replacedSubject: replaced }),\n",
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "la création lit le pointeur après l'avoir pris, et rend le sien",
    group: "pointeur rendu",
    file: ROUTES,
    from: '      const replaced = writing\n        ? await pointerBefore(context, channel.agentIds[0] ?? "")\n        : undefined;\n      if (writing) await markSubject(context, channel.id, "channel-create");',
    to: '      if (writing) await markSubject(context, channel.id, "channel-create");\n      const replaced = writing\n        ? await pointerBefore(context, channel.agentIds[0] ?? "")\n        : undefined;',
    suites: [BASE],
  },
  {
    name: "défaire un sujet avant son premier envoi ne rend pas le pointeur",
    group: "pointeur rendu",
    file: ROUTES,
    from: "      if (deleted && discardFailedStart)\n        await restoreSubject(",
    to: "      if (false)\n        await restoreSubject(",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "une suppression ordinaire rend le pointeur",
    group: "pointeur rendu",
    file: ROUTES,
    from: "      if (deleted && discardFailedStart)\n        await restoreSubject(",
    to: "      if (deleted)\n        await restoreSubject(",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "une suppression répétée, qui n'a rien supprimé, rend le pointeur",
    group: "pointeur rendu",
    file: ROUTES,
    from: "      if (deleted && discardFailedStart)\n        await restoreSubject(",
    to: "      if (discardFailedStart)\n        await restoreSubject(",
    suites: [ROUTES_SUITE],
  },
  {
    name: "le pointeur rapporté est ignoré : défaire un sujet vide toujours le pointeur",
    group: "pointeur rendu",
    file: ROUTES,
    from: '          context.req.query("replacedSubject")?.trim() || null,',
    to: "          null,",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "un pointeur rapporté est repris sans vérifier qu'il est un sujet de la personne",
    group: "pointeur rendu",
    file: SUJET,
    from: "      : await stillASubject(connection, userId, discarded.agentId, previous);",
    to: "      : previous;",
    suites: [BASE],
  },
  {
    name: "un pointeur rapporté vers un sujet supprimé depuis est repris",
    group: "pointeur rendu",
    file: SUJET,
    from: "        eq(channels.id, channelId),\n        isNull(channels.deletedAt),\n        IS_SUBJECT,\n",
    to: "        eq(channels.id, channelId),\n        IS_SUBJECT,\n",
    suites: [BASE],
  },
  {
    name: "un pointeur rapporté vers un sujet d'un autre collègue IA est repris",
    group: "pointeur rendu",
    file: SUJET,
    from: "        eq(channelAgents.agentId, agentId),\n      ),\n    )\n    .where(",
    to: "      ),\n    )\n    .where(",
    suites: [BASE],
  },
  {
    name: "un sujet qui a déjà un message rend le pointeur quand il est supprimé",
    group: "pointeur rendu",
    file: SUJET,
    from: "        isNotNull(channels.deletedAt),\n        isNull(channels.lastMessageAt),\n",
    to: "        isNotNull(channels.deletedAt),\n",
    suites: [BASE],
  },
  {
    name: "rendu, le pointeur prend une heure nouvelle",
    group: "pointeur rendu",
    file: SUJET,
    from: "    .set({ currentChannelId: kept ?? null })",
    to: "    .set({ currentChannelId: kept ?? null, currentChannelAt: sql`clock_timestamp()` })",
    suites: [BASE],
  },
  {
    name: "l'application défait un sujet sans rapporter le pointeur qu'il a remplacé",
    group: "pointeur rendu",
    file: MUTATIONS,
    from: '      if (replacedSubject) search.set("replacedSubject", replacedSubject);\n',
    to: "",
    suites: [APP_SUJET],
  },
  {
    name: "le premier envoi oublie le pointeur que la création a rendu",
    group: "pointeur rendu",
    file: DEPART,
    from: "        return { id: channel.id, replacedSubject };",
    to: "        return { id: channel.id };",
    suites: [APP_SUJET],
  },
  {
    name: "défaire un départ ne reçoit que l'identifiant de la conversation créée",
    group: "pointeur rendu",
    file: DEPART,
    from: "      await input.discard(channel).catch(() => undefined);",
    to: "      await input.discard({ id: channel.id } as Created).catch(() => undefined);",
    suites: [APP_DEPART],
  },
  // Le repli.
  {
    name: "le pointeur est ignoré : le plus récent répond toujours",
    group: "repli",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "      sql`(${channels.id} = ${pointer}) is true desc`,\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "le repli prend le sujet le plus ancien",
    group: "repli",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "      sql`${RECENCY} desc`,\n      desc(channels.id),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "      sql`${RECENCY} asc`,\n      desc(channels.id),",
    suites: [BASE],
  },
  {
    name: "le repli lit l'heure de création, pas celle du dernier message",
    group: "repli",
    file: SUJET,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "const RECENCY = sql`${channels.createdAt}`;",
    suites: [BASE],
  },
  // L'adresse et direct() lisent la même fonction.
  {
    name: "direct() ne lit pas le sujet en cours",
    group: "une seule fonction",
    file: ROUTES,
    from: "          const existing = await currentSubject(\n            transaction,\n            actor.id,\n            agentId,\n            options?.horsDuGroupe,\n          );",
    to: "          const existing = null as string | null;",
    suites: [BASE],
  },
  {
    name: "l'adresse lit le sujet d'un autre collègue IA",
    group: "une seule fonction",
    file: ROUTES,
    from: "        channelId: await store.currentSubject(context.var.actor, agentId),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage muté, tel qu'il sera écrit.
    to: "        channelId: await store.currentSubject(context.var.actor, `${agentId} `),",
    suites: [ROUTES_SUITE, BASE],
  },
  // La liste des sujets et l'en-tête.
  {
    name: "la liste des sujets met les épinglées en tête",
    group: "liste",
    file: ROUTES,
    // Escouade (#506) : la recherche de la barre se lit par récence aussi.
    from: "      const order = byRecency ? SUBJECT_ORDER : ROSTER_ORDER;",
    to: "      const order = ROSTER_ORDER;",
    suites: [BASE],
  },
  {
    name: "la liste des sujets comprend les groupes",
    group: "liste",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "\n    and (select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`;",
    to: "`;",
    suites: [BASE],
  },
  {
    name: "la liste des sujets accepte un filtre à moitié",
    group: "liste",
    file: ROUTES,
    from: '      if ((agentId || alone !== null) && !(agentId && alone === "true"))',
    to: "      if (false)",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "l'en-tête ne sait pas qu'une conversation est celle d'une tâche confiée",
    group: "liste",
    file: ROUTES,
    from: "        task: first.task,",
    to: "        task: false,",
    suites: [BASE],
  },
  {
    name: "la lecture d'une conversation ne rend pas le titre du sujet",
    group: "liste",
    file: ROUTES,
    from: "    ...(channel.title !== undefined ? { title: channel.title } : {}),\n",
    to: "",
    suites: [ROUTES_SUITE],
  },

  /*
   * L'application : l'adresse d'un collègue IA. Que Retour n'y ramène pas (`replace`) n'a pas de
   * mutant : le routeur remplace toujours l'adresse d'une redirection levée en `beforeLoad`
   * (`followRedirect` de @tanstack/router-core), et `sujet-en-cours.test.tsx` le vérifie quand même.
   */
  {
    name: "l'adresse croit une réponse gardée au lieu de relire le serveur",
    group: "adresse",
    file: ADRESSE,
    from: "      ...currentSubjectQueryOptions(params.agentId),\n      staleTime: 0,",
    to: "      ...currentSubjectQueryOptions(params.agentId),\n      staleTime: Number.POSITIVE_INFINITY,",
    suites: [APP_SUJET],
  },
  {
    name: "sans sujet, la page blanche ne sait pas pour quel collègue IA",
    group: "adresse",
    file: ADRESSE,
    from: "          search: { agent: params.agentId },\n          replace: true,",
    to: "          search: {},\n          replace: true,",
    suites: [APP_SUJET, APP_ACCUEIL],
  },
  {
    name: "un serveur muet ne se dit pas à l'adresse",
    group: "adresse",
    file: ADRESSE,
    from: "  errorComponent: CurrentSubjectUnreachable,",
    to: "",
    suites: [APP_SUJET],
  },
  {
    name: "l'adresse ne protège pas l'identifiant du collègue IA",
    group: "adresse",
    file: REQUETES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "        `/api/channels/current?agentId=${encodeURIComponent(agentId)}`,",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "        `/api/channels/current?agentId=${agentId}`,",
    suites: [APP_SUJET],
  },

  // Ce qui mène à l'adresse.
  {
    name: "« Écrire à » du profil ouvre encore une page blanche",
    group: "chemins",
    file: PROFIL,
    from: '                <Link\n                  params={{ agentId: agent.id }}\n                  to="/bots/$agentId/conversation"\n                />',
    to: '                <Link search={{ agent: agent.id }} to="/channel/new" />',
    suites: [APP_SUJET],
  },
  {
    name: "les cartes de l'accueil ouvrent encore une page blanche",
    group: "chemins",
    file: ACCUEIL,
    from: '                    <Link\n                      params={{ agentId: agent.id }}\n                      to="/bots/$agentId/conversation"\n                    >',
    to: '                    <Link search={{ agent: agent.id }} to="/channel/new">',
    suites: [APP_SUJET],
  },
  {
    name: "la fin de la première connexion ouvre encore une page blanche",
    group: "chemins",
    file: PREMIERE_CONNEXION,
    from: '              to: "/bots/$agentId/conversation",\n              params: { agentId: leaving },',
    to: '              to: "/channel/new",\n              search: { agent: leaving },',
    suites: [APP_ACCUEIL],
  },
  {
    name: "« Écrire à » de l'activité vide ouvre encore une page blanche",
    group: "chemins",
    file: ACTIVITE,
    from: '          params={{ agentId }}\n          to="/bots/$agentId/conversation"\n        >',
    to: '          search={{ agent: agentId }}\n          to="/channel/new"\n        >',
    suites: [APP_ACTIVITE],
  },

  // L'en-tête d'un sujet.
  {
    name: "Nouveau sujet est proposé pour un collègue IA supprimé",
    group: "en-tête",
    file: SUJET_APP,
    from: "    channel.active &&\n",
    to: "",
    suites: [APP_SUJET],
  },
  {
    name: "Nouveau sujet est proposé pour un collègue IA illisible",
    group: "en-tête",
    file: SUJET_APP,
    from: "    channel.active &&\n    profileReadable",
    to: "    channel.active",
    suites: [APP_SUJET],
  },
  {
    name: "l'en-tête ne propose jamais Nouveau sujet",
    group: "en-tête",
    file: MENU,
    from: "      {newSubject ? (",
    to: "      {false ? (",
    suites: [APP_SUJET],
  },
  {
    name: "le point de Sujets compte le sujet à l'écran",
    group: "en-tête",
    file: MENU,
    from: "    (subject) => subject.id !== channelId && hasUnseenActivity(subject),",
    to: "    (subject) => hasUnseenActivity(subject),",
    suites: [APP_SUJET],
  },
  {
    name: "la liste ne marque pas le sujet en cours",
    group: "en-tête",
    file: MENU,
    from: "                  current={current.data === subject.id}",
    to: "                  current={false}",
    suites: [APP_SUJET],
  },
  {
    name: "supprimer le sujet à l'écran depuis la liste ne le quitte pas d'abord",
    group: "en-tête",
    file: MENU,
    from: '          deleting?.id === channelId ? () => navigate({ to: "/" }) : undefined',
    to: "          undefined",
    suites: [APP_SUJET],
  },
  {
    name: "la liste des sujets n'est pas sous la clé de la barre",
    group: "en-tête",
    file: REQUETES,
    from: '    ["channels", "list", "subjects", agentId] as const,',
    to: '    ["channels", "subjects", agentId] as const,',
    suites: [APP_SUJET],
  },
  {
    name: "un message d'un autre collègue IA fait relire la liste des sujets",
    group: "en-tête",
    file: EVENEMENTS,
    from: '  return row.agentIds.length === 1 && row.agentIds[0] === agentId\n    ? "refetch"\n    : data;',
    to: '  return "refetch";',
    suites: [APP_SUJET],
  },
  {
    name: "un nom donné ne fait pas relire l'en-tête de la conversation",
    group: "en-tête",
    file: EVENEMENTS,
    from: "  if (activity.summary !== undefined || activity.opening !== undefined)\n    void queryClient.invalidateQueries({",
    to: "  if (false)\n    void queryClient.invalidateQueries({",
    suites: [APP_SUJET],
  },
  {
    // Escouade (#781) : par la vraie socket, plus seulement en appelant `followSubjects`.
    name: "la WebSocket ne tient ni le point de Sujets ni le titre de l'en-tête à jour",
    group: "en-tête",
    file: EVENEMENTS,
    from: "        followSubjects(queryClient, activity);\n",
    to: "",
    suites: [APP_ECRAN],
  },
  {
    name: "un sujet encore vide s'écrit « Nouveau sujet » dans la liste, comme le bouton",
    group: "en-tête",
    file: MENU,
    from: '    t("Sujet sans message", "Topic with no messages")',
    to: '    t("Nouveau sujet", "New topic")',
    suites: [APP_SUJET],
  },
  {
    name: "supprimer un sujet depuis la liste parle de tous les participants",
    group: "en-tête",
    file: MENU,
    from: "        subject={deleting ? isSubject(deleting) : false}",
    to: "        subject={false}",
    suites: [APP_SUJET],
  },
  {
    // Escouade (#781) : contre le choix 11 de la PR 761.
    name: "supprimer depuis Sujets la conversation d'une tâche confiée prend les mots d'un sujet",
    group: "en-tête",
    file: MENU,
    from: "        subject={deleting ? isSubject(deleting) : false}",
    to: "        subject={deleting !== null}",
    suites: [APP_SUJET],
  },

  // Un sujet ouvert est marqué lu, où qu'il ait été ouvert, et le point de Sujets s'éteint.
  {
    name: "la lecture d'un sujet laisse son point allumé dans la liste des sujets",
    group: "lu",
    file: MUTATIONS,
    from: "      queryClient.setQueriesData(\n        { queryKey: channelKeys.subjectLists() },\n        markRead,\n      );",
    to: "",
    suites: [APP_ECRAN],
  },
  {
    name: "un sujet ouvert depuis Sujets, hors des pages de la barre, n'est jamais marqué lu",
    group: "lu",
    file: LU,
    from: "    unseenIn(roster.data, channelId) || unseenIn(subjects.data, channelId);",
    to: "    unseenIn(roster.data, channelId);",
    suites: [APP_ECRAN],
  },
  {
    name: "l'écran d'un sujet ne lit pas la liste des sujets pour le marquer lu",
    group: "lu",
    file: ECRAN,
    from: "    channel?.agentIds.length === 1 ? agentId : undefined,\n  );",
    to: "    undefined,\n  );",
    suites: [APP_ECRAN],
  },

  // Les mots d'un sujet, et seulement d'un sujet.
  {
    name: "la conversation d'une tâche confiée prend les mots d'un sujet",
    group: "mots",
    file: SUJET_APP,
    from: "  return channel.agentIds.length === 1 && channel.task !== true;",
    to: "  return channel.agentIds.length === 1;",
    suites: [APP_SUJET],
  },
  {
    name: "le panneau d'un sujet dit encore « Cette conversation »",
    group: "mots",
    file: PANNEAU,
    from: '        {subject\n          ? t("Ce sujet", "This topic")',
    to: '        {false\n          ? t("Ce sujet", "This topic")',
    suites: [APP_SUJET],
  },
  {
    name: "la carte d'un sujet dit encore « Pour cette conversation »",
    group: "mots",
    file: CARTE,
    from: "  const words = useInSubject() ? SUBJECT_CHOICE_WORDS : CHOICE_WORDS;",
    to: "  const words = CHOICE_WORDS;",
    suites: [APP_SUJET],
  },
  {
    name: "« Pour ce sujet » vaut hors d'un sujet",
    group: "mots",
    file: SUJET_APP,
    from: "export const SujetContext = createContext(false);",
    to: "export const SujetContext = createContext(true);",
    suites: [APP_SUJET],
  },
  {
    name: "l'écran de la conversation d'une tâche confiée dit « Pour ce sujet »",
    group: "mots",
    file: ECRAN,
    from: "    <SujetContext.Provider value={subject}>",
    to: "    <SujetContext.Provider value={true}>",
    suites: [APP_ECRAN],
  },
  {
    name: "le panneau d'un sujet ouvert dit « Cette conversation »",
    group: "mots",
    file: ECRAN,
    from: "                    subject={subject}\n",
    to: "                    subject={false}\n",
    suites: [APP_ECRAN],
  },
  {
    name: "le panneau d'un sujet nomme sa suppression par son collègue IA, pas par son titre",
    group: "mots",
    file: ECRAN,
    from: "subject && channel.title ? channel.title : channel.name",
    to: "channel.name",
    suites: [APP_ECRAN],
  },
  {
    name: "supprimer un sujet depuis le panneau parle de tous les participants",
    group: "mots",
    file: PANNEAU,
    from: "        open={confirming}\n        subject={subject}",
    to: "        open={confirming}\n        subject={false}",
    suites: [APP_SUJET],
  },
  {
    name: "le refus « trop long » d'un sujet parle de conversation",
    group: "mots",
    file: CHAT,
    from: '  refusalPlace.current = channel.task ? "conversation" : "subject";',
    to: '  refusalPlace.current = "conversation";',
    suites: [APP_REFUS],
  },
  {
    name: "le refus « trop long » d'une tâche confiée parle de sujet",
    group: "mots",
    file: CHAT,
    from: '  refusalPlace.current = channel.task ? "conversation" : "subject";',
    to: '  refusalPlace.current = "subject";',
    suites: [APP_REFUS],
  },
  {
    // Escouade (#781) : le troisième chemin d'un refus, après `onRunErrorEvent` et `followLastRun`.
    name: "un refus qui fait échouer la demande du tour parle de conversation dans un sujet",
    group: "mots",
    file: CHAT,
    from: "        fail(stoppedReason(error, refusalPlace.current));",
    to: "        fail(stoppedReason(error));",
    suites: [APP_REFUS],
  },

  /*
   * Escouade (#1019) : les deux survivants de la revue de la PR 1015 (R2 et R5), à la fin pour que
   * les numéros d'avant restent les mêmes.
   */
  {
    name: "un groupe ou la conversation d'une tâche confiée, rapportés comme pointeur d'avant, sont repris",
    group: "pointeur rendu",
    file: SUJET,
    from: "        eq(channels.id, channelId),\n        isNull(channels.deletedAt),\n        IS_SUBJECT,\n",
    to: "        eq(channels.id, channelId),\n        isNull(channels.deletedAt),\n",
    suites: [BASE],
  },
  {
    name: "défaire un sujet avant son premier envoi ne s'inscrit pas au registre",
    group: "pointeur rendu",
    file: ROUTES,
    from: "        inscrireLaSuppression(context, channelId),\n",
    to: "        discardFailedStart\n          ? undefined\n          : inscrireLaSuppression(context, channelId),\n",
    suites: [ROUTES_SUITE],
  },
  {
    name: "un signal de travail rend le sujet accessible après une erreur de lecture",
    group: "sujet inaccessible",
    file: EVENEMENTS,
    from: '  if (queryClient.getQueryState(key)?.status !== "success") return;',
    to: "",
    suites: ["app/tests/channel-join-replay.test.tsx"],
  },
  {
    name: "une réponse lance un tour malgré le refus de lecture arrivé pendant la fermeture de la question",
    group: "sujet inaccessible",
    file: CHAT,
    from: "      verifyAnswer();\n      await say(",
    to: "      await say(",
    suites: ["app/tests/channel-join-replay.test.tsx"],
  },
  {
    name: "une réponse part malgré le refus de lecture arrivé pendant la reprise du contexte",
    group: "sujet inaccessible",
    file: CHAT,
    from: "    checkAnswer?.();",
    to: "",
    suites: ["app/tests/channel-join-replay.test.tsx"],
  },
  {
    name: "une nouvelle lecture efface le refus de la réponse déjà en cours",
    group: "sujet inaccessible",
    file: CHAT,
    from: "      if (query.queryHash === hash) refusal ??= closedAnswerReason();",
    to: "      if (query.queryHash === hash) refusal = closedAnswerReason();",
    suites: ["app/tests/channel-join-replay.test.tsx"],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
