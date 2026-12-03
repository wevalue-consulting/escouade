import type {
  LearningAutoAssignState,
  LearningProposal,
  LearningRunSummary,
  LearningSettings,
  LearningTarget,
} from "@openbot/shared/learning";
import {
  IconChevronRight,
  IconHistory,
  IconSparkles,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  PeopleProposalsSection,
  SharingRequestsSection,
  WhoApprovesSection,
} from "@/components/admin/controls/people-learning";
import { SkillSharingSection } from "@/components/admin/controls/skill-sharing-section";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { LearnedSkillDialog } from "@/components/learning/learned-skill-dialog";
import { ProposalDialog } from "@/components/learning/proposal-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { intlLocale, plural, t } from "@/lib/i18n";
import { skillTitle } from "@/lib/learning/display";
import {
  reviewLearningProposalMutationOptions,
  startLearningRunMutationOptions,
} from "@/lib/learning/mutations";
import {
  createLearningContainer,
  learnedSkillsQueryOptions,
  learningAutomaticQueryOptions,
  learningDeliveryQueryOptions,
  learningKeys,
  learningOverviewQueryOptions,
  learningProposalQueryOptions,
  learningProposalsQueryOptions,
  learningRunsQueryOptions,
  learningSettingsQueryOptions,
  saveLearningSettings,
} from "@/lib/learning/queries";
import { queryClient as appQueryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/learning")({
  component: LearningPage,
});
const selectClass = "w-full rounded-md border bg-background px-3 py-2 text-sm";

/** What automatic assignment found, in words, or nothing when there is nothing to say. */
function automaticMessage(
  automatic: LearningAutoAssignState | null | undefined,
  settings: LearningSettings,
): string | undefined {
  if (!automatic) return undefined;
  if (
    automatic.state === "assigned" &&
    settings.defaultTarget?.containerId === automatic.containerId
  )
    return t(
      `Escouade a attribué automatiquement le conteneur « ${automatic.containerId} » de ce projet. Vous pouvez le changer ici.`,
      `OpenBot assigned this project's "${automatic.containerId}" container automatically. You can change it here.`,
    );
  if (automatic.state === "absent")
    return t(
      `Ce projet n’a pas encore de conteneur d’apprentissage « ${automatic.containerId} ». Rien n’est collecté.`,
      `This project has no "${automatic.containerId}" Learning container yet. Nothing is collected.`,
    );
  if (automatic.state === "not_entitled")
    return t(
      "L’offre de ce projet n’inclut pas l’apprentissage. Aucun conteneur n’a été attribué.",
      "This project's plan doesn't include Learning. No container was assigned.",
    );
  if (automatic.state === "learning_off")
    return t(
      "L’apprentissage est désactivé côté serveur. Rien n’est collecté tant qu’il n’y est pas activé.",
      "Learning is switched off in the backend. Nothing is collected until it's turned on there.",
    );
  if (automatic.state === "unavailable")
    return t(
      "Impossible de joindre le serveur pour trouver le conteneur d’apprentissage de ce projet. Escouade réessaiera.",
      "Couldn't reach the backend to find this project's Learning container. OpenBot will try again.",
    );
  return undefined;
}

