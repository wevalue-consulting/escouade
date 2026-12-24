import { IconLogout, IconPlus, IconSearch } from "@tabler/icons-react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  Link,
  type LinkOptions,
  useMatchRoute,
  useParams,
} from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { BrandName } from "@/components/edition/brand-name";
import { SidebarBrand } from "@/components/layout/escouade-band";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { isNarrowNow } from "@/hooks/use-mobile";
import {
  askingKeys,
  asksInSubjects,
  waitingIn,
  waitingKeys,
  workingInRow,
} from "@/lib/agents/colleague-state";
import { approvalInboxOptions } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  type ColleagueRow as ColleagueRowData,
  channelQueryOptions,
  channelSearchQueryOptions,
  colleaguesQueryOptions,
  groupListQueryOptions,
  rereadColleagues,
} from "@/lib/channels/queries";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { ariaKeyshortcuts, getHotkey } from "@/lib/hotkeys/hotkeys";
import { recevoirLaRecherche } from "@/lib/hotkeys/recherche-barre";
import { t } from "@/lib/i18n";
import { EASE_OUT, ENTRANCE_SECONDS } from "@/lib/motion";
import { useNavigationItems } from "@/lib/navigation";
import { recordingHasDestination } from "@/lib/recorder/destination";
import { relativeTimeShort } from "@/lib/relative-time";
import {
  type MessageListEmphasis,
  useMessageListEmphasis,
} from "@/lib/settings/message-list";
import { BotsNavBadge } from "../bot-profile/attention";
import { BrowserNavItem } from "../browser/browser-nav-item";
import { navigationRender } from "../layout/navigation-target";
import { OpenBotVersion } from "../layout/openbot-version";
import { Button, buttonVariants } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../ui/empty";
import { Channel } from "./channel";
import { ChannelItemContent } from "./channel-item-content";
import { ChannelPagination } from "./channel-pagination";
import { ColleagueRow } from "./colleague-row";
import { useSignOut } from "./use-sign-out";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

const userMenuItemClassName = "gap-2 px-2 py-1.5";

function UserAvatar() {
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const initials =
    currentUser?.name
      ?.trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") ?? currentUser?.email.slice(0, 2).toUpperCase();

  return (
    <div className="size-[28px] shrink-0 bg-muted-foreground/10 text-foreground/70 rounded-full flex items-center justify-center text-xs overflow-hidden">
      {initials}
    </div>
  );
}

/**
 * Cap layout animation because `layout` measures every animated row on each reorder.
 */
const MAX_ANIMATED_ROWS = 60;

/** Nobody held up by a card: one array for every render, so the rows stay as they were. */
const NO_WAITING: readonly string[] = [];

/**
 * The roster, narrowed to what the person typed.
 *
 * Matches the channel's name, its summary, its opening and the last message, because those are the
 * things the row can actually show — searching against something invisible returns results a person
 * cannot account for. The opening and the last message are included because one of them is what the
 * second line draws until the conversation has been named. Message history beyond that line is not
 * here to search: it lives in the thread store, and reaching for it is a server endpoint rather than
 * a filter.
 *
 * An empty query returns the input array unchanged rather than a copy, so typing and clearing does
 * not hand `AnimatePresence` a new array identity and restage the whole list.
 */
export function matchingChannels(
  channels: ChannelSummary[] | undefined,
  query: string,
): ChannelSummary[] {
  if (!channels) {
    return [];
  }
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return channels;
  }
  return channels.filter((channel) =>
    [channel.name, channel.summary, channel.opening, channel.lastMessage].some(
      (field) => field?.toLowerCase().includes(needle),
    ),
  );
}

/**
 * Pinned channels first, everything else after, newest activity first within each group.
 *
 * The mirror of a server rule, not the rule itself: the roster query orders pinned-first and its
 * cursor carries the pin, so a pinned channel arrives on page one however long ago it was last
 * spoken in. Sorting here as well is for what happens between refetches — the socket patches a pin
 * onto a loaded row without moving it, and re-sorts a page by recency alone — which is the same
 * reason `byRecency` in use-channel-events.ts mirrors the recency rule. A stable partition, so the
 * recency order inside each group is whatever arrived.
 */
export function pinnedFirst(channels: ChannelSummary[]): ChannelSummary[] {
  return channels.toSorted((a, b) => Number(b.pinned) - Number(a.pinned));
}

