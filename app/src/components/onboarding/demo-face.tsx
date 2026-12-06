// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  ColleagueFace,
  type ColleagueState,
} from "@/components/agents/colleague-face";
import { t } from "@/lib/i18n";

/**
 * Escouade (#184, spec 10 §2) : la tête que dessinent les démonstrations sans collègue IA à montrer
 * (Bienvenue, l'ordinateur, l'étape Nom), celle de l'Assistant général du paquet par défaut
 * (`examples/service-public/agents.yaml`). Fixe, même si le paquet de l'instance ne livre pas
 * l'Assistant général : c'est un dessin, pas un collègue.
 */
export const DEMO_FACE_SEED = "tete-06";

/**
 * Une tête de collègue IA dans l'une des images de l'accueil, à la place de l'orbe d'OpenBot :
 * celle d'un collègue (sa graine, son nom, la pastille du béret s'il est chef d'équipe), ou celle des
 * démonstrations (`DEMO_FACE_SEED`).
 *
 * Décorative : l'image qui l'entoure, ou le texte de l'étape, dit ce qu'on montre, et son conteneur
 * la cache aux lecteurs d'écran (`aria-hidden`). Ses animations s'arrêtent sous
 * `prefers-reduced-motion`, comme partout ailleurs (`theme.css`). `data-demo-face` porte la graine,
 * pour les tests.
 */
export function DemoFace({
  seed = DEMO_FACE_SEED,
  name = t("Assistant général", "General assistant"),
  size,
  state = "idle",
  teamLead = false,
}: {
  seed?: string;
  name?: string;
  size: number;
  state?: ColleagueState;
  teamLead?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0"
      data-demo-face={seed}
    >
      <ColleagueFace
        name={name}
        seed={seed}
        size={size}
        state={state}
        teamLead={teamLead}
      />
    </span>
  );
}
