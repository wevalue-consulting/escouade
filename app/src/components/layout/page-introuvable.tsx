// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconArrowLeft, IconMapPinQuestion } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { BrandName } from "@/components/edition/brand-name";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { t } from "@/lib/i18n";
import { deProduit, PRODUCT } from "@/lib/product-name";
import { SCREEN_ID } from "@/lib/screen-focus";

/**
 * Escouade (#530) : UNE ADRESSE INCONNUE LE DIT. Elle renvoyait à l'accueil sans un mot
 * (`<Navigate to="/">` dans `__root.tsx`) : une personne qui suivait un lien ancien, ou avait fait une
 * faute de frappe, se retrouvait ailleurs sans savoir pourquoi. Cette page dit que l'adresse ne mène
 * à rien, et offre un lien vers l'accueil, où la garde décide comme avant : la connexion pour un
 * visiteur, la prise en main pour qui ne l'a pas finie, l'application sinon.
 *
 * Hors de la coquille de l'application (barre latérale) : elle est dessinée par la route racine,
 * au-dessus de la garde de connexion, et ne lit donc rien du serveur. Les jetons du thème seulement,
 * en clair comme en sombre.
 */
export function PageIntrouvable() {
  return (
    <main
      id={SCREEN_ID}
      className="flex min-h-dvh flex-col bg-background text-foreground"
      data-page-introuvable=""
    >
      <div className="flex items-center gap-2 px-6 pt-6 text-sm font-semibold">
        <EscouadeLogo size={24} />
        <BrandName>{PRODUCT}</BrandName>
      </div>
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <IconMapPinQuestion />
          </EmptyMedia>
          <h1 className="text-xl font-semibold tracking-tight text-pretty">
            {t("Page introuvable", "Page not found")}
          </h1>
          <EmptyDescription>
            {t(
              `Cette adresse ne mène à aucune page ${deProduit()}. Elle a peut-être changé, ou contient une faute de frappe.`,
              `This address doesn't lead to any page in ${PRODUCT}. It may have changed, or contain a typo.`,
            )}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          {/* A link, since it goes somewhere: drawn as a button, read as a link. */}
          <Link className={buttonVariants({ size: "lg" })} to="/">
            <IconArrowLeft />
            {t("Retour à l'accueil", "Back to home")}
          </Link>
        </EmptyContent>
      </Empty>
    </main>
  );
}
