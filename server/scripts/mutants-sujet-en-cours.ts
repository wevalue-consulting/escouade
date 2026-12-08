// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du sujet en cours avec un collègue IA (#505, spec 15 §1 et §2) : le pointeur ne se pose
 * que par un message de la personne dans un sujet, ou par un sujet qu'elle crée, à l'heure du
 * serveur, et seul un message plus récent le déplace ; jamais sur une tâche confiée ni sur un groupe ;
 * un sujet supprimé est ignoré ; sans pointeur, le sujet le plus récent, sans que l'épingle passe
 * devant ; l'adresse et `direct()` lisent la même fonction ; la liste des sujets se lit par récence,
 * sans les groupes.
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
const ROUTES_SANS_BASE = "server/tests/channel-routes.test.ts";
const GARDE = "server/tests/sujet-en-cours.test.ts";
const FILE_ROUTES = "server/tests/file-d-attente.test.ts";
const NEEDS_DATABASE = new Set([BASE]);

// Les fichiers mutés.
const SUJET = "server/src/channels/sujet-en-cours.ts";
const ROUTES = "server/src/channels/routes.ts";
const FILE = "server/src/channels/file-d-attente.ts";
const APP = "server/src/app.ts";

const MUTANTS: Mutant[] = [
  // Le pointeur ne se pose que par un geste de la personne.
  {
    name: "une réponse du collègue IA rapportée par le navigateur déplace le sujet en cours",
    group: "geste de la personne",
    file: ROUTES,
    from: '    if (parsed.value.agentId === null)\n      await markSubject(context, channelId, "channel-activity");',
    to: '    await markSubject(context, channelId, "channel-activity");',
    suites: [ROUTES_SANS_BASE, BASE],
  },
  {
    name: "un message de la personne ne pose pas le sujet en cours",
    group: "geste de la personne",
    file: ROUTES,
    from: '    if (parsed.value.agentId === null)\n      await markSubject(context, channelId, "channel-activity");',
    to: "",
    suites: [ROUTES_SANS_BASE, BASE],
  },
  {
    name: "créer un sujet ne le pose pas",
    group: "geste de la personne",
    file: ROUTES,
    from: '      if (channel.agentIds.length === 1)\n        await markSubject(context, channel.id, "channel-create");',
    to: "",
    suites: [ROUTES_SANS_BASE, BASE],
  },
  {
    name: "créer un groupe pose un pointeur",
    group: "geste de la personne",
    file: ROUTES,
    from: "      if (channel.agentIds.length === 1)\n        await markSubject(",
    to: "      if (channel.agentIds.length >= 1)\n        await markSubject(",
    suites: [ROUTES_SANS_BASE],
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
    suites: [ROUTES_SANS_BASE],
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
  // Un sujet supprimé est ignoré.
  {
    name: "un pointeur vers un sujet supprimé est suivi",
    group: "supprimé",
    file: SUJET,
    from: "    .where(and(isNull(channels.deletedAt), IS_SUBJECT))",
    to: "    .where(IS_SUBJECT)",
    suites: [BASE],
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
    from: "          const existing = await currentSubject(transaction, actor.id, agentId);",
    to: "          const existing = null as string | null;",
    suites: [BASE],
  },
  {
    name: "l'adresse lit le sujet d'un autre collègue IA",
    group: "une seule fonction",
    file: ROUTES,
    from: "        channelId: await store.currentSubject(context.var.actor, agentId),",
    to: "        channelId: await store.currentSubject(context.var.actor, `${agentId} `),",
    suites: [ROUTES_SANS_BASE, BASE],
  },
  // La liste des sujets et l'en-tête.
  {
    name: "la liste des sujets met les épinglées en tête",
    group: "liste",
    file: ROUTES,
    from: "      const order = subjectsOf ? SUBJECT_ORDER : ROSTER_ORDER;",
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
    from: "      if ((agentId || alone !== null) && !(agentId && alone === \"true\"))",
    to: "      if (false)",
    suites: [ROUTES_SANS_BASE, BASE],
  },
  {
    name: "l'en-tête ne sait pas qu'une conversation est celle d'une tâche confiée",
    group: "liste",
    file: ROUTES,
    from: "        task: first.task,",
    to: "        task: false,",
    suites: [BASE],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
