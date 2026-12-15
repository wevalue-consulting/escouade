// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { ROLES_PAR_DEFAUT } from "@openbot/shared/role-par-defaut";

/**
 * Escouade (#506, spec 15 §3) : une ligne par collègue IA dans la barre de gauche.
 *
 * Les règles de la ligne, sans la base : le magasin des conversations (`ChannelStore.colleagues`,
 * channels/routes.ts) lit ce qu'il faut, en quelques lectures groupées, et ce module en fait les
 * lignes. Pures, elles se testent sans base (`server/tests/ligne-par-collegue.test.ts`).
 *
 * - **Qui a une ligne** : un collègue IA avec qui la personne a au moins une conversation seule à
 *   seul, la conversation d'une tâche confiée comprise ; et un collègue IA qu'elle a épinglé, ou qui
 *   lui est assigné, même sans sujet, s'il est encore là et qu'elle peut l'utiliser. Un collègue IA
 *   masqué dans `/bots` n'en a pas, sauf si l'une de ces conversations a un message non lu.
 * - **Ce que trouve la recherche** (#1421) : en plus, tout collègue IA qu'elle peut utiliser, même
 *   sans sujet ni épingle, et les masqués : ceux que montre Collègues IA (`/bots`). Par son nom, ou
 *   par son rôle (#1448), ce qu'il fait selon sa fiche, s'il peut encore l'utiliser : les trouvés
 *   par le nom d'abord.
 * - **Épinglée** : le collègue IA est épinglé, lui est assigné, ou l'une de ses conversations l'est.
 * - **Ce qu'elle dit**, tous sujets confondus : il travaille si l'une travaille (un tour en cours,
 *   un relais, une tâche programmée) ; il attend si une validation attend dans l'une d'elles ; les
 *   conversations qui ont un message non lu ; l'heure du dernier message. Et le sujet en cours, avec
 *   son titre, lu par la règle unique (`currentSubjects`, channels/sujet-en-cours.ts).
 * - **L'ordre** : épinglées d'abord, puis par dernier message, comme la barre d'avant.
 */

/** Une conversation de la personne avec ce collègue IA seul, telle que la barre la lit. */
export type AloneConversation = {
  id: string;
  agentId: string;
  /** Le fil de la personne dans cette conversation. */
  threadId: string;
  /** Le dernier message, sinon la création : l'ordre de la barre (`ROSTER_ORDER`). */
  recency: Date;
  lastMessageAt: Date | null;
  /** Un message du collègue IA que la personne n'a pas encore eu à l'écran. */
  unseen: boolean;
  /** La personne a épinglé cette conversation (avant #506, quand les sujets s'épinglaient). */
  pinned: boolean;
  /** Un tour y tourne en ce moment, de l'onglet ou du serveur (`channel_threads.working_until`). */
  turnRunning: boolean;
};

/** Ce que la personne a dit de ce collègue IA dans `/bots`, et s'il lui est assigné. */
export type ColleagueProfile = {
  name: string;
  /** Encore là, et la personne peut l'utiliser. */
  active: boolean;
  pinned: boolean;
  hidden: boolean;
  assigned: boolean;
  /**
   * Escouade (#1448) : son rôle, pour la recherche (`roleText`). Absent pour un collègue IA qu'elle
   * ne peut plus utiliser, que la recherche ne trouve que par son nom.
   */
  role?: string;
};

export type ColleagueFacts = {
  conversations: readonly AloneConversation[];
  /** Par collègue IA : chacun de ceux des conversations, et ceux que `/bots` montre. */
  profiles: ReadonlyMap<string, ColleagueProfile>;
  /** Le sujet en cours avec chacun, et son titre (son nom, sinon ses premiers mots), ou null. */
  current: ReadonlyMap<string, { channelId: string; title: string | null }>;
  /** Les conversations qui attendent un relais ou une tâche programmée (`workIn`). */
  withWork: ReadonlySet<string>;
  /** Les validations en attente de la personne : quel collègue IA, dans quel fil. */
  pending: readonly { botId: string; threadId: string }[];
};

