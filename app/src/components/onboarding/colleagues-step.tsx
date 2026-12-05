// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

/**
 * Escouade (#84, spec 03 §2) : l'étape « Vos collègues IA », la dernière de l'accueil.
 *
 * Les collègues IA de l'administration, avec leur avatar et leur rôle en une ligne, le chef d'équipe
 * en premier ; sans paquet, les collègues intégrés. La liste et le collègue du bouton viennent du
 * serveur (`GET /api/accueil`, `server/src/accueil/propositions.ts`).
 *
 * Son bouton termine l'accueil et ouvre une nouvelle conversation avec le chef d'équipe, ou, sans
 * chef d'équipe, avec le premier collègue (`finish(cible)`), où attendent les propositions de
 * première tâche. « Passer » termine l'accueil et ouvre la page d'accueil, sans conversation.
 */
export function useColleaguesStep({
  finish,
  finished,
  pending,
  notice,
}: {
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
  const collegues = accueil.data?.collegues ?? [];
  const cible = collegues.find(
    (collegue) => collegue.id === accueil.data?.cible,
  );
  return {
    id: "colleagues",
    title: t("Vos collègues IA", "Your Bots"),
    intro: () => (
      <StepIntro>
        <p>
          {t(
            "Chacun a son rôle. Écrivez à l'un d'eux pour commencer : il vous propose une première tâche, qui ne fait que lire.",
            "Each one has a role. Message one of them to start: they suggest a first task that only reads.",
          )}
        </p>
      </StepIntro>
    ),
    demo: () => (
      <ColleagueList
        collegues={collegues}
        failed={accueil.isError}
        loading={accueil.isPending}
      />
    ),
    primaryLabel: finished
      ? t("C'est prêt", "All set")
      : cible
        ? t(`Écrire à ${cible.name}`, `Message ${cible.name}`)
        : t("Commencer", "Get started"),
    primaryDone: finished,
    primaryPending: pending,
    onPrimary: () => finish(cible?.id),
    onSkip: () => finish(),
    skipDisabled: pending || finished,
    notice,
  };
}

/**
 * Les collègues, un par ligne : l'avatar, le nom, « Chef d'équipe » s'il l'est, et son rôle. Le chef
 * d'équipe porte aussi la pastille du béret sur sa tête (#86, spec 07), comme dans l'application.
 */
function ColleagueList({
  collegues,
  loading,
  failed,
}: {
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
  return (
    <ul
      aria-label={t("Vos collègues IA", "Your Bots")}
      className="flex flex-col gap-2"
      data-onboarding-colleagues=""
    >
      {collegues.map((collegue) => (
        <li
          className="flex items-start gap-3 rounded-xl border border-border bg-card px-4 py-3"
          data-colleague={collegue.id}
          key={collegue.id}
        >
          {/* Le nom est écrit à côté : la tête n'est qu'une image. */}
          <span aria-hidden="true" className="inline-flex">
            <ColleagueFace
              name={collegue.name}
              seed={collegue.avatarSeed}
              size={40}
              teamLead={collegue.teamLead}
            />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-sm">{collegue.name}</span>
              {collegue.teamLead ? (
                /*
                 * Le texte en couleur de texte, pas en violet : `text-primary` sur sa teinte ne tenait
                 * pas 4,5:1 (4,48 en clair, 2,87 en sombre). Vérifié dans design-tokens.test.ts.
                 */
                <span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-foreground text-xs">
                  {t("Chef d'équipe", "Team lead")}
                </span>
              ) : null}
            </span>
            {collegue.roleDescription ? (
              <span className="mt-0.5 block text-muted-foreground text-sm">
                {collegue.roleDescription}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
