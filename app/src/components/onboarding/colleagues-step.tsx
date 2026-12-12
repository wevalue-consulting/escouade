// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { Button } from "@/components/ui/button";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

// #1055. Une sélection courte parmi les seuls collègues de l'accueil.
// La cible par défaut et le choix de la personne restent toujours visibles.
// Les premières tâches disponibles départagent les autres, sans modifier
// l'ordre du paquet ni créer d'épingle.
const SHORT_LIST_SIZE = 4;
function shortList(accueil: Accueil, choice?: string) {
  const available = new Set(accueil.collegues.map((c) => c.id));
  const shown = new Set<string>();
  for (const id of [
    choice,
    accueil.cible,
    "general-assistant",
    ...accueil.propositions.map((p) => p.agentId),
    ...available,
  ]) {
    if (id && available.has(id)) shown.add(id);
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
  /** Termine l'accueil, puis ouvre une conversation avec `agentId`, ou la page d'accueil sans lui. */
  finish: (agentId?: string) => void;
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
  const collegues = accueil.data?.collegues ?? [];
  const cible = accueil.isError
    ? undefined
    : collegues.find(
        (collegue) => collegue.id === (choice ?? accueil.data?.cible),
      );
  const shortened = !preview && collegues.length > SHORT_LIST_SIZE;
  const shown =
    shortened && !expanded && accueil.data
      ? shortList(accueil.data, choice)
      : collegues;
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
      </>
    ),
    primaryLabel: finished
      ? t("C'est prêt", "All set")
      : cible
        ? t(`Écrire à ${cible.name}`, `Message ${cible.name}`)
        : t("Commencer", "Get started"),
    primaryDone: finished,
    primaryPending: pending,
    primaryDisabled: finished,
    onPrimary: () => finish(cible?.id),
    onSkip: () => finish(),
    skipDisabled: pending || finished,
    notice,
  };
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
  return (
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
                <span className="font-medium text-sm">{collegue.name}</span>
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
}
