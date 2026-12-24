// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import type { useGroupHistory } from "@/lib/groups-history";
import { t } from "@/lib/i18n";

/** Combien de temps la phrase annoncée reste dans la région. */
const ANNOUNCEMENT_MS = 10_000;

type Place = {
  /** La première ligne d'avant, et où elle était à l'écran. */
  line: Element | null;
  top: number;
  focused: boolean;
};

/**
 * Escouade (#1927) : en haut d'un groupe dont le début n'est pas affiché, ce qui le dit et le bouton
 * qui le charge, page par page. Rien une fois au début.
 *
 * LA PLACE DE LECTURE NE BOUGE PAS. La première ligne d'avant est mesurée juste avant et juste après
 * l'affichage de la page, et le défilement rend l'écart. L'ancrage du navigateur ne suffit pas : il ne
 * joue pas tout en haut du fil, et Safari 17.4 ne l'a pas. Là où il joue, la seconde mesure en tient
 * déjà compte, et l'écart à rendre est nul (`groupe-debut-navigateur.test.tsx`, dans Chromium).
 *
 * LE FOCUS SUIT LA LECTURE. Le bouton le garde pendant le chargement (`aria-disabled`). Une fois la page
 * affichée, il est loin au-dessus de l'écran, ou parti : le focus passe à la première ligne d'avant, là
 * où la personne lisait. Resté sur le bouton, la touche Tab suivante ramènerait l'écran tout en haut.
 *
 * À placer juste avant la première ligne, dans la colonne du fil.
 */
export function OlderGroupMessages({
  history,
  viewport,
}: {
  history: Omit<ReturnType<typeof useGroupHistory>, "lines">;
  viewport: RefObject<HTMLElement | null>;
}) {
  const { older, loading, error, load } = history;
  const block = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const place = useRef<Place | null>(null);
  const [said, setSaid] = useState<{ id: number; count: number } | null>(null);

  // À chaque rendu : celui qui suit la mesure est celui de la page arrivée.
  useLayoutEffect(() => {
    const before = place.current;
    const element = viewport.current;
    if (!before || !element) return;
    place.current = null;
    if (before.line?.isConnected)
      element.scrollTop += before.line.getBoundingClientRect().top - before.top;
    if (before.focused && before.line instanceof HTMLElement) {
      before.line.tabIndex = -1;
      before.line.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    if (said === null) return;
    const timer = setTimeout(() => setSaid(null), ANNOUNCEMENT_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const loadOlder = async () => {
    const count = await load(() => {
      const line = block.current?.nextElementSibling ?? null;
      place.current = {
        line,
        top: line?.getBoundingClientRect().top ?? 0,
        focused: document.activeElement === button.current,
      };
    });
    if (count !== null) setSaid((last) => ({ id: (last?.id ?? 0) + 1, count }));
  };

  return (
    <>
      {/* Dans la page dès l'ouverture : une région créée avec son texte n'est pas toujours lue. */}
      <div
        aria-atomic="true"
        aria-live="polite"
        className="sr-only"
        data-slot="older-announcer"
      >
        {said === null ? null : (
          <p key={said.id}>
            {t(
              `Messages plus anciens chargés : ${said.count}.`,
              `Older messages loaded: ${said.count}.`,
            )}{" "}
            {older
              ? null
              : t(
                  "Vous êtes au début de la conversation.",
                  "You're at the start of the conversation.",
                )}
          </p>
        )}
      </div>
      {older ? (
        <div
          className="flex flex-col items-center gap-2 text-center"
          data-slot="older-messages"
          ref={block}
        >
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t(
                "Le début de la conversation n'est pas affiché.",
                "The start of this conversation isn't shown.",
              )}
            </p>
          )}
          <Button
            aria-disabled={loading}
            className="aria-disabled:opacity-50"
            onClick={() => void loadOlder()}
            ref={button}
            size="sm"
            type="button"
            variant="outline"
          >
            {loading
              ? t(
                  "Chargement des messages plus anciens…",
                  "Loading older messages…",
                )
              : error
                ? t("Réessayer", "Try again")
                : t("Charger les messages plus anciens", "Load older messages")}
          </Button>
        </div>
      ) : null}
    </>
  );
}
