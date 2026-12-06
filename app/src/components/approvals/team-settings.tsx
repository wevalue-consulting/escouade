import { DEFAULT_ACTION_KIND_POLICY } from "@openbot/shared/standing-rule";
import {
  IconChecklist,
  IconChevronRight,
  IconCreditCard,
  IconEyeCheck,
  IconKey,
  IconLock,
  IconNotes,
  IconSend,
  IconShare,
  IconSparkles,
  IconSpeakerphone,
  IconTerminal2,
  IconTrash,
  IconUserCog,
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
import {
  type ActionKind,
  type ActionKindPolicy,
  approvalInboxOptions,
  createTeamApprovalRuleMutationOptions,
  revokeTeamApprovalRuleMutationOptions,
  teamApprovalSettingsMutationOptions,
  updateTeamApprovalRuleMutationOptions,
} from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { reviewerGuidanceQueryOptions } from "@/lib/reviewer-guidance/queries";
import { queryClient } from "@/query-client";
import { HOST_LABELS, LabelSelect, RuleForm, RuleRow } from "./rules";
import { SharedUseRequests } from "./shared-use-requests";

/** The kinds of action Bots ask about by name, in the order members meet them. */
const ACTION_KIND_ROWS: {
  kind: ActionKind;
  title: string;
  icon: typeof IconSend;
}[] = [
  {
    kind: "sending",
    title: t("Envoyer à d'autres personnes", "Sending to other people"),
    icon: IconSend,
  },
  { kind: "deleting", title: t("Supprimer", "Deleting"), icon: IconTrash },
  { kind: "sharing", title: t("Partager", "Sharing"), icon: IconShare },
  {
    kind: "publishing",
    title: t("Publier et diffuser", "Posting and publishing"),
    icon: IconSpeakerphone,
  },
  {
    kind: "payments",
    title: t("Payer et acheter", "Paying and buying"),
    icon: IconCreditCard,
  },
  {
    kind: "security_settings",
    title: t(
      "Paramètres de sécurité et d'accès",
      "Security and access settings",
    ),
    icon: IconLock,
  },
  {
    kind: "credentials",
    title: t(
      "Mots de passe et identifiants de connexion",
      "Passwords and sign-in details",
    ),
    icon: IconKey,
  },
];

/**
 * What members can do about one kind of action. Escouade (#177) : « Demander à chaque fois » tant que
 * l'administrateur n'a rien choisi (`DEFAULT_ACTION_KIND_POLICY`), et l'écran le dit.
 */
const ACTION_KIND_LABELS: Record<ActionKindPolicy, string> = {
  open: t("Les membres choisissent", "Members choose"),
  ask: t("Demander à chaque fois (par défaut)", "Ask every time (default)"),
  hand_off: t("Les membres le font eux-mêmes", "Members do it themselves"),
};

/**
 * What every member's Bots must do, set by an administrator: the team-wide controls, the rules that
 * apply to everyone, and requests to use a shared account. Members read the team rules, locked, in
 * Settings → Approvals.
 */
export function TeamApprovalSettings() {
  const inbox = useQuery(approvalInboxOptions());
  const guidance = useQuery(reviewerGuidanceQueryOptions());
  const team = useMutation(teamApprovalSettingsMutationOptions(queryClient));
  const addTeamRule = useMutation(
    createTeamApprovalRuleMutationOptions(queryClient),
  );
  const changeTeamRule = useMutation(
    updateTeamApprovalRuleMutationOptions(queryClient),
  );
  const revokeTeam = useMutation(
    revokeTeamApprovalRuleMutationOptions(queryClient),
  );
  const error =
    inbox.error ?? team.error ?? changeTeamRule.error ?? revokeTeam.error;
  if (inbox.isPending && !error) return null;
  const settings = inbox.data?.team;
  const teamRules = inbox.data?.teamRules ?? [];

  return (
    <>
      {error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      {settings ? (
        <PageSection title={t("Paramètres de l'équipe", "Team settings")}>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconEyeCheck />
              </ItemMedia>
              <ItemContent>
                <ItemTitle id="enforce-auto-review-title">
                  {t(
                    "Imposer la relecture automatique à tous",
                    "Require auto-review for everyone",
                  )}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="enforce-auto-review-title"
                  checked={settings.enforceAutoReview}
                  disabled={team.isPending}
                  onCheckedChange={(enforceAutoReview) =>
                    team.mutate({ enforceAutoReview })
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item render={<Link to="/admin/approvals/guidance" />} size="sm">
              <ItemMedia variant="icon">
                <IconNotes />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t(
                    "Consignes de la relecture automatique",
                    "Guidance for auto-review",
                  )}
                </ItemTitle>
                <ItemDescription>
                  {guidance.isPending
                    ? null
                    : guidance.error
                      ? t(
                          "Impossible de charger les consignes.",
                          "Couldn't load the guidance.",
                        )
                      : (guidance.data ??
                        t(
                          "Aucune. Indiquez au relecteur les cas où votre organisation a besoin d'une personne.",
                          "None. Tell the reviewer what your organization needs a person for.",
                        ))}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconUserCog />
              </ItemMedia>
              <ItemContent>
                <ItemTitle id="custom-rules-title">
                  {t(
                    "Permettre aux membres de définir des règles personnelles",
                    "Let members set personal rules",
                  )}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-labelledby="custom-rules-title"
                  checked={settings.customRulesEnabled}
                  disabled={team.isPending}
                  onCheckedChange={(customRulesEnabled) =>
                    team.mutate({ customRulesEnabled })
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
                    "Commandes sur les ordinateurs des membres, au maximum",
                    "Commands on members' computers, at most",
                  )}
                </ItemTitle>
                <ItemDescription>
                  {t(
                    "Le paramètre plus strict d'un membre s'applique toujours.",
                    "A member's own stricter setting still applies.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <LabelSelect
                  disabled={team.isPending}
                  label={t(
                    "Commandes sur les ordinateurs des membres, au maximum",
                    "Commands on members' computers, at most",
                  )}
                  labels={HOST_LABELS}
                  onChange={(hostCommandsCap) =>
                    team.mutate({ hostCommandsCap })
                  }
                  value={settings.hostCommandsCap}
                />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
      {settings ? (
        <PageSection
          description={
            /*
             * Escouade (#213) : règles personnelles désactivées, aucune réponse durable d'un membre ne
             * compte, et la carte n'offre que « Autoriser une fois » et « Refuser » sous « Les membres
             * choisissent » aussi (#169). La description ne promet plus les trois réponses.
             */
            settings.customRulesEnabled
              ? t(
                  "Les collègues IA demandent avant ces actions. Par défaut, chacune demande à chaque fois : la carte ne laisse que « Autoriser une fois » et « Refuser ». Avec « Les membres choisissent », un membre peut aussi autoriser une action pour une conversation, ou toujours.",
                  "Bots ask before these. By default, each asks every time: the card leaves only Allow once and Deny. With Members choose, a member can also allow one for a conversation, or always.",
                )
              : t(
                  "Les collègues IA demandent avant ces actions. Les règles personnelles sont désactivées : avec « Les membres choisissent », comme avec « Demander à chaque fois », un membre ne peut qu'autoriser une fois ou refuser.",
                  "Bots ask before these. Personal rules are turned off: with Members choose, as with Ask every time, a member can only allow once or deny.",
                )
          }
          title={t("Actions soumises à validation", "Actions that ask first")}
        >
          <PageRows>
            {ACTION_KIND_ROWS.map(({ kind, title, icon: Icon }, index) => (
              <Fragment key={kind}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <Icon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{title}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <LabelSelect
                      disabled={team.isPending}
                      label={title}
                      labels={ACTION_KIND_LABELS}
                      onChange={(policy) =>
                        team.mutate({ actionKinds: { [kind]: policy } })
                      }
                      value={
                        settings.actionKinds?.[kind] ??
                        DEFAULT_ACTION_KIND_POLICY
                      }
                    />
                  </ItemActions>
                </Item>
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        description={t(
          "Elles s'appliquent aux collègues IA de tous les membres. Les membres ne peuvent pas les modifier.",
          "These apply to every member's Bots. Members can't change them.",
        )}
        title={t("Règles de l'équipe", "Team rules")}
      >
        {teamRules.length === 0 ? (
          <PageEmpty
            icon={IconChecklist}
            title={t("Aucune règle d'équipe", "No team rules")}
          />
        ) : null}
        <PageRows>
          {teamRules.map((rule) => (
            <Fragment key={rule.id}>
              <RuleRow
                disabled={revokeTeam.isPending || changeTeamRule.isPending}
                onChange={(behaviour) =>
                  changeTeamRule.mutate({ id: rule.id, behaviour })
                }
                onRevoke={() => revokeTeam.mutate(rule.id)}
                rule={rule}
                team
              />
              <Separator />
            </Fragment>
          ))}
          <Item render={<Link to="/admin/approvals/describe" />} size="sm">
            <ItemMedia variant="icon">
              <IconSparkles />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {t("Décrire en quelques mots", "Describe it in words")}
              </ItemTitle>
              <ItemDescription>
                {t(
                  "Dites ce que les collègues IA doivent faire, et votre modèle rédige les règles.",
                  "Say what Bots should do, and your model writes the rules.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
          <Separator />
          <RuleForm
            label={t("Ajouter une règle d'équipe", "Add a team rule")}
            save={addTeamRule}
          />
        </PageRows>
      </PageSection>
      <SharedUseRequests />
    </>
  );
}
