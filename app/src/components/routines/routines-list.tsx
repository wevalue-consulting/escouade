import {
  IconClock,
  IconHistory,
  IconPlayerPause,
  IconPlayerPlay,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { t } from "@/lib/i18n";
import { providerRefusalForPerson } from "@/lib/i18n/server-words";
import { PRODUCT } from "@/lib/product-name";
import { relativeTime } from "@/lib/relative-time";
import {
  deleteRoutineMutationOptions,
  runRoutineNowMutationOptions,
  setRoutineEnabledMutationOptions,
} from "@/lib/routines/mutations";
import {
  nothingIsFiring,
  type RoutineRecord,
  type RoutineRunRecord,
  routineRunsQueryOptions,
  routineSchedule,
  routinesQueryOptions,
} from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { ChooseConversationButton, GROUP_NOTICE } from "./choose-conversation";
import { NewRoutineButton } from "./new-routine-button";

/**
 * What the last-run cell says, and in what tone.
 *
 * `lastRun === null` and `lastRun.status === null` are different facts, and saying the wrong one
 * invents news: the first is "this routine has never finished a run," the second is "one is open
 * right now" — which is also what a run stuck open after repeated dispatch failures looks like from
 * here. Neither is a failure, so neither gets the destructive tone; only `status: "failed"` does.
 */
function lastRunLabel(lastRun: RoutineRecord["lastRun"]): {
  text: string;
  className: string;
  /** The chip's dot, which carries the tone so the text can stay readable. */
  dot: string;
} {
  if (lastRun === null) {
    return {
      text: t("Pas encore exécutée", "Hasn't run yet"),
      className: "text-muted-foreground",
      dot: "bg-muted-foreground/40",
    };
  }
  if (lastRun.status === null) {
    return {
      text: t("En cours…", "Running…"),
      className: "text-muted-foreground",
      dot: "animate-pulse bg-muted-foreground",
    };
  }
  const when = lastRun.at
    ? relativeTime(lastRun.at)
    : t("récemment", "recently");
  if (lastRun.status === "failed") {
    return {
      text: t(`Échec ${when}`, `Failed ${when}`),
      className: "text-destructive",
      dot: "bg-destructive",
    };
  }
  if (lastRun.status === "skipped") {
    return {
      text: t(`Sautée ${when}`, `Skipped ${when}`),
      className: "text-warning",
      dot: "bg-warning",
    };
  }
  if (lastRun.status === "succeeded") {
    return {
      text: t(`Exécutée ${when}`, `Ran ${when}`),
      className: "text-muted-foreground",
      dot: "bg-success",
    };
  }
  // Escouade (#2021) : elle n'est pas finie, elle attend une réponse, une aide ou un compte.
  if (lastRun.status === "waiting") {
    return {
      text: t("Vous attend", "Waiting for you"),
      className: "",
      dot: "bg-decision",
    };
  }
  // An outcome this DTO doesn't recognise degrades to a neutral label rather than an invented
  // success — the contract typing (`RoutineRunOutcome | null`) makes a fourth outcome a build-time
  // error, but this is the runtime fallback if that ever slips through.
  return {
    text: t(`Terminée ${when}`, `Finished ${when}`),
    className: "text-muted-foreground",
    dot: "bg-muted-foreground/40",
  };
}

/**
 * One fact about a routine, worn as a small pill so the footer reads as a row of states rather
 * than a sentence.
 */
function Chip({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border border-border bg-background/60 px-2 py-0.5 text-xs",
        className,
      )}
    >
      {children}
    </span>
  );
}

const RUN_STATUS: Record<
  RoutineRunRecord["status"],
  { text: string; dot: string; className: string }
