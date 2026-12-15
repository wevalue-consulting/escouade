// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { Button } from "@/components/ui/button";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

/**
 * Escouade (#1055) : combien de collègues la personne peut garder dans sa barre de gauche depuis
 * l'accueil. « Deux ou trois », dit l'issue ; au-delà, la recherche et **Collègues IA** les trouvent.
 */
export const KEPT_MAX = 3;

// #1055, #895. Garder la cible, le choix et l'assistant. Réserver ensuite
// une place au catalogue, si possible à un collègue qui a une première tâche.
const SHORT_LIST_SIZE = 4;
function shortList(accueil: Accueil, choice?: string) {
  const available = new Map(accueil.collegues.map((c) => [c.id, c]));
  const installed = accueil.collegues.filter((c) => c.catalogue);
  const offered = accueil.propositions.map((p) => p.agentId);
  const firstInstalled =
    offered.find((id) => available.get(id)?.catalogue) ?? installed[0]?.id;
  const shown = new Set<string>();
  const names = new Set<string>();
  for (const id of [
    choice,
    accueil.cible,
    "general-assistant",
    firstInstalled,
    ...offered,
    ...available.keys(),
  ]) {
    const colleague = id && available.get(id);
    if (!colleague) continue;
    // Un homonyme reste accessible dans la liste complète. Une sélection
    // explicite ou la cible du service ne disparaît jamais à la réduction.
    if (
      names.has(colleague.name) &&
      id !== choice &&
      id !== accueil.cible &&
      id !== "general-assistant"
    )
      continue;
    shown.add(colleague.id);
    names.add(colleague.name);
    if (shown.size === SHORT_LIST_SIZE) break;
  }
  return accueil.collegues.filter((c) => shown.has(c.id));
}

export function useColleaguesStep({
  finish,
  finished,
  pending,
  notice,
  preview = false,
}: {
  /** « Découvrir » présente les collègues sans ouvrir de conversation. */
  preview?: boolean;
  /**
   * Termine l'accueil, puis ouvre une conversation avec `agentId`, ou la page d'accueil sans lui.
   * `kept` : les collègues que la personne garde dans sa barre (#1055), épinglés avant la fin.
   */
  finish: (agentId?: string, kept?: readonly string[]) => void;
  /** L'accueil est terminé : l'application s'ouvre. */
  finished: boolean;
  /** La fin de l'accueil est en cours d'enregistrement. */
  pending: boolean;
  /** Ce qui s'affiche au-dessus des boutons, comme une fin d'accueil qui a échoué. */
  notice?: OnboardingStep["notice"];
}): OnboardingStep {
  const accueil = useQuery(accueilQueryOptions());
  const [choice, setChoice] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  // Escouade (#1055) : les collègues à garder dans la barre, dans l'ordre où la personne les coche.
  const [kept, setKept] = useState<readonly string[]>([]);
  const collegues = accueil.data?.collegues ?? [];
  const cible = accueil.isError
    ? undefined
    : collegues.find(
        (collegue) => collegue.id === (choice ?? accueil.data?.cible),
      );
  const selection =
    !preview && accueil.data ? shortList(accueil.data, choice) : collegues;
  const shortened = selection.length < collegues.length;
  const shown = expanded ? collegues : selection;
  const name = cible ? nomCollegue(cible) : null;
  // Un collègue coché reste proposé quand la liste se réduit : la case ne disparaît pas sous la main.
  const keepable = collegues.filter(
    (collegue) =>
      shown.some(({ id }) => id === collegue.id) || kept.includes(collegue.id),
  );
  return {
    id: "colleagues",
    title: t("Vos collègues IA", "Your Bots"),
    intro: () => (
      <StepIntro>
        <p>
          {preview
            ? t("Chaque collègue IA a son rôle.", "Each Bot has a role.")
            : t(
                "Choisissez à qui écrire. Vous pourrez changer de collègue IA à tout moment.",
                "Choose who to message. You can switch Bots at any time.",
              )}
        </p>
      </StepIntro>
    ),
    demo: () => (
      <>
        {shortened && !accueil.isError && (
          <Button
            type="button"
            aria-expanded={expanded}
            variant="ghost"
            className="mb-2 w-full"
            disabled={pending || finished}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? t("Réduire la liste", "Show fewer Bots")
              : t(
                  `Voir les ${collegues.length} collègues IA`,
                  `Show all ${collegues.length} Bots`,
                )}
          </Button>
        )}
        <ColleagueList
          collegues={shown}
          failed={accueil.isError}
          loading={accueil.isPending}
          selected={cible?.id}
          disabled={pending || finished}
          onSelect={preview ? undefined : setChoice}
        />
        {!preview && !accueil.isError && keepable.length > 1 ? (
          <KeepInSidebar
            collegues={keepable}
            kept={kept}
            disabled={pending || finished}
            onChange={setKept}
          />
        ) : null}
      </>
    ),
    primaryLabel: finished
      ? t("C'est prêt", "All set")
      : name
        ? t(`Écrire à ${name}`, `Message ${name}`)
        : t("Commencer", "Get started"),
    primaryDone: finished,
    primaryPending: pending,
    primaryDisabled: finished,
    onPrimary: () =>
      finish(
        cible?.id,
        kept.filter((id) => collegues.some((collegue) => collegue.id === id)),
      ),
    onSkip: () => finish(),
    skipDisabled: pending || finished,
    notice,
  };
}