/** Une ligne de la barre de gauche. */
export type ColleagueRow = {
  agentId: string;
  name: string;
  /** Encore là, et la personne peut l'utiliser : Épingler et Nouveau sujet ne valent que pour lui. */
  active: boolean;
  pinned: boolean;
  /** Assigné par un administrateur : la ligne reste en tête, Désépingler n'y change rien. */
  assigned: boolean;
  /** Masqué dans `/bots`. Une ligne masquée n'est rendue qu'avec un non-lu, sauf à la recherche. */
  hidden: boolean;
  /** Le sujet en cours, où mène le clic, ou null sans sujet. */
  currentChannelId: string | null;
  /** Le titre du sujet en cours, ou null s'il n'a ni nom ni message. */
  title: string | null;
  /** L'heure du dernier message, tous sujets confondus, ou null. */
  lastMessageAt: Date | null;
  /** Les conversations qui ont un message non lu. */
  unread: string[];
  working: boolean;
  waiting: boolean;
  /** Pour l'ordre seulement. */
  recency: Date | null;
  /** Escouade (#1448) : pour la recherche seulement, il ne part pas au navigateur. */
  role?: string;
};

/**
 * Les lignes, dans l'ordre de la barre. `includeHidden` garde les collègues IA masqués sans non-lu, et
 * `withoutSubject` ceux qu'elle peut utiliser sans sujet ni épingle : la recherche les trouve par
 * leur nom (#1421) ou leur rôle (#1448).
 */
export function colleagueRows(
  facts: ColleagueFacts,
  {
    includeHidden = false,
    withoutSubject = false,
  }: { includeHidden?: boolean; withoutSubject?: boolean } = {},
): ColleagueRow[] {
  const byAgent = new Map<string, AloneConversation[]>();
  for (const conversation of facts.conversations) {
    const list = byAgent.get(conversation.agentId) ?? [];
    list.push(conversation);
    byAgent.set(conversation.agentId, list);
  }

  const rows: ColleagueRow[] = [];
  for (const [agentId, profile] of facts.profiles) {
    const conversations = byAgent.get(agentId) ?? [];
    const kept = profile.pinned || profile.assigned || withoutSubject;
    /*
     * Sans conversation, seul un collègue IA épinglé ou assigné, et qu'elle peut encore utiliser. À la
     * recherche, tout collègue IA qu'elle peut utiliser : jamais celui qu'elle ne peut plus utiliser.
     */
    if (conversations.length === 0 && !(kept && profile.active)) continue;
    const unread = conversations
      .filter((conversation) => conversation.unseen)
      .map((conversation) => conversation.id);
    if (profile.hidden && unread.length === 0 && !includeHidden) continue;
    const threads = new Set(conversations.map((c) => c.threadId));
    const current = facts.current.get(agentId) ?? null;
    rows.push({
      agentId,
      name: profile.name,
      active: profile.active,
      pinned:
        profile.pinned ||
        profile.assigned ||
        conversations.some((conversation) => conversation.pinned),
      assigned: profile.assigned,
      hidden: profile.hidden,
      currentChannelId: current?.channelId ?? null,
      title: current?.title ?? null,
      lastMessageAt: latest(conversations.map((c) => c.lastMessageAt)),
      unread,
      working: conversations.some(
        (conversation) =>
          conversation.turnRunning || facts.withWork.has(conversation.id),
      ),
      waiting: facts.pending.some(
        (card) => card.botId === agentId && threads.has(card.threadId),
      ),
      recency: latest(conversations.map((c) => c.recency)),
      role: profile.role,
    });
  }
  return rows.sort(barOrder);
}

/** Épinglées d'abord, puis la plus récente ; un collègue IA sans conversation après les autres. */
export function barOrder(left: ColleagueRow, right: ColleagueRow): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  const a = left.recency?.getTime() ?? Number.NEGATIVE_INFINITY;
  const b = right.recency?.getTime() ?? Number.NEGATIVE_INFINITY;
  if (a !== b) return b - a;
  return right.agentId.localeCompare(left.agentId);
}

/**
 * Les lignes dont le nom contient ce texte, sans tenir compte de la casse ni des accents : « redac »
 * trouve « Rédaction ». Escouade (#1448) : puis celles dont le rôle le contient, « textes publiés »
 * trouve Veille, seulement pour un collègue IA qu'elle peut encore utiliser. Chaque groupe garde
 * l'ordre de la barre, et un collègue IA trouvé par son nom passe devant un trouvé par son rôle,
 * même épinglé ou plus récent : on cherche d'abord un nom.
 */
