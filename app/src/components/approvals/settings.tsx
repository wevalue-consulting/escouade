import {
  IconChecklist,
  IconEyeCheck,
  IconHandStop,
  IconTerminal2,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  approvalInboxOptions,
  approvalPreferencesMutationOptions,
  createApprovalRuleMutationOptions,
  revokeApprovalRuleMutationOptions,
  ruleCoversBot,
  updateApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { queryClient } from "@/query-client";
import {
  ASK_FIRST_DESCRIPTION,
  ASK_FIRST_TITLE,
  alwaysAsks,
  HANDED_TO_YOU,
} from "./ask-first-copy";
import { HOST_LABELS, LabelSelect, RuleForm, RuleRow } from "./rules";

/**
 * The person's own approval settings: whether their Bots ask before changing things, and the rules
 * that apply to every one of their Bots. Team rules are listed so the person can see them, locked;
 * administrators change them in Admin → Approvals. Rules for a single Bot are on that Bot's page.
 */
export function ApprovalSettings() {
  const inbox = useQuery(approvalInboxOptions());
  const me = useQuery(currentUserQueryOptions()).data;
  // The personal edition has no Admin to point at, and no team for team settings to govern.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  const addRule = useMutation(createApprovalRuleMutationOptions(queryClient));
  const changeRule = useMutation(
    updateApprovalRuleMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeApprovalRuleMutationOptions(queryClient));
  const error =
    inbox.error ?? preferences.error ?? changeRule.error ?? revoke.error;
  if (inbox.isPending && !error) return null;
  const enforced = inbox.data?.team?.enforceAutoReview ?? false;
  const rulesOff = inbox.data?.team?.customRulesEnabled === false;
  const everyBot = (inbox.data?.rules ?? []).filter(
    (rule) => rule.botId === "*",
  );
  /*
   * Rules that name no Bot this person can open — a Bot since deleted, or a name typed where an id
   * belonged. They are still enforced, so they are listed here where they can be removed.
   */
  const reachable = [...(agents.data ?? []), ...(hiddenAgents.data ?? [])];
  const otherBots = (inbox.data?.rules ?? []).filter(
    (rule) =>
      rule.botId !== "*" &&
      (agents.data === undefined ||
        !reachable.some((agent) => ruleCoversBot(rule.botId, agent.id))),
  );
  const teamRules = inbox.data?.teamRules ?? [];
  const canAdd = Boolean(inbox.data?.preferences) && !rulesOff;
  const saved = teamRules.length + everyBot.length;
  // #1175 : ce décompte global ne rattache aucune carte à un fil. Il ne
  // peut pas dépasser les 100 demandes que le serveur lit pour cette page.
  const unavailable = inbox.isSuccess
    ? (inbox.data.gristHistoryUnavailableCount ?? 0)
    : 0;

  return (
    <>
      {error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      {me?.role === "admin" && !personal ? (
        <p className="mt-6 text-muted-foreground text-sm">
          {t(
            "Les paramètres de l'équipe et les demandes de compte partagé sont dans",
            "Team settings and shared account requests are in",
          )}{" "}
          <Link className="underline underline-offset-4" to="/admin/approvals">
            {t("Administration → Validations", "Admin → Approvals")}
          </Link>
          .
        </p>
      ) : null}
      <PageSection
        description={
          /*
           * What asks whatever these settings say (server/src/approvals/policy.ts), in the same words
           * as onboarding's Welcome (ask-first-copy.ts). A Bot's own workspace is left out of what
           * always asks on purpose: deleting a file there is an ordinary change, as the last sentence
           * says. With personal rules turned off, the cards offer only Allow once and Deny, and the
           * first sentence says so (Escouade, #213).
           */
          <>
            {alwaysAsks(rulesOff || inbox.data?.enabled === true)}{" "}
            {t(
              "Ils demandent aussi avant chaque modification ou commande dans un dossier de votre propre ordinateur.",
              "They also ask before every edit or command in a folder on your own computer.",
            )}{" "}
            {HANDED_TO_YOU}{" "}
            {t(
              "Les collègues IA peuvent créer, modifier et supprimer des fichiers dans leur propre espace de travail sans demander, sauf si vos paramètres ou vos règles le prévoient.",
              "Bots can create, edit, and delete files in their own workspace without asking, unless your settings or rules say so.",
            )}
          </>
        }
        title={t("Avant qu'un collègue IA agisse", "Before a Bot acts")}
      >
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconHandStop />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{ASK_FIRST_TITLE}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {ASK_FIRST_DESCRIPTION}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={ASK_FIRST_TITLE}
                checked={inbox.data?.enabled ?? false}
                disabled={inbox.isLoading || preferences.isPending}
                onCheckedChange={(enabled) => preferences.mutate({ enabled })}
              />
            </ItemActions>
          </Item>
          {inbox.data?.preferences ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconEyeCheck />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle id="auto-review-title">
                    {t("Relecture automatique", "Auto-review")}
                  </ItemTitle>
                  <ItemDescription
                    className="line-clamp-none"
                    id="auto-review-description"
                  >
                    {enforced
                      ? t(
                          "L'administrateur l'impose. ",
                          "An admin requires this. ",
                        )
                      : ""}
                    {t(
                      `Avant qu'un collègue IA fasse quelque chose qui pourrait toucher vos comptes ou partager des informations, ${PRODUCT} le compare à votre demande et à vos règles. En cas de doute, il vous demande.`,
                      `Before a Bot does something that could affect your accounts or share information, ${PRODUCT} checks it against your request and your rules. If it can't tell, it asks you.`,
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    // Named by its title alone and described by the sentence beside it, so the name
                    // stays short however long the description grows.
                    aria-describedby="auto-review-description"
                    aria-labelledby="auto-review-title"
                    checked={enforced || inbox.data.preferences.autoReview}
                    disabled={enforced || preferences.isPending}
                    onCheckedChange={(autoReview) =>
                      preferences.mutate({ autoReview })
                    }
                  />
                </ItemActions>
              </Item>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconTerminal2 />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t(
                      "Commandes sur votre ordinateur",
                      "Commands on your computer",
                    )}
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {inbox.data.hostCommands &&
                    inbox.data.hostCommands !==
                      inbox.data.preferences.hostCommands
                      ? t(
                          `L'administrateur limite ce choix à « ${HOST_LABELS[inbox.data.hostCommands]} ». `,
                          `An admin limits this to "${HOST_LABELS[inbox.data.hostCommands]}". `,
                        )
                      : ""}
                    {t(
                      "L'application de bureau Escouade vous montre quand même chaque commande avant qu'elle s'exécute.",
                      "The OpenBot desktop app still shows you each command before it runs.",
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <LabelSelect
                    disabled={preferences.isPending}
                    label={t(
                      "Commandes sur votre ordinateur",
                      "Commands on your computer",
                    )}
                    labels={HOST_LABELS}
                    onChange={(hostCommands) =>
                      preferences.mutate({ hostCommands })
                    }
                    value={inbox.data.preferences.hostCommands}
                  />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <PageSection
        description={
          <>
            {t(
              "La règle applicable la plus stricte l'emporte. Une règle « demander » l'emporte sur une règle « autoriser ».",
              'The strictest matching rule wins. An "ask" rule beats an "allow" rule.',
            )}
            {personal
              ? " "
              : t(
                  " Les règles de l'équipe sont verrouillées. ",
                  " Team rules are locked. ",
                )}
            {t(
              "Les règles pour un seul collègue IA sont sur",
              "Rules for one Bot are on",
            )}{" "}
            <Link className="underline underline-offset-4" to="/bots">
              {t("la page de ce collègue IA", "that Bot's page")}
            </Link>
            .
            {rulesOff
              ? t(
                  " L'administrateur a désactivé les règles personnelles. Les vôtres sont conservées mais ne s'appliquent pas.",
                  " An admin has turned off personal rules. Yours are kept but don't apply.",
                )
              : ""}
          </>
        }
        title={t("Règles pour tous les collègues IA", "Rules for every Bot")}
      >
        {saved === 0 ? (
          <PageEmpty
            icon={IconChecklist}
            title={t("Aucune règle pour l'instant", "No rules yet")}
          />
        ) : null}
        {saved > 0 || canAdd ? (
          <PageRows>
            {teamRules.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled
                  locked
                  onChange={() => {}}
                  onRevoke={() => {}}
                  rule={rule}
                  team
                />
              </Fragment>
            ))}
            {everyBot.map((rule, index) => (
              <Fragment key={rule.id}>
                {teamRules.length + index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
            {canAdd ? (
              <>
                {saved > 0 ? <Separator /> : null}
                <RuleForm
                  botField={false}
                  label={t("Ajouter une règle", "Add a rule")}
                  save={addRule}
                />
              </>
            ) : null}
          </PageRows>
        ) : null}
      </PageSection>
      {agents.data !== undefined && otherBots.length > 0 ? (
        <PageSection
          description={t(
            "Ces règles ne correspondent à aucun collègue IA que vous pouvez ouvrir. Elles s'appliquent quand même à tout collègue IA qu'elles désignent. Retirez celles dont vous ne voulez plus.",
            "These don't match a Bot you can open. They still apply to any Bot they match. Remove the ones you don't want.",
          )}
          title={t("Règles pour d'autres collègues IA", "Rules for other Bots")}
        >
          <PageRows>
            {otherBots.map((rule, index) => (
              <Fragment key={rule.id}>
                {index > 0 ? <Separator /> : null}
                <RuleRow
                  disabled={revoke.isPending || changeRule.isPending}
                  locked={rulesOff}
                  onChange={(behaviour) =>
                    changeRule.mutate({ id: rule.id, behaviour })
                  }
                  onRevoke={() => revoke.mutate(rule.id)}
                  rule={rule}
                />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      {Number.isInteger(unavailable) &&
      unavailable > 0 &&
      unavailable <= 100 ? (
        <PageSection
          title={t("Historique des validations", "Approval history")}
          description={t(
            "Ancienne demande Grist, détails indisponibles",
            "Earlier Grist request, details unavailable",
          )}
        >
          {unavailable > 1 ? (
            <p className="mt-1 text-muted-foreground text-sm">
              {t(
                `${unavailable} demandes concernées`,
                `${unavailable} requests affected`,
              )}
            </p>
          ) : null}
        </PageSection>
      ) : null}
    </>
  );
}
