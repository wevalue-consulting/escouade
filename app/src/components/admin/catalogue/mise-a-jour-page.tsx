// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconBook,
  IconId,
  IconPlugConnected,
  IconShieldCheck,
  IconSparkles,
  IconTag,
  IconTextCaption,
  IconUserCircle,
  IconUserMinus,
  IconUserPlus,
  IconUsers,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentType, Fragment, useEffect, useState } from "react";
import {
  confirmationDePartie,
  phraseDeLaCompetence,
  phraseDePartie,
  phraseDuMembre,
  titreDePartie,
  valeursDePartie,
} from "@/components/admin/catalogue/mise-a-jour-words";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type MiseAJourFaite,
  mettreAJourMutationOptions,
} from "@/lib/catalogue/mutations";
import {
  catalogueKeys,
  type Differentiel,
  miseAJourQueryOptions,
  type PartieDuDifferentiel,
} from "@/lib/catalogue/queries";
import { t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

const RETOUR = {
  label: t("Catalogue", "Catalogue"),
  linkProps: { to: "/admin/catalogue" },
} as const;

const ICONE: Record<
  PartieDuDifferentiel["genre"],
  ComponentType<{ className?: string }>
> = {
  name: IconId,
  title: IconTag,
  roleDescription: IconTextCaption,
  avatarSeed: IconUserCircle,
  systemPrompt: IconBook,
  tool: IconPlugConnected,
  skill: IconSparkles,
  canAsk: IconUsers,
  rule: IconShieldCheck,
  member: IconUserMinus,
  askedBy: IconUsers,
  skillTitle: IconTag,
  skillSummary: IconTextCaption,
  skillInstructions: IconBook,
  skillTools: IconPlugConnected,
};

/**
 * Escouade (#98, spec 02 §4) : la mise à jour de collègues installés depuis le catalogue, et son
 * écran de conflit.
 *
 * Collègue par collègue, ce que la nouvelle version de la fiche change, partie par partie, avec la
 * version installée et la nouvelle. Une partie changée ici depuis l'installation est un conflit :
 * l'administrateur choisit entre sa version, cochée d'avance, et celle de la fiche. Chaque droit
 * nouveau ou plus large porte une case requise : le formulaire ne part pas sans elle, et le serveur
 * refuse une confirmation qui en oublie une (`catalogue.update_unconfirmed`). Le serveur recalcule
 * tout dans sa transaction et refuse un différentiel qui a changé depuis l'affichage.
 *
 * Un formulaire natif, avec ses boutons radio dans un `fieldset` et ses cases `required`, comme le
 * conseille Modern Web Guidance (`forms`) : le navigateur bloque l'envoi et porte le focus sur la
 * première case manquante ; le bouton n'est désactivé que pendant l'envoi.
 */
export function MiseAJourPage({ installId }: { installId: string }) {
  const mettreAJour = useMutation(mettreAJourMutationOptions(queryClient));
  const faite = mettreAJour.data;
  // Une fois la mise à jour faite, le différentiel n'est plus relu : il dirait qu'il n'y en a plus.
  const differentiel = useQuery({
    ...miseAJourQueryOptions(installId),
    enabled: !faite,
  });
  const [choix, setChoix] = useState<ReadonlySet<string>>(new Set());
  const [droits, setDroits] = useState<ReadonlySet<string>>(new Set());
  /*
   * Le différentiel se relit à chaque ouverture de la page, jamais depuis le cache : une confirmation
   * porte son empreinte, et celle d'un différentiel ancien serait refusée.
   */
  useEffect(
    () => () =>
      queryClient.removeQueries({
        queryKey: catalogueKeys.miseAJour(installId),
      }),
    [installId],
  );

  const lu = differentiel.data;
  const titre = lu
    ? t(`Mettre à jour « ${lu.entryName} »`, `Update "${lu.entryName}"`)
    : t("Mise à jour", "Update");

  return (
    <PageShell
      backButton={RETOUR}
      description={
        lu && !faite
          ? t(
              `Version ${lu.depuis} installée, version ${lu.vers} proposée. Rien ne change avant que vous confirmiez. Une compétence déjà écrite garde votre version, sauf si vous choisissez celle de la fiche.`,
              `Version ${lu.depuis} installed, version ${lu.vers} offered. Nothing changes until you confirm. A skill already written keeps your version unless you choose the entry's.`,
            )
          : undefined
      }
      title={titre}
    >
      {/*
       * Toujours dans la page, vide tant que rien n'est fait : un lecteur d'écran annonce ce qui
       * change dans une région vivante déjà là. Vide, elle ne prend pas de place, et la première
       * section garde les 32 px sous le titre (`mt-0`), comme la page d'une fiche.
       */}
      <p className="text-sm" role="status">
        {faite ? resultat(faite) : null}
      </p>
      {faite ? (
        <div className="mt-4">
          <Button
            render={(props) => <Link {...props} to="/admin/catalogue" />}
            size="sm"
            variant="outline"
          >
            {t("Retour au catalogue", "Back to the catalogue")}
          </Button>
        </div>
      ) : differentiel.isPending ? null : differentiel.error || !lu ? (
        <p className="text-destructive text-sm" role="alert">
          {differentiel.error?.message ??
            t(
              "La mise à jour n'a pas pu être chargée.",
              "Couldn't load the update.",
            )}
        </p>
      ) : (
        <Formulaire
          choix={choix}
          differentiel={lu}
          droits={droits}
          enCours={mettreAJour.isPending}
          erreur={mettreAJour.error?.message ?? null}
          onChoix={setChoix}
          onDroits={setDroits}
          onSubmit={(confirmation) => mettreAJour.mutate(confirmation)}
        />
      )}
    </PageShell>
  );
}

/**
 * Une partie est appliquée si elle est reportée, en conflit et prise de la fiche, ou d'un collègue que
 * l'administrateur ajoute (#900).
 */
function appliquee(partie: PartieDuDifferentiel, choix: ReadonlySet<string>) {
  return (
    partie.etat === "reportee" ||
    (partie.etat === "conflit" && choix.has(partie.id)) ||
    (partie.etat === "ajout" && partie.avec.every((id) => choix.has(id)))
  );
}

/**
 * Ce que la confirmation renvoie : les conflits pris de la fiche, les collègues ajoutés, et seulement
 * les droits des parties appliquées. Une case cochée puis une partie rendue à l'administrateur
 * n'accorde rien.
 */
export function confirmationDe(
  differentiel: Differentiel,
  choix: ReadonlySet<string>,
  droits: ReadonlySet<string>,
) {
  const parties = [
    ...differentiel.membres,
    ...differentiel.competences,
  ].flatMap(({ parties }) => parties);
  return {
    installId: differentiel.installId,
    version: differentiel.vers,
    empreinte: differentiel.empreinte,
    choix: parties
      .filter(
        ({ etat, genre, id }) =>
          (etat === "conflit" || (etat === "ajout" && genre === "member")) &&
          choix.has(id),
      )
      .map(({ id }) => id),
    droits: parties
      .filter(
        (partie) =>
          appliquee(partie, choix) &&
          partie.droit !== null &&
          droits.has(partie.droit),
      )
      .map(({ droit }) => droit as string),
  };
}

function Formulaire({
  differentiel,
  choix,
  droits,
  onChoix,
  onDroits,
  onSubmit,
  enCours,
  erreur,
}: {
  differentiel: Differentiel;
  choix: ReadonlySet<string>;
  droits: ReadonlySet<string>;
  onChoix: (choix: ReadonlySet<string>) => void;
  onDroits: (droits: ReadonlySet<string>) => void;
  onSubmit: (confirmation: ReturnType<typeof confirmationDe>) => void;
  enCours: boolean;
  erreur: string | null;
}) {
  const partagees = { choix, droits, onChoix, onDroits };

  return (
    <form
      aria-label={t("Confirmer la mise à jour", "Confirm the update")}
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(confirmationDe(differentiel, choix, droits));
      }}
    >
      {differentiel.membres.map((membre, rang) => (
        <PageSection
          className={rang === 0 ? "mt-0" : undefined}
          description={phraseDuMembre(membre)}
          key={membre.key}
          title={membre.name}
        >
          {membre.roleDescription ? (
            <p className="mt-3 mb-4 whitespace-pre-line text-sm">
              {membre.roleDescription}
            </p>
          ) : null}
          {membre.parties.length > 0 ? (
            <Parties {...partagees} parties={membre.parties} />
          ) : null}
        </PageSection>
      ))}
      {differentiel.competences.map(({ slug, title, parties }) => (
        <PageSection
          description={phraseDeLaCompetence()}
          key={slug}
          title={t(`Compétence « ${title} »`, `Skill "${title}"`)}
        >
          <Parties {...partagees} parties={parties} />
        </PageSection>
      ))}
      <div className="mt-12 flex flex-col gap-3">
        {erreur ? (
          <p className="text-destructive text-sm" role="alert">
            {erreur}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            render={(props) => <Link {...props} to="/admin/catalogue" />}
            size="sm"
            variant="outline"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button disabled={enCours} size="sm" type="submit">
            {enCours
              ? t("Mise à jour…", "Updating…")
              : t(
                  `Passer à la version ${differentiel.vers}`,
                  `Move to version ${differentiel.vers}`,
                )}
          </Button>
        </div>
      </div>
    </form>
  );
}

/** Les parties d'un collègue ou d'une compétence, une rangée chacune, avec ce qu'il reste à trancher. */
function Parties({
  parties,
  choix,
  droits,
  onChoix,
  onDroits,
}: {
  parties: PartieDuDifferentiel[];
  choix: ReadonlySet<string>;
  droits: ReadonlySet<string>;
  onChoix: (choix: ReadonlySet<string>) => void;
  onDroits: (droits: ReadonlySet<string>) => void;
}) {
  const basculer = (
    ensemble: ReadonlySet<string>,
    valeur: string,
    present: boolean,
  ) => {
    const suivant = new Set(ensemble);
    if (present) suivant.add(valeur);
    else suivant.delete(valeur);
    return suivant;
  };

  return (
    <PageRows>
      {parties.map((partie, index) => {
        const aAjouter = partie.etat === "ajout" && partie.genre === "member";
        const Icone = aAjouter ? IconUserPlus : ICONE[partie.genre];
        const valeurs =
          partie.etat !== "deja" && partie.etat !== "manquante"
            ? valeursDePartie(partie)
            : [];
        const aConfirmer =
          partie.elargit && partie.droit !== null && appliquee(partie, choix);
        const titre = titreDePartie(partie);
        return (
          <Fragment key={partie.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm">
              <ItemMedia variant="icon">
                <Icone />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{titre}</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {phraseDePartie(partie)}
                </ItemDescription>
              </ItemContent>
              {valeurs.length > 0 ||
              partie.etat === "conflit" ||
              aAjouter ||
              aConfirmer ? (
                <ItemFooter className="flex-col items-start gap-3 text-sm">
                  {valeurs.length > 0 ? (
                    <dl className="grid w-full gap-2 text-sm">
                      {valeurs.map(({ libelle, texte }) => (
                        <div key={libelle}>
                          <dt className="text-muted-foreground text-xs">
                            {libelle}
                          </dt>
                          <dd className="whitespace-pre-line break-words">
                            {texte || t("(vide)", "(empty)")}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}
                  {partie.etat === "conflit" ? (
                    <fieldset className="space-y-2 text-sm">
                      <legend className="font-medium">
                        {t(
                          `${titre} : version à garder`,
                          `${titre}: version to keep`,
                        )}
                      </legend>
                      <label className="flex items-center gap-2">
                        <input
                          checked={!choix.has(partie.id)}
                          className="accent-primary"
                          name={`choix-${partie.id}`}
                          onChange={() =>
                            onChoix(basculer(choix, partie.id, false))
                          }
                          type="radio"
                          value="ici"
                        />
                        {t("La vôtre", "Yours")}
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          checked={choix.has(partie.id)}
                          className="accent-primary"
                          name={`choix-${partie.id}`}
                          onChange={() =>
                            onChoix(basculer(choix, partie.id, true))
                          }
                          type="radio"
                          value="fiche"
                        />
                        {t("Celle de la fiche", "The entry's")}
                      </label>
                    </fieldset>
                  ) : null}
                  {aAjouter ? (
                    <label className="flex items-center gap-2 font-medium text-sm">
                      <input
                        checked={choix.has(partie.id)}
                        className="accent-primary"
                        name="ajouts"
                        onChange={(event) =>
                          onChoix(
                            basculer(choix, partie.id, event.target.checked),
                          )
                        }
                        type="checkbox"
                        value={partie.id}
                      />
                      {t(
                        "Ajouter ce collègue IA à l'équipe",
                        "Add this Bot to the team",
                      )}
                    </label>
                  ) : null}
                  {aConfirmer && partie.droit !== null ? (
                    <label className="flex items-center gap-2 font-medium text-sm">
                      <input
                        checked={droits.has(partie.droit)}
                        className="accent-primary"
                        name="droits"
                        onChange={(event) =>
                          onDroits(
                            basculer(
                              droits,
                              partie.droit as string,
                              event.target.checked,
                            ),
                          )
                        }
                        required
                        type="checkbox"
                        value={partie.droit}
                      />
                      {confirmationDePartie(partie)}
                    </label>
                  ) : null}
                </ItemFooter>
              ) : null}
            </Item>
          </Fragment>
        );
      })}
    </PageRows>
  );
}

/** Ce que la mise à jour a fait, en une phrase. */
export function resultat(faite: MiseAJourFaite): string {
  const gardees = faite.gardees.length;
  const noms = faite.collegues.map(({ name }) => name).join(", ");
  const base =
    faite.collegues.length === 0
      ? t(
          `L'installation est passée à la version ${faite.vers}.`,
          `The installation moved to version ${faite.vers}.`,
        )
      : t(
          `${noms} ${faite.collegues.length > 1 ? "sont passés" : "est passé"} à la version ${faite.vers}.`,
          `${noms} moved to version ${faite.vers}.`,
        );
  const ajoutes = faite.ajoutes.map(({ name }) => name).join(", ");
  const avecAjouts =
    faite.ajoutes.length === 0
      ? base
      : `${base} ${t(
          `${ajoutes} ${faite.ajoutes.length > 1 ? "ont rejoint" : "a rejoint"} l'équipe.`,
          `${ajoutes} joined the team.`,
        )}`;
  if (gardees === 0) return avecAjouts;
  return `${avecAjouts} ${
    gardees === 1
      ? t(
          "Un réglage est resté tel que vous l'aviez.",
          "One setting stayed as you had it.",
        )
      : t(
          `${gardees} réglages sont restés tels que vous les aviez.`,
          `${gardees} settings stayed as you had them.`,
        )
  }`;
}