/**
 * Escouade (#1055) : garder deux ou trois collègues dans sa barre de gauche, en les épinglant.
 *
 * Un groupe de cases à part, sous la liste, plutôt qu'une case dans chaque ligne : la ligne est déjà
 * l'étiquette du bouton radio qui choisit à qui écrire, et une case à l'intérieur d'une étiquette
 * en brouillerait le sens. `fieldset` et `legend` nomment le groupe ; la limite est dite dans
 * l'aide, liée par `aria-describedby`, et les cases restantes se désactivent une fois la limite
 * atteinte (Modern Web Guidance, « forms »). Chaque ligne offre une cible d'au moins 44 px de haut,
 * et une case désactivée se voit : opacité réduite et curseur interdit (guide « checkbox »). Rien
 * n'est coché d'avance, et rien n'est épinglé avant le bouton de l'étape : « Passer » n'épingle rien.
 */
function KeepInSidebar({
  collegues,
  kept,
  disabled,
  onChange,
}: {
  collegues: Accueil["collegues"];
  kept: readonly string[];
  disabled: boolean;
  onChange: (kept: readonly string[]) => void;
}) {
  const helpId = useId();
  const full = kept.length >= KEPT_MAX;
  return (
    <fieldset
      aria-describedby={helpId}
      className="mt-4 rounded-xl border border-border px-4 py-3"
      data-onboarding-keep=""
    >
      <legend className="px-1 font-medium text-sm">
        {t("Garder dans votre barre de gauche", "Keep in your sidebar")}
      </legend>
      <p className="text-muted-foreground text-sm" id={helpId}>
        {t(
          `${KEPT_MAX} collègues IA au plus. Ils restent en tête de votre barre, avec leurs sujets ; vous pourrez les désépingler à tout moment.`,
          `${KEPT_MAX} Bots at most. They stay at the top of your sidebar with their topics; you can unpin them at any time.`,
        )}
      </p>
      <ul className="mt-2 flex flex-col">
        {collegues.map((collegue) => {
          const checked = kept.includes(collegue.id);
          return (
            <li key={collegue.id}>
              <label className="flex min-h-11 items-center gap-2 text-sm has-enabled:cursor-pointer has-disabled:cursor-not-allowed has-disabled:opacity-60">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 accent-primary"
                  value={collegue.id}
                  checked={checked}
                  disabled={disabled || (full && !checked)}
                  onChange={() =>
                    onChange(
                      checked
                        ? kept.filter((id) => id !== collegue.id)
                        : [...kept, collegue.id],
                    )
                  }
                />
                {nomCollegue(collegue)}
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

/**
 * Les collègues, un par ligne, dans l'ordre que le serveur donne : l'avatar, le nom et son rôle.
 */
function ColleagueList({
  collegues,
  loading,
  failed,
  selected,
  onSelect,
  disabled,
}: {
  selected?: string;
  onSelect?: (id: string) => void;
  disabled: boolean;
  collegues: Accueil["collegues"];
  loading: boolean;
  failed: boolean;
}) {
  if (loading)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {t("Chargement…", "Loading…")}
      </p>
    );
  if (failed)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        {t(
          "Impossible de charger vos collègues IA. Vous les retrouverez dans l'application.",
          "Couldn't load your Bots. You'll find them in the app.",
        )}
      </p>
    );
  const Row = onSelect ? "label" : "div";
  const list = (
    <ul
      aria-label={t("Vos collègues IA", "Your Bots")}
      className="flex flex-col gap-2"
      data-onboarding-colleagues=""
    >
      {collegues.map((collegue) => (
        <li data-colleague={collegue.id} key={collegue.id}>
          <Row className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-3 has-focus-visible:ring-ring has-enabled:cursor-pointer has-enabled:hover:bg-muted">
            {/* Le nom est écrit à côté : la tête n'est qu'une image. */}
            <span aria-hidden="true" className="inline-flex">
              <ColleagueFace
                name={collegue.name}
                seed={collegue.avatarSeed}
                size={40}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-sm">
                  {nomCollegue(collegue)}
                </span>
              </span>
              {collegue.roleDescription ? (
                <span className="mt-0.5 block text-muted-foreground text-sm">
                  {collegue.roleDescription}
                </span>
              ) : null}
            </span>
            {onSelect && (
              <input
                type="radio"
                name="onboarding-colleague"
                className="size-4 shrink-0 accent-primary"
                value={collegue.id}
                checked={collegue.id === selected}
                disabled={disabled}
                onChange={() => onSelect(collegue.id)}
              />
            )}
          </Row>
        </li>
      ))}
    </ul>
  );
  if (!onSelect) return list;
  /*
   * Escouade (#1556) : les boutons radio forment un groupe nommé, comme les cases de
   * `KeepInSidebar` (RGAA 11.5 et 11.6 ; Modern Web Guidance, « forms » : `fieldset` et `legend`
   * en premier enfant). Arrivé sur le premier radio, un lecteur d'écran dit quel choix il tranche.
   * La légende n'est lue qu'au lecteur d'écran : l'introduction de l'étape, à côté, dit déjà
   * « Choisissez à qui écrire ». Dans **Découvrir**, sans radio, la liste reste seule.
   */
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" data-onboarding-choice="">
      <legend className="sr-only">
        {t("Choisir à qui écrire", "Choose who to message")}
      </legend>
      {list}
    </fieldset>
  );
}
