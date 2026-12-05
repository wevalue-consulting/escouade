import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconBolt,
  IconLock,
  IconPackage,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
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
import { handoffRoster } from "@/lib/agents/handoff-roster";
import {
  setHandoffGrantMutationOptions,
  setTeamLeadMutationOptions,
} from "@/lib/agents/mutations";
import {
  agentHandoffQueryOptions,
  agentListQueryOptions,
  type TeamLead,
} from "@/lib/agents/queries";
import { t } from "@/lib/i18n";
import { agentPluginsQueryOptions } from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";

/**
 * Which Bots this one may hand work to.
 *
 * On the Bot's own screen rather than in the connector catalogue: a catalogue entry has a fixed list
 * of tools somebody else maintains, and the Bots a deployment has are whatever was made here. It is
 * also the question a person asks while looking at a Bot, not while looking at a vendor.
 *
 * DIRECTIONAL, and said so on the screen, because the pair is the one thing about this that is easy
 * to get backwards: this is who this Bot may ask, not who may ask it.
 *
 * One row per candidate, with a Switch: the grant is one boolean that takes effect when switched,
 * which is exactly the row kind a Switch means everywhere else in this app. A whole page section of
 * its own, and nothing at all when there is nothing to say to somebody who cannot change it.
 *
 * Escouade (#81, spec 01 §1) : la même section porte le marqueur de chef d'équipe, en tête, et
 * s'intitule « Son équipe » quand le collègue l'est : l'équipe d'un chef d'équipe est la liste de ses
 * droits `bot`, il n'y a pas d'autre mécanisme. Ce qui est au nom du paquet (marqueur, droit) n'a
 * pas d'interrupteur mais la mention « Vient du paquet » : le paquet l'emporte sur ce qu'il déclare,
 * l'écran ajoute (`server/src/agents/team-lead.ts`). Ce qu'un administrateur avait posé avant que le
 * paquet le déclare reste à son crédit, et garde son interrupteur, marqueur comme droit.
 */
