// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { appConfig } from "@/lib/generated/application-config";
import { t } from "@/lib/i18n";

/**
 * Le bandeau bleu nuit en tête de l'application, comme les écrans du site : le logo et le nom du
 * produit à gauche, la personne connectée à droite. Fixé en haut de la fenêtre ; `theme.css` décale la barre latérale
 * et la page de sa hauteur (`--band-height`).
 *
 * Avec le thème DSFR (#3), il prend les couleurs de l'en-tête du DSFR : fond blanc, filet, titre en
 * gris des titres (`themes/dsfr.css`). Le bloc-marque de l'État n'y est pas dessiné : il n'est pas
 * livré avec Escouade.
 */
export function EscouadeBand() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const who = user?.name || user?.email;
  return (
    <header className="escouade-band" data-slot="escouade-band">
      <Link
        to="/"
        className="escouade-band-name"
        aria-label={t(
          `${appConfig.brand.productName}, accueil`,
          `${appConfig.brand.productName}, home`,
        )}
      >
        <EscouadeLogo size={28} />
        {appConfig.brand.productName}
      </Link>
      {who ? <span className="escouade-band-person">{who}</span> : null}
    </header>
  );
}
