import {
  IconArrowsExchange,
  type IconBell,
  IconCalendarRepeat,
  IconChecks,
  IconChevronRight,
  IconClockPlay,
  IconHelpCircle,
  IconHistory,
  IconListDetails,
  IconMessage,
  IconTargetArrow,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  cancelFollowUpMutationOptions,
  stopHandoffMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type ActivityItem,
  type ActivityKind,
  type BotActivity,
  botActivityQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { plural, t } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";
import {
  activityDetail,
  activityStatus,
  activityTitle,
} from "@/lib/i18n/server-words";
import { approvalPhrase } from "@/lib/i18n/tool-words";
import { relativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

const ICONS: Record<ActivityKind, typeof IconBell> = {
  routine: IconCalendarRepeat,
  responsibility: IconTargetArrow,
  handoff: IconArrowsExchange,
  approval: IconChecks,
  question: IconHelpCircle,
  follow_up: IconClockPlay,
};

/*
 * Escouade (#740) : `handoff` est un passage de relais entre collègues IA. « Tâche confiée » est la
 * tâche démarrée depuis un point de suivi (`server/src/tasks/`), que **Sujets** marque ainsi. #955 : en
 * anglais, « Handoff » et « Delegated task » les distinguent de même.
 */
const KIND_LABEL: Record<ActivityKind, string> = {
  routine: t("Tâche programmée", "Routine"),
  responsibility: t("Objectif", "Goal"),
  handoff: t("Passage de relais", "Handoff"),
  approval: t("Validation", "Approval"),
  question: t("Question", "Question"),
  follow_up: t("Relance", "Follow-up"),
};

/** Where an item opens: its conversation when it has one, otherwise the screen that owns its kind. */
function linkFor(item: ActivityItem, agentId: string) {
  if (item.channelId)
    return (
      <Link to="/channel/$channelId" params={{ channelId: item.channelId }} />
    );
  switch (item.kind) {
    case "approval":
    case "question":
      return <Link params={{ agentId }} to="/bots/$agentId" />;
    case "responsibility":
      return <Link params={{ agentId }} to="/bots/$agentId/responsibilities" />;
    case "routine":
      return <Link params={{ agentId }} to="/bots/$agentId/routines" />;
    default:
      return null;
  }
}

function ActivityRow({
  agentId,
  item,
  live = false,
}: {
  agentId: string;
  item: ActivityItem;
  /** Under way now: a pulsing dot on its icon, the orange of a decision when it is waiting on the person. */
  live?: boolean;
}) {
  const stop = useMutation(stopHandoffMutationOptions(queryClient));
  const cancel = useMutation(cancelFollowUpMutationOptions(queryClient));
  // Escouade (#955) : un arrêt ou une annulation refusés se disent sur la ligne, où est le bouton.
  const problem = stop.error ?? cancel.error;
  const Icon = ICONS[item.kind];
  const link = linkFor(item, agentId);
  const when = relativeTime(item.at);
  const control = item.stoppable ? (
    <Button
      disabled={stop.isPending}
      onClick={() => stop.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {stop.isPending ? t("Arrêt…", "Stopping…") : t("Arrêter", "Stop")}
    </Button>
  ) : item.cancellable ? (
    <Button
      disabled={cancel.isPending}
      onClick={() => cancel.mutate({ agentId, id: item.id })}
      size="sm"
      variant="outline"
    >
      {cancel.isPending
        ? t("Annulation…", "Cancelling…")
        : t("Annuler", "Cancel")}
    </Button>
  ) : null;
  // Escouade (#470) : une validation se lit comme sa carte, dans la langue de l'interface (#255).
  const phrase = item.approval ? approvalPhrase(item.approval.action) : null;
  const title = phrase
    ? phrase.charAt(0).toUpperCase() + phrase.slice(1)
    : activityTitle(item.title);
  const detail = item.approval?.policy
    ? approvalReasonForPerson(item.approval.policy, item.approval.action)
    : item.detail
      ? activityDetail(item)
      : null;
  const content = (
    <>
      <ItemMedia className="relative" variant="icon">
        <Icon />
        {live ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute -top-0.5 -right-0.5 size-2 animate-pulse rounded-full ring-2 ring-card",
              item.needsYou ? "bg-decision" : "bg-success",
            )}
          />
        ) : null}
      </ItemMedia>
      {/* One line, cut with an ellipsis; the whole title shows on hover. */}
      <ItemContent className="min-w-0">
        <ItemTitle className="block w-auto truncate" title={title}>
          {title}
        </ItemTitle>
        <ItemDescription>
          {KIND_LABEL[item.kind]} ·{" "}
          {item.needsYou
            ? t("vous attend", "needs you")
            : activityStatus(item.status)}
          {when ? ` · ${when}` : ""}
          {detail ? ` · ${detail}` : ""}
        </ItemDescription>
        {problem ? (
          <p className="text-destructive text-sm" role="alert">
            {problem.message}
          </p>
        ) : null}
      </ItemContent>
    </>
  );
  /*
   * A row with a Stop or Cancel keeps the row itself unlinked, so the button is not nested inside a
   * link; the conversation is still one click away through the title's own link.
   */
  if (control)
    return (
      <Item size="sm">
        {content}
        <ItemActions>
          {link ? (
            <Button render={link} size="sm" variant="ghost">
              {t("Ouvrir", "Open")}
            </Button>
          ) : null}
          {control}
        </ItemActions>
      </Item>
    );
  return link ? (
    <Item render={link} size="sm">
      {content}
    </Item>
  ) : (
    <Item size="sm">{content}</Item>
  );
}

