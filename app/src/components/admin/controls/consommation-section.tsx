// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconChartBar, IconGauge } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type ConsommationJetons,
  consommationJetonsQueryOptions,
} from "@/lib/consommation/queries";
import { intlLocale, plural, t } from "@/lib/i18n";
import { PRODUCT, queProduit } from "@/lib/product-name";

const nombre = (n: number) => n.toLocaleString(intlLocale());

/** Les lignes de la section, dans l'ordre où l'administrateur les lit. Exporté pour les tests. */
export function lignesConsommation(donnees: ConsommationJetons) {
  const { plafondJournalier: plafond, jour, mois } = donnees;
  const sansMesure = (periode: ConsommationJetons["mois"]) =>
    periode.executions > 0 && periode.inconnues === periode.executions;
  const indisponible = t("Aucune mesure disponible", "No counts available");
  function quantite(periode: ConsommationJetons["mois"], jetons: number) {
    const minimum = periode.inconnues > 0 || periode.partielles > 0;
    return t(
      `${minimum ? "Au moins " : ""}${nombre(jetons)} jetons`,
      `${minimum ? "At least " : ""}${nombre(jetons)} tokens`,
    );
  }
  function total(periode: ConsommationJetons["mois"]) {
    if (sansMesure(periode)) return indisponible;
    const jetons = quantite(
      periode,
      periode.jetonsEntree + periode.jetonsSortie,
    );
    return t(
      `${jetons}, ${nombre(periode.executions)} ${plural(periode.executions, "exécution", "exécutions")}`,
      `${jetons}, ${nombre(periode.executions)} runs`,
    );
  }
  const maximum = quantite(jour, jour.plusForte);
  return [
    {
      titre: t("Plafond par personne", "Limit per person"),
      valeur:
        plafond === null
          ? t("Aucun plafond", "No limit")
          : t(
              `${nombre(plafond)} jetons sur 24 heures glissantes`,
              `${nombre(plafond)} tokens over a rolling 24 hours`,
            ),
      icone: IconGauge,
    },
    {
      titre: t("Ces 24 heures", "Last 24 hours"),
      valeur: total(jour),
      icone: IconChartBar,
    },
    {
      titre: t(
        "Plus forte consommation d'une personne",
        "Most used by one person",
      ),
      valeur: sansMesure(jour)
        ? indisponible
        : plafond === null
          ? maximum
          : t(
              `${maximum}, ${nombre(jour.auPlafond)} ${plural(jour.auPlafond, "personne", "personnes")} au plafond`,
              `${maximum}, ${nombre(jour.auPlafond)} ${jour.auPlafond === 1 ? "person" : "people"} at the limit`,
            ),
      icone: IconGauge,
    },
    {
      titre: t("Ces 30 jours", "Last 30 days"),
      valeur: total(mois),
      icone: IconChartBar,
    },
    {
      titre: t(
        "Exécutions avec mesure partielle, ces 30 jours",
        "Runs with a partial count, last 30 days",
      ),
      valeur:
        mois.partielles === undefined ? indisponible : nombre(mois.partielles),
      icone: IconChartBar,
    },
    {
      titre: t(
        "Exécutions sans mesure, ces 30 jours",
        "Runs with no count, last 30 days",
      ),
      valeur: nombre(mois.inconnues),
      icone: IconChartBar,
    },
  ];
}

/**
 * Administration, Fournisseurs : les jetons consommés par les collègues IA, et le plafond par
 * personne (#69). Rien par personne, comme la consommation de l'apprentissage. Le plafond se pose
 * dans la configuration du déploiement, pas ici : la description le dit.
 */
export function ConsommationSection() {
  const consommation = useQuery(consommationJetonsQueryOptions());
  const donnees = consommation.data;
  return (
    <PageSection
      description={
        donnees?.usageInconnu === "refuser"
          ? t(
              `Jetons d'entrée et de sortie de tous les collègues IA. Le plafond se règle dans la configuration du déploiement (BOT_DAILY_TOKEN_BUDGET). Un tour sur un collègue IA ${queProduit()} ne mesure pas est refusé (BOT_UNMETERED_TURNS=refuse).`,
              `Input and output tokens of every Bot. The limit is set in the deployment's configuration (BOT_DAILY_TOKEN_BUDGET). A turn on a Bot ${PRODUCT} does not count is refused (BOT_UNMETERED_TURNS=refuse).`,
            )
          : t(
              "Jetons d'entrée et de sortie de tous les collègues IA. Le plafond se règle dans la configuration du déploiement (BOT_DAILY_TOKEN_BUDGET). Seuls les jetons mesurés comptent pour le plafond.",
              "Input and output tokens of every Bot. The limit is set in the deployment's configuration (BOT_DAILY_TOKEN_BUDGET). Only measured tokens count towards the limit.",
            )
      }
      title={t("Consommation de jetons", "Token usage")}
    >
      {consommation.isPending ? null : consommation.error || !donnees ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger la consommation de jetons. Rechargez la page.",
            "Couldn't load token usage. Reload the page.",
          )}
        </p>
      ) : (
        <PageRows>
          {lignesConsommation(donnees).map((ligne, index, lignes) => (
            <Fragment key={ligne.titre}>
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
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
