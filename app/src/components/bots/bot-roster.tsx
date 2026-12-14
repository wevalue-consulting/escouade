import {
  IconBolt,
  IconChevronRight,
  IconPlus,
  IconShare,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  NeedsYouBoard,
  useNeedsYouBoardSettled,
} from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { groupRoster } from "@/lib/agents/roster";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  type BotAttention,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { colleaguesQueryOptions } from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { plural, t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * Every Bot the person can reach, in the one place they are listed: what needs the person first,
 * then pinned, then their own, then the ones shared with them, and the ones they hid folded away at
 * the end.
 *
 * Needs you is where the sidebar's badge leads, so it holds everything behind that number in one
 * card: the Bots with a question, an approval or a stalled hand-off (answered on the Bot's page),
 * the tasks started from check-ins, and what every Bot's check-ins found, each row naming its Bot.
 *
 * This replaces three screens (Bots, Agents and Team Bots) that listed the same Bots three ways.
 */
export function BotRoster() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const attention = useQuery(botAttentionQueryOptions());
  /*
   * Escouade (#1055) : l'ordre de la barre de gauche, que la section Épinglés reprend. La page lit ce
   * que la barre a chargé et tient à jour : elle ne le relit pas en arrivant, et n'ajoute pas son
   * propre minuteur pendant qu'un collègue IA travaille. Elle ne le charge que si la barre ne l'a pas
   * encore fait.
   */
  const barOrder = useQuery({
    ...colleaguesQueryOptions(),
    refetchOnMount: false,
    refetchInterval: false,
    select: (rows) => rows.map((row) => row.agentId),
  });
  const list = useNeedsYou();
  const boardSettled = useNeedsYouBoardSettled();
  const byId = new Map((attention.data ?? []).map((bot) => [bot.agentId, bot]));

  /*
   * Escouade (#530) : NOT BEFORE THE BOARD KNOWS. The roster was drawn as soon as the Bots arrived,
   * and Needs you, a moment later, landed above it and pushed it down by most of a screen: a layout
   * shift of 0.181 on a laptop, over the 0.1 limit. Now the page draws its lists once the board knows
   * whether it has anything; they arrive together, under the title, and nothing moves.
   */
  // Escouade (#1055) : et l'ordre de la barre, pour que les épinglés ne changent pas de place.
  if (agents.isPending || !boardSettled || barOrder.isPending) return null;
  // Only when nothing ever loaded: a failed background refetch keeps the roster it had.
  if (agents.data === undefined) {
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {t(
          "Impossible de charger vos collègues IA. Rechargez la page.",
          "Couldn't load your Bots. Reload the page.",
        )}
      </p>
    );
  }
  // Every Bot stays in its own section; what it waits on is on the board above, by name.
  const { pinned, yours, shared } = groupRoster(
    agents.data,
    undefined,
    barOrder.data,
  );
  const yoursPinned = pinned.some((agent) => agent.mine);

  return (
    <>
      {/*
       * What waits on the person, each thing under the Bot it came from and decided where it is.
       * A Bot waiting on them stays in its own section below too, with its badge.
       */}
      <NeedsYouBoard />
      {pinned.length ? (
        <PageSection title={t("Épinglés", "Pinned")}>
          <RosterRows agents={pinned} byId={byId} />
        </PageSection>
      ) : null}
      <PageSection title={t("Les vôtres", "Yours")}>
        {yours.length ? (
          <RosterRows agents={yours} byId={byId} />
        ) : (
          <PageEmpty
            action={
              yoursPinned ? undefined : (
                <Button
                  render={(props) => (
                    <Link {...props} search={{ new: true }} to="/bots" />
                  )}
                  size="sm"
                  variant="outline"
                >
                  <IconPlus />
                  {t("Nouveau collègue IA", "New Bot")}
                </Button>
              )
            }
            icon={IconBolt}
            title={
              yoursPinned
                ? t("Tous épinglés", "All pinned")
                : t("Aucun collègue IA pour l'instant", "No Bots yet")
            }
          >
            {yoursPinned
              ? t(
                  "Vos collègues IA sont tous épinglés ci-dessus.",
                  "Your Bots are all pinned above.",
                )
              : t(
                  "Les collègues IA que vous créez apparaissent ici.",
                  "Bots you create show up here.",
                )}
          </PageEmpty>
        )}
      </PageSection>
      {shared.length > 0 || !personal ? (
        <PageSection
          title={
            personal
              ? t(`Inclus dans ${PRODUCT}`, `Included with ${PRODUCT}`)
              : t("Partagés avec vous", "Shared with you")
          }
        >
          {shared.length ? (
            <RosterRows agents={shared} byId={byId} />
          ) : (
            <PageEmpty
              icon={IconShare}
              title={t("Rien de partagé pour l'instant", "Nothing shared yet")}
            >
              {t(
                "Les collègues IA que quelqu'un partage avec vous apparaissent ici.",
                "Bots somebody shares with you show up here.",
              )}
            </PageEmpty>
          )}
        </PageSection>
      ) : null}
      <DoneTasks done={list.done} />
      {hidden.data?.length ? (
        <HiddenSection agents={hidden.data} byId={byId} personal={personal} />
      ) : null}
    </>
  );
}

/**
 * The Bots this person hid, folded until asked for: a way back for somebody who hid something, not
 * a fourth list everybody reads past. A Bot's page is where Unhide lives. The personal edition has
 * nobody else with a list, so it doesn't say only theirs changed.
 */
function HiddenSection({
  agents,
  byId,
  personal,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
  personal: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PageSection
      action={
        <Button onClick={() => setOpen(!open)} size="sm" variant="ghost">
          {open ? t("Masquer", "Hide") : t("Afficher", "Show")}
        </Button>
      }
      description={t(
        `${agents.length} ${plural(agents.length, "collègue IA masqué", "collègues IA masqués")} par vous.${personal ? "" : " Seule votre liste change."}`,
        `${agents.length} ${agents.length === 1 ? "Bot" : "Bots"} you hid.${personal ? "" : " Only your list changes."}`,
      )}
      title={t("Masqués", "Hidden")}
    >
      {open ? <RosterRows agents={agents} byId={byId} /> : null}
    </PageSection>
  );
}

function RosterRows({
  agents,
  byId,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
}) {
  return (
    <PageRows>
      {agents.map((agent, index) => (
        <Fragment key={agent.id}>
          {index > 0 ? <Separator /> : null}
          <RosterRow agent={agent} state={byId.get(agent.id)} />
        </Fragment>
      ))}
    </PageRows>
  );
}

/**
 * One Bot, opening its page. The count is everything from it that waits on the person, its
 * check-in items and tasks included, so a Bot whose items are listed under Needs you still says so
 * wherever it sits.
 */
function RosterRow({
  agent,
  state,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
}) {
  const libelle = nomCollegue(agent);
  const summary = state
    ? [state.paused ? t("En pause", "Paused") : "", attentionSummary(state)]
        .filter(Boolean)
        .join(" · ")
    : "";
  const waiting = state ? waitingOnYou(state) : 0;
  return (
    <Item
      render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
      size="sm"
    >
      <ItemMedia>
        <AbstractAvatar name={libelle} seed={agent.avatarSeed} size={28} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{libelle}</ItemTitle>
        <ItemDescription>
          {summary || shownSubtitle(agent.title)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {waiting > 0 ? (
          <span className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground tabular-nums">
            {waiting}
          </span>
        ) : null}
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