function ActivitySection({
  agentId,
  empty,
  items,
  live = false,
  title,
}: {
  agentId: string;
  empty: string;
  items: ActivityItem[];
  live?: boolean;
  title: string;
}) {
  return (
    <PageSection title={title}>
      {items.length === 0 ? (
        <PageEmpty icon={IconHistory}>{empty}</PageEmpty>
      ) : (
        <PageRows>
          {items.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 ? <Separator /> : null}
              <ActivityRow agentId={agentId} item={item} live={live} />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** How many running or scheduled items the Bot's page shows before "All activity". */
const GLANCE = 3;

/**
 * Running work first, then what is lined up, then the goals that wait to be asked, as many as the
 * Bot's page shows.
 */
function upcomingOf(activity: BotActivity | undefined) {
  return activity
    ? [
        ...activity.inProgress.map((item) => ({ item, live: true })),
        ...activity.scheduled.map((item) => ({ item, live: false })),
        ...(activity.onDemand ?? []).map((item) => ({ item, live: false })),
      ].slice(0, GLANCE)
    : [];
}

/**
 * The Bot page's view of its activity: what is under way and what is lined up, so either is seen
 * without opening anything, then a row to the full lists. Running work comes first, with its dot.
 *
 * Only when there is something running or lined up. With nothing to show, a whole section for one
 * row to the full lists is a heading over nothing; that row joins "For you" instead, through
 * `BotActivityRow`.
 *
 * The full lists used to sit here and ran on for screens; finished work is the long part and the
 * least urgent, so it lives only on the Activity page.
 */
export function BotActivityGlance({ agentId }: { agentId: string }) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  const upcoming = upcomingOf(activity.data);
  if (activity.isPending || upcoming.length === 0) return null;
  return (
    <PageSection title={t("Activité", "Activity")}>
      <PageRows>
        {upcoming.map(({ item, live }) => (
          <Fragment key={item.id}>
            <ActivityRow agentId={agentId} item={item} live={live} />
            <Separator />
          </Fragment>
        ))}
        <AllActivityItem activity={activity.data} agentId={agentId} />
      </PageRows>
    </PageSection>
  );
}

/**
 * The row to a Bot's activity, inside "For you", for when nothing is running or lined up and
 * `BotActivityGlance` draws no section of its own. Starts with a separator, because it follows the
 * card's other rows.
 */
export function BotActivityRow({ agentId }: { agentId: string }) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  if (activity.isPending || upcomingOf(activity.data).length > 0) return null;
  return (
    <>
      <Separator />
      <AllActivityItem
        activity={activity.data}
        agentId={agentId}
        title={t("Activité", "Activity")}
        withIcon
      />
    </>
  );
}

function AllActivityItem({
  activity,
  agentId,
  title = t("Toute l'activité", "All activity"),
  withIcon = false,
}: {
  activity: BotActivity | undefined;
  agentId: string;
  title?: string;
  withIcon?: boolean;
}) {
  return (
    <Item
      render={<Link params={{ agentId }} to="/bots/$agentId/activity" />}
      size="sm"
    >
      {withIcon ? (
        <ItemMedia variant="icon">
          <IconHistory />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>
          {activity
            ? activitySummary(activity)
            : t(
                "Impossible de charger l'activité de ce collègue IA.",
                "Couldn't load this Bot's activity.",
              )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The Bot page's one line about its activity: what is running, what is lined up and which goals
 * wait to be asked. Finished work is only counted when there is nothing else to say. A goal that
 * runs only when asked is never "scheduled": it was, and a Bot with one routine read "2 scheduled".
 */
export function activitySummary(activity: BotActivity): string {
  const onDemand = activity.onDemand?.length ?? 0;
  const parts = [
    activity.inProgress.length
      ? t(
          `${activity.inProgress.length} en cours`,
          `${activity.inProgress.length} in progress`,
        )
      : null,
    activity.scheduled.length
      ? t(
          `${activity.scheduled.length} ${plural(activity.scheduled.length, "programmée", "programmées")}`,
          `${activity.scheduled.length} scheduled`,
        )
      : null,
    onDemand ? t(`${onDemand} à la demande`, `${onDemand} on demand`) : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  return activity.completed.length
    ? t("Rien en cours ni programmé", "Nothing running or scheduled")
    : t(
        "Aucune tâche, tâche programmée ni objectif pour l'instant",
        "No tasks, routines or goals yet",
      );
}

/**
 * Escouade (#530) : UN SEUL ÉTAT VIDE QUAND TOUT EST VIDE. La page empilait trois cartes pareilles,
 * une icône et une phrase chacune (« Rien n'est en cours… », « Rien n'est programmé. », « Aucune
 * tâche… »). Quand rien n'est en cours, programmé, à la demande ni terminé, elle dit une fois ce qui
 * apparaîtra ici, et comment : écrire au collègue IA pour lui confier une première tâche.
 */
function NoActivityYet({
  agentId,
  agentName,
}: {
  agentId: string;
  agentName?: string | undefined;
}) {
  return (
    <PageEmpty
      action={
        // A link, since it goes somewhere: drawn as a button, read as a link. Through cn(), as
        // Button does, so the outline's border wins over the base's transparent one. Escouade
        // (#505) : comme chaque « Écrire à », l'adresse du collègue IA, son sujet en cours.
        <Link
          className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
          params={{ agentId }}
          to="/bots/$agentId/conversation"
        >
          <IconMessage />
          {agentName
            ? t(`Écrire à ${agentName}`, `Message ${agentName}`)
            : t("Lui écrire", "Message it")}
        </Link>
      }
      icon={IconHistory}
      title={t("Aucune activité pour l'instant", "No activity yet")}
    >
      {t(
        "Les passages de relais, les tâches programmées, les objectifs, les relances et les validations de ce collègue IA s'affichent ici. Écrivez-lui pour lui confier un premier travail.",
        "This Bot's handoffs, routines, goals, follow-ups and approvals show up here. Message it to give it a first piece of work.",
      )}
    </PageEmpty>
  );
}

/** In progress, Scheduled and Completed, read from the ledgers the work already lives in. */
export function BotActivitySections({
  agentId,
  agentName,
}: {
  agentId: string;
  /** Its name, for the button that opens a conversation with it when there is nothing yet. */
  agentName?: string | undefined;
}) {
  const activity = useQuery(botActivityQueryOptions(agentId));
  if (activity.isPending) return null;
  if (activity.error)
    return (
      <PageSection title={t("Activité", "Activity")}>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger l'activité de ce collègue IA. Rechargez la page.",
            "Couldn't load this Bot's activity. Reload the page.",
          )}
        </p>
      </PageSection>
    );
  const { inProgress, scheduled, onDemand, completed } = activity.data;
  if (
    inProgress.length === 0 &&
    scheduled.length === 0 &&
    !onDemand?.length &&
    completed.length === 0
  )
    return (
      <>
        <NoActivityYet agentId={agentId} agentName={agentName} />
        <BotActionsSection agentId={agentId} />
      </>
    );
  return (
    <>
      <ActivitySection
        agentId={agentId}
        empty={t(
          "Rien n'est en cours ni ne vous attend.",
          "Nothing is running or waiting on you.",
        )}
        items={activity.data.inProgress}
        live
        title={t("En cours", "In progress")}
      />
      <ActivitySection
        agentId={agentId}
        empty={t("Rien n'est programmé.", "Nothing is scheduled.")}
        items={activity.data.scheduled}
        title={t("Programmées", "Scheduled")}
      />
      {/* Only when there is one: most Bots have no goal waiting to be asked. */}
      {activity.data.onDemand?.length ? (
        <ActivitySection
          agentId={agentId}
          empty=""
          items={activity.data.onDemand}
          title={t("À la demande", "On demand")}
        />
      ) : null}
      <ActivitySection
        agentId={agentId}
        empty={t(
          "Aucune tâche, tâche programmée ni objectif n'est encore terminé.",
          "No tasks, routines or goals have finished yet.",
        )}
        items={activity.data.completed}
        title={t("Terminées", "Completed")}
      />
      <BotActionsSection agentId={agentId} />
    </>
  );
}

/**
 * Where this Bot's actions are: the audit trail, narrowed to it.
 *
 * The lists above are tasks, routines and goals. A file saved, a page opened or an app called in a
 * conversation is none of those, so a Bot could work all day and this page said nothing had
 * finished. Those actions are recorded once, in the trail, with whether each was allowed, blocked
 * or did not happen; this links there rather than keeping a second copy here. Only for someone who
 * can open the trail: Settings › Activity in the personal edition, Admin › Audit for an admin.
 */
function BotActionsSection({ agentId }: { agentId: string }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  if (!personal && !admin) return null;
  return (
    <PageSection title={t("Actions", "Actions")}>
      <PageRows>
        <Item
          render={
            personal ? (
              <Link search={{ bot: agentId }} to="/settings/activity" />
            ) : (
              <Link search={{ bot: agentId }} to="/admin/audit" />
            )
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconListDetails />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {t(
                "Toutes les actions de ce collègue IA",
                "Every action this Bot took",
              )}
            </ItemTitle>
            <ItemDescription>
              {t(
                "Voir les fichiers, les pages et les applications qu'il a utilisés, et ce qui a été autorisé, bloqué ou n'a pas eu lieu.",
                "See the files, pages and apps it used, and which were allowed, blocked or didn't happen.",
              )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
