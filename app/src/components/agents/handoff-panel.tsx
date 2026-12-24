import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconBolt,
  IconLock,
  IconPackage,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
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
import { setHandoffGrantMutationOptions } from "@/lib/agents/mutations";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import {
  agentHandoffQueryOptions,
  agentListQueryOptions,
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
 * Escouade (spec 16) : un seul droit entre collègues IA. Un droit `bot` permet le passage de relais,
 * `@Nom` en groupe et la consultation ; il n'y a plus de marqueur de chef d'équipe. Un droit au nom
 * du paquet n'a pas d'interrupteur mais la mention « Vient du paquet » : le paquet l'emporte sur ce
 * qu'il déclare, l'écran ajoute. Ce qu'un administrateur avait posé avant que le paquet le déclare
 * reste à son crédit, et garde son interrupteur.
 */
export function HandoffPanel({ agentId }: { agentId: string }) {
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
  /*
   * Escouade (#151, spec 16 question 8) : les applications du collègue, lues dans ce qu'un tour se
   * voit proposer (`GET /api/plugins/for/:agentId`, comme « Ce qu'il peut utiliser »). Seulement pour
   * un collègue qui a au moins un droit `bot` : c'est lui que l'écran prévient.
   */
  const asksOthers = (handoff.data?.reachable.length ?? 0) > 0;
  const plugins = useQuery({
    ...agentPluginsQueryOptions(agentId),
    enabled: asksOthers,
  });

  if (handoff.isPending || !handoff.data) return null;
  const { enabled, canGrant, reachable, grantable } = handoff.data;
  const fromPackage = new Set(handoff.data.fromPackage ?? []);
  const hasAppsAndAsks = asksOthers && (plugins.data?.tools.length ?? 0) > 0;
  const error = setGrant.error;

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
      description={t(
        "Choisissez les collègues IA à qui celui-ci peut demander de l'aide. Il peut leur passer le relais : ils répondent dans la même conversation, sous leur propre nom. Il peut aussi les consulter et reprendre leurs réponses dans la sienne. Cela ne change pas qui peut lui demander de l'aide.",
        "Choose which Bots this one can ask for help. It can hand work to them: they answer in the same conversation, under their own names. It can also consult them and use their answers in its own. This does not change who can ask it for help.",
      )}
      title={t("Collègues IA qu'il peut solliciter", "Bots it can ask")}
    >
      {hasAppsAndAsks ? <AppsAndAsksWarning /> : null}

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
                  <ItemTitle>{nomCollegue(candidate)}</ItemTitle>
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
                        `Permettre à ce collègue IA de solliciter ${nomCollegue(candidate)}`,
                        `Let this Bot ask ${nomCollegue(candidate)}`,
                      )}
                      checked={reachable.includes(candidate.id)}
                      disabled={!canGrant || setGrant.isPending}
                      onCheckedChange={(next: boolean) => {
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
            "Un administrateur décide quels collègues IA celui-ci peut solliciter.",
            "An admin decides which Bots this one can ask.",
          )}
        </PageEmpty>
      )}
    </PageSection>
  );
}

/**
 * Escouade (#151, spec 16 question 8) : l'avertissement d'un collègue qui a des applications et peut
 * consulter d'autres collègues IA.
 *
 * Un collègue consulté ne fait que lire, mais il a pu lire un contenu piégé, et celui qui le consulte
 * reprend sa réponse : avec des applications, il peut alors agir sur la foi de ce contenu. Ses actions
 * suivent ses propres règles d'action. Un texte visible, sans rôle d'alerte : rien n'a changé à
 * l'instant, c'est un état de la page.
 */
function AppsAndAsksWarning() {
  return (
    <p
      className="mt-3 flex gap-2 rounded-md border border-warning/40 bg-warning-surface px-3 py-2 text-sm"
      data-slot="apps-and-asks-warning"
    >
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-warning"
      />
      <span>
        {t(
          "Ce collègue IA a des applications et peut consulter d'autres collègues IA. Si l'un d'eux lit un contenu piégé, sa réponse peut pousser ce collègue à agir avec ses applications. Gardez-lui des règles d'action qui demandent votre validation.",
          "This Bot has apps and can consult other Bots. If one of them reads booby-trapped content, its answer can push this Bot to act with its apps. Keep it on action rules that ask for your approval.",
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
