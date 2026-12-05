// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconBulb, IconChevronRight, IconShare } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  accepterPropositionMutationOptions,
  definirReglageApprentissageMutationOptions,
  demanderPartageMutationOptions,
  refuserPropositionMutationOptions,
  relireAvantPartage,
  retirerDemandePartageMutationOptions,
  type TexteCompetence,
} from "@/lib/apprentissage/mutations";
import {
  type AlertePartage,
  type DemandePartage,
  mesPartagesQueryOptions,
  type PropositionApprentissage,
  propositionsApprentissageQueryOptions,
  reglageApprentissageQueryOptions,
} from "@/lib/apprentissage/queries";
import { intlLocale, t } from "@/lib/i18n";
import { deProduit, PRODUCT } from "@/lib/product-name";
import { queryClient } from "@/query-client";

/**
 * L'apprentissage automatique sur la page Capacités > Compétences : l'interrupteur de la personne, les
 * compétences proposées à partir de ses conversations, et ses demandes de partage. Conception :
 * `docs/souverainete/apprentissage.md`, section 11.
 *
 * Rien ici ne s'affiche quand l'administrateur a coupé l'apprentissage pour l'instance : la personne
 * n'y peut rien, et un interrupteur grisé promettrait un choix qu'elle n'a pas.
 */

const date = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString(intlLocale(), {
        day: "numeric",
        month: "long",
      })
    : "";

/** Vrai quand la personne peut demander le partage d'une compétence apprise (édition équipe). */
export function usePartageApprentissage(): boolean {
  const { data } = useQuery(reglageApprentissageQueryOptions());
  return Boolean(data?.instance.actif && data.instance.partage);
}

export function ApprentissagePersonne() {
  const reglage = useQuery(reglageApprentissageQueryOptions());
  const instance = reglage.data?.instance;
  if (reglage.isPending || !instance?.actif) return null;
  const actif = reglage.data?.reglage.actif ?? false;
  return (
    <>
      <InterrupteurApprentissage actif={actif} />
      <Propositions actif={actif} />
      {instance.partage ? <MesDemandes /> : null}
    </>
  );
}

function InterrupteurApprentissage({ actif }: { actif: boolean }) {
  const definir = useMutation(
    definirReglageApprentissageMutationOptions(queryClient),
  );
  return (
    <PageSection
      description={t(
        `${PRODUCT} relit vos conversations privées terminées et vous propose des compétences. Vous les acceptez ou les refusez, et rien n'est partagé sans votre demande.`,
        `${PRODUCT} reads your finished private conversations and suggests skills. You accept or refuse them, and nothing is shared unless you ask.`,
      )}
      title={t("Apprentissage automatique", "Automatic learning")}
    >
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconBulb />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {t("Me proposer des compétences", "Suggest skills to me")}
            </ItemTitle>
            <ItemDescription>
              {actif
                ? t(
                    `Activé. Seules vos conversations privées terminées depuis l'activation sont relues, par le modèle ${deProduit()}.`,
                    `On. Only private conversations you finish from now on are read, by ${PRODUCT}'s own model.`,
                  )
                : t(
                    "Désactivé. Aucune de vos conversations n'est relue, et vos compétences apprises ne servent plus.",
                    "Off. None of your conversations are read, and your learned skills are not used.",
                  )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={t(
                "Me proposer des compétences",
                "Suggest skills to me",
              )}
              checked={actif}
              disabled={definir.isPending}
              onCheckedChange={(suivant) => definir.mutate(suivant)}
            />
          </ItemActions>
        </Item>
      </PageRows>
      {definir.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {definir.error.message}
        </p>
      ) : null}
    </PageSection>
  );
}

