// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconAlertTriangle,
  IconBooks,
  IconChevronRight,
  IconRefresh,
  IconUsers,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { SupprimerCollegueDialog } from "@/components/admin/catalogue/supprimer-collegue-dialog";
import { ColleagueFace } from "@/components/agents/colleague-face";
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
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type CollegueInstalle,
  catalogueQueryOptions,
} from "@/lib/catalogue/queries";
import { intlLocale, locale, plural, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Escouade (#97, spec 02 §2) : l'écran Catalogue d'Administration.
 *
 * Trois sections : les fiches proposées, chacune ouvrant sa page (description, droits, Installer) ;
 * les fiches écartées au chargement, avec leur raison ; les collègues IA installés depuis le
 * catalogue, que l'administrateur peut supprimer. Le serveur décide de tout ce qui est montré : les
 * fiches qu'il tait (les deux fiches de Grist, tant que leurs cas d'évaluation manquent, #93)
 * n'arrivent jamais au navigateur.
 *
 * Escouade (#98) : une quatrième, les mises à jour, quand le serveur propose une version plus récente
 * d'une fiche installée. Chacune ouvre son écran (`mise-a-jour-page.tsx`).
 */
export function CataloguePage() {
  const catalogue = useQuery(catalogueQueryOptions());
  const [aSupprimer, setASupprimer] = useState<CollegueInstalle | null>(null);
  // À part, pour que le dialogue garde son texte pendant qu'il se ferme.
  const [ouvert, setOuvert] = useState(false);
  const [dit, setDit] = useState<string | null>(null);
  const miseAJour = misesAJour(catalogue.data?.installations ?? []);

  return (
    <PageShell
      description={t(
        "Installez des collègues IA préparés pour l'administration. Chaque fiche dit ce que le collègue lit, ce qu'il fait après validation et les droits que l'installation accorde.",
        "Install Bots prepared for public administration. Each entry says what the Bot reads, what it does after approval, and what installing it grants.",
      )}
      title={t("Catalogue", "Catalogue")}
    >
      {catalogue.isPending ? null : catalogue.error ? (
        <p className="text-destructive text-sm" role="alert">
          {t(
            "Le catalogue n'a pas pu être chargé. Rechargez la page.",
            "Couldn't load the catalogue. Reload the page.",
          )}
        </p>
      ) : (
        <>
          <PageSection title={t("Fiches", "Entries")}>
            {catalogue.data.fiches.length === 0 ? (
              <PageEmpty
                icon={IconBooks}
                title={t("Aucune fiche proposée", "No entries offered")}
              >
                {t(
                  "Les fiches livrées avec ce déploiement apparaîtront ici.",
                  "The entries shipped with this deployment will appear here.",
                )}
              </PageEmpty>
            ) : (
              <PageRows>
                {catalogue.data.fiches.map((fiche, index) => {
                  const membres = fiche.plan.membres.length;
                  return (
                    <StaggerItem index={index} key={fiche.id}>
                      <Item
                        render={(props) => (
                          <Link
                            {...props}
                            params={{ ficheId: fiche.id }}
                            to="/admin/catalogue/$ficheId"
                          />
                        )}
                        size="sm"
                      >
                        <ItemMedia>
                          <span aria-hidden="true" className="flex">
                            <ColleagueFace
                              name={fiche.description.name}
                              seed={fiche.description.avatarSeed}
                            />
                          </span>
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>{fiche.description.name}</ItemTitle>
                          <ItemDescription>
                            {membres > 1
                              ? t(
                                  `Une équipe de ${membres} collègues IA. ${fiche.description.summary[0] ?? ""}`,
                                  `A team of ${membres} Bots. ${fiche.description.summary[0] ?? ""}`,
                                )
                              : fiche.description.summary[0]}
                          </ItemDescription>
                        </ItemContent>
                        <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                      </Item>
                      {index !== catalogue.data.fiches.length - 1 && (
                        <Separator />
                      )}
                    </StaggerItem>
                  );
                })}
              </PageRows>
            )}
          </PageSection>

          {catalogue.data.ecartees.length > 0 ? (
            <PageSection
              description={t(
                "Ces fichiers du catalogue ne se sont pas chargés. Leur raison dit quoi corriger.",
                "These catalogue files didn't load. The reason says what to fix.",
              )}
              title={t("Fiches écartées", "Rejected entries")}
            >
              <PageRows>
                {catalogue.data.ecartees.map((ecartee, index) => (
                  <StaggerItem index={index} key={ecartee.file}>
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <IconAlertTriangle />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{ecartee.id ?? ecartee.file}</ItemTitle>
                        {/* La raison n'existe qu'en français (#96). */}
                        <ItemDescription
                          className="line-clamp-none"
                          lang={locale() === "fr" ? undefined : "fr"}
                        >
                          {ecartee.raison}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                    {index !== catalogue.data.ecartees.length - 1 && (
                      <Separator />
                    )}
                  </StaggerItem>
                ))}
              </PageRows>
            </PageSection>
          ) : null}

          {miseAJour.length > 0 ? (
            <PageSection
              description={t(
                "Une nouvelle version de leur fiche est livrée. Ouvrez-la pour voir ce qu'elle change avant de l'appliquer.",
                "A new version of their entry has shipped. Open it to see what it changes before applying it.",
              )}
              title={t("Mises à jour", "Updates")}
            >
              <PageRows>
                {miseAJour.map((installation, index) => (
                  <StaggerItem index={index} key={installation.installId}>
                    <Item
                      render={(props) => (
                        <Link
                          {...props}
                          params={{ installId: installation.installId }}
                          to="/admin/catalogue/mise-a-jour/$installId"
                        />
                      )}
                      size="sm"
                    >
                      <ItemMedia variant="icon">
                        <IconRefresh />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{installation.entryName}</ItemTitle>
                        <ItemDescription className="line-clamp-none">
                          {t(
                            `Version ${installation.vers} proposée, version ${installation.depuis} installée · ${installation.noms.join(", ")}`,
                            `Version ${installation.vers} offered, version ${installation.depuis} installed · ${installation.noms.join(", ")}`,
                          )}
                        </ItemDescription>
                      </ItemContent>
                      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </Item>
                    {index !== miseAJour.length - 1 && <Separator />}
                  </StaggerItem>
                ))}
              </PageRows>
            </PageSection>
          ) : null}

          <PageSection
            description={t(
              "Supprimer un collègue installé révoque aussi les règles d'action que sa fiche avait posées.",
              "Deleting an installed Bot also revokes the approval rules its entry set.",
            )}
            title={t("Collègues IA installés", "Installed Bots")}
          >
            {/*
             * Toujours dans la page, vide tant que rien n'est supprimé : un lecteur d'écran annonce ce
             * qui change dans une région vivante déjà là.
             */}
            <p className={cn("text-sm", dit && "mt-4")} role="status">
              {dit}
            </p>
            {catalogue.data.installations.length === 0 ? (
              <PageEmpty
                icon={IconUsers}
                title={t("Aucun collègue IA installé", "No installed Bots")}
              >
                {t(
                  "Un collègue IA installé depuis une fiche apparaîtra ici.",
                  "A Bot installed from an entry will appear here.",
                )}
              </PageEmpty>
            ) : (
              <PageRows>
                {catalogue.data.installations.map((installe, index) => (
                  <StaggerItem index={index} key={installe.agentId}>
                    <Item size="sm">
                      <ItemMedia>
                        <span aria-hidden="true" className="flex">
                          <ColleagueFace
                            name={installe.name}
                            seed={installe.avatarSeed || installe.agentId}
                          />
                        </span>
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{installe.name}</ItemTitle>
                        {/* La fiche, sa version et ses règles : à lire en entier, même sur un téléphone. */}
                        <ItemDescription className="line-clamp-none">
                          {resume(installe)}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Button
                          render={(props) => (
                            <Link
                              {...props}
                              params={{ agentId: installe.agentId }}
                              to="/bots/$agentId"
                            />
                          )}
                          size="sm"
                          variant="ghost"
                        >
                          {t("Ouvrir", "Open")}
                        </Button>
                        <Button
                          onClick={() => {
                            setDit(null);
                            setASupprimer(installe);
                            setOuvert(true);
                          }}
                          size="sm"
                          variant="outline"
                        >
                          {t("Supprimer", "Delete")}
                        </Button>
                      </ItemActions>
                    </Item>
                    {index !== catalogue.data.installations.length - 1 && (
                      <Separator />
                    )}
                  </StaggerItem>
                ))}
              </PageRows>
            )}
          </PageSection>
        </>
      )}
      <SupprimerCollegueDialog
        collegue={aSupprimer}
        onOpenChange={setOuvert}
        onSupprime={setDit}
        open={ouvert}
      />
    </PageShell>
  );
}

/**
 * Escouade (#98) : les installations dont le serveur propose une version plus récente, une par
 * installation (une équipe se met à jour ensemble), avec les noms de ses collègues.
 */
export function misesAJour(installations: readonly CollegueInstalle[]): {
  installId: string;
  entryName: string;
  depuis: number;
  vers: number;
  noms: string[];
}[] {
  const parInstallation = new Map<
    string,
    {
      installId: string;
      entryName: string;
      depuis: number;
      vers: number;
      noms: string[];
    }
  >();
  for (const installe of installations) {
    if (!installe.miseAJour) continue;
    const deja = parInstallation.get(installe.installId);
    if (deja) {
      deja.noms.push(installe.name);
      deja.depuis = Math.min(deja.depuis, installe.version);
      continue;
    }
    parInstallation.set(installe.installId, {
      installId: installe.installId,
      entryName: installe.entryName,
      depuis: installe.version,
      vers: installe.miseAJour.version,
      noms: [installe.name],
    });
  }
  return [...parInstallation.values()];
}

/** La fiche, sa version, la date d'installation et les règles encore en vigueur. */
function resume(installe: CollegueInstalle): string {
  const date = new Date(installe.installedAt).toLocaleDateString(intlLocale(), {
    dateStyle: "long",
  });
  const regles =
    installe.regles === 0
      ? t("aucune règle d'action", "no approval rules")
      : t(
          `${installe.regles} ${plural(installe.regles, "règle d'action", "règles d'action")}`,
          `${installe.regles} approval ${installe.regles === 1 ? "rule" : "rules"}`,
        );
  return t(
    `Fiche « ${installe.entryName} », version ${installe.version} · installé le ${date} · ${regles}`,
    `Entry "${installe.entryName}", version ${installe.version} · installed ${date} · ${regles}`,
  );
}
