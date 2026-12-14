// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconFileCheck,
  IconShieldCheck,
  IconShieldExclamation,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type RegistreProtection,
  registreProtectionQueryOptions,
} from "@/lib/audit/queries";
import { t } from "@/lib/i18n";

/** Ce que le compte de l'application peut encore faire, une phrase par raison. */
function raison(faille: string): string {
  switch (faille) {
    case "superutilisateur":
      return t("il est superutilisateur", "it is a superuser");
    case "creation_de_roles":
      return t(
        "il peut créer des rôles (CREATEROLE)",
        "it can create roles (CREATEROLE)",
      );
    case "proprietaire":
      return t("il possède la table du registre", "it owns the audit table");
    case "droits":
      return t(
        "il a le droit de modifier ou de supprimer des lignes",
        "it may update or delete rows",
      );
    case "declencheurs":
      return t(
        "un déclencheur du registre manque ou est désactivé",
        "a trigger of the trail is missing or disabled",
      );
    case "fonction":
      return t(
        "il possède la fonction des déclencheurs",
        "it owns the triggers' function",
      );
    case "schema":
      return t("il possède le schéma public", "it owns the public schema");
    case "base":
      return t("il possède la base", "it owns the database");
    case "replication":
      return t(
        "il peut couper les déclencheurs (session_replication_role)",
        "it can switch the triggers off (session_replication_role)",
      );
    default:
      return faille;
  }
}

function conservation(protection: RegistreProtection): string {
  const jours = protection.conservation?.jours;
  if (jours === null)
    return t(
      "La purge ne supprime rien : la conservation est illimitée.",
      "Retention never deletes anything: the trail is kept indefinitely.",
    );
  if (jours === undefined) return "";
  return t(
    `La purge garde au moins ${jours} jours, quelle que soit AUDIT_RETENTION_DAYS.`,
    `Retention keeps at least ${jours} days, whatever AUDIT_RETENTION_DAYS says.`,
  );
}

/**
 * Escouade (#549) : Administration, Registre. Le registre tient-il contre le compte de base de
 * données de l'application, et comment vérifier un export.
 */
export function RegistreSection() {
  const protection = useQuery(registreProtectionQueryOptions());
  return (
    <PageSection
      description={t(
        "La base refuse toute modification du registre. Protégé, il tient aussi contre le compte de base de données de l'application.",
        "The database refuses any change to the trail. Once protected, it also holds against the application's database account.",
      )}
      title={t("Intégrité du registre", "Audit trail integrity")}
    >
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            {protection.data?.protege ? (
              <IconShieldCheck />
            ) : (
              <IconShieldExclamation />
            )}
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {protection.isPending
                ? t("Protection du registre", "Trail protection")
                : protection.error
                  ? t("Protection inconnue", "Protection unknown")
                  : protection.data.protege
                    ? t(
                        "Protégé contre le compte de l'application",
                        "Protected against the application's account",
                      )
                    : t("Non protégé", "Not protected")}
            </ItemTitle>
            <ItemDescription>
              {protection.isPending
                ? t("Lecture…", "Reading…")
                : protection.error
                  ? protection.error.message
                  : protection.data.protege
                    ? `${t(
                        `Le compte ${protection.data.compte} ajoute des lignes et les lit, sans pouvoir les modifier ni les supprimer.`,
                        `The ${protection.data.compte} account adds and reads rows, and can't change or delete them.`,
                      )} ${conservation(protection.data)}`.trim()
                    : t(
                        `Le compte ${protection.data.compte} peut modifier ou supprimer des lignes : ${(protection.data.failles ?? []).map(raison).join(" ; ")}. Suivez « Protéger le registre » dans le guide du RSSI.`,
                        `The ${protection.data.compte} account can change or delete rows: ${(protection.data.failles ?? []).map(raison).join("; ")}. Follow "Protect the trail" in the security officer's guide.`,
                      )}
            </ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconFileCheck />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Vérifier un export", "Check an export")}</ItemTitle>
            <ItemDescription>
              {t(
                "Exporter en CSV prend toute la période du filtre. Le registre inscrit ensuite le nombre de lignes et l'empreinte SHA-256 du fichier : comparez-la avec sha256sum.",
                "Export CSV takes the filter's whole period. The trail then records the row count and the file's SHA-256 fingerprint: compare it with sha256sum.",
              )}
            </ItemDescription>
          </ItemContent>
        </Item>
      </PageRows>
    </PageSection>
  );
}