function Propositions({ actif }: { actif: boolean }) {
  const propositions = useQuery(propositionsApprentissageQueryOptions());
  const [ouverte, setOuverte] = React.useState<PropositionApprentissage | null>(
    null,
  );
  const enAttente = (propositions.data ?? []).filter(
    (proposition) => proposition.statut === "en_attente",
  );
  // Coupé et sans proposition en attente : la section n'a rien à dire.
  if (!actif && enAttente.length === 0) return null;
  return (
    <PageSection
      description={t(
        `${PRODUCT} les a tirées de vos conversations. Acceptée, une proposition devient l'une de vos compétences.`,
        `${PRODUCT} drew these from your conversations. Once accepted, a suggestion becomes one of your skills.`,
      )}
      title={t("Propositions", "Suggestions")}
    >
      {propositions.isPending ? null : propositions.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger les propositions. Rechargez la page.",
            "Couldn't load suggestions. Reload the page.",
          )}
        </p>
      ) : enAttente.length === 0 ? (
        <PageEmpty
          icon={IconBulb}
          title={t("Aucune proposition pour l'instant", "No suggestions yet")}
        >
          {t(
            "Une proposition arrive quelques heures après la fin d'une conversation où vous avez suivi une méthode.",
            "A suggestion arrives a few hours after you finish a conversation where you followed a method.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {enAttente.map((proposition, index) => (
            <React.Fragment key={proposition.id}>
              <Item
                render={
                  <button
                    onClick={() => setOuverte(proposition)}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconBulb />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{proposition.titre}</ItemTitle>
                  {proposition.resume ? (
                    <ItemDescription>{proposition.resume}</ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== enAttente.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      )}
      {ouverte ? (
        <PropositionDialog
          key={ouverte.id}
          onClose={() => setOuverte(null)}
          proposition={ouverte}
        />
      ) : null}
    </PageSection>
  );
}

function PropositionDialog({
  proposition,
  onClose,
}: {
  proposition: PropositionApprentissage;
  onClose: () => void;
}) {
  const [texte, setTexte] = React.useState<TexteCompetence>({
    titre: proposition.titre,
    resume: proposition.resume,
    consignes: proposition.consignes,
  });
  const accepter = useMutation(accepterPropositionMutationOptions(queryClient));
  const refuser = useMutation(refuserPropositionMutationOptions(queryClient));
  const occupe = accepter.isPending || refuser.isPending;
  const erreur = accepter.error ?? refuser.error;
  /** Seuls les champs changés partent : le serveur garde le reste tel que proposé. */
  const corrections = (Object.keys(texte) as (keyof TexteCompetence)[]).reduce<
    Partial<TexteCompetence>
  >((changes, champ) => {
    if (texte[champ] !== proposition[champ]) changes[champ] = texte[champ];
    return changes;
  }, {});

  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Proposition de compétence", "Suggested skill")}
          </DialogTitle>
          <DialogDescription>
            {t(
              "Corrigez le texte si besoin, puis acceptez ou refusez. Refusée, elle ne vous sera plus proposée.",
              "Edit the text if you need to, then accept or refuse. Once refused, it won't be suggested again.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <ChampsTexte onChange={setTexte} texte={texte} />
          {proposition.conversation ? (
            <p className="mt-3 text-muted-foreground text-sm">
              <Link
                className="underline underline-offset-4"
                params={{ channelId: proposition.conversation.channelId }}
                to="/channel/$channelId"
              >
                {t(
                  "Voir la conversation d'origine",
                  "See the conversation it came from",
                )}
              </Link>
            </p>
          ) : null}
          {erreur ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {erreur.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={occupe}
            onClick={() =>
              refuser.mutate(proposition.id, { onSuccess: onClose })
            }
            size="sm"
            variant="outline"
          >
            {refuser.isPending
              ? t("Refus…", "Refusing…")
              : t("Refuser", "Refuse")}
          </Button>
          <Button
            disabled={occupe || !texte.titre.trim() || !texte.consignes.trim()}
            onClick={() =>
              accepter.mutate(
                { id: proposition.id, corrections },
                { onSuccess: onClose },
              )
            }
            size="sm"
          >
            {accepter.isPending
              ? t("Enregistrement…", "Saving…")
              : t("Accepter", "Accept")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Titre, résumé et consignes d'une compétence, modifiables. */
export function ChampsTexte({
  texte,
  onChange,
}: {
  texte: TexteCompetence;
  onChange: (texte: TexteCompetence) => void;
}) {
  const id = React.useId();
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={`${id}-titre`}>{t("Titre", "Title")}</FieldLabel>
        <Input
          id={`${id}-titre`}
          maxLength={80}
          onChange={(event) =>
            onChange({ ...texte, titre: event.target.value })
          }
          value={texte.titre}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-resume`}>
          {t("Résumé", "Summary")}
        </FieldLabel>
        <Input
          id={`${id}-resume`}
          maxLength={200}
          onChange={(event) =>
            onChange({ ...texte, resume: event.target.value })
          }
          value={texte.resume}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-consignes`}>
          {t("Consignes", "Instructions")}
        </FieldLabel>
        <Textarea
          className="min-h-48"
          id={`${id}-consignes`}
          maxLength={4000}
          onChange={(event) =>
            onChange({ ...texte, consignes: event.target.value })
          }
          value={texte.consignes}
        />
      </Field>
    </FieldGroup>
  );
}

/** Les points relevés par la relecture, à vérifier avant d'envoyer. */
export function Alertes({ alertes }: { alertes: AlertePartage[] }) {
  if (alertes.length === 0) return null;
  return (
    <div className="mt-3 rounded-md bg-muted p-3 text-sm">
      <p className="font-medium">
        {t(
          "À vérifier : ces passages ressemblent à des données de mission.",
          "Check these: they look like project data.",
        )}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        {alertes.map((alerte) => (
          <li key={`${alerte.genre}:${alerte.extrait}`}>
            {alerte.genre} : « {alerte.extrait} »
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Demander le partage d'une compétence apprise. Le texte envoyé est figé dans la demande :
 * l'administrateur valide exactement ce texte, et c'est lui qui sera partagé.
 */
export function DemandePartageDialog({
  competence,
  onClose,
}: {
  competence: {
    slug: string;
    title: string;
    summary: string;
    instructions: string;
  };
  onClose: () => void;
}) {
  const [texte, setTexte] = React.useState<TexteCompetence>({
    titre: competence.title,
    resume: competence.summary,
    consignes: competence.instructions,
  });
  const [alertes, setAlertes] = React.useState<AlertePartage[] | null>(null);
  const [relu, setRelu] = React.useState<TexteCompetence | null>(null);
  const [confirme, setConfirme] = React.useState(false);
  const demander = useMutation(demanderPartageMutationOptions(queryClient));

  const relire = React.useCallback(
    async (aRelire: TexteCompetence) => {
      setAlertes(await relireAvantPartage(aRelire, competence.slug));
      setRelu(aRelire);
    },
    [competence.slug],
  );

  // Une première relecture à l'ouverture, sur le texte de la compétence.
  React.useEffect(() => {
    void relire({
      titre: competence.title,
      resume: competence.summary,
      consignes: competence.instructions,
    });
  }, [competence, relire]);

  const aJour =
    relu !== null &&
    relu.titre === texte.titre &&
    relu.resume === texte.resume &&
    relu.consignes === texte.consignes;

  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Demander le partage", "Ask to share")}</DialogTitle>
          <DialogDescription>
            {t(
              "L'administrateur relit ce texte et choisit les collègues IA qui l'utiliseront. Retirez-en ce qui touche une mission : noms, clients, montants, dates, liens.",
              "An admin reads this text and picks which Bots will use it. Remove anything about a project: names, clients, amounts, dates, links.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <ChampsTexte onChange={setTexte} texte={texte} />
          {alertes === null ? null : alertes.length > 0 ? (
            <Alertes alertes={alertes} />
          ) : aJour ? (
            <p className="mt-3 text-muted-foreground text-sm">
              {t(
                "La relecture n'a rien relevé. Relisez quand même le texte.",
                "The check found nothing. Read the text anyway.",
              )}
            </p>
          ) : null}
          {!aJour ? (
            <Button
              className="mt-3"
              onClick={() => void relire(texte)}
              size="sm"
              variant="outline"
            >
              {t("Relire le texte modifié", "Check the edited text")}
            </Button>
          ) : null}
          <label
            className="mt-4 flex items-start gap-2 text-sm"
            htmlFor={`confirmation-${competence.slug}`}
          >
            <Checkbox
              checked={confirme}
              id={`confirmation-${competence.slug}`}
              onCheckedChange={(coche) => setConfirme(coche === true)}
            />
            <span>
              {t(
                "Ce texte ne contient aucune donnée de mission.",
                "This text contains no project data.",
              )}
            </span>
          </label>
          {demander.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {demander.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="ghost">
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={
              !confirme ||
              demander.isPending ||
              !texte.titre.trim() ||
              !texte.consignes.trim()
            }
            onClick={() =>
              demander.mutate(
                { slug: competence.slug, ...texte, confirmation: true },
                { onSuccess: onClose },
              )
            }
            size="sm"
          >
            {demander.isPending
              ? t("Envoi…", "Sending…")
              : t("Demander le partage", "Ask to share")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function etatDemande(demande: DemandePartage): string {
  switch (demande.statut) {
    case "demandee":
      return t(
        `En attente de l'administrateur depuis le ${date(demande.createdAt)}.`,
        `Waiting for an admin since ${date(demande.createdAt)}.`,
      );
    case "validee":
      return t(
        `Partagée avec l'équipe le ${date(demande.decidedAt)}.`,
        `Shared with the team on ${date(demande.decidedAt)}.`,
      );
    case "refusee":
      return t(
        `Refusée le ${date(demande.decidedAt)} : ${demande.motif ?? ""}`,
        `Refused on ${date(demande.decidedAt)}: ${demande.motif ?? ""}`,
      );
    case "retiree":
      return t(
        `Retirée le ${date(demande.decidedAt)}.`,
        `Withdrawn on ${date(demande.decidedAt)}.`,
      );
  }
}

function MesDemandes() {
  const demandes = useQuery(mesPartagesQueryOptions());
  const retirer = useMutation(
    retirerDemandePartageMutationOptions(queryClient),
  );
  const liste = demandes.data ?? [];
  // Aucune demande : la section n'a rien à montrer, la demande se fait depuis une compétence.
  if (demandes.isPending || (!demandes.error && liste.length === 0))
    return null;
  return (
    <PageSection
      description={t(
        "L'administrateur relit chaque demande avant de partager une compétence avec l'équipe.",
        "An admin reads every request before a skill is shared with the team.",
      )}
      title={t("Demandes de partage", "Share requests")}
    >
      {demandes.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger vos demandes de partage. Rechargez la page.",
            "Couldn't load your share requests. Reload the page.",
          )}
        </p>
      ) : (
        <PageRows>
          {liste.map((demande, index) => (
            <React.Fragment key={demande.id}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconShare />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{demande.titre}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {etatDemande(demande)}
                  </ItemDescription>
                </ItemContent>
                {demande.statut === "demandee" ? (
                  <ItemActions>
                    <Button
                      disabled={retirer.isPending}
                      onClick={() => retirer.mutate(demande.id)}
                      size="sm"
                      variant="ghost"
                    >
                      {t("Retirer", "Withdraw")}
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
              {index !== liste.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      )}
      {retirer.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {retirer.error.message}
        </p>
      ) : null}
    </PageSection>
  );
}
