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
  type ServiceDuPartage,
  servicesPartageQueryOptions,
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
  const services = useQuery(servicesPartageQueryOptions());
  const [texte, setTexte] = React.useState<TexteCompetence>({
    titre: demande.titre,
    resume: demande.resume,
    consignes: demande.consignes,
  });
  const [choisis, setChoisis] = React.useState<string[]>([]);
  /*
   * Escouade (#630) : sur une instance à services, l'administrateur choisit le service de la
   * compétence, ou « commune ». Rien n'est choisi d'avance : une compétence ne devient pas commune
   * par oubli. Un service choisi ne propose que les collègues IA qui le servent.
   */
  const [service, setService] = React.useState("");
  const offerts = services.data ?? [];
  const choisi = offerts.find((un) => `service:${un.nom}` === service);
  const servent = choisi ? new Set(choisi.collegues) : null;
  const proposes = (collegues.data ?? []).filter(
    (collegue) => !servent || servent.has(collegue.id),
  );
  const retenus = choisis.filter((id) => !servent || servent.has(id));
  const serviceManquant =
    services.isPending ||
    Boolean(services.error) ||
    (offerts.length > 0 && service === "");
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
              {services.error ? (
                <p className="mt-4 text-destructive text-sm" role="alert">
                  {t(
                    "Impossible de charger les services. Rechargez la page.",
                    "Couldn't load services. Reload the page.",
                  )}
                </p>
              ) : offerts.length > 0 ? (
                <ChoixDuService
                  id={`service-${demande.id}`}
                  onChange={setService}
                  services={offerts}
                  valeur={service}
                />
              ) : null}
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
                ) : choisi && proposes.length === 0 ? (
                  <p className="mt-2 text-muted-foreground text-sm">
                    {t(
                      `Aucune personne du service ${choisi.nom} ne peut utiliser de collègue IA pour l'instant.`,
                      `Nobody in the ${choisi.nom} service can use a Bot yet.`,
                    )}
                  </p>
                ) : (
                  <div className="mt-2 flex flex-col gap-2">
                    {proposes.map((collegue) => {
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
                          <span>{collegue.name}</span>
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
                  serviceManquant ||
                  retenus.length === 0 ||
                  !texte.titre.trim() ||
                  !texte.consignes.trim()
                }
                onClick={() =>
                  valider.mutate(
                    {
                      id: demande.id,
                      input: {
                        ...corrections,
                        collegues: retenus,
                        // Escouade (#630) : sans services déclarés, rien à envoyer.
                        ...(offerts.length > 0
                          ? { service: choisi ? choisi.nom : null }
                          : {}),
                      },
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

/** La valeur de « Commune à tous les services » : un service se lit `service:<nom>`. */
const COMMUNE = "commune";

/**
 * Escouade (#630) : le service de la compétence partagée, ou « Commune à tous les services ». Une
 * liste native, requise, sans choix d'avance (`select-menu-interaction` de Modern Web Guidance) : le
 * bouton « Valider et partager » attend un choix, et l'aide dit ce qu'il change.
 */
function ChoixDuService({
  id,
  onChange,
  services,
  valeur,
}: {
  id: string;
  onChange: (valeur: string) => void;
  services: ServiceDuPartage[];
  valeur: string;
}) {
  const choisi = services.find((un) => `service:${un.nom}` === valeur);
  return (
    <Field className="mt-4">
      <FieldLabel htmlFor={id}>
        {t("Service de cette compétence", "Service for this skill")}
      </FieldLabel>
      <select
        aria-describedby={`${id}-aide`}
        className="w-full rounded-md border bg-background px-2 py-1 text-sm"
        id={id}
        onChange={(event) => onChange(event.currentTarget.value)}
        required
        value={valeur}
      >
        <option disabled value="">
          {t("Choisissez un service", "Choose a service")}
        </option>
        <option value={COMMUNE}>
          {t("Commune à tous les services", "Shared by all services")}
        </option>
        {services.map((un) => (
          <option key={un.nom} value={`service:${un.nom}`}>
            {un.nom}
          </option>
        ))}
      </select>
      <p className="text-muted-foreground text-sm" id={`${id}-aide`}>
        {choisi
          ? t(
              `Seules les personnes du service ${choisi.nom} liront ses consignes. Seuls les collègues IA qu'elles peuvent utiliser sont proposés.`,
              `Only people in the ${choisi.nom} service will read its instructions. Only Bots they can use are offered.`,
            )
          : valeur === COMMUNE
            ? t(
                "Tout le monde pourra utiliser cette compétence et lire ses consignes.",
                "Everyone will be able to use this skill and read its instructions.",
              )
            : t(
                "Ses consignes n'iront qu'aux personnes du service choisi. Une compétence commune va à tout le monde.",
                "Its instructions will only go to people in the chosen service. A shared skill goes to everyone.",
              )}
      </p>
    </Field>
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