export function colleaguesFound(
  rows: readonly ColleagueRow[],
  text: string,
): ColleagueRow[] {
  const needle = folded(text);
  if (!needle) return [];
  const byName = rows.filter((row) => folded(row.name).includes(needle));
  // Le rôle a ses blancs ramenés à une espace (`roleText`) : le texte cherché aussi.
  const spaced = needle.replace(/\s+/gu, " ");
  const byRole = rows.filter(
    (row) =>
      row.active &&
      !byName.includes(row) &&
      folded(row.role ?? "").includes(spaced),
  );
  return [...byName, ...byRole];
}

/**
 * Escouade (#1448) : ce qui part de son sous-titre quand il ne dit que ce qui le fait tourner, la
 * forme que la fiche « Nouveau collègue IA » écrit (`productSubtitle`) ou celle d'un cadre
 * (`withCurrentFrameworkNames`) : « fonctionne » ne trouve pas tous les collègues IA créés ici.
 * Seulement en tête du sous-titre ou d'une de ses phrases, et avec sa majuscule : « Comptes rendus,
 * fonctionne avec l'agenda des réunions », écrit par une personne, reste entier.
 */
const RUNS_ON = /(?:^|(?<=\.\s+))(?:Powered by|Fonctionne avec)\s[^.]*\.?/gu;

/**
 * Escouade (#1448) : le rôle d'un collègue IA, ce que la recherche lit en plus de son nom : son
 * sous-titre, que montre Collègues IA, et ce qu'il fait, que montre sa fiche. Sans les phrases que
 * « Nouveau collègue IA » écrit quand la personne ne donne aucune consigne (`ROLES_PAR_DEFAUT`).
 * Les blancs ramenés à une espace : un saut de ligne entre deux mots ne les sépare pas pour la
 * recherche.
 */
export function roleText(title: string, roleDescription: string): string {
  const said = ROLES_PAR_DEFAUT.reduce(
    (text, phrase) => text.replace(phrase, " "),
    roleDescription,
  );
  return `${title.replace(RUNS_ON, " ")} ${said}`.replace(/\s+/gu, " ").trim();
}

/**
 * Escouade (#790) : une marque diacritique qui se combine (pas « ^ » ni « ` » tapés seuls), sauf si
 * elle suit, par-dessus d'autres marques, une lettre d'une autre écriture que le latin.
 */
const LATIN_ACCENT =
  /(?<!(?=\p{L})\P{Script=Latin}\p{M}*)(?=\p{M})\p{Diacritic}/gu;

/**
 * Sans casse ni accents. Seuls les accents qui se combinent à une lettre partent : « ^ » ou « ` »
 * tapés seuls restent, comme dans la base, qui ne les retire pas (`ACCENTED`).
 *
 * Escouade (#790) : seulement ceux d'une lettre latine, ou d'aucune lettre (une marque collée seule).
 * Ceux d'une autre écriture restent, comme dans la base : « が » ne devient pas « か », ni « й »
 * « и ». Le texte est ensuite recomposé (NFC), comme les titres dans la base : les syllabes du
 * coréen, que la décomposition sépare en lettres, se retrouvent.
 */
export function folded(text: string): string {
  return text
    .normalize("NFD")
    .replace(LATIN_ACCENT, "")
    .toLocaleLowerCase()
    .normalize("NFC")
    .trim();
}

/**
 * Les lettres accentuées que la base retire pour comparer, et ce qu'elle met à leur place, une à une :
 * la même chose que {@link folded} pour le français. `translate` de PostgreSQL ne dépend pas de la
 * langue de la base, contrairement à `lower` ou à `unaccent`, qui n'est pas installé.
 *
 * Escouade (#790) : Œ, Æ et Ÿ y sont aussi. Ils n'ont pas d'accent à retirer, mais `ilike` ne replie
 * leur casse que selon la langue de la base, et pas du tout sur une base en `LC_CTYPE=C` : Œ devient
 * œ et Æ devient æ, comme `toLocaleLowerCase`, et Ÿ devient Y, dont `ilike` replie la casse.
 */
export const ACCENTED =
  "ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿŒÆŸ";
export const PLAIN = "AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyœæY";

/**
 * Le motif `ilike` d'une recherche : le texte sans accents, entouré de `%`, ses `%`, `_` et `\\`
 * échappés pour être lus tels quels.
 */
export function searchPattern(text: string): string {
  return `%${folded(text).replace(/[\\%_]/g, (sign) => `\\${sign}`)}%`;
}

function latest(dates: readonly (Date | null)[]): Date | null {
  let found: Date | null = null;
  for (const date of dates)
    if (date && (!found || date.getTime() > found.getTime())) found = date;
  return found;
}
