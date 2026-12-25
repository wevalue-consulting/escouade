import { IconSettings } from "@tabler/icons-react";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useState } from "react";
import { z } from "zod";
import { AgentProfile } from "@/components/agents/agent-profile";
import { ColleagueKind } from "@/components/agents/colleague-face";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelChat } from "@/components/channels/channel-chat";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { ConversationActions } from "@/components/channels/conversation-actions";
import { ConversationAvatar } from "@/components/channels/conversation-avatar";
import { SubjectHeaderActions } from "@/components/channels/subjects-menu";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { useAutoWatchScreen } from "@/components/computer/use-auto-watch-screen";
import { DetailPanel } from "@/components/layout/detail-panel";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import type { ConversationTurn } from "@/lib/agents/colleague-state";
import { useNomCollegue } from "@/lib/agents/nom-collegue";
import { agentQueryOptions } from "@/lib/agents/queries";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import {
  isSubject,
  offersNewSubject,
  SujetContext,
} from "@/lib/channels/sujet";
import { useOpenComputerOnRequest } from "@/lib/computers/panel-view";
import {
  ordinateurIci,
  ordinateurVisible,
} from "@/lib/copilot/computer-available";
import { t } from "@/lib/i18n";
import { EASE_OUT, ENTRANCE_RISE_PX, ENTRANCE_SECONDS } from "@/lib/motion";

const chatSearchSchema = z.object({
  settings: z.boolean().optional(),
  /** Opens the Bot's screen in the shared detail pane. */
  watch: z.boolean().optional(),
});

/** Escouade (#536) : l'entrée calme du mouvement « Signature ». */
const HEADING_ENTRANCE_OFFSET = `translateY(${ENTRANCE_RISE_PX}px)`;

/**
 * Shared detail pane width for the live screen view. A glimpse, not a place to read the page: it shows that the Bot is
 * browsing and roughly what, and the full-size view (one click on the picture) is where the page is read.
 */
const SCREEN_PANEL_WIDTH = 360;

