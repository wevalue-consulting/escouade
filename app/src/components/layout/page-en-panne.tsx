// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconAlertTriangle } from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  type ErrorComponentProps,
  Link,
  useRouter,
} from "@tanstack/react-router";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { BrandName } from "@/components/edition/brand-name";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
} from "@/components/ui/empty";
import { useOptionalSidebar } from "@/components/ui/sidebar";
import { t } from "@/lib/i18n";
import { useOnline } from "@/lib/online";
import { PRODUCT } from "@/lib/product-name";
import { essaiDe, morceauManquant, reessayerPage } from "@/lib/reessayer-page";
import { focusArrival, focusLost, screenTarget } from "@/lib/screen-focus";

/**
 * Escouade (#2038) : UNE PAGE QUI CASSE LE DIT, dans la langue de l'interface. C'est le
 * `defaultErrorComponent` du routeur (`router.tsx`) ; avant lui, « Something went wrong! »
 * remplaçait toute l'application.
 *
 * OÙ IL S'AFFICHE. Le routeur pose cette frontière autour de chaque route, pour une erreur de
 * `beforeLoad`, de `loader` ou de rendu : la route en erreur est remplacée, ses parentes restent.
 * Une page casse donc dans le `<main>` du cadre, barre de gauche comprise ; une panne du cadre
 * (`/api/me` en échec) ou d'une page sans cadre prend toute la fenêtre, avec son propre `<main>`.
 *
 * Il ne montre ni l'erreur ni son texte, qui peuvent porter des données. React écrit le détail dans la
 * console, comme avant. Sans session, on n'arrive jamais ici : la garde mène à la connexion.
 *
 * Quand il manque un morceau de l'interface, d'ordinaire après une mise à jour, il le dit et son bouton
 * recharge la page entière. Il ne la recharge jamais seul : elle tournerait en boucle si le morceau
 * manquait toujours.
 */
export function PageEnPanne({ error }: ErrorComponentProps) {
  // Dans la coquille de l'application, `SidebarInset` est déjà le `<main>`.
  const dansLeCadre = useOptionalSidebar() !== null;
  if (dansLeCadre)
    return (
      <div className="flex min-h-0 flex-1 flex-col" data-page-en-panne="cadre">
        <SidebarToggleBar />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <Panne error={error} />
        </div>
      </div>
    );
  return (
    <main
      className="flex min-h-dvh flex-col bg-background text-foreground"
      data-page-en-panne="fenetre"
      // Celui de chaque écran, où mène « Aller au contenu » (#1999).
      id="contenu"
    >
      <div className="flex items-center gap-2 px-6 pt-6 text-sm font-semibold">
        <EscouadeLogo size={24} />
        <BrandName>{PRODUCT}</BrandName>
      </div>
      <Panne error={error} />
    </main>
  );
}

function Panne({ error }: { error: unknown }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const online = useOnline();
  const [venuDe] = useState(() => essaiDe(router));
  const [etat, setEtat] = useState<"arrivee" | "essai" | "echec">(
    venuDe === null ? "arrivee" : venuDe.fin === null ? "essai" : "echec",
  );
  const titre = useRef<HTMLHeadingElement>(null);
  const monte = useRef(false);
  const essaye = useRef(false);
  const aRecharger = morceauManquant(error);

  /*
   * L'écran qui casse emporte le focus : il va au titre, qu'un lecteur d'écran lit, comme à un
   * changement d'écran (#832). La page rouverte emporte à son tour celui du bouton. Tant que le
   * routeur charge, seule la coquille d'attente est là, et elle va partir : le focus attend la page.
   */
  useEffect(() => {
    monte.current = true;
    const doc = titre.current?.ownerDocument;
    if (doc && titre.current && focusLost(doc.activeElement, doc))
      focusArrival(titre.current);
    return () => {
      monte.current = false;
      if (!doc || !essaye.current) return;
      const rendre = () =>
        setTimeout(() => {
          if (!focusLost(doc.activeElement, doc)) return;
          const cible = screenTarget(doc);
          if (cible) focusArrival(cible);
        });
      if (router.state.status !== "pending") {
        rendre();
        return;
      }
      const arreter = router.subscribe("onResolved", () => {
        arreter();
        rendre();
      });
    };
  }, [router]);

  // Monté pendant l'essai, il n'a échoué que si cet écran est encore là quand il finit.
  useEffect(() => {
    if (!venuDe || venuDe.fin !== null) return;
    void venuDe.fini.then(() => setEtat("echec"));
  }, [venuDe]);

  const bloque = !online || etat === "essai";
  const rouvrir = async (versAccueil: boolean) => {
    essaye.current = true;
    setEtat("essai");
    try {
      await reessayerPage(router, queryClient, { versAccueil });
    } finally {
      if (monte.current) setEtat("echec");
    }
  };
  const accueil = (event: MouseEvent) => {
    // Ouvert dans un autre onglet, c'est un lien comme un autre. Hors ligne aussi : vider le cache
    // retirerait à l'accueil ce qu'il peut encore montrer.
    if (!online) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    void rouvrir(true);
  };

  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconAlertTriangle aria-hidden />
        </EmptyMedia>
        <h1
          className="text-xl font-semibold tracking-tight text-pretty focus:outline-none"
          data-slot="page-title"
          ref={titre}
          tabIndex={-1}
        >
          {t(
            "Cette page n'a pas pu s'afficher",
            "This page couldn't be displayed",
          )}
        </h1>
        <EmptyDescription>
          {aRecharger
            ? t(
                "L'interface a sans doute été mise à jour depuis que vous avez ouvert cette page. Rechargez la page pour continuer. Si cela continue, prévenez l'administrateur.",
                "The interface has probably been updated since you opened this page. Reload the page to continue. If it keeps happening, tell your administrator.",
              )
            : t(
                "Un problème est survenu à son ouverture. Réessayez dans un instant. Si cela continue, prévenez l'administrateur.",
                "Something went wrong while opening it. Try again in a moment. If it keeps happening, tell your administrator.",
              )}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap justify-center gap-2">
          {/* `aria-disabled` et non `disabled` : dans le cadre, le bouton garde le focus pendant l'essai. */}
          <Button
            aria-disabled={bloque}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (bloque) return;
              if (aRecharger) window.location.reload();
              else void rouvrir(false);
            }}
            size="lg"
          >
            {aRecharger
              ? t("Recharger la page", "Reload the page")
              : t("Réessayer", "Try again")}
          </Button>
          <Link
            className={buttonVariants({ size: "lg", variant: "outline" })}
            onClick={accueil}
            to="/"
          >
            {t("Retour à l'accueil", "Back to home")}
          </Link>
        </div>
        {/* Toujours dans la page, vide à l'arrivée : une région créée déjà pleine n'est pas toujours lue. */}
        <p className="min-h-5 text-muted-foreground text-sm" role="status">
          {!online
            ? t(
                "Vous êtes hors ligne. Réessayez au retour du réseau.",
                "You're offline. Try again once you're back online.",
              )
            : etat === "essai"
              ? t("Nouvel essai en cours…", "Trying again…")
              : etat === "echec"
                ? t(
                    "La page n'a toujours pas pu s'afficher.",
                    "The page still couldn't be displayed.",
                  )
                : null}
        </p>
      </EmptyContent>
    </Empty>
  );
}
