import {
  IconBell,
  IconChevronRight,
  IconMessage,
  IconPlayerPause,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  BotNeedsYou,
  useNeedsYouBoardSettled,
} from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { AgentProfile } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  setBotNotifyMutationOptions,
  setBotPausedMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botActivityQueryOptions,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { t } from "@/lib/i18n";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { botSharedAppsQueryOptions } from "@/lib/plugins/shared-use";
import { useSettledOnce } from "@/lib/use-settled-once";
import { queryClient } from "@/query-client";
import { BotActivityGlance, BotActivityRow } from "./activity";
import { BotPausedBanner } from "./pause-banner";
import { useBotSettingsRowsSettled } from "./settings-rows";

const NOTIFY_LABEL: Record<BotNotify, string> = {
  all: t("Tout", "Everything"),
  needs_input: t("Seulement quand il a besoin de moi", "Only when it needs me"),
  none: t("Rien (pastilles seulement)", "Nothing (badges only)"),
};

/**
 * Escouade (#530) : whether everything that decides the shape of a Bot's page has answered (or
 * failed): its state, its activity, what it waits on you for, the shared apps it is refused (for
 * someone who manages it) and which settings rows it has.
 *
 * WHY. The page drew each part as its answer came: the "For you" rows, then the activity row, then
 * the settings rows, each one pushing everything under it down (the settings moved 290px, then 68px,
 * measured on 7 December 2026). It now draws the Bot once its shape is known, in one go, under the
 * title, which is there from the start. The queries are the ones the parts read, so nothing is asked
 * twice.
 */
export function useBotPageSettled(
  agentId: string,
  canManage: boolean | undefined,
): boolean {
  const lifecycle = useQuery(botLifecycleQueryOptions(agentId));
  const activity = useQuery(botActivityQueryOptions(agentId));
  const shared = useQuery({
    ...botSharedAppsQueryOptions(agentId),
    enabled: canManage === true,
  });
  const board = useNeedsYouBoardSettled(agentId);
  const settings = useBotSettingsRowsSettled();
  // Once drawn, the page stays: a failed read goes back to pending each time it is tried again.
  // Le profil doit avoir répondu avant de mémoriser la forme de la page.
  return useSettledOnce(
    canManage !== undefined &&
      !lifecycle.isPending &&
      !activity.isPending &&
      (!canManage || !shared.isPending) &&
      board &&
      settings,
    agentId,
  );
}

/**
 * A Bot's own page: what it needs from you, its state for you, what it is doing, the tasks you marked
 * done this week, its settings, and what can be done to it.
 */
export function BotProfile({
  agent,
  settings,
  manage,
}: {
  agent: AgentProfile;
  /** The "Settings for this Bot" card. */
  settings?: React.ReactNode;
  /** Pin, hide, duplicate, reset, delete. */
  manage?: React.ReactNode;
}) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agent.id));
  const { done } = useNeedsYou(agent.id);
  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  // The browser's answer, shared with the prompt a conversation offers, so a yes there shows here.
  const permission = useNotificationPermission();

  return (
    <>
      <div className="mt-6 flex items-center gap-3">
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={40} />
        <div className="min-w-0">
          {/* Up to three lines, so a phone shows the whole of a subtitle like the starter's. */}
          {agent.title && (
            <p className="line-clamp-3 text-pretty font-medium">
              {shownSubtitle(agent.title)}
            </p>
          )}
          <p className="line-clamp-2 text-muted-foreground text-sm">
            {agent.roleDescription}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <BotPausedBanner agentId={agent.id} />
      </div>

      {/* Its questions and approvals, its tasks, and what its check-ins found, in one card. */}
      <BotNeedsYou agentId={agent.id} />

      <PageSection title={t("Pour vous", "For you")}>
        {/* Whether this Bot's Shared-app calls are being refused right now, with the button that
            asks an administrator. About its present reach, so it lives here, not only where
            publishing happens. */}
        {agent.canManage ? (
          <SharedAppNotice botId={agent.id} reason="publish" />
        ) : null}
        {lifecycle.isPending ? null : lifecycle.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger les paramètres de ce collègue IA. Rechargez la page.",
              "Couldn't load this Bot's settings. Reload the page.",
            )}
          </p>
        ) : (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconPlayerPause />
              </ItemMedia>
              <ItemContent>
                {/* On means working, the way a responsibility's Active switch reads: titled "Paused",
                    the row showed the word "Paused" beside a switch that was off for a running Bot. */}
                <ItemTitle>{t("Actif", "Active")}</ItemTitle>
                <ItemDescription>
                  {lifecycle.data.paused
                    ? t(
                        "En pause. Rien ne s'exécute pour vous tant que vous ne le réactivez pas.",
                        "Paused. Nothing runs for you until you turn it back on.",
                      )
                    : t(
                        "Travaille pour vous sur ses objectifs, ses tâches programmées, ses passages de relais et ses relances.",
                        "Works on its goals, routines, hand-offs and follow-ups for you.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t("Actif", "Active")}
                  checked={!lifecycle.data.paused}
                  disabled={pause.isPending}
                  onCheckedChange={(active) =>
                    pause.mutate({ agentId: agent.id, paused: !active })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBell />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Notifications", "Notifications")}</ItemTitle>
                <ItemDescription>
                  {NOTIFY_LABEL[lifecycle.data.notify]}.{" "}
                  {t(
                    "Les pastilles de la barre latérale s'affichent toujours.",
                    "Sidebar badges always show.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Select
                  disabled={notify.isPending}
                  // The label map, so the closed trigger says "Everything" rather than the raw value.
                  items={NOTIFY_LABEL}
                  onValueChange={(next) => {
                    if (next === lifecycle.data.notify) return;
                    notify.mutate({
                      agentId: agent.id,
                      notify: next as BotNotify,
                    });
                  }}
                  value={lifecycle.data.notify}
                >
                  <SelectTrigger
                    aria-label={t("Notifications", "Notifications")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(NOTIFY_LABEL) as BotNotify[]).map((value) => (
                      <SelectItem key={value} value={value}>
                        {NOTIFY_LABEL[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ItemActions>
            </Item>
            {permission === "default" ? (
              <>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconBell />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {t(
                        "Notifications du navigateur",
                        "Browser notifications",
                      )}
                    </ItemTitle>
                    <ItemDescription>
                      {t(
                        "Désactivées dans ce navigateur. Activez-les pour être prévenu quand un collègue IA a besoin de vous.",
                        "Off in this browser. Turn them on to hear when a Bot needs you.",
                      )}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      onClick={() => void requestNotificationPermission()}
                      size="sm"
                      variant="outline"
                    >
                      {t("Activer", "Turn on")}
                    </Button>
                  </ItemActions>
                </Item>
              </>
            ) : null}
            <Separator />
            {/* Escouade (#505) : son adresse, qui ouvre le sujet en cours, ou un nouveau sans sujet. */}
            <Item
              render={
                <Link
                  params={{ agentId: agent.id }}
                  to="/bots/$agentId/conversation"
                />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconMessage />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t(`Écrire à ${agent.name}`, `Message ${agent.name}`)}
                </ItemTitle>
                <ItemDescription>
                  {t(
                    "Reprendre le sujet en cours, ou en commencer un.",
                    "Pick up your current topic, or start one.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
            <BotActivityRow agentId={agent.id} />
          </PageRows>
        )}
      </PageSection>

      <BotActivityGlance agentId={agent.id} />
      <DoneTasks done={done} />
      {settings}
      {manage}
    </>
  );
}