function TargetFields({
  target,
  onChange,
  label,
}: {
  target: LearningTarget | null;
  onChange: (target: LearningTarget | null) => void;
  label: string;
}) {
  const fieldId = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-container`}>
        {t(`Identifiant du conteneur (${label})`, `${label} container ID`)}
        <Input
          id={`${fieldId}-container`}
          aria-label={t(
            `Identifiant du conteneur (${label})`,
            `${label} container ID`,
          )}
          value={target?.containerId ?? ""}
          maxLength={64}
          placeholder="support-learning"
          onChange={(event) =>
            onChange(
              event.target.value
                ? { ...target, containerId: event.target.value }
                : null,
            )
          }
        />
      </label>
      <label className="grid gap-2 text-sm" htmlFor={`${fieldId}-revision`}>
        {t("Version exacte (facultatif)", "Exact revision (optional)")}
        <Input
          id={`${fieldId}-revision`}
          aria-label={t(`Version (${label})`, `${label} revision`)}
          value={target?.revision ?? ""}
          disabled={!target}
          placeholder={t("Dernière version publiée", "Latest published")}
          maxLength={256}
          onChange={(event) => {
            if (target)
              onChange({
                containerId: target.containerId,
                ...(event.target.value ? { revision: event.target.value } : {}),
              });
          }}
        />
      </label>
    </div>
  );
}

/**
 * The missing container, and how it gets made: a button when this deployment holds a credential that
 * can create it, and always the exact steps for an operator, since the runtime key cannot.
 */
function ContainerSetup({
  automatic,
}: {
  automatic: Extract<LearningAutoAssignState, { state: "absent" }>;
}) {
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: createLearningContainer,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.automatic, next);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      {automatic.canCreate && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            disabled={create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending
              ? t("Création…", "Creating…")
              : t(
                  `Créer le conteneur ${automatic.containerId}`,
                  `Create the ${automatic.containerId} container`,
                )}
          </Button>
          <span className="text-muted-foreground">
            {t(
              "Utilise les identifiants serveur de ce déploiement.",
              "Uses this deployment's backend credentials.",
            )}
          </span>
        </div>
      )}
      {(create.error || automatic.createError) && (
        <p role="alert" className="text-destructive">
          {create.error?.message ?? automatic.createError}
        </p>
      )}
      {automatic.instructions && (
        <p>
          <span className="font-medium">
            {t("Pour le créer : ", "To create it: ")}
          </span>
          {automatic.instructions}
        </p>
      )}
    </div>
  );
}

/**
 * Who approves is saved from its own dialog. A Participation draft copied the
 * whole object earlier, so sending those two keys back would overwrite a
 * newer choice; PUT /settings keeps the stored value when they are omitted.
 */
function withoutReviewKeys(settings: LearningSettings): LearningSettings {
  const { personalReview: _review, autoApprove: _auto, ...rest } = settings;
  return rest;
}

export function LearningPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery(learningSettingsQueryOptions());
  const automatic = useQuery(learningAutomaticQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const roster = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const [draft, setDraft] = useState<LearningSettings | null>(null);
  const [selected, setSelected] = useState("");
  const [saved, setSaved] = useState(false);
  const overview = useQuery(
    learningOverviewQueryOptions(selected || undefined),
  );
  const delivery = useQuery(learningDeliveryQueryOptions(selected));
  const settings = draft ?? settingsQuery.data;
  // About what is saved, so it steps aside while an edit is in progress.
  const automaticNote =
    settingsQuery.data && !draft
      ? automaticMessage(automatic.data, settingsQuery.data)
      : undefined;
  const save = useMutation({
    mutationFn: saveLearningSettings,
    onSuccess: async (next) => {
      queryClient.setQueryData(learningKeys.settings, next);
      setDraft(null);
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: learningKeys.all });
    },
  });
  function change(next: LearningSettings) {
    setDraft(next);
    setSaved(false);
    save.reset();
  }
  const botIds = [
    ...new Set([
      ...roster.map((agent) => agent.id),
      ...Object.keys(settings?.agents ?? {}),
    ]),
  ];
  const nameFor = (id: string) =>
    roster.find((agent) => agent.id === id)?.name ?? id;
  const snapshot = overview.data;

  return (
    <PageShell
      title={t("Apprentissage automatique", "Automatic learning")}
      description={t(
        "Apprenez des conversations terminées, examinez les compétences proposées par Escouade, et donnez les compétences publiées aux collègues IA.",
        "Learn from finished conversations, review the skills OpenBot proposes, and give published skills to Bots.",
      )}
    >
      <PageSection
        title={t("Participation", "Participation")}
        description={t(
          "Un changement de conteneur s’applique aux nouvelles conversations. Les conversations existantes gardent leur premier conteneur. Les conteneurs doivent déjà exister dans le même projet. Tant que vous n’enregistrez pas ici, Escouade utilise le conteneur openbot de ce projet.",
          "Container changes apply to new conversations. Existing ones keep their first container. Containers must already exist in the same project. Until you save here, OpenBot uses that project's openbot container.",
        )}
      >
        {settingsQuery.isPending && (
          <p role="status">
            {t(
              "Chargement des paramètres d’apprentissage…",
              "Loading Learning settings…",
            )}
          </p>
        )}
        {settingsQuery.error && (
          <p role="alert" className="text-destructive">
            {settingsQuery.error.message}
          </p>
        )}
        {settings && (
          <form
            className="grid gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              save.mutate(withoutReviewKeys(settings));
            }}
          >
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(event) =>
                  change({ ...settings, enabled: event.target.checked })
                }
              />
              {t(
                "Activer l’apprentissage automatique et la distribution des compétences",
                "Turn on automatic learning and skill delivery",
              )}
            </label>
            <TargetFields
              label={t("Par défaut", "Default")}
              target={settings.defaultTarget}
              onChange={(defaultTarget) =>
                change({ ...settings, defaultTarget })
              }
            />
            {automaticNote && (
              <p role="status" className="text-sm">
                {automaticNote}
              </p>
            )}
            {!draft && automatic.data?.state === "absent" && (
              <ContainerSetup automatic={automatic.data} />
            )}
            <p className="text-muted-foreground text-sm">
              {t(
                "Sans réglage par défaut, les collègues IA sans conteneur propre sont exclus. Un identifiant compte de 1 à 64 lettres minuscules, chiffres et tirets simples. Laissez la version vide pour utiliser les dernières compétences publiées.",
                "With no default, Bots without their own container are left out. IDs are 1 to 64 lowercase letters, numbers and single hyphens. Leave revision empty to use the latest published skills.",
              )}
            </p>
            <fieldset className="grid gap-4">
              <legend className="mb-3 font-medium">
                {t("Participation par collègue IA", "Per-Bot participation")}
              </legend>
              {(agents.error || hiddenAgents.error) && (
                <p role="alert" className="text-destructive">
                  {t(
                    "Impossible de charger la liste des collègues IA. Les paramètres enregistrés pour chacun sont ci-dessous.",
                    "Couldn't load the Bot list. Saved settings for each Bot are below.",
                  )}
                </p>
              )}
              {botIds.map((id) => {
                const override = settings.agents[id];
                const mode = !Object.hasOwn(settings.agents, id)
                  ? "inherit"
                  : override === null
                    ? "exclude"
                    : "container";
                return (
                  <div key={id} className="grid gap-3 rounded-lg border p-4">
                    <label className="grid gap-2 text-sm font-medium">
                      {nameFor(id)}
                      <select
                        className={selectClass}
                        aria-label={t(
                          `Participation de ${nameFor(id)}`,
                          `${nameFor(id)} participation`,
                        )}
                        value={mode}
                        onChange={(event) => {
                          const mappings = { ...settings.agents };
                          if (event.target.value === "inherit")
                            delete mappings[id];
                          else
                            mappings[id] =
                              event.target.value === "exclude"
                                ? null
                                : {
                                    containerId:
                                      settings.defaultTarget?.containerId ?? "",
                                  };
                          change({ ...settings, agents: mappings });
                        }}
                      >
                        <option value="inherit">
                          {t(
                            "Utiliser le réglage par défaut du déploiement",
                            "Use deployment default",
                          )}
                        </option>
                        <option value="exclude">
                          {t(
                            "Exclure de l’apprentissage",
                            "Leave out of Learning",
                          )}
                        </option>
                        <option value="container">
                          {t(
                            "Utiliser un conteneur précis",
                            "Use a specific container",
                          )}
                        </option>
                      </select>
                    </label>
                    {mode === "container" && (
                      <TargetFields
                        label={nameFor(id)}
                        target={override ?? null}
                        onChange={(target) =>
                          change({
                            ...settings,
                            agents: {
                              ...settings.agents,
                              [id]: target ?? { containerId: "" },
                            },
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
            </fieldset>
            <div className="flex items-center justify-end gap-3">
              {saved && (
                <p role="status" className="text-sm">
                  {t("Paramètres enregistrés.", "Settings saved.")}
                </p>
              )}
              <Button type="submit" disabled={save.isPending}>
                {save.isPending
                  ? t("Enregistrement…", "Saving…")
                  : t(
                      "Enregistrer les paramètres d’apprentissage",
                      "Save Learning settings",
                    )}
              </Button>
            </div>
            {save.error && (
              <p role="alert" className="text-destructive">
                {save.error.message}
              </p>
            )}
          </form>
        )}
      </PageSection>
      <PageSection
        title={t("Examiner et publier", "Review and publish")}
        description={t(
          "Escouade étudie les conversations terminées et propose des compétences. Examinez-les et publiez-les ci-dessous. Les collègues IA n’utilisent que les compétences publiées.",
          "OpenBot studies finished conversations and proposes skills. Review and publish them below. Bots only use published skills.",
        )}
      >
        <div className="grid gap-4">
          <label className="grid gap-2 text-sm">
            {t("Afficher le conteneur de", "Show the container for")}
            <select
              className={selectClass}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">
                {t("Réglage par défaut du déploiement", "Deployment default")}
              </option>
              {botIds.map((id) => (
                <option key={id} value={id}>
                  {nameFor(id)}
                </option>
              ))}
            </select>
          </label>
          {overview.isPending && (
            <p role="status">
              {t("Interrogation du serveur…", "Checking the backend…")}
            </p>
          )}
          {overview.error && (
            <p role="alert" className="text-destructive">
              {overview.error.message}
            </p>
          )}
          {snapshot && (
            <>
              <p className="text-sm">
                {snapshot.configuration === "configured"
                  ? `${snapshot.container?.name} (${snapshot.container?.id})`
                  : snapshot.configuration === "invalid"
                    ? t(
                        "Le conteneur choisi ou son instrumentation n’est pas disponible.",
                        "The selected container or its instrumentation isn't available.",
                      )
                    : snapshot.configuration === "selection_required"
                      ? t(
                          "Choisissez un collègue IA, ou définissez un conteneur par défaut.",
                          "Choose a Bot, or set a default container.",
                        )
                      : t(
                          "Aucun conteneur d’apprentissage n’est attribué.",
                          "No Learning container is assigned.",
                        )}
              </p>
              {snapshot.modelProblem && (
                <p role="alert" className="text-destructive text-sm">
                  {snapshot.modelProblem}
                </p>
              )}
              <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
                {(
                  [
                    [
                      t("Conversations prêtes", "Threads ready"),
                      snapshot.pendingThreadCount,
                    ],
                    [
                      t("Propositions à examiner", "Candidates to review"),
                      snapshot.pendingCandidateCount,
                    ],
                    [
                      t("Compétences publiées", "Published skills"),
                      snapshot.publishedSkillCount,
                    ],
                    [t("Enseignements", "Insights"), snapshot.insightCount],
                  ] as const
                ).map(([label, count]) =>
                  // An older Intelligence with no dashboard does not count these for a project key.
                  count === null ? null : (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-semibold text-xl">{count}</dd>
                    </div>
                  ),
                )}
              </dl>
              <p className="text-sm">
                {snapshot.hasActiveRun
                  ? t("Une analyse est en cours.", "An analysis is running.")
                  : snapshot.latestRunStatus
                    ? t(
                        `Dernière analyse : ${snapshot.latestRunStatus}.`,
                        `Latest analysis: ${snapshot.latestRunStatus}.`,
                      )
                    : t(
                        "Aucune analyse n’a encore eu lieu.",
                        "No analysis has run yet.",
                      )}
              </p>
              {/* Links into Intelligence's dashboard, where there is one to link to. */}
              {(snapshot.links.learning || snapshot.links.candidates) && (
                <div className="flex flex-wrap gap-4 text-sm underline">
                  {snapshot.links.learning && (
                    <a
                      href={snapshot.links.learning}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t(
                        "Gérer l’apprentissage dans le tableau de bord du serveur",
                        "Manage Learning in the backend dashboard",
                      )}
                    </a>
                  )}
                  {snapshot.links.candidates && (
                    <a
                      href={snapshot.links.candidates}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t(
                        "Examiner les compétences proposées",
                        "Review skill candidates",
                      )}
                    </a>
                  )}
                </div>
              )}
            </>
          )}
          {selected && (
            <div className="grid gap-2 rounded-lg border p-4 text-sm">
              <h3 className="font-medium">
                {t("Distribution des compétences", "Skill delivery")}
              </h3>
              {delivery.isPending ? (
                <p>
                  {t("Vérification de la distribution…", "Checking delivery…")}
                </p>
              ) : delivery.error ? (
                <p role="alert">{delivery.error.message}</p>
              ) : (
                delivery.data && (
                  <>
                    <p>
                      {!delivery.data.configured
                        ? t(
                            "La distribution est désactivée pour ce collègue IA.",
                            "Delivery is off for this Bot.",
                          )
                        : !delivery.data.initialized
                          ? t(
                              "En attente du premier instantané vérifié des compétences.",
                              "Waiting for the first verified skill snapshot.",
                            )
                          : delivery.data.stale
                            ? t(
                                "Utilisation du dernier instantané vérifié. Une mise à jour est en attente.",
                                "Using the last verified snapshot. A refresh is pending.",
                              )
                            : t(
                                "Un instantané vérifié est disponible.",
                                "A verified snapshot is available.",
                              )}
                    </p>
                    {delivery.data.revision && (
                      <p>
                        {t("Version chargée : ", "Loaded revision: ")}
                        {delivery.data.revision}
                      </p>
                    )}
                    {delivery.data.lastCheckedAt && (
                      <p>
                        {t("Dernière vérification : ", "Last checked: ")}
                        {new Date(delivery.data.lastCheckedAt).toLocaleString(
                          intlLocale(),
                        )}
                      </p>
                    )}
                    {delivery.data.error && (
                      <p role="alert">{delivery.data.error.message}</p>
                    )}
                  </>
                )
              )}
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={overview.isFetching || delivery.isFetching}
            onClick={() => {
              void overview.refetch();
              if (selected) void delivery.refetch();
              // The sections below read the same container, and a run only moves on when read again.
              for (const key of [
                learningKeys.proposals(selected || undefined),
                learningKeys.runs(selected || undefined),
                learningKeys.skills(selected || undefined),
              ])
                void queryClient.invalidateQueries({ queryKey: key });
            }}
          >
            {t("Actualiser l’état", "Refresh status")}
          </Button>
          <p className="text-muted-foreground text-sm">
            {t(
              "Escouade garde les identifiants du projet sur le serveur. Désactiver l’apprentissage ici conserve les paramètres et les attributions des conversations. Les planifications restent côté serveur.",
              "OpenBot keeps project credentials on the server. Turning Learning off here keeps settings and conversation assignments. Schedules stay in the backend.",
            )}
          </p>
        </div>
      </PageSection>
      <ProposedSkills agentId={selected || undefined} />
      <AnalysisRuns agentId={selected || undefined} />
      <PublishedSkills agentId={selected || undefined} />
      <WhoApprovesSection />
      <PeopleProposalsSection />
      <SharingRequestsSection />
      <SkillSharingSection />
    </PageShell>
  );
}

const STATUS: Record<LearningProposal["status"], string> = {
  pending_review: t("À examiner", "To review"),
  approved: t("Publiée", "Published"),
  rejected: t("Refusée", "Rejected"),
};

/**
 * The skills Intelligence proposed for the container shown above, to approve (which publishes it to
 * that container's Bots) or reject, and Learn now. Here because a bundled Intelligence has no
 * dashboard of its own to do it in.
 */
function ProposedSkills({ agentId }: { agentId?: string }) {
  const proposals = useQuery(learningProposalsQueryOptions(agentId));
  const learnNow = useMutation(startLearningRunMutationOptions(appQueryClient));
  const review = useMutation(
    reviewLearningProposalMutationOptions(appQueryClient),
  );
  const [open, setOpen] = useState<string | null>(null);
  const containerId = proposals.data?.containerId ?? null;
  return (
    <PageSection
      title={t("Compétences proposées", "Proposed skills")}
      description={t(
        "Validez une compétence pour la publier auprès des collègues IA qui utilisent ce conteneur. Chaque décision est inscrite au registre.",
        "Approve a skill to publish it to the Bots that use this container. Each decision is recorded in the audit log.",
      )}
      action={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!containerId || learnNow.isPending}
          onClick={() => learnNow.mutate(agentId)}
        >
          {learnNow.isPending
            ? t("Démarrage…", "Starting…")
            : t("Apprendre maintenant", "Learn now")}
        </Button>
      }
    >
      {learnNow.isSuccess && (
        <p role="status" className="mt-4 text-sm">
          {t(
            "Apprentissage lancé. Les nouvelles compétences apparaîtront ici à la fin.",
            "Learning started. New skills appear here when it finishes.",
          )}
        </p>
      )}
      {learnNow.error && (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {learnNow.error.message}
        </p>
      )}
      {proposals.isPending ? null : proposals.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {proposals.error.message}
        </p>
      ) : !containerId ? (
        <PageEmpty
          icon={IconSparkles}
          title={t("Aucun conteneur", "No container")}
        >
          {t(
            "Choisissez un conteneur sous Participation pour voir les compétences qu’Escouade propose pour lui.",
            "Choose a container under Participation to see the skills OpenBot proposes for it.",
          )}
        </PageEmpty>
      ) : proposals.data.proposals.length === 0 ? (
        <PageEmpty
          icon={IconSparkles}
          title={t(
            "Aucune compétence proposée pour l’instant",
            "No proposed skills yet",
          )}
        >
          {t(
            "Escouade propose des compétences après avoir appris des conversations terminées. « Apprendre maintenant » lance l’apprentissage.",
            "OpenBot proposes skills once it has learned from finished conversations. Learn now starts it.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {proposals.data.proposals.map((proposal, index) => (
            <Fragment key={proposal.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(proposal.id)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(proposal.title, proposal.description)}
                  </ItemTitle>
                  <ItemDescription>{proposal.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">
                    {STATUS[proposal.status]}
                  </span>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {open && (
        <ProposalDialog
          decided={review.data?.status}
          deciding={review.isPending}
          error={review.error}
          load={learningProposalQueryOptions(open, agentId)}
          onClose={() => {
            setOpen(null);
            review.reset();
          }}
          onDecide={(decision) =>
            review.mutate({
              proposalId: open,
              decision,
              ...(agentId ? { agentId } : {}),
            })
          }
        />
      )}
    </PageSection>
  );
}

const RUN_STATUS: Record<LearningRunSummary["status"], string> = {
  queued: t("En attente", "Queued"),
  freezing: t("Démarrage", "Starting"),
  batching: t("Analyse", "Analyzing"),
  reducing: t("Analyse", "Analyzing"),
  finalizing: t("Finalisation", "Finishing"),
  succeeded: t("Terminée", "Finished"),
  failed: t("Échec", "Failed"),
};

const FAILURES: Record<string, string> = {
  LEARNING_MODEL_NOT_CONFIGURED: t(
    "Le serveur n’a pas encore de modèle configuré pour l’apprentissage.",
    "The backend has no model set up for Learning yet.",
  ),
  LEARNING_NOT_ENABLED: t(
    "L’apprentissage n’est pas activé côté serveur.",
    "Learning isn't turned on in the backend.",
  ),
  LEARNING_CONTAINER_NOT_FOUND: t(
    "Le serveur n’a plus ce conteneur.",
    "The backend no longer has this container.",
  ),
};

/** What an admin reads for a failed run. The code itself stays in the row's title. */
function failureSentence(code: string | null): string {
  return (
    (code && FAILURES[code]) || t("L’analyse a échoué.", "The run failed.")
  );
}

const RUN_POLL_MS = 10_000;

/** Re-read the runs every few seconds while one is still going, so Queued does not outlive the run. */
export function runPollInterval(
  runs: Pick<LearningRunSummary, "status">[] | undefined,
): number | false {
  return runs?.some(
    (run) => run.status !== "succeeded" && run.status !== "failed",
  )
    ? RUN_POLL_MS
    : false;
}

/** One line saying how many skills and insights a run produced, for the counts it has. */
function runCounts(run: LearningRunSummary): string | null {
  const counts = [
    run.proposals !== null
      ? t(
          `${run.proposals} ${plural(run.proposals, "proposée", "proposées")}`,
          `${run.proposals} proposed`,
        )
      : null,
    run.insights !== null
      ? t(
          `${run.insights} ${plural(run.insights, "enseignement", "enseignements")}`,
          `${run.insights} insights`,
        )
      : null,
  ].filter((count) => count !== null);
  return counts.length > 0 ? counts.join(", ") : null;
}

/** The times a run started and finished, as the reader's local time. */
function runTimes(run: LearningRunSummary): string | null {
  const times = [
    run.startedAt
      ? t(
          `Lancée le ${new Date(run.startedAt).toLocaleString(intlLocale())}`,
          `Started ${new Date(run.startedAt).toLocaleString()}`,
        )
      : null,
    run.completedAt
      ? t(
          `Terminée le ${new Date(run.completedAt).toLocaleString(intlLocale())}`,
          `Finished ${new Date(run.completedAt).toLocaleString()}`,
        )
      : null,
  ].filter((time) => time !== null);
  return times.length > 0 ? times.join(". ") : null;
}

/** The analysis runs of the container shown above, newest first, so no dashboard is needed to see one fail. */
function AnalysisRuns({ agentId }: { agentId?: string }) {
  const runs = useQuery({
    ...learningRunsQueryOptions(agentId),
    refetchInterval: (query) => runPollInterval(query.state.data?.runs),
  });
  return (
    <PageSection
      title={t("Analyses", "Analysis runs")}
      description={t(
        "Chaque analyse parcourt les conversations terminées et propose des compétences.",
        "Each run looks at finished conversations and proposes skills.",
      )}
    >
      {runs.isPending ? null : runs.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {runs.error.message}
        </p>
      ) : !runs.data.containerId ? (
        <PageEmpty
          icon={IconHistory}
          title={t("Aucun conteneur", "No container")}
        >
          {t(
            "Choisissez un conteneur sous Participation pour voir ses analyses.",
            "Choose a container under Participation to see its analysis runs.",
          )}
        </PageEmpty>
      ) : runs.data.runs.length === 0 ? (
        <PageEmpty
          icon={IconHistory}
          title={t("Aucune analyse pour l’instant", "No analysis runs yet")}
        >
          {t(
            "Une analyse apparaît ici dès que l’apprentissage a analysé des conversations.",
            "A run appears here once Learning has analyzed conversations.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {runs.data.runs.map((run, index) => (
            <Fragment key={run.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconHistory />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {RUN_STATUS[run.status]} ·{" "}
                    {run.trigger === "manual"
                      ? t("Manuelle", "Manual")
                      : t("Automatique", "Automatic")}
                  </ItemTitle>
                  {[runTimes(run), runCounts(run)]
                    .filter((line) => line !== null)
                    .map((line) => (
                      <ItemDescription key={line}>{line}</ItemDescription>
                    ))}
                  {run.status === "failed" ? (
                    <ItemDescription title={run.failureCode ?? undefined}>
                      {failureSentence(run.failureCode)}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** The skills published in the container shown above, each opening to its files. */
function PublishedSkills({ agentId }: { agentId?: string }) {
  const skills = useQuery(learnedSkillsQueryOptions(agentId));
  const [open, setOpen] = useState<string | null>(null);
  return (
    <PageSection
      title={t("Compétences publiées", "Published skills")}
      description={t(
        "Les collègues IA de ce conteneur utilisent ces compétences. Ouvrez-en une pour la lire.",
        "Bots on this container use these skills. Open one to read it.",
      )}
    >
      {skills.isPending ? null : skills.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {skills.error.message}
        </p>
      ) : !skills.data.containerId ? (
        <PageEmpty
          icon={IconSparkles}
          title={t("Aucun conteneur", "No container")}
        >
          {t(
            "Choisissez un conteneur sous Participation pour voir ses compétences publiées.",
            "Choose a container under Participation to see its published skills.",
          )}
        </PageEmpty>
      ) : skills.data.skills.length === 0 ? (
        <PageEmpty
          icon={IconSparkles}
          title={t(
            "Aucune compétence publiée pour l’instant",
            "No published skills yet",
          )}
        >
          {t(
            "Les compétences que vous validez ci-dessus apparaissent ici.",
            "Skills you approve above appear here.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {skills.data.skills.map((skill, index) => (
            <Fragment key={skill.name}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <button onClick={() => setOpen(skill.name)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {skillTitle(skill.name, skill.description)}
                  </ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <LearnedSkillDialog
        name={open}
        title={(() => {
          // The title its row showed.
          const shown = skills.data?.skills.find(
            (skill) => skill.name === open,
          );
          return shown ? skillTitle(shown.name, shown.description) : undefined;
        })()}
        onClose={() => setOpen(null)}
        source={{ kind: "admin", agentId }}
      />
    </PageSection>
  );
}
