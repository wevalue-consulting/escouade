// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la barre de gauche, une ligne par collègue IA (#506, spec 15 §3) : un collègue IA a sa
 * ligne s'il a au moins une conversation seul avec la personne, ou s'il est épinglé ou assigné et
 * encore là ; masqué, il ne l'a qu'avec un non-lu, mais la recherche le trouve par son nom, comme
 * tout collègue IA qu'elle peut utiliser, même sans sujet, et jamais un autre (#1421) ; par son rôle
 * aussi, son sous-titre sans ce qui le fait tourner et ce qu'il fait, sans casse ni accents, les
 * blancs ramenés à une espace, seulement s'il peut encore l'utiliser, après les trouvés par le nom
 * et une seule fois, sans que le rôle parte au navigateur (#1448) ; la ligne
 * est épinglée si le collègue IA l'est, lui est assigné ou si l'un de ses sujets l'est ; elle dit
 * qu'il travaille si l'un de ses sujets travaille (un tour, un relais), qu'il attend si une
 * validation attend dans l'un d'eux, ses non-lus (un message d'un collègue IA pas encore vu) et
 * l'heure du dernier message ; la seconde ligne est le titre du sujet en cours, son nom ou ses
 * premiers mots ; épinglées d'abord, puis par dernier message ; les groupes à part (`?kind=group`).
 * Désépingler retire l'épingle du collègue IA et celles de ses sujets, pas celles d'un groupe, d'un
 * autre collègue IA ni d'une autre personne, et annonce chaque sujet désépinglé à la personne seule ;
 * épingler et désépingler depuis la barre s'inscrivent au registre comme dans `/bots`, seulement
 * quand le geste change quelque chose (#790), et un collègue IA qu'on ne peut pas utiliser, ou qui
 * n'existe pas, est introuvable sans rien d'épinglé. La recherche, sur le serveur : les noms sans
 * casse ni accents, les titres, résumés et premiers mots sans accents, ses signes lus tels quels,
 * « ^ » et « ` » compris ; Œ, Æ et Ÿ sans casse sur une base en langue C, le coréen, les signes
 * japonais et un titre décomposé (#790) ; une recherche vide refusée, une marque diacritique seule
 * sans résultat ; deux cents caractères au plus ; de la plus récente à la plus ancienne, cinquante
 * au plus et le dire.
 *
 * Côté application : le clic mène à l'adresse du collègue IA ; la ligne du collègue IA à l'écran est
 * la page courante ; le point ne compte pas le sujet à l'écran et se dit au lecteur d'écran ; le menu
 * n'offre ni l'épingle d'un assigné, ni Nouveau sujet ni le profil d'un collègue IA supprimé, et dit
 * une épingle refusée ; le panneau d'un sujet épingle le collègue IA et attend la barre ; la barre se
 * relit, sa lecture en vol annulée d'abord, la première comprise, à chaque évènement, à chaque carte
 * qui arrive, quand on masque un collègue IA, après chaque marquage lu qui aboutit, et toutes les 15
 * secondes tant que l'un travaille ; un message ou une épingle d'un groupe qu'elle ne tient pas relit
 * la section Groupes ; marquer lu éteint le point tout de suite ; le panneau d'un sujet lit la ligne
 * avant le profil ; la recherche attend la fin de la frappe, ne redit pas le compte d'avant, et ne
 * dit son état vide qu'avec la réponse ; les échecs de lecture se disent ; « Nouveau message » et
 * l'état vide.
 *
 *   bun server/scripts/mutants-ligne-par-collegue.ts         # depuis la racine
 *   bun server/scripts/mutants-ligne-par-collegue.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Les suites
 * d'intégration demandent `TEST_DATABASE_URL` ; sans elle, leurs mutants sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const PUR = "server/tests/ligne-par-collegue.test.ts";
const BASE = "server/tests/ligne-par-collegue.integration.test.ts";
// `channel-routes.test.ts` ouvre aussi une base au chargement.
const ROUTES_SUITE = "server/tests/channel-routes.test.ts";
const APP_BARRE = "app/tests/ligne-par-collegue.test.tsx";
const APP_PAGES = "app/tests/channel-pagination.test.tsx";
const NEEDS_DATABASE = new Set([BASE, ROUTES_SUITE]);

// Les fichiers mutés.
const REGLES = "server/src/channels/collegues.ts";
const ROUTES = "server/src/channels/routes.ts";
const LIGNE = "app/src/components/app-sidebar/colleague-row.tsx";
const BARRE = "app/src/components/app-sidebar/app-sidebar.tsx";
const CONTENU = "app/src/components/app-sidebar/channel-item-content.tsx";
const EVENEMENTS = "app/src/lib/channels/use-channel-events.ts";
const MUTATIONS = "app/src/lib/channels/mutations.ts";
const REQUETES = "app/src/lib/channels/queries.ts";
const AGENTS = "app/src/lib/agents/mutations.ts";
const PANNEAU = "app/src/components/channels/conversation-actions.tsx";

const MUTANTS: Mutant[] = [
  // Qui a une ligne.
  {
    name: "un collègue IA de /bots sans sujet ni épingle a sa ligne",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (conversations.length === 0 && !(kept && profile.active)) continue;",
    to: "    if (conversations.length === 0 && !(kept || profile.active)) continue;",
    suites: [PUR, BASE],
  },
  {
    name: "un collègue IA supprimé, épinglé, sans sujet, garde sa ligne",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (conversations.length === 0 && !(kept && profile.active)) continue;",
    to: "    if (conversations.length === 0 && !kept) continue;",
    suites: [PUR],
  },
  {
    name: "un collègue IA épinglé ou assigné sans sujet n'a pas de ligne",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (conversations.length === 0 && !(kept && profile.active)) continue;",
    to: "    if (conversations.length === 0) continue;",
    suites: [PUR, BASE],
  },
  {
    name: "la recherche ne trouve pas un collègue IA sans sujet ni épingle (#1421)",
    group: "qui a une ligne",
    file: REGLES,
    from: "    const kept = profile.pinned || profile.assigned || withoutSubject;",
    to: "    const kept = profile.pinned || profile.assigned;",
    suites: [PUR, BASE],
  },
  {
    name: "un collègue IA masqué perd sa ligne même avec un non-lu",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (profile.hidden && unread.length === 0 && !includeHidden) continue;",
    to: "    if (profile.hidden && !includeHidden) continue;",
    suites: [PUR, BASE],
  },
  {
    name: "la recherche ne trouve pas un collègue IA masqué par son nom",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (profile.hidden && unread.length === 0 && !includeHidden) continue;",
    to: "    if (profile.hidden && unread.length === 0) continue;",
    suites: [BASE],
  },
  {
    name: "un collègue IA masqué garde sa ligne sans non-lu",
    group: "qui a une ligne",
    file: REGLES,
    from: "    if (profile.hidden && unread.length === 0 && !includeHidden) continue;\n",
    to: "",
    suites: [PUR, BASE],
  },
  {
    name: "les sujets d'un groupe comptent pour la ligne d'un collègue IA",
    group: "qui a une ligne",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "const ALONE = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "const ALONE = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) >= 1`;",
    suites: [BASE],
  },
  {
    name: "un collègue IA supprimé perd la ligne de ses sujets",
    group: "qui a une ligne",
    file: ROUTES,
    from: "      for (const row of goneRows)\n",
    to: "      for (const row of goneRows.slice(0, 0))\n",
    suites: [BASE],
  },
  {
    name: "un collègue IA supprimé se dit encore là",
    group: "qui a une ligne",
    file: ROUTES,
    from: "          active: false,\n          pinned: row.pinnedAt !== null,",
    to: "          active: true,\n          pinned: row.pinnedAt !== null,",
    suites: [BASE],
  },
  {
    name: "la route de la barre ne garde pas les masqués à la demande",
    group: "qui a une ligne",
    file: ROUTES,
    from: "        { includeHidden, withoutSubject },\n      );",
    to: "        { withoutSubject },\n      );",
    suites: [BASE],
  },
  {
    name: "la route de la barre ne garde pas ceux sans sujet à la demande (#1421)",
    group: "qui a une ligne",
    file: ROUTES,
    from: "        { includeHidden, withoutSubject },\n      );",
    to: "        { includeHidden },\n      );",
    suites: [BASE],
  },
  {
    name: "un sujet supprimé compte pour la ligne",
    group: "qui a une ligne",
    file: ROUTES,
    from: "        .where(and(isNull(channels.deletedAt), ALONE));",
    to: "        .where(and(ALONE));",
    suites: [BASE],
  },
  {
    name: "un collègue IA supprimé que la personne avait masqué garde sa ligne sans non-lu",
    group: "qui a une ligne",
    file: ROUTES,
    from: "          hidden: row.hiddenAt !== null,",
    to: "          hidden: false,",
    suites: [BASE],
  },
  {
    name: "un collègue IA masqué mais utilisable se lit comme supprimé",
    group: "qui a une ligne",
    file: ROUTES,
    from: "        profileStore.list(actor, true),",
    to: "        Promise.resolve([]),",
    suites: [BASE],
  },

  // L'épingle de la ligne.
  {
    name: "un collègue IA assigné n'épingle pas sa ligne",
    group: "épingle",
    file: REGLES,
    from: "        profile.pinned ||\n        profile.assigned ||\n        conversations.some((conversation) => conversation.pinned),",
    to: "        profile.pinned ||\n        conversations.some((conversation) => conversation.pinned),",
    suites: [PUR, BASE],
  },
  {
    name: "un sujet épinglé n'épingle pas la ligne",
    group: "épingle",
    file: REGLES,
    from: "        profile.pinned ||\n        profile.assigned ||\n        conversations.some((conversation) => conversation.pinned),",
    to: "        profile.pinned || profile.assigned,",
    suites: [PUR, BASE],
  },
  {
    name: "un collègue IA épinglé n'épingle pas sa ligne",
    group: "épingle",
    file: REGLES,
    from: "        profile.pinned ||\n        profile.assigned ||\n        conversations.some((conversation) => conversation.pinned),",
    to: "        profile.assigned ||\n        conversations.some((conversation) => conversation.pinned),",
    suites: [PUR, BASE],
  },
  {
    name: "épingler une ligne n'épingle pas le collègue IA",
    group: "épingle",
    file: ROUTES,
    from: "            .values({ userId: actor.id, agentId, pinnedAt: new Date() })",
    to: "            .values({ userId: actor.id, agentId, pinnedAt: null })",
    suites: [BASE],
  },
  {
    name: "on épingle un collègue IA qu'on ne peut pas utiliser",
    group: "épingle",
    file: ROUTES,
    from: "          if (!(await profileStore.getWithin(transaction, actor, agentId)))\n            throw new AgentNotFoundError(agentId);\n          const changed",
    to: "          const changed",
    suites: [BASE],
  },
  {
    name: "épingler un collègue IA déjà épinglé change l'heure de l'épingle et s'inscrit encore",
    group: "épingle",
    file: ROUTES,
    from: "              setWhere: isNull(agentPreferences.pinnedAt),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "épingler s'inscrit au registre même sans rien changer",
    group: "épingle",
    file: ROUTES,
    from: "          if (changed.length > 0) await inscrire?.(transaction, undefined);",
    to: "          await inscrire?.(transaction, undefined);",
    suites: [BASE],
  },
  {
    name: "désépingler garde l'épingle du collègue IA",
    group: "épingle",
    file: ROUTES,
    from: "                eq(agentPreferences.agentId, agentId),\n                isNotNull(agentPreferences.pinnedAt),",
    to: '                eq(agentPreferences.agentId, ""),\n                isNotNull(agentPreferences.pinnedAt),',
    suites: [BASE],
  },
  {
    name: "désépingler sans rien d'épinglé s'inscrit au registre, même pour un collègue IA introuvable",
    group: "épingle",
    file: ROUTES,
    from: "          if (preference.length === 0 && unpinned.length === 0) {",
    to: "          if (false) {",
    suites: [BASE],
  },
  {
    name: "désépingler un collègue IA qu'on ne peut pas utiliser répond comme s'il était là",
    group: "épingle",
    file: ROUTES,
    from: "            if (!(await profileStore.getWithin(transaction, actor, agentId)))\n              throw new AgentNotFoundError(agentId);\n            return;",
    to: "            return;",
    suites: [BASE],
  },
  {
    name: "un collègue IA supprimé dont un sujet est épinglé ne se désépingle plus",
    group: "épingle",
    file: ROUTES,
    from: "          if (preference.length === 0 && unpinned.length === 0) {",
    to: "          if (preference.length === 0) {",
    suites: [BASE],
  },
  {
    name: "désépingler le collègue IA seul ne s'inscrit pas au registre",
    group: "épingle",
    file: ROUTES,
    from: "          if (preference.length === 0 && unpinned.length === 0) {",
    to: "          if (unpinned.length === 0) {",
    suites: [BASE],
  },
  {
    name: "désépingler garde l'épingle de ses sujets",
    group: "épingle",
    file: ROUTES,
    from: "                isNotNull(channelMemberships.pinnedAt),\n",
    to: "                isNotNull(channelMemberships.pinnedAt),\n                sql`false`,\n",
    suites: [BASE],
  },
  {
    name: "désépingler retire l'épingle des sujets d'un autre collègue IA",
    group: "épingle",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: " and ${channelAgents.agentId} = ${agentId})`,",
    to: ")`,",
    suites: [BASE],
  },
  {
    name: "désépingler retire l'épingle d'un groupe",
    group: "épingle",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "                sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channelMemberships.channelId}) = 1`,\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "désépingler retire l'épingle d'une autre personne",
    group: "épingle",
    file: ROUTES,
    from: "                eq(channelMemberships.userId, actor.id),\n                isNotNull(channelMemberships.pinnedAt),",
    to: "                isNotNull(channelMemberships.pinnedAt),",
    suites: [BASE],
  },
  {
    name: "désépingler n'annonce pas les sujets désépinglés",
    group: "épingle",
    file: ROUTES,
    from: "          for (const { channelId } of unpinned) {",
    to: "          for (const { channelId } of unpinned.slice(0, 0)) {",
    suites: [BASE],
  },
  {
    name: "épingler depuis la barre ne s'inscrit pas au registre",
    group: "épingle",
    file: ROUTES,
    // Escouade (#549) : l'épingle s'inscrit dans sa transaction, par l'inscription passée au magasin.
    from: '        inscrireLEpingle(context, context.req.param("agentId"), pinned),\n',
    to: "",
    suites: [ROUTES_SUITE],
  },
  {
    name: "désépingler depuis la barre s'inscrit comme une épingle",
    group: "épingle",
    file: ROUTES,
    from: '      eventType: pinned ? "bot.pinned" : "bot.unpinned",',
    to: '      eventType: "bot.pinned",',
    suites: [ROUTES_SUITE],
  },
  {
    name: "la route d'épingle prend autre chose qu'un booléen",
    group: "épingle",
    file: ROUTES,
    from: '      : undefined;\n    if (typeof pinned !== "boolean")\n',
    to: "      : undefined;\n    if (pinned === undefined)\n",
    suites: [ROUTES_SUITE],
  },

  // Ce que dit la ligne.
  {
    name: "un relais ou une tâche programmée ne fait pas travailler la ligne",
    group: "ce que dit la ligne",
    file: REGLES,
    from: "          conversation.turnRunning || facts.withWork.has(conversation.id),",
    to: "          conversation.turnRunning,",
    suites: [PUR],
  },
  {
    name: "un tour en cours ne fait pas travailler la ligne",
    group: "ce que dit la ligne",
    file: REGLES,
    from: "          conversation.turnRunning || facts.withWork.has(conversation.id),",
    to: "          facts.withWork.has(conversation.id),",
    suites: [PUR, BASE],
  },
  {
    name: "la base ne lit pas le tour en cours",
    group: "ce que dit la ligne",
    file: ROUTES,
    from: "          turnRunning: travailleEnBase,\n",
    to: "          turnRunning: sql<boolean>`false`,\n",
    suites: [BASE],
  },
  {
    name: "la base ne lit pas les relais",
    group: "ce que dit la ligne",
    file: ROUTES,
    from: "          withWork: new Set(work.keys()),",
    to: "          withWork: new Set(),",
    suites: [BASE],
  },
  {
    name: "une validation d'un groupe fait attendre la ligne",
    group: "ce que dit la ligne",
    file: REGLES,
    from: "        (card) => card.botId === agentId && threads.has(card.threadId),",
    to: "        (card) => card.botId === agentId,",
    suites: [PUR, BASE],
  },
  {
    name: "une validation d'un autre collègue IA fait attendre la ligne",
    group: "ce que dit la ligne",
    file: REGLES,
    from: "        (card) => card.botId === agentId && threads.has(card.threadId),",
    to: "        (card) => threads.has(card.threadId),",
    suites: [PUR],
  },
  {
    name: "une validation réglée fait encore attendre",
    group: "ce que dit la ligne",
    file: ROUTES,
    from: '            eq(approvalRequests.status, "pending"),\n',
    to: "",
    suites: [BASE],
  },
  {
    name: "la validation d'une autre personne fait attendre la ligne",
    group: "ce que dit la ligne",
    file: ROUTES,
    from: '            eq(approvalRequests.ownerUserId, actor.id),\n            eq(approvalRequests.status, "pending"),',
    to: '            eq(approvalRequests.status, "pending"),',
    suites: [BASE],
  },
  {
    name: "un message de la personne compte comme non lu",
    group: "ce que dit la ligne",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "unseen: sql<boolean>`(${channels.lastMessageAgentId} is not null and ",
    to: "unseen: sql<boolean>`(true and ",
    suites: [BASE],
  },
  {
    name: "un sujet lu reste non lu",
    group: "ce que dit la ligne",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "(${channelMemberships.lastReadAt} is null or ${channels.lastMessageAt} > ${channelMemberships.lastReadAt}))`,\n          pinned:",
    to: "true)`,\n          pinned:",
    suites: [BASE],
  },
  {
    name: "l'heure de la ligne est celle du premier message, pas du dernier",
    group: "ce que dit la ligne",
    file: REGLES,
    from: "    if (date && (!found || date.getTime() > found.getTime())) found = date;",
    to: "    if (date && !found) found = date;",
    suites: [PUR, BASE],
  },
  {
    name: "un sujet sans nom n'a pas ses premiers mots pour titre",
    group: "ce que dit la ligne",
    file: ROUTES,
    from: "          row.called?.trim() || untitledLine(row) || null,",
    to: "          row.called?.trim() || null,",
    suites: [BASE],
  },

  // L'ordre.
  {
    name: "les lignes épinglées ne passent pas devant",
    group: "ordre",
    file: REGLES,
    from: "  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;\n",
    to: "",
    suites: [PUR],
  },
  {
    name: "la ligne la plus ancienne passe devant",
    group: "ordre",
    file: REGLES,
    from: "  if (a !== b) return b - a;",
    to: "  if (a !== b) return a - b;",
    suites: [PUR, BASE],
  },

  // Les groupes.
  {
    name: "la section Groupes compte les sujets",
    group: "groupes",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "const IS_GROUP = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) > 1`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "const IS_GROUP = sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) >= 1`;",
    suites: [BASE],
  },
  {
    name: "kind=group ne filtre pas",
    group: "groupes",
    file: ROUTES,
    from: '            query.kind === "group" ? IS_GROUP : undefined,\n',
    to: "",
    suites: [BASE],
  },
  {
    name: "la route ne passe pas kind=group au magasin",
    group: "groupes",
    file: ROUTES,
    from: '        ...(kind === "group" ? { kind } : {}),\n',
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "kind=group se mêle à la liste des sujets",
    group: "groupes",
    file: ROUTES,
    from: '      if (kind !== null && (kind !== "group" || agentId || alone !== null))',
    to: '      if (kind !== null && kind !== "group")',
    suites: [ROUTES_SUITE],
  },
  {
    name: "la ligne envoyée au navigateur dit le masquage",
    group: "groupes",
    file: ROUTES,
    from: "  hidden: _hidden,\n  ...row\n}: ColleagueRow) {",
    to: "  ...row\n}: ColleagueRow) {",
    suites: [ROUTES_SUITE],
  },

  // La recherche.
  {
    name: "un nom accentué ne se trouve pas sans ses accents",
    group: "recherche",
    file: REGLES,
    from: '    .replace(LATIN_ACCENT, "")\n',
    to: "",
    suites: [PUR, BASE],
  },
  {
    name: "un signe du clavier, « ^ » ou « ` », disparaît de la recherche",
    group: "recherche",
    file: REGLES,
    from: "  /(?<!(?=\\p{L})\\P{Script=Latin}\\p{M}*)(?=\\p{M})\\p{Diacritic}/gu;",
    to: "  /(?<!(?=\\p{L})\\P{Script=Latin}\\p{M}*)\\p{Diacritic}/gu;",
    suites: [PUR, BASE],
  },
  {
    name: "la marque d'un signe japonais part de la recherche, comme un accent",
    group: "recherche",
    file: REGLES,
    from: "  /(?<!(?=\\p{L})\\P{Script=Latin}\\p{M}*)(?=\\p{M})\\p{Diacritic}/gu;",
    to: "  /(?=\\p{M})\\p{Diacritic}/gu;",
    suites: [PUR, BASE],
  },
  {
    name: "la recherche ne recompose pas le texte : le coréen reste en lettres séparées",
    group: "recherche",
    file: REGLES,
    from: '    .toLocaleLowerCase()\n    .normalize("NFC")\n',
    to: "    .toLocaleLowerCase()\n",
    suites: [PUR, BASE],
  },
  {
    name: "Œ, Æ et Ÿ manquent à la table de la base",
    group: "recherche",
    file: REGLES,
    from: 'ÿŒÆŸ";\nexport const PLAIN = "AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyœæY";',
    to: 'ÿ";\nexport const PLAIN = "AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyy";',
    suites: [BASE],
  },
  {
    name: "la base ne recompose pas un titre décomposé",
    group: "recherche",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "translate(normalize(coalesce(${column}, ''), NFC), ${ACCENTED}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "translate(coalesce(${column}, ''), ${ACCENTED}",
    suites: [BASE],
  },
  {
    name: "la recherche tient compte de la casse",
    group: "recherche",
    file: REGLES,
    from: "    .toLocaleLowerCase()\n",
    to: "",
    suites: [PUR, BASE],
  },
  {
    name: "les noms se comparent tels quels",
    group: "recherche",
    file: REGLES,
    from: "rows.filter((row) => folded(row.name).includes(needle))",
    to: "rows.filter((row) => row.name.includes(needle))",
    suites: [PUR, BASE],
  },
  {
    name: "un % cherché se lit comme un joker",
    group: "recherche",
    file: REGLES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "folded(text).replace(/[\\\\%_]/g, (sign) => `\\\\${sign}`)",
    to: "folded(text)",
    suites: [PUR, BASE],
  },
  {
    name: "la base compare les titres avec leurs accents",
    group: "recherche",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "translate(normalize(coalesce(${column}, ''), NFC), ${ACCENTED}, ${PLAIN})",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "normalize(coalesce(${column}, ''), NFC)",
    suites: [BASE],
  },
  {
    name: "la recherche ne lit pas le résumé",
    group: "recherche",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: " or ${plain(channels.summary)}",
    to: "",
    suites: [BASE],
  },
  {
    name: "la recherche ne lit pas les premiers mots",
    group: "recherche",
    file: ROUTES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: " or ${plain(channels.opening)}",
    to: "",
    suites: [BASE],
  },
  {
    name: "un caractère de contrôle part à la base",
    group: "recherche",
    file: ROUTES,
    from: '        ?.replace(/\\p{Cc}/gu, " ")\n',
    to: "",
    suites: [BASE],
  },
  {
    name: "la liste ne filtre pas par le texte cherché",
    group: "recherche",
    file: ROUTES,
    from: "            search ? titled(search) : undefined,\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "une épinglée passe devant dans la recherche",
    group: "recherche",
    file: ROUTES,
    from: "const byRecency = subjectsOf !== undefined || search !== undefined;",
    to: "const byRecency = subjectsOf !== undefined;",
    suites: [BASE],
  },
  {
    name: "une recherche vide est acceptée",
    group: "recherche",
    file: ROUTES,
    from: '    if (!text)\n      return context.json(invalidRequest("Say what to search for in q."), 400);\n',
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "une marque diacritique seule cherche tout",
    group: "recherche",
    file: ROUTES,
    from: "    if (!folded(text))\n      return context.json({ colleagues: [], channels: [], more: false });\n",
    to: "",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "une recherche de 200 caractères tout juste est refusée",
    group: "recherche",
    file: ROUTES,
    from: "    if ([...text].length > MAX_SEARCH_CODE_POINTS)",
    to: "    if ([...text].length >= MAX_SEARCH_CODE_POINTS)",
    suites: [ROUTES_SUITE],
  },
  {
    name: "une recherche trop longue est acceptée",
    group: "recherche",
    file: ROUTES,
    from: "    if ([...text].length > MAX_SEARCH_CODE_POINTS)",
    to: "    if (false)",
    suites: [ROUTES_SUITE],
  },
  {
    name: "la recherche cherche sans les collègues IA masqués",
    group: "recherche",
    file: ROUTES,
    from: "          includeHidden: true,\n          withoutSubject: true,\n",
    to: "          withoutSubject: true,\n",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "la recherche cherche sans les collègues IA sans sujet (#1421)",
    group: "recherche",
    file: ROUTES,
    from: "          includeHidden: true,\n          withoutSubject: true,\n",
    to: "          includeHidden: true,\n",
    suites: [ROUTES_SUITE, BASE],
  },
  {
    name: "la recherche ne dit pas qu'il y en a d'autres",
    group: "recherche",
    file: ROUTES,
    from: "        more: page.nextCursor !== null,",
    to: "        more: false,",
    suites: [ROUTES_SUITE, BASE],
  },

  // Côté application : la ligne.
  {
    name: "le point compte le sujet à l'écran",
    group: "application, la ligne",
    file: LIGNE,
    from: "  return row.unread.some((channelId) => channelId !== openChannelId);",
    to: "  return row.unread.length > 0;",
    suites: [APP_BARRE],
  },
  {
    name: "le point n'est pas dit au lecteur d'écran",
    group: "application, la ligne",
    file: CONTENU,
    from: '              <span className="sr-only">{t("Non lu", "Unread")}</span>\n',
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "le clic mène au profil, pas au sujet en cours",
    group: "application, la ligne",
    file: LIGNE,
    from: '      to="/bots/$agentId/conversation"',
    to: '      to="/bots/$agentId"',
    suites: [APP_BARRE],
  },
  {
    name: "la ligne du collègue IA à l'écran n'est pas la page courante",
    group: "application, la ligne",
    file: BARRE,
    from: "                      open={row.agentId === openColleague}",
    to: "                      open={false}",
    suites: [APP_BARRE],
  },
  {
    name: "un groupe à l'écran marque la ligne de son premier collègue IA",
    group: "application, la ligne",
    file: BARRE,
    from: "  return open && open.id === channelId && open.agentIds.length === 1",
    to: "  return open && open.id === channelId",
    suites: [APP_BARRE],
  },
  {
    name: "aria-current n'est jamais posé",
    group: "application, la ligne",
    file: LIGNE,
    from: '      aria-current={open ? "page" : undefined}',
    to: "      aria-current={undefined}",
    suites: [APP_BARRE],
  },
  {
    name: "la ligne sans sujet ne le dit pas",
    group: "application, la ligne",
    file: LIGNE,
    from: '  if (row.currentChannelId === null)\n    return t("Aucun sujet pour l\'instant", "No topic yet");\n',
    to: "",
    suites: [APP_BARRE],
  },

  // Côté application : le menu et le panneau.
  {
    name: "le menu offre de désépingler un collègue IA assigné",
    group: "application, menu",
    file: LIGNE,
    from: "  const pinOffered = !row.assigned && (row.active || row.pinned);",
    to: "  const pinOffered = row.active || row.pinned;",
    suites: [APP_BARRE],
  },
  {
    name: "Désépingler épingle",
    group: "application, menu",
    file: LIGNE,
    from: "                    { agentId: row.agentId, pinned: !row.pinned },",
    to: "                    { agentId: row.agentId, pinned: true },",
    suites: [APP_BARRE],
  },
  {
    name: "Nouveau sujet est offert pour un collègue IA supprimé",
    group: "application, menu",
    file: LIGNE,
    from: '            {row.active ? (\n              <ContextMenuItem\n                onClick={() =>\n                  void navigate({\n                    to: "/channel/new",',
    to: '            {true ? (\n              <ContextMenuItem\n                onClick={() =>\n                  void navigate({\n                    to: "/channel/new",',
    suites: [APP_BARRE],
  },
  {
    name: "Voir le profil est offert pour un collègue IA supprimé",
    group: "application, menu",
    file: LIGNE,
    from: '            {row.active ? (\n              <ContextMenuItem\n                onClick={() =>\n                  void navigate({\n                    to: "/bots/$agentId",',
    to: '            {true ? (\n              <ContextMenuItem\n                onClick={() =>\n                  void navigate({\n                    to: "/bots/$agentId",',
    suites: [APP_BARRE],
  },
  {
    name: "épingler depuis la barre ne relit pas Collègues IA ni les profils",
    group: "application, menu",
    file: MUTATIONS,
    from: "        queryClient.invalidateQueries({ queryKey: agentKeys.all }),\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "une épingle refusée ne se dit pas sous la ligne",
    group: "application, menu",
    file: LIGNE,
    from: "                    { onError: (thrown) => setPinProblem(thrown.message) },",
    to: "                    {},",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau suit le profil sans attendre la barre",
    group: "application, menu",
    file: PANNEAU,
    from: "    ? row.isSuccess\n      ? (row.data?.pinned ?? colleague.pinned)\n      : undefined",
    to: "    ? (row.data?.pinned ?? colleague.pinned)",
    suites: [APP_BARRE],
  },
  {
    name: "épingler une ligne ne relit pas la barre",
    group: "application, menu",
    file: MUTATIONS,
    from: "        queryClient.invalidateQueries({ queryKey: channelKeys.list() }),\n        queryClient.invalidateQueries({ queryKey: agentKeys.all }),",
    to: "        queryClient.invalidateQueries({ queryKey: agentKeys.all }),",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau d'un sujet épingle le sujet, pas le collègue IA",
    group: "application, menu",
    file: PANNEAU,
    from: "              colleague\n                ? setColleaguePinned.mutate({",
    to: "              false\n                ? setColleaguePinned.mutate({",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau offre de désépingler un collègue IA assigné",
    group: "application, menu",
    file: PANNEAU,
    from: "      : !row.data.assigned && (row.data.active || row.data.pinned));",
    to: "      : true);",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau d'un collègue IA masqué ignore son épingle",
    group: "application, menu",
    file: PANNEAU,
    from: "      ? (row.data?.pinned ?? colleague.pinned)",
    to: "      ? row.data?.pinned",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau d'un sujet lit le profil avant la ligne",
    group: "application, menu",
    file: PANNEAU,
    from: "      ? (row.data?.pinned ?? colleague.pinned)\n      : undefined",
    to: "      ? (colleague.pinned ?? row.data?.pinned)\n      : undefined",
    suites: [APP_BARRE],
  },
  {
    name: "le panneau d'un collègue IA masqué et assigné offre de le désépingler",
    group: "application, menu",
    file: PANNEAU,
    from: "      ? colleague.assigned !== true",
    to: "      ? true",
    suites: [APP_BARRE],
  },

  // Côté application : en direct.
  {
    name: "un évènement ne relit pas les lignes",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "  void rereadColleagues(queryClient);\n  queryClient.setQueryData(\n    channelKeys.groups(),",
    to: "  queryClient.setQueryData(\n    channelKeys.groups(),",
    suites: [APP_BARRE],
  },
  {
    name: "un évènement arrivé pendant la première lecture de la barre est perdu",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "  void rereadColleagues(queryClient);\n  queryClient.setQueryData(\n    channelKeys.groups(),",
    to: "  void queryClient.invalidateQueries({\n    queryKey: channelKeys.colleagues(),\n    exact: true,\n  });\n  queryClient.setQueryData(\n    channelKeys.groups(),",
    suites: [APP_BARRE],
  },
  {
    name: "la barre se relit sans annuler sa lecture en vol",
    group: "application, en direct",
    file: REQUETES,
    from: "  return queryClient\n    .cancelQueries(filters)\n    .then(() => queryClient.invalidateQueries(filters));",
    to: "  return queryClient.invalidateQueries(filters);",
    suites: [APP_BARRE],
  },
  {
    name: "la barre ne suit pas les évènements",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "        followBar(queryClient, activity);\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "un message dans un groupe inconnu ne relit pas les groupes",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "        (activity.lastMessageAt !== null || activity.pinned !== undefined) &&\n        !knownSubject(queryClient, activity.channelId)",
    to: "        false",
    suites: [APP_BARRE],
  },
  {
    name: "une épingle sur un groupe qu'elle ne tient pas ne relit pas les groupes",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "(activity.lastMessageAt !== null || activity.pinned !== undefined) &&",
    to: "activity.lastMessageAt !== null &&",
    suites: [APP_BARRE],
  },
  {
    name: "un message d'un sujet connu relit les groupes",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "        row.currentChannelId === channelId || row.unread.includes(channelId),",
    to: "        false,",
    suites: [APP_BARRE],
  },
  {
    name: "la fin d'un travail ne relit pas la boîte après la barre",
    group: "application, en direct",
    file: EVENEMENTS,
    from: '          void rereadColleagues(queryClient).then(() =>\n            queryClient.invalidateQueries({ queryKey: ["approvals"] }),\n          );',
    to: "          void rereadColleagues(queryClient);",
    suites: [APP_BARRE],
  },
  {
    name: "une carte qui arrive ne relit pas la barre",
    group: "application, en direct",
    file: BARRE,
    from: "      void rereadColleagues(queryClient);\n    waitingSeen.current = waitingRead;",
    to: "      void 0;\n    waitingSeen.current = waitingRead;",
    suites: [APP_BARRE],
  },
  {
    name: "une carte arrivée pendant la première lecture de la barre la laisse finir",
    group: "application, en direct",
    file: BARRE,
    from: "      void rereadColleagues(queryClient);\n    waitingSeen.current = waitingRead;",
    to: "      void queryClient.invalidateQueries({\n        queryKey: colleaguesQueryOptions().queryKey,\n        exact: true,\n      });\n    waitingSeen.current = waitingRead;",
    suites: [APP_BARRE],
  },
  {
    name: "la première lecture de la boîte relit la barre",
    group: "application, en direct",
    file: BARRE,
    from: "      waitingSeen.current !== undefined &&\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "masquer un collègue IA ne relit pas la barre",
    group: "application, en direct",
    file: AGENTS,
    from: "    rereadColleagues(queryClient),\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "masquer un collègue IA pendant la première lecture de la barre la laisse finir",
    group: "application, en direct",
    file: AGENTS,
    from: "    rereadColleagues(queryClient),\n",
    to: "    queryClient.invalidateQueries({\n      queryKey: channelKeys.colleagues(),\n      exact: true,\n    }),\n",
    suites: [APP_BARRE],
  },
  {
    name: "la barre ne se relit pas pendant qu'un collègue IA travaille",
    group: "application, en direct",
    file: REQUETES,
    from: "      query.state.data?.some((row) => row.working)\n",
    to: "      false\n",
    suites: [APP_BARRE],
  },
  {
    name: "marquer lu laisse le point de la ligne",
    group: "application, en direct",
    file: MUTATIONS,
    from: "              ? { ...row, unread: row.unread.filter((id) => id !== channelId) }",
    to: "              ? row",
    suites: [APP_BARRE],
  },
  {
    name: "marquer lu laisse le point d'un groupe",
    group: "application, en direct",
    file: MUTATIONS,
    from: "      queryClient.setQueryData(channelKeys.groups(), markRead);\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "un marquage lu qui aboutit ne relit pas la barre",
    group: "application, en direct",
    file: MUTATIONS,
    from: "        rereadColleagues(queryClient),\n      ]),",
    to: "        undefined,\n      ]),",
    suites: [APP_BARRE],
  },
  {
    name: "un marquage lu pendant la première lecture de la barre la laisse finir",
    group: "application, en direct",
    file: MUTATIONS,
    from: "        rereadColleagues(queryClient),\n      ]),",
    to: "        queryClient.invalidateQueries({\n          queryKey: channelKeys.colleagues(),\n          exact: true,\n        }),\n      ]),",
    suites: [APP_BARRE],
  },
  {
    name: "une conversation inconnue relit la recherche ouverte",
    group: "application, en direct",
    file: EVENEMENTS,
    from: "              queryKey: channelKeys.list(),\n              exact: true,\n            });\n            return data;",
    to: "              queryKey: channelKeys.list(),\n            });\n            return data;",
    suites: [APP_BARRE],
  },
  {
    name: "la section Groupes demande toutes les conversations",
    group: "application, en direct",
    file: REQUETES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: "`/api/channels?kind=group${cursor}`",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "`/api/channels?limit=50${cursor}`",
    suites: [APP_BARRE, APP_PAGES],
  },

  // Côté application : la recherche, « Nouveau message », l'état vide.
  {
    name: "la recherche part à vide",
    group: "application, recherche",
    file: BARRE,
    from: "    enabled: text.length > 0,\n",
    to: "    enabled: true,\n",
    suites: [APP_BARRE],
  },
  {
    name: "la recherche part à chaque lettre",
    group: "application, recherche",
    file: BARRE,
    from: "  const searchText = useSettled(typed, SEARCH_SETTLE_MS);",
    to: "  const searchText = typed;",
    suites: [APP_BARRE],
  },
  {
    name: "le champ de recherche prend plus que la borne du serveur",
    group: "application, recherche",
    file: BARRE,
    from: "                  maxLength={200}\n",
    to: "",
    suites: [APP_BARRE],
  },
  {
    name: "le nombre de résultats n'est pas dit au lecteur d'écran",
    group: "application, recherche",
    file: BARRE,
    from: '      <p aria-live="polite" className="sr-only">',
    to: '      <p className="sr-only">',
    suites: [APP_BARRE],
  },
  {
    name: "un groupe trouvé mène à l'adresse d'un sujet",
    group: "application, recherche",
    file: BARRE,
    from: '                channel.agentIds.length > 1\n                  ? "/group/$channelId"\n                  : "/channel/$channelId"',
    to: '                "/channel/$channelId"',
    suites: [APP_BARRE],
  },
  {
    name: "le bouton + ne s'appelle pas « Nouveau message »",
    group: "application, recherche",
    file: BARRE,
    from: '              aria-label={t("Nouveau message", "New message")}',
    to: '              aria-label={t("Nouvelle conversation", "New conversation")}',
    suites: [APP_BARRE],
  },
  {
    name: "la région vivante redit le compte d'avant pendant la frappe",
    group: "application, recherche",
    file: BARRE,
    from: "  const settled = found.isSuccess && text === typed;",
    to: "  const settled = found.isSuccess;",
    suites: [APP_BARRE],
  },
  {
    name: "l'état vide de la recherche s'affiche avant la réponse, et pendant la frappe",
    group: "application, recherche",
    file: BARRE,
    from: "      {settled && count === 0 ? (",
    to: "      {count === 0 ? (",
    suites: [APP_BARRE],
  },
  {
    name: "la section Groupes tait l'échec de sa lecture",
    group: "application, recherche",
    file: BARRE,
    from: "              {groups.isLoadingError ? (",
    to: "              {false ? (",
    suites: [APP_BARRE],
  },
  {
    name: "l'état vide ne mène pas aux collègues IA",
    group: "application, recherche",
    file: BARRE,
    from: '                    to="/bots"\n                  >\n                    {t("Voir les collègues IA", "See the Bots")}',
    to: '                    to="/channel/new"\n                  >\n                    {t("Voir les collègues IA", "See the Bots")}',
    suites: [APP_BARRE],
  },
  {
    name: "l'état vide cache les groupes",
    group: "application, recherche",
    file: BARRE,
    from: "    rows.length === 0 &&\n    groupRows.length === 0;",
    to: "    rows.length === 0;",
    suites: [APP_BARRE],
  },
  {
    name: "le rôle n'est pas cherché (#1448)",
    group: "recherche",
    file: REGLES,
    from: '      folded(row.role ?? "").includes(spaced),',
    to: "      false,",
    suites: [PUR, BASE],
  },
  {
    name: "le rôle se compare avec sa casse et ses accents (#1448)",
    group: "recherche",
    file: REGLES,
    from: '      folded(row.role ?? "").includes(spaced),',
    to: '      (row.role ?? "").includes(spaced),',
    suites: [PUR, BASE],
  },
  {
    name: "un collègue IA qu'elle ne peut plus utiliser se trouve par son rôle (#1448)",
    group: "recherche",
    file: REGLES,
    from: "      row.active &&\n      !byName.includes(row) &&",
    to: "      !byName.includes(row) &&",
    suites: [PUR, BASE],
  },
  {
    name: "un collègue IA trouvé par son nom et son rôle revient deux fois (#1448)",
    group: "recherche",
    file: REGLES,
    from: "      row.active &&\n      !byName.includes(row) &&",
    to: "      row.active &&",
    suites: [PUR, BASE],
  },
  {
    name: "le nom ne passe plus devant le rôle (#1448)",
    group: "recherche",
    file: REGLES,
    from: "  return [...byName, ...byRole];",
    to: "  return rows.filter((row) => byName.includes(row) || byRole.includes(row));",
    suites: [PUR, BASE],
  },
  {
    name: "le sous-titre n'est pas lu (#1448)",
    group: "recherche",
    file: REGLES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: '  return `${title.replace(RUNS_ON, " ")} ${said}`',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "  return `${said}`",
    suites: [PUR, BASE],
  },
  {
    name: "ce qui le fait tourner compte dans le rôle (#1448)",
    group: "recherche",
    file: REGLES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    from: '  return `${title.replace(RUNS_ON, " ")} ${said}`',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le passage du source, tel qu'il est écrit.
    to: "  return `${title} ${said}`",
    suites: [PUR],
  },
  {
    name: "les blancs du rôle ne sont pas ramenés à une espace (#1448)",
    group: "recherche",
    file: REGLES,
    from: '`.replace(/\\s+/gu, " ").trim();',
    to: "`.trim();",
    suites: [PUR, BASE],
  },
  {
    name: "la route ne lit pas le rôle (#1448)",
    group: "recherche",
    file: ROUTES,
    from: "          role: roleText(profile.title, profile.roleDescription),\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "le rôle part au navigateur (#1448)",
    group: "recherche",
    file: ROUTES,
    from: "  role: _role,\n",
    to: "",
    suites: [BASE],
  },
  {
    name: "les phrases que « Nouveau collègue IA » écrit sans consignes sont lues (#1448)",
    group: "recherche",
    file: REGLES,
    from: '    (text, phrase) => text.replace(phrase, " "),',
    to: "    (text) => text,",
    suites: [PUR],
  },
  {
    name: "« Fonctionne avec » part aussi au milieu d'une phrase (#1448)",
    group: "recherche",
    file: REGLES,
    from: "const RUNS_ON = /(?:^|(?<=\\.\\s+))(?:Powered by",
    to: "const RUNS_ON = /(?:Powered by",
    suites: [PUR],
  },
  {
    name: "le texte cherché garde ses blancs pour le rôle (#1448)",
    group: "recherche",
    file: REGLES,
    from: '  const spaced = needle.replace(/\\s+/gu, " ");',
    to: "  const spaced = needle;",
    suites: [PUR],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