/**
 * Whether a Bot has said something this member has not had on screen yet.
 *
 * A Bot's message, and only a Bot's: your own message carries a null agent id and reading your own
 * words needs no marker. ISO-8601 strings compare correctly as strings, which is the same bet the
 * server's recency sort already makes.
 */
export function hasUnseenActivity(channel: ChannelSummary): boolean {
  if (channel.lastMessageAgentId === null || channel.lastMessageAt === null) {
    return false;
  }
  return (
    channel.lastReadAt === null || channel.lastMessageAt > channel.lastReadAt
  );
}

/** Unseen activity somewhere you are not looking. The open channel never shows the dot. */
export function isUnread(
  channel: ChannelSummary,
  openChannelId: string | undefined,
): boolean {
  return channel.id !== openChannelId && hasUnseenActivity(channel);
}

/**
 * A roster row that can animate.
 *
 * Two movements only: a channel that did not exist fades in, and a channel that was just spoken in
 * moves to the top. Nothing else animates, a roster that reacts to being read is a roster that
 * moves under the cursor.
 */
function ChannelRow({
  channel,
  animateOrder,
  emphasis,
  waiting,
  asking,
}: {
  channel: ChannelSummary;
  animateOrder: boolean;
  emphasis: MessageListEmphasis;
  /** The roster's `waitingKeys`: who a card in the approval inbox is holding up, and where. */
  waiting: readonly string[];
  /** Escouade (#960) : `askingKeys` de la barre, qui attend une réponse à sa question, et où. */
  asking: readonly string[];
}) {
  const shouldReduceMotion = useReducedMotion();
  // Whether this row is unread, as a boolean, for the same reason `Channel` computes `isOpen`
  // that way: navigating re-renders the rows whose answer changed, not the whole roster.
  const unread = useParams({
    strict: false,
    select: (params) =>
      isUnread(channel, (params as { channelId?: string }).channelId),
  });
  return (
    <motion.div
      animate={{ opacity: 1, transform: "translateY(0px)" }}
      initial={{
        opacity: 0,
        transform: shouldReduceMotion ? "none" : "translateY(-8px)",
      }}
      exit={{ opacity: 0 }}
      layout={animateOrder && !shouldReduceMotion ? "position" : false}
      transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
    >
      <Channel
        emphasis={emphasis}
        channelId={channel.id}
        participantIds={channel.agentIds}
        name={channel.name}
        summary={channel.summary ?? undefined}
        untitled={untitledLine(channel)}
        lastMessageAt={
          channel.lastMessageAt
            ? relativeTimeShort(channel.lastMessageAt)
            : undefined
        }
        pinned={channel.pinned}
        canRename={channel.canRename ?? false}
        readOnly={channel.readOnly}
        unread={unread}
        // A turn running, or work the conversation waits on between turns: a hop, a routine.
        busy={(channel.busy ?? false) || (channel.work?.length ?? 0) > 0}
        // Escouade (#86) : l'état de son collègue IA, selon la table « état ← signal » (spec 07).
        // Des valeurs simples, pour que la ligne mémorisée ne se redessine que quand elles changent.
        busyFlag={channel.busy}
        waiting={waitingIn(waiting, channel.threadId, channel.agentIds)}
        asking={waitingIn(asking, channel.id, channel.agentIds)}
        working={workingInRow(channel)}
      />
    </motion.div>
  );
}

/** Escouade (#506) : la recherche part quand on s'arrête de taper, pas à chaque lettre. */
const SEARCH_SETTLE_MS = 250;