export const Route = createFileRoute("/_authed/_app/channel/$channelId")({
  staticData: {
    titre: {
      ecran: () => t("Conversation", "Channel"),
      collegue: "channelId",
      conversation: true,
    },
  },
  validateSearch: chatSearchSchema,
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const { settings, watch } = Route.useSearch();
  const query = useQuery(channelQueryOptions(channelId));
  // #1106 : en erreur, ni l'en-tête ni le volet ne doivent reprendre les droits du cache.
  const channel = query.isError ? undefined : query.data;
  const navigate = Route.useNavigate();
  const isSettingsOpen = settings === true;
  const prefersReducedMotion = useReducedMotion();
  /** Channel routing currently supports one coworker. */
  const agentId = channel?.agentIds[0];
  const profile = useQuery({
    ...agentQueryOptions(agentId ?? ""),
    enabled: Boolean(agentId),
  });
  const libelle = useNomCollegue(
    channel?.active && channel.agentIds.length === 1 && !profile.isError
      ? agentId
      : undefined,
    channel?.name ?? t("Conversation", "Channel"),
  );
  // Escouade (#1481) : sans ordinateur sur le déploiement, ni bouton ni panneau.
  const computerId = ordinateurVisible(profile.data) ? agentId : undefined;
  const isWatching = computerId !== undefined && watch === true;
  /** Escouade (#86) : ce que la conversation dit de son tour, pour la tête de l'en-tête. */
  const [turn, setTurn] = useState<ConversationTurn | null>(null);
  /*
   * Escouade (#505, spec 15 §2) : une conversation avec ce collègue IA seul est un sujet, sauf celle
   * d'une tâche confiée, qui garde les mots d'une conversation. Nouveau sujet n'est pas proposé pour
   * un collègue IA supprimé ou que la personne ne peut plus utiliser : la conversation s'y lit.
   */
  const subject = channel ? isSubject(channel) : false;
  const newSubject = offersNewSubject(
    channel,
    profile.data !== undefined && !profile.isError,
  );

  // Escouade (#505) : lue aussi dans la liste des sujets de ce collègue IA, celle de Sujets.
  useMarkOpenChannelRead(
    channelId,
    channel?.agentIds.length === 1 ? agentId : undefined,
  );

  // Browser activity may auto-open the screen once per run unless this run was dismissed.
  const autoWatch = useAutoWatchScreen({
    botId: computerId,
    watching: isWatching,
    busy: isSettingsOpen,
    open: () =>
      navigate({
        search: (previous) => ({
          ...previous,
          settings: undefined,
          watch: true,
        }),
      }),
    close: () =>
      navigate({ search: (previous) => ({ ...previous, watch: undefined }) }),
  });

  // A command in the chat clicked opens the Computer on its terminal.
  useOpenComputerOnRequest(computerId, () => show("watch"));

  // Settings and watch share one pane; opening either clears the other URL flag.
  const show = (next: "settings" | "watch" | null) => {
    // Dismissal applies only to the current browser-activity run.
    if (next !== "watch" && isWatching) autoWatch.dismiss();
    return navigate({
      search: (previous) => ({
        ...previous,
        settings: next === "settings" ? true : undefined,
        watch: next === "watch" ? true : undefined,
      }),
    });
  };

  return (
    // Escouade (#505) : les cartes de validation, dans le fil comme au-dessus, disent « Pour ce sujet ».
    <SujetContext.Provider value={subject}>
      <DetailPanel
        onClose={() => show(null)}
        open={(isSettingsOpen || isWatching) && agentId !== undefined}
        detailWidth={isWatching ? SCREEN_PANEL_WIDTH : undefined}
        title={isWatching ? t("Ordinateur", "Computer") : undefined}
        waiting={
          channel ? <ConversationApprovals threadId={channel.threadId} /> : null
        }
        detail={
          agentId === undefined ? null : isWatching ? (
            // Manual watch remains active even when there is no current browser action.
            <ComputerViewPanel agentId={agentId} name={channel?.name} />
          ) : (
            <AgentProfile
              agentId={agentId}
              footer={
                channel ? (
                  <ConversationActions
                    channelId={channelId}
                    leave={() => navigate({ to: "/" })}
                    // Escouade (#505) : un sujet se nomme par son titre, pas par son collègue IA.
                    name={
                      subject && channel.title ? channel.title : channel.name
                    }
                    subject={subject}
                    // Escouade (#506) : Épingler épingle le collègue IA, ses sujets ne s'épinglent plus.
                    colleague={
                      channel.agentIds.length === 1 && agentId
                        ? {
                            agentId,
                            name:
                              profile.data?.name === channel.name
                                ? libelle
                                : (profile.data?.name ?? channel.name),
                            pinned: profile.data?.pinned,
                            assigned: profile.data?.assignedToMe,
                          }
                        : undefined
                    }
                  />
                ) : null
              }
            />
          )
        }
      >
        <div className="flex flex-col">
          <div
            className="min-h-12 border-b border-border sticky top-0 flex flex-row flex-wrap items-center justify-between px-3 py-2 gap-2"
            data-slot="conversation-header"
          >
            {/* Keyed on the displayed name so cold channel loads animate the resolved name, not the id. */}
            <div className="flex min-w-0 items-center gap-1.5">
              <SidebarToggle />
              {/* Escouade (#536) : sous mouvement réduit, rien ne bouge, pas même un fondu. */}
              <motion.div
                animate={{ opacity: 1 }}
                className="shrink-0"
                initial={prefersReducedMotion ? false : { opacity: 0 }}
                key={`avatar:${channel?.name ?? channelId}`}
                transition={{
                  duration: ENTRANCE_SECONDS,
                  ease: EASE_OUT,
                }}
              >
                <ConversationAvatar
                  agentIds={channel?.agentIds ?? []}
                  channelId={channelId}
                  // Remontée à chaque conversation : pas de « a fini » hérité de la précédente.
                  key={channelId}
                  size={22}
                  threadId={channel?.threadId}
                  turn={turn}
                  work={channel?.work}
                />
              </motion.div>
              <motion.span
                animate={{ opacity: 1, transform: "translateY(0px)" }}
                // `relative` : le texte masqué (`ColleagueKind`) est coupé avec le nom tronqué (#1456).
                className="relative min-w-0 text-sm tracking-tight truncate"
                initial={
                  prefersReducedMotion
                    ? false
                    : { opacity: 0, transform: HEADING_ENTRANCE_OFFSET }
                }
                key={`name:${channel?.name ?? channelId}`}
                transition={{
                  duration: ENTRANCE_SECONDS,
                  ease: EASE_OUT,
                }}
              >
                {libelle}
                {/* Escouade (#1456) : dit à un lecteur d'écran, comme la ligne de la barre. */}
                {channel?.agentIds.length === 1 ? <ColleagueKind /> : null}
                {/* Escouade (#505) : le nom du collègue IA, puis le titre du sujet. */}
                {channel?.agentIds.length === 1 && channel.title ? (
                  <span
                    className="text-muted-foreground"
                    data-slot="subject-title"
                  >
                    <span aria-hidden> · </span>
                    {channel.title}
                  </span>
                ) : null}
              </motion.span>
            </div>
            <div className="flex flex-row gap-1.5">
              {/* Escouade (#505) : Nouveau sujet et Sujets, pour une conversation avec ce collègue IA seul. */}
              {agentId && channel?.agentIds.length === 1 ? (
                <SubjectHeaderActions
                  agentId={agentId}
                  channelId={channelId}
                  newSubject={newSubject}
                />
              ) : null}
              {ordinateurIci(profile.data) ? (
                <ComputerChatControls
                  accessDenied={profile.data?.canUseComputer === false}
                  computerId={computerId}
                  open={isWatching}
                  onOpenChange={(open) => show(open ? "watch" : null)}
                />
              ) : null}
              <Button
                aria-label={t(
                  "Le collègue IA de cette conversation",
                  "This conversation's Bot",
                )}
                aria-pressed={isSettingsOpen}
                className={isSettingsOpen ? "bg-foreground/5" : undefined}
                disabled={agentId === undefined}
                onClick={() => show(isSettingsOpen ? null : "settings")}
                variant="ghost"
                size="icon"
              >
                <IconSettings className="size-4.5" />
              </Button>
            </div>
          </div>
        </div>
        {agentId && channel?.agentIds.length === 1 ? (
          <BotPausedBanner agentId={agentId} />
        ) : null}
        <ChannelBody computerId={computerId} query={query} onTurn={setTurn} />
      </DetailPanel>
    </SujetContext.Provider>
  );
}

/**
 * A channel with exactly one coworker is its CopilotKit chat. One with several is a group, which
 * redirects to its shared transcript at `/group/$channelId`.
 */
function ChannelBody({
  query,
  computerId,
  onTurn,
}: {
  query: UseQueryResult<AgentChannel>;
  computerId?: string;
  onTurn: (turn: ConversationTurn) => void;
}) {
  const { data: channel, isError } = query;
  const runtimeAgentId =
    channel?.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  // #1106 : ne maintenir que le champ déjà ouvert pour ce sujet et cette session.
  // Une erreur en cache à l'ouverture ne doit jamais lancer une jonction du fil.
  const key = JSON.stringify([
    outboxSession(),
    channel?.id,
    channel?.threadId,
    runtimeAgentId,
  ]);
  const [opened, setOpened] = useState<string>();
  useLayoutEffect(() => {
    if (!isError) setOpened(key);
  }, [isError, key]);

  if (query.isPending) return null;
  if (channel && !isError && !runtimeAgentId) {
    return (
      <Navigate
        params={{ channelId: channel.id }}
        replace
        to="/group/$channelId"
      />
    );
  }

  return (
    <>
      {isError || !channel ? (
        <div className="p-8" role="alert">
          <p className="text-sm text-destructive">
            {t(
              "Impossible de charger cette conversation.",
              "Couldn't load this conversation.",
            )}
          </p>
          <button
            className="mt-2 text-sm underline"
            disabled={query.isFetching}
            type="button"
            onClick={() => void query.refetch()}
          >
            {t("Recharger le fil", "Reload conversation")}
          </button>
        </div>
      ) : null}
      {channel && runtimeAgentId && (!isError || opened === key) ? (
        <ChannelChat
          channel={channel}
          computerId={computerId}
          key={key}
          onTurn={onTurn}
          runtimeAgentId={runtimeAgentId}
          unavailable={isError}
        />
      ) : null}
    </>
  );
}
