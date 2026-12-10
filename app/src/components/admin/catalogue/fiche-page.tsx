// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconAlertTriangle,
  IconChecks,
  IconEye,
  IconMessage,
  IconPuzzle,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentType, useState } from "react";
import { InstallerDialog } from "@/components/admin/catalogue/installer-dialog";
import {
  droitsDuMembre,
  manquesDuMembre,
  reglesDuMembre,
} from "@/components/admin/catalogue/plan-words";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { PROFILE_FACE } from "@/components/bot-profile/profile-page";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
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
import type { InstallationFaite } from "@/lib/catalogue/mutations";
import {
  catalogueQueryOptions,
  type FicheDuCatalogue,
} from "@/lib/catalogue/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { locale, t } from "@/lib/i18n";

const RETOUR = {
  label: t("Catalogue", "Catalogue"),
  linkProps: { to: "/admin/catalogue" },
} as const;

/**
 * Escouade (#97, spec 02 §2) : la page d'une fiche du catalogue.
 *
 * Sa description (nom, avatar, trois lignes, ce que le collègue lit sans demander, ce qu'il fait
 * après validation, ses applications et ses propositions), puis ce que l'installation accorde et
 * pose, collègue par collègue, avant la confirmation. Une application absente est dite avec les
 * outils qui manquent, et la page renvoie vers Administration > Applications.
 */
export function FichePage({ ficheId }: { ficheId: string }) {
  const catalogue = useQuery(catalogueQueryOptions());
  const fiche = catalogue.data?.fiches.find(({ id }) => id === ficheId);
  const [ouvert, setOuvert] = useState(false);
  const [faite, setFaite] = useState<InstallationFaite | null>(null);
  /*
   * L'édition personnelle n'installe pas (`catalogue.team_edition_only`) : pas de bouton. La route
   * d'Administration y renvoie déjà vers Paramètres ; ceci tient si l'édition n'a pu être lue qu'ici.
   */
  const capacites = useQuery(deploymentCapabilitiesQueryOptions());
  const personnelle = capacites.data?.edition === "personal";

  if (catalogue.isPending) return null;
  if (catalogue.error || !fiche)
    return (
      <PageShell backButton={RETOUR} title={t("Fiche", "Entry")}>
        <p className="text-destructive text-sm" role="alert">
          {catalogue.error
            ? t(
                "Le catalogue n'a pas pu être chargé. Rechargez la page.",
                "Couldn't load the catalogue. Reload the page.",
              )
            : t(
                "Cette fiche n'est pas proposée par ce déploiement.",
                "This entry isn't offered on this deployment.",
              )}
        </p>
      </PageShell>
    );

  return (
    <PageShell
      action={
        personnelle ? undefined : (
          <Button onClick={() => setOuvert(true)} size="sm" type="button">
            {t("Installer…", "Install…")}
          </Button>
        )
      }
      backButton={RETOUR}
      description={fiche.description.summary.join(" ")}
      media={
        <span aria-hidden="true" className="flex">
          <ColleagueFace
            name={fiche.description.name}
            seed={fiche.description.avatarSeed}
            size={PROFILE_FACE}
          />
        </span>
      }
      title={fiche.description.name}
    >
      {/*
       * Toujours dans la page, vide tant que rien n'est installé : un lecteur d'écran annonce ce qui
       * change dans une région vivante déjà là. Vide, elle ne prend pas de place, et la première
       * section garde les 32 px sous le titre (`mt-0` : la colonne est en flex, rien ne se fond).
       */}
      <p className="text-sm" role="status">
        {faite ? (
          <>
            {faite.collegues.length > 1
              ? t(
                  `${faite.collegues.length} collègues IA ont été installés : ${faite.collegues.map(({ name }) => name).join(", ")}.`,
                  `${faite.collegues.length} Bots were installed: ${faite.collegues.map(({ name }) => name).join(", ")}.`,
                )
              : t(
                  `${faite.collegues[0]?.name ?? ""} a été installé.`,
                  `${faite.collegues[0]?.name ?? ""} was installed.`,
                )}{" "}
            <Link className="underline" to="/admin/catalogue">
              {t("Voir les collègues installés", "See installed Bots")}
            </Link>
          </>
        ) : personnelle ? (
          t(
            "L'édition personnelle n'installe pas de fiche : elle ne lit pas les règles d'action d'une équipe, et le collègue agirait sans elles.",
            "The personal edition doesn't install entries: it doesn't read team approval rules, so the Bot would act without them.",
          )
        ) : null}
      </p>

      <Lignes
        className={faite || personnelle ? undefined : "mt-0"}
        icon={IconEye}
        lignes={fiche.description.reads}
        title={t("Ce qu'il lit sans demander", "What it reads without asking")}
        vide={t("Rien.", "Nothing.")}
      />
      <Lignes
        icon={IconChecks}
        lignes={fiche.description.afterApproval}
        title={t(
          "Ce qu'il fait après validation",
          "What it does after approval",
        )}
        vide={t("Rien.", "Nothing.")}
      />
      <Applications fiche={fiche} />
      <Propositions fiche={fiche} />
      <Accorde fiche={fiche} />

      <InstallerDialog
        fiche={fiche}
        onInstallee={setFaite}
        onOpenChange={setOuvert}
        open={ouvert}
      />
    </PageShell>
  );
}

