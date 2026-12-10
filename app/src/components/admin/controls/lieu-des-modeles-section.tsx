// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type Icon,
  IconBox,
  IconCloud,
  IconMessages,
  IconMicrophone,
  IconPhone,
  IconPlugConnected,
  IconScan,
  IconShieldCheck,
  IconWorld,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { t } from "@/lib/i18n";
import {
  type Lieu,
  type LieuDeService,
  lieuxDesModelesQueryOptions,
  type UsageDuModele,
} from "@/lib/models/queries";
import { deProduit, PRODUCT } from "@/lib/product-name";

/**
 * Escouade (#589) : où un modèle est servi, comme l'écran le dit. Lu à chaque appel, pas au
 * chargement du module, pour suivre la langue de l'interface.
 */
export function lieuLabel(lieu: Lieu): string {
  switch (lieu) {
    case "ue":
      return t("Union européenne", "European Union");
    case "instance":
      return t("Sur ce déploiement", "On this deployment");
    case "hors-ue":
      return t("Hors Union européenne", "Outside the European Union");
    default:
      return t("Lieu inconnu", "Unknown location");
  }
}

const USAGE_ICONS: Record<UsageDuModele, Icon> = {
  conversations: IconMessages,
  autre: IconCloud,
  conteneurs: IconBox,
  dictee: IconMicrophone,
  ocr: IconScan,
  voix: IconPhone,
  relais: IconPlugConnected,
};

/** Ce qui part à une adresse de modèle : le titre de sa ligne. */
function usageLabel(usage: UsageDuModele): string {
  switch (usage) {
    case "conversations":
      return t("Conversations des collègues IA", "Bots' conversations");
    case "autre":
      return t("Autre adresse de modèles", "Other model address");
    case "conteneurs":
      return t("Collègues IA en conteneur", "Bots in containers");
    case "dictee":
      return t("Dictée", "Dictation");
    case "ocr":
      return t("PDF scannés", "Scanned PDFs");
    case "voix":
      return t("Voix en direct", "Live voice");
    default:
      return t("Relais de connexion aux modèles", "Model sign-in relay");
  }
}

/** D'où vient le lieu, en quelques mots : ce que l'administrateur vérifie. */
export function origineDuLieu(lieu: LieuDeService): string {
  switch (lieu.origine) {
    case "produit":
      return lieu.fournisseur
        ? t(
            `${lieu.fournisseur}, lieu connu ${deProduit()}`,
            `${lieu.fournisseur}, location known to ${PRODUCT}`,
          )
        : t(`Lieu connu ${deProduit()}`, `Location known to ${PRODUCT}`);
    case "exploitant":
      return t("Déclaré dans MODELES_HOTES_UE", "Declared in MODELES_HOTES_UE");
    case "adresse-locale":
      return t("Adresse locale ou privée", "Local or private address");
    default:
      return t(
        "Ni connu ni déclaré dans MODELES_HOTES_UE",
        "Neither known nor declared in MODELES_HOTES_UE",
      );
  }
}

/**
 * Administration > Fournisseurs : où part ce qu'on envoie à chaque modèle, d'après l'adresse écrite
 * dans la configuration du déploiement, et si ce déploiement exige l'Union européenne. Des lignes à
 * lire seulement : l'exploitant change une adresse dans la configuration, pas ici.
 */
export function LieuDesModelesSection() {
  const lieux = useQuery(lieuxDesModelesQueryOptions());
  return (
    <PageSection
      description={t(
        "Chaque modèle reçoit ce que vos collègues IA lui envoient à l'adresse écrite dans la configuration du déploiement. Le lieu de service se lit de cette adresse.",
        "Each model receives what your Bots send it at the address written in the deployment's configuration. Where it's served is read from that address.",
      )}
      title={t("Lieu de service", "Where models are served")}
    >
      {lieux.isPending ? null : lieux.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Le lieu de service des modèles n'a pas pu être chargé. Rechargez la page.",
            "Couldn't load where the models are served. Reload the page.",
          )}
        </p>
      ) : (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              {lieux.data.exigeUe ? <IconShieldCheck /> : <IconWorld />}
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {lieux.data.exigeUe
                  ? t("Union européenne exigée", "European Union required")
                  : t(
                      "Union européenne non exigée",
                      "European Union not required",
                    )}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {lieux.data.exigeUe
                  ? t(
                      "La configuration (MODELES_EN_UE=exige) refuse tout modèle servi hors de l'Union européenne ou dont le lieu n'est pas connu, et toute adresse locale ou privée que MODELES_HOTES_UE ne déclare pas.",
                      "The configuration (MODELES_EN_UE=exige) refuses any model served outside the European Union or whose location isn't known, and any local or private address that MODELES_HOTES_UE doesn't declare.",
                    )
                  : t(
                      "Un modèle peut être servi hors de l'Union européenne. Pour le refuser, l'exploitant écrit MODELES_EN_UE=exige dans la configuration.",
                      "A model may be served outside the European Union. To refuse it, the operator writes MODELES_EN_UE=exige in the configuration.",
                    )}
              </ItemDescription>
            </ItemContent>
          </Item>
          {lieux.data.usages.some(
            (usage) => usage.usage === "conversations",
          ) ? null : (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconMessages />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{usageLabel("conversations")}</ItemTitle>
                  <ItemDescription>
                    {t(
                      "Aucune adresse de modèle n'est écrite : aucun modèle n'est appelé.",
                      "No model address is written: no model is called.",
                    )}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          )}
          {lieux.data.usages.map((usage) => {
            const UsageIcon = USAGE_ICONS[usage.usage];
            return (
              <Fragment key={`${usage.usage}-${usage.variable}`}>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <UsageIcon />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{usageLabel(usage.usage)}</ItemTitle>
                    {/*
                     * `wrap-anywhere` : un hôte ou une variable sans espace se coupe où il faut. Le
                     * contenu se rétrécit alors sans pousser le lieu à la ligne, qui reste à droite
                     * sur chaque ligne, sur mobile comme sur ordinateur.
                     */}
                    <ItemDescription className="line-clamp-none wrap-anywhere">
                      {[usage.hote, usage.variable, origineDuLieu(usage)]
                        .filter(Boolean)
                        .join(" · ")}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-right text-muted-foreground text-sm">
                      {lieuLabel(usage.lieu)}
                    </span>
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      )}
    </PageSection>
  );
}