/** La valeur, une fois qu'elle n'a pas changé pendant `delay`. */
function useSettled(value: string, delay: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/** Le titre d'une section de la barre : un vrai titre, pour qu'on y saute au lecteur d'écran. */
function SectionTitle({ id, children }: { id: string; children: string }) {
  return (
    <h2
      id={id}
      className="px-2.5 pt-3 pb-1 font-medium text-[12px] text-muted-foreground leading-4"
    >
      {children}
    </h2>
  );
}

/**
 * Escouade (#506, spec 15 §3) : ce que trouve la recherche, sur le serveur : les collègues IA par leur
 * nom, puis par leur rôle (#1448), qui mènent à leur sujet en cours, puis les sujets et les groupes
 * par leur titre ou leurs premiers mots, qui mènent à la conversation trouvée.
 */
function SearchResults({
  text,
  typed,
  emphasis,
  asks,
}: {
  /** Le texte cherché, une fois la frappe arrêtée. */
  text: string;
  /** Le texte tapé, à redire tel quel quand rien ne correspond. */
  typed: string;
  emphasis: MessageListEmphasis;
  /** Escouade (#960) : ce collègue IA attend une réponse dans l'un de ses sujets. */
  asks: (agentId: string) => boolean;
}) {
  const found = useQuery({
    ...channelSearchQueryOptions(text),
    enabled: text.length > 0,
  });
  const colleagues = found.data?.colleagues ?? [];
  const channels = found.data?.channels ?? [];
  const count = colleagues.length + channels.length;
  const settled = found.isSuccess && text === typed;
  return (
    <>
      {/* Dit au lecteur d'écran, sans voler le focus du champ de recherche. */}
      <p aria-live="polite" className="sr-only">
        {settled
          ? count === 0
            ? t("Aucun résultat.", "No results.")
            : count === 1
              ? t("1 résultat.", "1 result.")
              : t(`${count} résultats.`, `${count} results.`)
          : ""}
      </p>
      {found.isError ? (
        <p className="px-2.5 py-2 text-destructive text-xs" role="alert">
          {found.error.message}
        </p>
      ) : null}
      {settled && count === 0 ? (
        <div className="py-4">
          <Empty className="border border-dashed min-h-[40dvh]">
            <EmptyHeader>
              {/* #1557 : la recherche porte aussi sur les collègues IA ; le titre ne parle donc pas que de
                  conversations. Le texte cherché y est redit, coupé où il faut s'il est d'un seul tenant. */}
              <EmptyTitle className="wrap-anywhere">
                {t(
                  `Aucun résultat pour « ${typed} »`,
                  `No results for “${typed}”`,
                )}
              </EmptyTitle>
              <EmptyDescription className="text-pretty">
                {t(
                  "Aucun collègue IA n'a ce texte dans son nom ou son rôle, ni aucun sujet ni aucun groupe dans son titre ou ses premiers mots.",
                  "No Bot has this text in its name or role, and no topic or group in its title or first words.",
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : null}
      {colleagues.length > 0 ? (
        <section aria-labelledby="sidebar-found-colleagues">
          <SectionTitle id="sidebar-found-colleagues">
            {t("Collègues IA", "Bots")}
          </SectionTitle>
          {colleagues.map((row) => (
            <ColleagueRow
              asking={asks(row.agentId)}
              emphasis={emphasis}
              key={row.agentId}
              open={false}
              row={row}
            />
          ))}
        </section>
      ) : null}
      {channels.length > 0 ? (
        <section aria-labelledby="sidebar-found-conversations">
          <SectionTitle id="sidebar-found-conversations">
            {t("Sujets et groupes", "Topics and groups")}
          </SectionTitle>
          {channels.map((channel) => (
            <Link
              className="flex flex-row py-2 px-2.5 gap-2 items-center w-full hover:bg-foreground/5 rounded-lg"
              key={channel.id}
              params={{ channelId: channel.id }}
              to={
                channel.agentIds.length > 1
                  ? "/group/$channelId"
                  : "/channel/$channelId"
              }
            >
              <ChannelItemContent
                emphasis={emphasis}
                lastMessageAt={relativeTimeShort(
                  channel.lastMessageAt ?? channel.createdAt,
                )}
                name={channel.name}
                participantIds={channel.agentIds}
                title={
                  channel.summary ||
                  untitledLine(channel) ||
                  t("Sujet sans message", "Topic with no messages")
                }
              />
            </Link>
          ))}
          {found.data?.more ? (
            <p className="px-2.5 py-2 text-muted-foreground text-xs">
              {t(
                "Seuls les 50 plus récents sont affichés. Précisez votre recherche pour trouver les autres.",
                "Only the 50 most recent are shown. Narrow your search to find the others.",
              )}
            </p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/**
 * Escouade (#506) : le collègue IA de la conversation à l'écran, si c'est l'un de ses sujets. Lu dans
 * le cache de la conversation, que son écran charge : la barre ne demande rien de plus.
 */
function useOpenColleague(): string | undefined {
  // #1276. Ne pas observer le canal d'un groupe ici. Même désactivée,
  // cette lecture remplacerait la politique de reprise propre au groupe.
  const matchRoute = useMatchRoute();
  const subject = matchRoute({ to: "/channel/$channelId" });
  const channelId = subject ? subject.channelId : undefined;
  const open = useQuery({
    ...channelQueryOptions(channelId ?? ""),
    enabled: false,
  }).data;
  return open && open.id === channelId && open.agentIds.length === 1
    ? open.agentIds[0]
    : undefined;
}

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const emphasis = useMessageListEmphasis();
  const queryClient = useQueryClient();
  const { data: currentUser } = useQuery(currentUserQueryOptions());
  const signOut = useSignOut();
  const signOutOffered = useSignOutOffered();
  /*
   * Escouade (#506, spec 15 §3) : deux sections. **Conversations**, une ligne par collègue IA, toutes
   * à la fois : un collègue IA dont le dernier sujet est loin dans l'historique a la sienne.
   * **Groupes**, les conversations de groupe, par pages.
   */
  const colleagues = useQuery(colleaguesQueryOptions());
  const groups = useInfiniteQuery(groupListQueryOptions());
  // One socket for the app, opened where the roster is kept live.
  useChannelEvents();
  /*
   * Escouade (#86) : les cartes en attente, lues une fois pour toutes les lignes. Sans minuteur à
   * elle : l'annonce (`ColleagueAnnouncer`, montée à côté dans `_app.tsx`) relit la boîte toutes
   * les 10 secondes, et chaque observation qui a le sien en ajoute un.
   */
  const waitingRead = useQuery({
    ...approvalInboxOptions(),
    refetchInterval: false,
    select: waitingKeys,
  }).data;
  const waiting = waitingRead ?? NO_WAITING;
  /*
   * Escouade (#960) : les questions qui attendent la personne, dans la même boîte. Un tour qui finit
   * sur l'une d'elles n'a rien fini, dans la barre comme dans la conversation.
   */
  const asking =
    useQuery({
      ...approvalInboxOptions(),
      refetchInterval: false,
      select: askingKeys,
    }).data ?? NO_WAITING;
  const groupIds = (groups.data ?? []).map((channel) => channel.id);
  const asks = (agentId: string) => asksInSubjects(asking, agentId, groupIds);
  /*
   * Escouade (#506) : l'attente d'une ligne vient du serveur, qui ne l'annonce pas : une carte qui
   * arrive ou se règle fait relire la barre. Pas à la première lecture, qui arrive avec elle.
   */
  const waitingSeen = useRef<readonly string[] | undefined>(undefined);
  useEffect(() => {
    if (waitingRead === undefined) return;
    if (
      waitingSeen.current !== undefined &&
      waitingSeen.current !== waitingRead
    )
      void rereadColleagues(queryClient);
    waitingSeen.current = waitingRead;
  }, [waitingRead, queryClient]);
  const openColleague = useOpenColleague();
  /*
   * Escouade (#1449) : la recherche, que Ctrl/⌘+K atteint depuis toute page (`recherche-barre.ts`).
   * Sur un petit écran, la barre est un volet : le raccourci l'ouvre, et le volet met lui-même le
   * focus dans la recherche (`mobileInitialFocus`) ; sinon il le mettrait sur son premier élément.
   * Sur un grand écran, une barre repliée se déplie d'abord. Le focus suit à l'image d'après : une
   * page qui monte en même temps, l'accueil où mène le raccourci depuis les réglages, ne le reprend
   * pas.
   */
  const sidebar = useSidebar();
  const searchField = useRef<HTMLInputElement>(null);
  const searchOnOpen = useRef(false);
  const [searchAsked, setSearchAsked] = useState(0);
  const { isMobile, openMobile, setOpenMobile, open, setOpen } = sidebar;
  useEffect(
    () =>
      recevoirLaRecherche(() => {
        // La largeur de maintenant : une barre qui vient de monter se croit d'abord large.
        const narrow = isMobile || isNarrowNow();
        if (narrow && !openMobile) {
          searchOnOpen.current = true;
          setOpenMobile(true);
          return;
        }
        if (!narrow && !open) setOpen(true);
        setSearchAsked((count) => count + 1);
      }),
    [isMobile, openMobile, setOpenMobile, open, setOpen],
  );
  useEffect(() => {
    if (searchAsked === 0) return;
    const frame = requestAnimationFrame(() => searchField.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [searchAsked]);
  const [search, setSearch] = useState("");
  const typed = search.trim();
  const searchText = useSettled(typed, SEARCH_SETTLE_MS);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const searching = typed.length > 0;
  const rows: readonly ColleagueRowData[] = colleagues.data ?? [];
  const groupRows = pinnedFirst(groups.data ?? []);
  const empty =
    colleagues.isSuccess &&
    groups.isSuccess &&
    rows.length === 0 &&
    groupRows.length === 0;
  const animateOrder = groupRows.length <= MAX_ANIMATED_ROWS;
  const navigation = useNavigationItems();

  return (
    <Sidebar
      variant="inset"
      mobileInitialFocus={() => {
        if (!searchOnOpen.current) return true;
        searchOnOpen.current = false;
        return searchField.current ?? true;
      }}
      {...props}
    >
      <SidebarHeader className="h-12 p-2">
        <SidebarMenu>
          <SidebarMenuItem className="flex flex-row gap-1.5">
            {/* The same hover as every other row in the sidebar, not the menu button's accent tint. */}
            <SidebarMenuButton
              className="font-semibold text-[14px] tracking-tighter h-full leading-tight hover:bg-foreground/5 hover:text-sidebar-foreground active:bg-foreground/5 active:text-sidebar-foreground"
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <SidebarBrand />
                </Link>
              )}
            />
            {/*
             * Square, as tall as the name beside it, with the sidebar's hover rather than `muted`,
             * which is nearly the sidebar's own colour. Escouade (#506) : « Nouveau message » : un
             * seul collègue IA choisi fait un nouveau sujet, plusieurs font un groupe.
             */}
            <Button
              aria-label={t("Nouveau message", "New message")}
              className="aspect-square h-full w-auto hover:bg-foreground/5 dark:hover:bg-foreground/5"
              size="icon"
              variant="ghost"
              render={(props) => (
                <Link
                  {...props}
                  to="/channel/new"
                  activeProps={{
                    className: "bg-foreground/5",
                  }}
                />
              )}
            >
              <IconPlus />
            </Button>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent ref={scrollRoot} className="scroll-fade-b">
        <SidebarGroup className="gap-px">
          <SidebarMenu>
            <SidebarMenuItem>
              {/*
               * Escouade (#1449) : une zone de recherche, que les lecteurs d'écran listent parmi les
               * repères de la page (RGAA 12.6). Son champ dit ce qu'il trouve, et son raccourci.
               */}
              <search>
                <InputGroup className="bg-background text-sm rounded-lg h-9">
                  <InputGroupInput
                    aria-keyshortcuts={ariaKeyshortcuts(
                      getHotkey("search").combo,
                    )}
                    aria-label={t(
                      "Rechercher un collègue IA, par son nom ou son rôle, un sujet ou un groupe",
                      "Search Bots, by name or role, topics and groups",
                    )}
                    // La borne du serveur (`MAX_SEARCH_CODE_POINTS`) : un texte collé plus long est coupé.
                    maxLength={200}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("Rechercher…", "Search…")}
                    ref={searchField}
                    type="search"
                    value={search}
                  />
                  <InputGroupAddon>
                    <IconSearch />
                  </InputGroupAddon>
                </InputGroup>
              </search>
            </SidebarMenuItem>
          </SidebarMenu>
          <div className="w-full h-2" />
          {searching ? (
            <SearchResults
              asks={asks}
              emphasis={emphasis}
              text={searchText}
              typed={typed}
            />
          ) : empty ? (
            /*
             * Escouade (#506) : personne à qui l'on a parlé. L'état vide le dit et mène aux
             * collègues IA, où l'on en choisit un.
             */
            <div className="py-4">
              <Empty className="border border-dashed min-h-[40dvh]">
                <EmptyHeader>
                  <EmptyTitle>
                    {t(
                      "Vous n'avez encore parlé à aucun collègue IA",
                      "You haven't talked to any Bot yet",
                    )}
                  </EmptyTitle>
                  <EmptyDescription className="text-pretty">
                    {t(
                      "Choisissez-en un : sa conversation apparaîtra ici.",
                      "Pick one and your conversation shows up here.",
                    )}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  {/* Un lien, dessiné comme un bouton : il mène quelque part. */}
                  <Link
                    className={buttonVariants({
                      size: "sm",
                      variant: "outline",
                    })}
                    to="/bots"
                  >
                    {t("Voir les collègues IA", "See the Bots")}
                  </Link>
                </EmptyContent>
              </Empty>
            </div>
          ) : (
            <nav aria-label={t("Vos conversations", "Your conversations")}>
              {colleagues.isError ? (
                <p
                  className="px-2.5 py-2 text-destructive text-xs"
                  role="alert"
                >
                  {colleagues.error.message}
                </p>
              ) : null}
              {/* Escouade (#506) : la première page des groupes seulement ; les suivantes, plus bas. */}
              {groups.isLoadingError ? (
                <p
                  className="px-2.5 py-2 text-destructive text-xs"
                  role="alert"
                >
                  {groups.error.message}
                </p>
              ) : null}
              {rows.length > 0 ? (
                <section aria-labelledby="sidebar-conversations">
                  <SectionTitle id="sidebar-conversations">
                    {t("Conversations", "Conversations")}
                  </SectionTitle>
                  {rows.map((row) => (
                    <ColleagueRow
                      asking={asks(row.agentId)}
                      emphasis={emphasis}
                      key={row.agentId}
                      open={row.agentId === openColleague}
                      row={row}
                    />
                  ))}
                </section>
              ) : null}
              {groupRows.length > 0 ? (
                <section aria-labelledby="sidebar-groups">
                  <SectionTitle id="sidebar-groups">
                    {t("Groupes", "Groups")}
                  </SectionTitle>
                  <AnimatePresence initial={false}>
                    {groupRows.map((channel) => (
                      <ChannelRow
                        emphasis={emphasis}
                        key={channel.id}
                        animateOrder={animateOrder}
                        channel={channel}
                        waiting={waiting}
                        asking={asking}
                      />
                    ))}
                  </AnimatePresence>
                  <ChannelPagination
                    query={groups}
                    scrollRoot={scrollRoot}
                    searching={false}
                  />
                </section>
              ) : null}
            </nav>
          )}
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu className="gap-px">
          {navigation
            .filter((item) => item.section === "primary")
            .map((item) => (
              <SidebarMenuItem key={item.id}>
                <SidebarMenuButton
                  className="hover:bg-foreground/5 h-10"
                  render={(props) => (
                    <Link
                      {...props}
                      to={item.to}
                      activeProps={{ className: "bg-foreground/5" }}
                    />
                  )}
                >
                  <div className="size-[28px] flex items-center justify-center">
                    <item.icon />
                  </div>
                  <span className="text-sm">{item.label}</span>
                  {/* What waits on you across every Bot; Bots lists them first. */}
                  {item.id === "bots" ? <BotsNavBadge /> : null}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          {/*
           * Your own browser, with the Recorder in it. Drawn only where OpenBot can run one for you,
           * and only while a recording has somewhere to go (lib/recorder/destination.ts).
           */}
          {recordingHasDestination() ? <BrowserNavItem /> : null}
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton className="hover:bg-foreground/5 h-10" />
                }
              >
                <UserAvatar />
                {/* The name and the release the server runs, side by side: 80/20 of the row. */}
                <span className="grid min-w-0 flex-1 grid-cols-[4fr_1fr] items-center gap-2">
                  <span className="truncate text-sm trackint-tight">
                    {currentUser?.name || currentUser?.email}
                  </span>
                  <OpenBotVersion className="text-right text-[10px] leading-3 text-muted-foreground" />
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="p-1.5"
                side="top"
                sideOffset={8}
              >
                {navigation
                  .filter((item) => item.section === "account")
                  .map((item) => (
                    <DropdownMenuItem
                      className={userMenuItemClassName}
                      key={item.id}
                      // A link closes a narrow window's sheet as it is followed.
                      render={navigationRender(item)}
                    >
                      <item.icon />
                      <BrandName>{item.label}</BrandName>
                    </DropdownMenuItem>
                  ))}
                {signOutOffered ? (
                  <DropdownMenuItem
                    className={userMenuItemClassName}
                    disabled={signOut.pending}
                    onClick={signOut.run}
                    variant="destructive"
                  >
                    <IconLogout />
                    {t("Se déconnecter", "Sign out")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
