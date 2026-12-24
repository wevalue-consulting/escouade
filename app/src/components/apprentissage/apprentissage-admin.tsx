// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconBulb,
  IconChartBar,
  IconChevronRight,
  IconShare,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as React from "react";
import {
  Alertes,
  ChampsTexte,
} from "@/components/apprentissage/apprentissage-personne";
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
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  refuserPartageMutationOptions,
  type TexteCompetence,
  validerPartageMutationOptions,
} from "@/lib/apprentissage/mutations";
import {
  consommationApprentissageQueryOptions,
  type DemandePartageAdmin,
  demandesPartageAdminQueryOptions,
  reglageApprentissageQueryOptions,
} from "@/lib/apprentissage/queries";
import { intlLocale, plural, t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { queryClient } from "@/query-client";

/**
 * L'apprentissage sur la page Administration > Compétences : les demandes de partage à valider et la
 * consommation de l'instance. Conception : `docs/souverainete/apprentissage.md`, sections 9 et 11.
 *
 * L'administrateur ne voit d'une demande que son texte figé, les alertes de la relecture, qui la fait et
 * quand : jamais la conversation d'où vient la compétence, ni les propositions de quiconque.
 */

const nombre = (n: number) => n.toLocaleString(intlLocale());
const date = (iso: string) =>
  new Date(iso).toLocaleDateString(intlLocale(), {
    day: "numeric",
    month: "long",
  });

export function ApprentissageAdmin() {
  const reglage = useQuery(reglageApprentissageQueryOptions());
  const instance = reglage.data?.instance;
  if (reglage.isPending || !instance) return null;
  return (
    <>
      {instance.partage ? <DemandesAValider /> : null}
      <Consommation actif={instance.actif} />
    </>
  );
}

function DemandesAValider() {
  const demandes = useQuery(demandesPartageAdminQueryOptions("demandee"));
  const [ouverte, setOuverte] = React.useState<DemandePartageAdmin | null>(
    null,
  );
  const liste = demandes.data ?? [];
  return (
    <PageSection
      description={t(
        "Une personne demande à partager une compétence apprise de ses conversations. Vous lisez le texte, le corrigez si besoin et choisissez les collègues IA qui l'utiliseront.",
        "Someone asks to share a skill learned from their conversations. You read the text, edit it if needed and pick which Bots will use it.",
      )}
      title={t("Demandes de partage", "Share requests")}
    >
      {demandes.isPending ? null : demandes.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger les demandes de partage. Rechargez la page.",
            "Couldn't load share requests. Reload the page.",
          )}
        </p>
      ) : liste.length === 0 ? (
        <PageEmpty
          icon={IconShare}
          title={t("Aucune demande en attente", "No requests waiting")}
        >
          {t(
            "Une demande arrive quand une personne partage une compétence apprise depuis ses Capacités.",
            "A request arrives when someone shares a learned skill from their Capabilities.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {liste.map((demande, index) => (
            <React.Fragment key={demande.id}>
              <Item
                render={
                  <button onClick={() => setOuverte(demande)} type="button" />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconShare />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{demande.titre}</ItemTitle>
                  <ItemDescription>{resumeDemande(demande)}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
              {index !== liste.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      )}
      {ouverte ? (
        <ValidationDialog
          demande={ouverte}
          key={ouverte.id}
          onClose={() => setOuverte(null)}
        />
      ) : null}
    </PageSection>
  );
}

function resumeDemande(demande: DemandePartageAdmin): string {
  const qui =
    demande.demandeur?.nom ||
    demande.demandeur?.email ||
    t(`une personne qui a quitté ${PRODUCT}`, `someone who left ${PRODUCT}`);
  const alertes = demande.alertes.length;
  return [
    t(
      `Demandée par ${qui} le ${date(demande.createdAt)}.`,
      `Asked by ${qui} on ${date(demande.createdAt)}.`,
    ),
    alertes > 0
      ? t(
          `${alertes} ${plural(alertes, "point", "points")} à vérifier.`,
          `${alertes} ${alertes === 1 ? "thing" : "things"} to check.`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(" ");
}

function ValidationDialog({
  demande,
  onClose,
}: {
  demande: DemandePartageAdmin;
  onClose: () => void;
}) {
  const collegues = useQuery(agentListQueryOptions());
  const [texte, setTexte] = React.useState<TexteCompetence>({
    titre: demande.titre,
    resume: demande.resume,
    consignes: demande.consignes,
  });
  const [choisis, setChoisis] = React.useState<string[]>([]);
  const [refus, setRefus] = React.useState<string | null>(null);
  const valider = useMutation(validerPartageMutationOptions(queryClient));
  const refuser = useMutation(refuserPartageMutationOptions(queryClient));
  const occupe = valider.isPending || refuser.isPending;
  const erreur = valider.error ?? refuser.error;
  const corrections = (Object.keys(texte) as (keyof TexteCompetence)[]).reduce<
    Partial<TexteCompetence>
  >((changes, champ) => {
    if (texte[champ] !== demande[champ]) changes[champ] = texte[champ];
    return changes;
  }, {});

  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {refus === null
              ? t("Demande de partage", "Share request")
              : t("Refuser la demande", "Refuse the request")}
          </DialogTitle>
          <DialogDescription>{resumeDemande(demande)}</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {refus === null ? (
            <>
              <Alertes alertes={demande.alertes} />
              <div className="mt-4">
                <ChampsTexte onChange={setTexte} texte={texte} />
              </div>
              <fieldset className="mt-4">
                <legend className="font-medium text-sm">
                  {t(
                    "Collègues IA qui utiliseront cette compétence",
                    "Bots that will use this skill",
                  )}
                </legend>
                {collegues.isPending ? null : collegues.error ? (
                  <p className="mt-2 text-destructive text-sm" role="alert">
                    {t(
                      "Impossible de charger les collègues IA. Rechargez la page.",
                      "Couldn't load Bots. Reload the page.",
                    )}
                  </p>
                ) : (
                  <div className="mt-2 flex flex-col gap-2">
                    {(collegues.data ?? []).map((collegue) => {
                      const coche = choisis.includes(collegue.id);
                      return (
                        <label
                          className="flex items-center gap-2 text-sm"
                          htmlFor={`collegue-${collegue.id}`}
                          key={collegue.id}
                        >
                          <Checkbox
                            checked={coche}
                            id={`collegue-${collegue.id}`}
                            onCheckedChange={(suivant) =>
                              setChoisis((avant) =>
                                suivant === true
                                  ? [...avant, collegue.id]
                                  : avant.filter((id) => id !== collegue.id),
                              )
                            }
                          />
                          <span>{nomCollegue(collegue)}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </fieldset>
            </>
          ) : (
            <Field>
              <FieldLabel htmlFor={`motif-${demande.id}`}>
                {t(
                  "Motif, que la personne lira",
                  "Reason, which the person will read",
                )}
              </FieldLabel>
              <Textarea
                className="min-h-32"
                id={`motif-${demande.id}`}
                maxLength={500}
                onChange={(event) => setRefus(event.target.value)}
                value={refus}
              />
            </Field>
          )}
          {erreur ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {erreur.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          {refus === null ? (
            <>
              <Button
                disabled={occupe}
                onClick={() => setRefus("")}
                size="sm"
                variant="outline"
              >
                {t("Refuser…", "Refuse…")}
              </Button>
              <Button
                disabled={
                  occupe ||
                  choisis.length === 0 ||
                  !texte.titre.trim() ||
                  !texte.consignes.trim()
                }
                onClick={() =>
                  valider.mutate(
                    {
                      id: demande.id,
                      input: { ...corrections, collegues: choisis },
                    },
                    { onSuccess: onClose },
                  )
                }
                size="sm"
              >
                {valider.isPending
                  ? t("Partage…", "Sharing…")
                  : t("Valider et partager", "Approve and share")}
              </Button>
            </>
          ) : (
            <>
              <Button
                disabled={occupe}
                onClick={() => setRefus(null)}
                size="sm"
                variant="ghost"
              >
                {t("Retour", "Back")}
              </Button>
              <Button
                disabled={occupe || !refus.trim()}
                onClick={() =>
                  refuser.mutate(
                    { id: demande.id, motif: refus },
                    { onSuccess: onClose },
                  )
                }
                size="sm"
                variant="destructive"
              >
                {refuser.isPending
                  ? t("Refus…", "Refusing…")
                  : t("Refuser la demande", "Refuse the request")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Consommation({ actif }: { actif: boolean }) {
  const consommation = useQuery(consommationApprentissageQueryOptions());
  const donnees = consommation.data;
  const lignes = donnees
    ? [
        {
          titre: t("Analyses aujourd'hui", "Analyses today"),
          valeur: t(
            `${nombre(donnees.jour.analyses)} sur ${nombre(donnees.plafonds.parInstance)}`,
            `${nombre(donnees.jour.analyses)} of ${nombre(donnees.plafonds.parInstance)}`,
          ),
          icone: IconChartBar,
        },
        {
          titre: t("Ce mois-ci", "This month"),
          valeur: t(
            `${nombre(donnees.mois.analyses)} ${plural(donnees.mois.analyses, "analyse", "analyses")}, ${nombre(donnees.mois.entree + donnees.mois.sortie)} jetons`,
            `${nombre(donnees.mois.analyses)} analyses, ${nombre(donnees.mois.entree + donnees.mois.sortie)} tokens`,
          ),
          icone: IconChartBar,
        },
        {
          titre: t(
            "Propositions acceptées ce mois-ci",
            "Suggestions accepted this month",
          ),
          valeur: t(
            `${nombre(donnees.propositions.acceptees)} sur ${nombre(donnees.propositions.faites)}`,
            `${nombre(donnees.propositions.acceptees)} of ${nombre(donnees.propositions.faites)}`,
          ),
          icone: IconBulb,
        },
      ]
    : [];
  return (
    <PageSection
      description={
        actif
          ? t(
              `Chaque analyse envoie une conversation privée terminée au modèle configuré, ${donnees ? nombre(donnees.plafonds.parPersonne) : "5"} fois au plus par personne et par jour. Aucun détail par personne n'est affiché.`,
              `Each analysis sends one finished private conversation to the configured model, at most ${donnees ? nombre(donnees.plafonds.parPersonne) : "5"} times per person per day. Nothing is shown per person.`,
            )
          : t(
              "L'apprentissage est coupé pour toute l'instance (APPRENTISSAGE=coupe). Aucune conversation n'est envoyée au modèle.",
              "Learning is off for everyone (APPRENTISSAGE=coupe). No conversation is sent to the model.",
            )
      }
      title={t("Apprentissage automatique", "Automatic learning")}
    >
      {consommation.isPending ? null : consommation.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger la consommation. Rechargez la page.",
            "Couldn't load usage. Reload the page.",
          )}
        </p>
      ) : (
        <PageRows>
          {lignes.map((ligne, index) => (
            <React.Fragment key={ligne.titre}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <ligne.icone />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{ligne.titre}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">
                    {ligne.valeur}
                  </span>
                </ItemActions>
              </Item>
              {index !== lignes.length - 1 && <Separator />}
            </React.Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