export function HandoffPanel({
  agentId,
  managedBot,
}: {
  agentId: string;
  /**
   * Le collègue tourne à l'adresse que le déploiement donne aux collègues créés dans l'interface
   * (`MANAGED_AGENT_AG_UI_URL`, `AgentProfile.builtIn` d'un collègue relié à une adresse) : sa page
   * le dit « Intégré », et la ligne du marqueur ne peut pas le dire distant. Le nom de code de cette
   * adresse, « Bot géré », n'est pas un mot de l'interface (#151).
   */
  managedBot: boolean;
}) {
  const handoff = useQuery(agentHandoffQueryOptions(agentId));
  const agents = useQuery(agentListQueryOptions());
  /*
   * The roster this person has hidden, read so a grant pointing into it can still be taken away.
   *
   * Hiding is a per-person display preference and the grants are not filtered by it at all, so
   * joining the grants against the visible roster alone dropped live grants off the only screen that
   * manages them. See `handoffRoster`, which is where that join now happens.
   */
  const hiddenAgents = useQuery(agentListQueryOptions(true));
  const setGrant = useMutation(setHandoffGrantMutationOptions(queryClient));
  const setLead = useMutation(setTeamLeadMutationOptions(queryClient));
  /*
   * Escouade (#151, spec 01, §3) : les applications du chef d'équipe, lues dans ce qu'un tour se voit
   * proposer (`GET /api/plugins/for/:agentId`, comme « Ce qu'il peut utiliser »). Seulement pour un
   * chef d'équipe : c'est lui que l'écran prévient.
   */
  const plugins = useQuery({
    ...agentPluginsQueryOptions(agentId),
    enabled: handoff.data?.teamLead?.on === true,
  });
  const leadTitleId = useId();
  const leadDescriptionId = useId();

  if (handoff.isPending || !handoff.data) return null;
  const { enabled, canGrant, reachable, grantable } = handoff.data;
  const teamLead = handoff.data.teamLead ?? NOT_TEAM_LEAD;
  const fromPackage = new Set(handoff.data.fromPackage ?? []);
  const lead = teamLead.on;
  const leadHasApps = lead && (plugins.data?.tools.length ?? 0) > 0;
  const error = setGrant.error ?? setLead.error;

  // A Bot may not be granted itself, and the server refuses it, so it is not offered here either.
  const { candidates, granted, total } = handoffRoster({
    agentId,
    roster: agents.data ?? [],
    hidden: hiddenAgents.data ?? [],
    reachable,
    grantable,
  });

  // Nothing to say to somebody who cannot change it and has nothing to read.
  if (!canGrant && reachable.length === 0) return null;

  return (
    <PageSection
      action={
        /* The current answer at a glance, so the list below is detail rather than homework. */
        grantable && total > 0 ? (
          <span className="text-muted-foreground text-sm tabular-nums">
            {t(`${granted} sur ${total}`, `${granted} of ${total}`)}
          </span>
        ) : null
      }
      /*
       * Les deux titres disent la même règle : un droit permet le relais à tout collègue, la
       * consultation au seul chef d'équipe. Sous l'ancien titre aussi, parce que c'est là qu'un
       * administrateur croirait qu'un droit suffit à consulter (spec 01, « Risques et mesures »).
       */
      description={
        lead
          ? t(
              "Les collègues IA de son équipe. Comme tout collègue IA, il peut leur passer le relais ; parce qu'il est chef d'équipe, il peut aussi les consulter et reprendre leurs réponses dans la sienne. Cela ne change pas qui peut demander de l'aide à ce collègue IA.",
              "The Bots on its team. Like any Bot, it can hand work to them; because it is a team lead, it can also consult them and use their answers in its own. This does not change who can ask this Bot for help.",
            )
          : t(
              "Choisissez les collègues IA auxquels ce collègue IA peut demander de l'aide. Leurs réponses apparaissent dans la même conversation, sous leur propre nom. Seul un chef d'équipe peut aussi les consulter et reprendre leurs réponses dans la sienne. Cela ne change pas qui peut demander de l'aide à ce collègue IA.",
              "Choose which Bots this Bot can ask for help. Their answers appear in the same conversation under their own names. Only a team lead can also consult them and use their answers in its own. This does not change who can ask this Bot for help.",
            )
      }
      title={
        lead
          ? t("Son équipe", "Its team")
          : t("Collègues IA qu'il peut solliciter", "Bots it can ask")
      }
    >
      <TeamLeadRow
        canGrant={canGrant}
        descriptionId={leadDescriptionId}
        managedBot={managedBot}
        onChange={(next) => {
          setLead.reset();
          setGrant.reset();
          setLead.mutate({ agentId, teamLead: next });
        }}
        pending={setLead.isPending}
        teamLead={teamLead}
        titleId={leadTitleId}
      />

      {leadHasApps ? <LeadAppsWarning /> : null}

      {/* Facts about the deployment rather than rows to act on, so said as sentences. */}
      {enabled ? null : (
        <PageEmpty
          icon={IconArrowsExchange}
          title={t("Passages de relais désactivés", "Handoffs are off")}
        >
          {t(
            "Un administrateur a désactivé les passages de relais entre collègues IA. Ces réglages sont conservés et s'appliqueront de nouveau quand ils seront réactivés.",
            "An admin turned off handing work between Bots. These settings are kept, and they apply again once it's back on.",
          )}
        </PageEmpty>
      )}

      {grantable ? null : (
        <PageEmpty
          icon={IconLock}
          title={t("Passage de relais impossible", "Can't hand off work")}
        >
          {t(
            "Ce collègue IA ne peut pas passer le relais à d'autres collègues IA. Les autres collègues IA peuvent toujours lui passer le relais.",
            "This Bot can't hand work to other Bots. Other Bots can still hand work to it.",
          )}
        </PageEmpty>
      )}

      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}

      {grantable && total === 0 ? (
        <PageEmpty
          icon={IconBolt}
          title={t("Pas encore d'autre collègue IA", "No other Bots yet")}
        >
          {t(
            "Quand il y en aura d'autres, vous pourrez permettre ici à ce collègue IA de les solliciter.",
            "When there are more, you can let this Bot ask them here.",
          )}
        </PageEmpty>
      ) : null}
      {candidates.length > 0 ? (
        <PageRows>
          {candidates.map((candidate, index) => (
            <Fragment key={candidate.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia>
                  <AbstractAvatar
                    name={candidate.name}
                    seed={candidate.avatarSeed}
                    size={28}
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{candidate.name}</ItemTitle>
                  {/*
                   * Said on the row, because otherwise it is a coworker that is not on your roster
                   * appearing in a list with no explanation. It is here only because this Bot may
                   * already ask it, and that is the sentence a person needs to decide what to do.
                   */}
                  <ItemDescription>
                    {candidate.hidden
                      ? t(
                          `${candidate.title} · masqué de votre liste de collègues IA`,
                          `${candidate.title} · hidden from your Bots list`,
                        )
                      : candidate.title}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {fromPackage.has(candidate.id) &&
                  reachable.includes(candidate.id) ? (
                    <FromPackage />
                  ) : (
                    <Switch
                      aria-label={t(
                        `Permettre à ce collègue IA de solliciter ${candidate.name}`,
                        `Let this Bot ask ${candidate.name}`,
                      )}
                      checked={reachable.includes(candidate.id)}
                      disabled={!canGrant || setGrant.isPending}
                      onCheckedChange={(next: boolean) => {
                        setLead.reset();
                        setGrant.mutate({
                          agentId,
                          ref: candidate.id,
                          granted: next,
                        });
                      }}
                    />
                  )}
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      ) : null}

      {canGrant ? null : (
        <PageEmpty
          icon={IconLock}
          title={t("Défini par un administrateur", "Set by an admin")}
        >
          {t(
            "Un administrateur décide quels collègues IA celui-ci peut solliciter, et qui est chef d'équipe.",
            "An admin decides which Bots this one can ask, and who is a team lead.",
          )}
        </PageEmpty>
      )}
    </PageSection>
  );
}

/** Ce qu'on dit d'un collègue quand le serveur ne dit rien du marqueur : ni marqué, ni marquable. */
const NOT_TEAM_LEAD: TeamLead = {
  on: false,
  fromPackage: false,
  alsoByAdmin: false,
  markable: false,
};

/**
 * Escouade (#151, spec 01, §3) : l'avertissement d'un chef d'équipe qui a des applications.
 *
 * Un spécialiste consulté ne fait que lire, mais il a pu lire un contenu piégé, et le chef d'équipe
 * reprend sa réponse : avec des applications, le chef peut alors écrire sur la foi de ce contenu. Ses
 * écritures suivent ses propres règles d'action. Un texte visible, sans rôle d'alerte : rien n'a
 * changé à l'instant, c'est un état de la page.
 */
function LeadAppsWarning() {
  return (
    <p
      className="mt-3 flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
      data-slot="lead-apps-warning"
    >
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-500"
      />
      <span>
        {t(
          "Ce chef d'équipe a des applications. Un contenu piégé, lu par un collègue IA de son équipe, peut le pousser à écrire avec elles. Ses écritures suivent ses propres règles d'action : gardez-lui des règles qui demandent une validation.",
          "This team lead has apps. Booby-trapped content read by a Bot on its team can push it to write with them. Its writes follow its own action rules: keep it on rules that ask for approval.",
        )}
      </span>
    </p>
  );
}

/**
 * Escouade (#81) : à la place d'un interrupteur, pour ce que le paquet déclare.
 *
 * Un texte visible, pas un interrupteur désactivé : il n'y a rien à faire ici, et un contrôle
 * inactif laisserait croire qu'un autre réglage le débloque. Le paquet le redonne à chaque démarrage.
 */
function FromPackage() {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap text-muted-foreground text-xs">
      <IconPackage aria-hidden className="size-3.5" />
      {t("Vient du paquet", "From the package")}
    </span>
  );
}

/**
 * Escouade (#81) : le marqueur de chef d'équipe, en tête de la section.
 *
 * - Collègue intégré : un interrupteur, nommé par le titre visible de la ligne et décrit par sa
 *   phrase (`aria-labelledby`, `aria-describedby`), réservé à un administrateur comme les droits.
 * - Marqueur au nom du paquet : « Vient du paquet », sans interrupteur. Au crédit d'un
 *   administrateur, il garde son interrupteur, et la phrase dit que le paquet le déclare aussi.
 * - Collègue distant : pas d'interrupteur ; un administrateur lit pourquoi, les autres ne voient rien.
 *   Celui qui a été créé dans l'interface d'un déploiement à `MANAGED_AGENT_AG_UI_URL` est
 *   « Intégré » sur sa page : la phrase ne le dit pas distant.
 */
function TeamLeadRow({
  canGrant,
  descriptionId,
  managedBot,
  onChange,
  pending,
  teamLead,
  titleId,
}: {
  canGrant: boolean;
  descriptionId: string;
  managedBot: boolean;
  onChange: (next: boolean) => void;
  pending: boolean;
  teamLead: TeamLead;
  titleId: string;
}) {
  if (!teamLead.markable && !canGrant) return null;
  const description = !teamLead.markable
    ? managedBot
      ? t(
          "Ce collègue IA a été créé dans l'interface, et non par le paquet de déploiement : sur ce déploiement, il ne peut pas encore être chef d'équipe.",
          "This Bot was created in the app rather than by the deployment package, so on this deployment it can't be a team lead yet.",
        )
      : t(
          "Un collègue IA distant ne peut pas être chef d'équipe : ses consignes et ses outils sont chez lui.",
          "A Bot that runs at its own address can't be a team lead: its instructions and tools live there.",
        )
    : teamLead.fromPackage
      ? t(
          "Le paquet de déploiement le déclare chef d'équipe : il le redevient à chaque démarrage.",
          "The deployment package makes it a team lead, again at every restart.",
        )
      : teamLead.alsoByAdmin
        ? t(
            "Un administrateur l'a marqué chef d'équipe, et le paquet de déploiement le déclare aussi. Retiré ici, il le redeviendra au prochain démarrage, au nom du paquet.",
            "An admin made it a team lead, and the deployment package says so too. Turned off here, it becomes one again at the next restart, in the package's name.",
          )
        : t(
            "Un chef d'équipe consulte les collègues IA de son équipe et reprend leurs réponses dans la sienne.",
            "A team lead consults the Bots on its team and uses their answers in its own.",
          );
  return (
    <PageRows>
      <Item size="sm">
        <ItemContent>
          <ItemTitle id={titleId}>{t("Chef d'équipe", "Team lead")}</ItemTitle>
          <ItemDescription id={descriptionId}>{description}</ItemDescription>
        </ItemContent>
        {teamLead.markable ? (
          <ItemActions>
            {teamLead.fromPackage ? (
              <FromPackage />
            ) : (
              <Switch
                aria-describedby={descriptionId}
                aria-labelledby={titleId}
                checked={teamLead.on}
                disabled={!canGrant || pending}
                onCheckedChange={(next: boolean) => onChange(next)}
              />
            )}
          </ItemActions>
        ) : null}
      </Item>
    </PageRows>
  );
}