/** Une section de lignes lues telles quelles, sans rien à cliquer. */
function Lignes({
  className,
  icon: Icon,
  lignes,
  title,
  vide,
}: {
  className?: string;
  icon: ComponentType<{ className?: string }>;
  lignes: string[];
  title: string;
  vide: string;
}) {
  return (
    <PageSection className={className} title={title}>
      {lignes.length === 0 ? (
        <PageEmpty icon={Icon} title={vide} />
      ) : (
        <PageRows>
          {lignes.map((ligne, index) => (
            <StaggerItem index={index} key={ligne}>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemDescription className="line-clamp-none text-foreground">
                    {ligne}
                  </ItemDescription>
                </ItemContent>
              </Item>
              {index !== lignes.length - 1 && <Separator />}
            </StaggerItem>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

function Applications({ fiche }: { fiche: FicheDuCatalogue }) {
  if (fiche.applications.length === 0) return null;
  const absente = fiche.applications.some(({ branchee }) => !branchee);
  return (
    <PageSection
      description={
        absente ? (
          <>
            {t(
              "Une application absente n'empêche pas l'installation : le collègue est installé sans ses outils. Branchez-la dans ",
              "A missing app doesn't stop the install: the Bot is installed without its tools. Set it up in ",
            )}
            <Link className="underline" to="/admin/plugins">
              {t("Applications", "Plugins")}
            </Link>
            .
          </>
        ) : undefined
      }
      title={t("Applications", "Apps")}
    >
      <PageRows>
        {fiche.applications.map((application, index) => (
          <StaggerItem index={index} key={application.type}>
            <Item size="sm">
              <ItemMedia variant="icon">
                {application.branchee ? <IconPuzzle /> : <IconAlertTriangle />}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{application.title}</ItemTitle>
                <ItemDescription>
                  {application.branchee
                    ? t(
                        "Branchée sur ce déploiement.",
                        "Set up on this deployment.",
                      )
                    : t(
                        "Pas encore branchée sur ce déploiement.",
                        "Not set up on this deployment yet.",
                      )}
                </ItemDescription>
              </ItemContent>
            </Item>
            {index !== fiche.applications.length - 1 && <Separator />}
          </StaggerItem>
        ))}
      </PageRows>
    </PageSection>
  );
}

function Propositions({ fiche }: { fiche: FicheDuCatalogue }) {
  const equipe = fiche.plan.membres.length > 1;
  const rangees = [
    ...fiche.propositions.map((proposition) => ({
      ...proposition,
      raison: null as string | null,
    })),
    ...fiche.propositionsEcartees.map((ecartee) => ({
      agent: ecartee.agent,
      title: ecartee.title,
      message: "",
      raison: ecartee.raison,
    })),
  ];
  if (rangees.length === 0) return null;
  return (
    <PageSection
      description={t(
        "Les premières tâches que la fiche propose de lui confier.",
        "The first tasks the entry suggests handing it.",
      )}
      title={t("Premières tâches proposées", "Suggested first tasks")}
    >
      <PageRows>
        {rangees.map((rangee, index) => (
          <StaggerItem index={index} key={`${rangee.agent}-${rangee.title}`}>
            <Item size="sm">
              <ItemMedia variant="icon">
                {rangee.raison ? <IconAlertTriangle /> : <IconMessage />}
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {equipe ? `${rangee.title} · ${rangee.agent}` : rangee.title}
                </ItemTitle>
                {rangee.raison ? (
                  // La raison n'existe qu'en français (#96).
                  <ItemDescription
                    className="line-clamp-none"
                    lang={locale() === "fr" ? undefined : "fr"}
                  >
                    {rangee.raison}
                  </ItemDescription>
                ) : (
                  // Le message est ce que la personne enverra : il se lit en entier.
                  <ItemDescription className="line-clamp-none">
                    {rangee.message}
                  </ItemDescription>
                )}
              </ItemContent>
            </Item>
            {index !== rangees.length - 1 && <Separator />}
          </StaggerItem>
        ))}
      </PageRows>
    </PageSection>
  );
}

/** Collègue par collègue : ses droits, ses règles d'action, et ce qu'il ne recevra pas. */
function Accorde({ fiche }: { fiche: FicheDuCatalogue }) {
  const membres = fiche.plan.membres;
  return (
    <PageSection
      description={t(
        "Ce que l'installation accorde et pose, collègue par collègue. Les règles d'action valent pour toutes les personnes.",
        "What installing grants and sets, Bot by Bot. Approval rules apply to everyone.",
      )}
      title={t("Ce que l'installation accorde", "What installing grants")}
    >
      <PageRows>
        {membres.map((membre, index) => {
          const lignes = [...droitsDuMembre(membre), ...reglesDuMembre(membre)];
          const manques = manquesDuMembre(membre);
          return (
            <StaggerItem index={index} key={membre.key}>
              <Item size="sm">
                <ItemMedia>
                  <span aria-hidden="true" className="flex">
                    <ColleagueFace
                      name={membre.name}
                      seed={membre.avatarSeed}
                    />
                  </span>
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{membre.name}</ItemTitle>
                  <ItemDescription>{membre.roleDescription}</ItemDescription>
                </ItemContent>
                <ItemFooter className="flex-col items-start text-sm">
                  <ul className="list-disc space-y-0.5 pl-5">
                    {lignes.length === 0 ? (
                      <li>
                        {t(
                          "Aucun droit d'application ni de sollicitation.",
                          "No app or ask grants.",
                        )}
                      </li>
                    ) : (
                      lignes.map((ligne) => <li key={ligne}>{ligne}</li>)
                    )}
                  </ul>
                  {manques.length > 0 ? (
                    <ul className="space-y-0.5 text-muted-foreground">
                      {manques.map((ligne) => (
                        <li key={ligne}>{ligne}</li>
                      ))}
                    </ul>
                  ) : null}
                </ItemFooter>
              </Item>
              {index !== membres.length - 1 && <Separator />}
            </StaggerItem>
          );
        })}
      </PageRows>
    </PageSection>
  );
}
