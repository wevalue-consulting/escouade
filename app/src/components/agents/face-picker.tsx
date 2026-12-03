// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  COLLEAGUE_FACES,
  ColleagueFace,
  faceSeed,
} from "@/components/agents/colleague-face";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Une tête au hasard parmi les 24, pour un nouveau collègue IA. */
export function randomFaceSeed(): string {
  return faceSeed(Math.floor(Math.random() * COLLEAGUE_FACES.length));
}

/**
 * Le choix de la tête d'un collègue IA : les 24 têtes, en boutons radio natifs. La tête choisie
 * est entourée de bleu et regarde la personne (état « terminé », elle sourit).
 */
export function FacePicker({
  value,
  onChange,
  name,
}: {
  value: string;
  onChange: (seed: string) => void;
  /** Le nom du collègue IA, pour annoncer chaque tête. */
  name: string;
}) {
  const label = name.trim() || t("le collègue IA", "the Bot");
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 font-medium text-sm">
        {t("Sa tête", "Its face")}
      </legend>
      <div className="grid grid-cols-8 gap-1.5">
        {COLLEAGUE_FACES.map((_, index) => {
          const seed = faceSeed(index);
          const chosen = seed === value;
          return (
            <label
              className={cn(
                "flex aspect-square cursor-pointer items-center justify-center border border-transparent p-1 hover:bg-accent has-focus-visible:outline-3 has-focus-visible:outline-ring",
                chosen && "border-primary bg-accent ring-2 ring-primary",
              )}
              data-face={seed}
              key={seed}
            >
              <input
                aria-label={t(
                  `Tête ${index + 1} pour ${label}`,
                  `Face ${index + 1} for ${label}`,
                )}
                checked={chosen}
                className="sr-only"
                name="colleague-face"
                onChange={() => onChange(seed)}
                type="radio"
                value={seed}
              />
              <ColleagueFace
                name=""
                seed={seed}
                size={32}
                state={chosen ? "done" : "idle"}
              />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