> = {
  running: {
    text: t("En cours", "Running"),
    dot: "animate-pulse bg-muted-foreground",
    className: "",
  },
  succeeded: {
    text: t("Réussie", "Succeeded"),
    dot: "bg-success",
    className: "",
  },
  failed: {
    text: t("Échec", "Failed"),
    dot: "bg-destructive",
    className: "text-destructive",
  },
  skipped: {
    text: t("Sautée", "Skipped"),
    dot: "bg-warning",
    className: "text-warning",
  },
  waiting: {
    text: t("Vous attend", "Waiting for you"),
    dot: "bg-decision",
    className: "",
  },
};

/** Every firing of one routine, newest first, each linking to the thread it ran in. */
function RoutineRuns({ routine }: { routine: RoutineRecord }) {
  const runs = useQuery(routineRunsQueryOptions(routine.id));
  // Pending renders nothing: "No runs yet." would otherwise flash for the fetch.
  if (runs.isPending) return null;
  if (runs.error)
    return (
      <p className="text-destructive text-xs" role="alert">
        {runs.error.message}
      </p>
    );
  if (!runs.data?.length)
    return (
      <p className="text-muted-foreground text-xs">
        {t("Aucune exécution pour l'instant.", "No runs yet.")}
      </p>
    );
  return (
    <ul className="flex w-full flex-col gap-1.5">
      {runs.data.map((run) => {
        const status = RUN_STATUS[run.status] ?? RUN_STATUS.skipped;
        return (
          <li
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
            key={run.id}
          >
            <span
              className={cn(
                "inline-flex items-center gap-1.5",
                status.className,
              )}
            >
              <span className={cn("size-1.5 rounded-full", status.dot)} />
              {status.text}
            </span>
            <span className="text-muted-foreground">
              {run.source === "run_now"
                ? t("Lancée à la main", "Run now")
                : run.source === "trigger"
                  ? t("Déclenchée", "Triggered")
                  : t("Programmée", "Scheduled")}{" "}
              · {relativeTime(run.startedAt)}
            </span>
            {routine.channel.gone ? null : (
              <Link
                className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
                params={{ channelId: routine.channel.id }}
                to="/channel/$channelId"
              >
                {t("Ouvrir la conversation", "Open conversation")}
              </Link>
            )}
            {run.error ? (
              <span className="basis-full text-muted-foreground">
                {/* Escouade (#344) : le refus du fournisseur, dans la langue de l'interface. */}
                {providerRefusalForPerson(run.error) ?? run.error}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The signed-in person's standing instructions: a switch to stop one taking effect, and a delete
 * that ends it for good.
 *
 * Scoped by `agentId` on a Bot's Routines page, unscoped on the Routines page. One query either way —
 * the list is owner-scoped and small, so the scope is a filter here rather than a second endpoint.
 */
export function RoutinesList({
  agentId,
  embedded = false,
}: {
  /** Show only the routines this Bot carries out. Absent shows all of the person's. */
  agentId?: string;
  /** Where the page section's own top margin is somebody else's spacing. */
  embedded?: boolean;
} = {}) {
  const routines = useQuery(routinesQueryOptions());
  /* Names and faces for the Bot chip, hidden Bots included: a routine outlives hiding its Bot. */
  const shownBots = useQuery({
    ...agentListQueryOptions(),
    enabled: agentId === undefined,
  });
  const hiddenBots = useQuery({
    ...agentListQueryOptions(true),
    enabled: agentId === undefined,
  });
  const bots = new Map(
    [...(shownBots.data ?? []), ...(hiddenBots.data ?? [])].map((bot) => [
      bot.id,
      bot,
    ]),
  );
  const setEnabled = useMutation(setRoutineEnabledMutationOptions(queryClient));
  const deleteRoutine = useMutation(deleteRoutineMutationOptions(queryClient));
  const runNow = useMutation(runRoutineNowMutationOptions(queryClient));
  /** Which routine's run history is open. One at a time keeps the list scannable. */
  const [historyId, setHistoryId] = useState<string | null>(null);
  /** The routine a delete is being confirmed for, or null. Its own dialog rather than one per row. */
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const rows = (routines.data?.routines ?? []).filter(
    (row) => agentId === undefined || row.agentId === agentId,
  );
  const sweep = routines.data?.sweep;
  const noWorker = nothingIsFiring(sweep, rows.length);
  const confirming = rows.find((row) => row.id === confirmingId) ?? null;

  return (
    <PageSection className={embedded ? "mt-0" : undefined}>
      {setEnabled.error || runNow.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {setEnabled.error?.message ?? runNow.error?.message}
        </p>
      ) : null}

      {/* A fact about the deployment rather than a row to act on, so said as a sentence. */}
      {noWorker ? (
        <p className="mt-4 text-muted-foreground text-sm" role="alert">
          <span className="font-medium text-warning">
            {t(
              "Les tâches programmées ne s'exécutent pas.",
              "Routines aren't running.",
            )}
          </span>{" "}
          {sweep?.lastSweptAt
            ? t(
                `${PRODUCT} les a vérifiées pour la dernière fois ${relativeTime(sweep.lastSweptAt)}. Aucune ne s'exécutera avant la reprise. Prévenez l'administrateur si cela se reproduit.`,
                `${PRODUCT} last checked them ${relativeTime(sweep.lastSweptAt)}. None will run until it starts again. Ask an admin if this keeps happening.`,
              )
            : t(
                `${PRODUCT} n'exécute pas encore les tâches programmées : aucune de celles-ci ne s'exécutera. Demandez à l'administrateur de le mettre en place.`,
                `${PRODUCT} hasn't started running routines yet, so none of these will run. Ask an admin to set this up.`,
              )}
        </p>
      ) : null}

      {/* Pending renders nothing: the empty-state sentence would otherwise flash for the fetch. */}
      {routines.isPending ? null : routines.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger vos tâches programmées. Rechargez la page.",
            "Couldn't load your routines. Reload the page.",
          )}
        </p>
      ) : rows.length === 0 ? (
        <PageEmpty
          action={<NewRoutineButton agentId={agentId} variant="outline" />}
          icon={IconClock}
          title={
            agentId
              ? t(
                  "Aucune tâche programmée pour ce collègue IA",
                  "No routines for this Bot yet",
                )
              : t("Aucune tâche programmée pour l'instant", "No routines yet")
          }
        >
          {agentId
            ? t(
                "Créez-en une avec Nouvelle tâche programmée, ou demandez-lui par exemple « chaque jour ouvré à 9 h, envoyez-moi… ».",
                'Set one up with New routine, or ask it something like "every weekday at 9, send me…".',
              )
            : t(
                "Créez-en une avec Nouvelle tâche programmée, ou demandez à un collègue IA par exemple « chaque jour ouvré à 9 h, envoyez-moi… ».",
                'Set one up with New routine, or ask a Bot something like "every weekday at 9, send me…".',
              )}
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((routine, index) => {
            const lastRun = lastRunLabel(routine.lastRun);
            const bot = bots.get(routine.agentId);
            return (
              <Fragment key={routine.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    {routine.enabled ? <IconClock /> : <IconPlayerPause />}
                  </ItemMedia>
                  {/* Paused reads at a glance: the content dims, and a chip below says the word. */}
                  <ItemContent className={routine.enabled ? "" : "opacity-60"}>
                    {/*
                     * Named by the person, the name heads the row and the schedule takes a line of
                     * its own under it, so a narrow window never squeezes the name to fit it.
                     */}
                    {routine.title ? (
                      <>
                        <ItemTitle>{routine.title}</ItemTitle>
                        <p className="text-muted-foreground text-xs">
                          {routineSchedule(routine)} · {routine.timezone}
                        </p>
                      </>
                    ) : (
                      <ItemTitle>
                        {routineSchedule(routine)}
                        <span className="font-normal text-muted-foreground text-xs">
                          {routine.timezone}
                        </span>
                      </ItemTitle>
                    )}
                    <ItemDescription>{routine.instruction}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {/*
                     * Binary and immediate: it takes effect when switched, there is no save.
                     * Disabled only while its own write is in flight, so switching one routine
                     * does not freeze the rest of the list — the same idiom the per-tool plugins
                     * page uses for its per-Bot grant switches.
                     */}
                    <Switch
                      aria-label={t(
                        `Activer la tâche programmée ${routineSchedule(routine)}`,
                        `Enable the routine scheduled ${routine.schedule}`,
                      )}
                      checked={routine.enabled}
                      // Escouade (#1861) : elle ne repart pas vers un groupe. Le bouton du bas la relance.
                      disabled={
                        (routine.channel.group && !routine.enabled) ||
                        (setEnabled.isPending &&
                          setEnabled.variables?.id === routine.id)
                      }
                      onCheckedChange={(next) =>
                        setEnabled.mutate({ id: routine.id, enabled: next })
                      }
                    />
                  </ItemActions>
                  {/* Two sets — where it stands, and what can be done to it — so they wrap onto a
                      line of their own rather than crowding the title. */}
                  {routine.channel.group ? (
                    <p className="basis-full text-sm text-warning">
                      {GROUP_NOTICE.routine}
                    </p>
                  ) : null}
                  <ItemFooter className="flex-wrap">
                    <div
                      className={cn(
                        "flex flex-wrap items-center gap-1.5",
                        routine.enabled ? "" : "opacity-60",
                      )}
                    >
                      {/* Every Bot's routines are on one page, so each says whose it is. */}
                      {agentId === undefined ? (
                        <Link
                          params={{ agentId: routine.agentId }}
                          to="/bots/$agentId/routines"
                        >
                          <Chip className="text-foreground transition-colors hover:bg-muted">
                            {bot ? (
                              <span aria-hidden="true" className="contents">
                                <AbstractAvatar
                                  name={bot.name}
                                  seed={bot.avatarSeed}
                                  size={14}
                                />
                              </span>
                            ) : null}
                            {bot?.name ?? t("Un collègue IA", "A Bot")}
                          </Chip>
                        </Link>
                      ) : null}
                      {routine.channel.gone ? (
                        <Chip className="border-destructive/40 text-destructive">
                          {t(
                            "Conversation indisponible",
                            "Conversation unavailable",
                          )}
                        </Chip>
                      ) : (
                        // Where it posts is a place, so the chip goes there.
                        <Link
                          params={{ channelId: routine.channel.id }}
                          to="/channel/$channelId"
                        >
                          <Chip className="text-muted-foreground transition-colors hover:text-foreground">
                            {routine.channel.title ??
                              t(
                                "Conversation sans titre",
                                "Untitled conversation",
                              )}
                          </Chip>
                        </Link>
                      )}
                      <Chip className={lastRun.className}>
                        <span
                          className={cn("size-1.5 rounded-full", lastRun.dot)}
                        />
                        {lastRun.text}
                      </Chip>
                      {/*
                       * Enabled only: the store recomputes nextRunAt on cron/timezone change or
                       * re-enable, so a disabled routine's stamp is frozen in the past — rendering
                       * it unguarded would announce a stale "3 days ago" as the next run. Paused
                       * takes its place, so the switch's state has a word as well as a position.
                       */}
                      {!routine.enabled ? (
                        <Chip className="text-muted-foreground">
                          {t("En pause", "Paused")}
                        </Chip>
                      ) : routine.channel.group ? null : new Date(
                          routine.nextRunAt,
                        ).getTime() <= Date.now() ? (
                        /*
                         * A stamp in the past is a firing the sweep has not picked up, and "Next 5
                         * hours ago" is nonsense. Said as what it is: due, and visibly waiting.
                         */
                        <Chip className="text-warning">
                          <span className="size-1.5 animate-pulse rounded-full bg-warning" />
                          {t("À exécuter", "Due")}
                        </Chip>
                      ) : (
                        <Chip className="text-muted-foreground">
                          {t(
                            `Prochaine exécution ${relativeTime(routine.nextRunAt)}`,
                            `Next ${relativeTime(routine.nextRunAt)}`,
                          )}
                        </Chip>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {/*
                       * Run now is the Test button, and it does real work: the Bot carries out the
                       * instruction in the channel right away. Offered only while the routine is
                       * on, because a paused routine never runs.
                       */}
                      {routine.channel.group ? (
                        <ChooseConversationButton
                          work={{
                            kind: "routine",
                            id: routine.id,
                            agentId: routine.agentId,
                            name: routine.title ?? routine.instruction,
                          }}
                        />
                      ) : (
                        <Button
                          aria-label={t(
                            `Lancer maintenant la tâche programmée ${routineSchedule(routine)}`,
                            `Run the routine scheduled ${routine.schedule} now`,
                          )}
                          disabled={
                            !routine.enabled ||
                            (runNow.isPending &&
                              runNow.variables === routine.id)
                          }
                          onClick={() =>
                            runNow.mutate(routine.id, {
                              onSuccess: () => setHistoryId(routine.id),
                            })
                          }
                          size="sm"
                          title={
                            routine.enabled
                              ? t(
                                  "La lance maintenant, pour de vrai. Le collègue IA fait le travail et publie dans la conversation.",
                                  "Runs it now, for real. The Bot does the work and posts in the conversation.",
                                )
                              : t(
                                  "Cette tâche programmée est en pause. Activez-la d'abord.",
                                  "This routine is paused. Turn it on first.",
                                )
                          }
                          type="button"
                          variant="outline"
                        >
                          <IconPlayerPlay />
                          {t("Lancer maintenant", "Run now")}
                        </Button>
                      )}
                      <Button
                        aria-expanded={historyId === routine.id}
                        aria-label={t(
                          `Historique des exécutions de la tâche programmée ${routineSchedule(routine)}`,
                          `Run history for the routine scheduled ${routine.schedule}`,
                        )}
                        onClick={() =>
                          setHistoryId(
                            historyId === routine.id ? null : routine.id,
                          )
                        }
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        <IconHistory />
                        {t("Historique", "History")}
                      </Button>
                      <Button
                        aria-label={t(
                          `Supprimer la tâche programmée ${routineSchedule(routine)}`,
                          `Delete the routine scheduled ${routine.schedule}`,
                        )}
                        onClick={() => {
                          deleteRoutine.reset();
                          setConfirmingId(routine.id);
                        }}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        <IconTrash />
                        {t("Supprimer", "Delete")}
                      </Button>
                    </div>
                  </ItemFooter>
                  {historyId === routine.id ? (
                    <div className="basis-full border-border border-t pt-2">
                      <RoutineRuns routine={routine} />
                    </div>
                  ) : null}
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      )}

      {/*
       * One dialog for the whole list rather than one per row, keyed by which routine is being
       * confirmed. It names the schedule, not the id or the instruction, because the schedule is
       * the word a person reads first on the row and the one most likely to tell two routines apart
       * at a glance.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirmingId(null);
        }}
        open={confirming !== null}
      >
        {/* The heavier backdrop, forced: opened from a Bot's dialog this stacks over it, and Base
            UI would otherwise render a nested dialog with no backdrop at all. */}
        <DialogContent overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm">
          <DialogHeader>
            <DialogTitle>
              {t(
                `Supprimer « ${confirming ? routineSchedule(confirming) : ""} » ?`,
                `Delete "${confirming?.schedule}"?`,
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Cette tâche programmée s'arrête définitivement. Cette action est irréversible.",
                "This routine stops for good. You can't undo this.",
              )}
            </DialogDescription>
          </DialogHeader>
          {deleteRoutine.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {deleteRoutine.error.message}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirmingId(null)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={deleteRoutine.isPending}
              onClick={() => {
                if (!confirmingId) return;
                deleteRoutine.mutate(confirmingId, {
                  onSuccess: () => setConfirmingId(null),
                });
              }}
              size="sm"
              type="button"
              variant="destructive"
            >
              {deleteRoutine.isPending
                ? t("Suppression…", "Deleting…")
                : t("Supprimer", "Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
