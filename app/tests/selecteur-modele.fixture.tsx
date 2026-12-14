// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import "./selecteur-modele.fixture-setup";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ModelPick } from "@/lib/models/effort";
import type { ModelCatalogue } from "@/lib/models/queries";

/**
 * Escouade (#1063) : le sélecteur de modèle de la zone de saisie sur une page à lui, pour
 * `selecteur-modele-navigateur.test.tsx`, qui la charge dans Chromium.
 *
 * Le catalogue est celui d'un déploiement servi par une passerelle compatible OpenAI : trois modèles
 * du registre des essais (`shared/modeles-verifies.ts`), listés par leur seul identifiant comme
 * Mistral les liste, un modèle que personne n'a essayé, et un modèle qui prend un niveau de
 * réflexion, pour la fenêtre à deux colonnes. `?model=` dit le modèle du sujet, `?theme=dark` le
 * thème sombre. Chaque choix s'écrit dans `window.choix`.
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const catalogue: ModelCatalogue = {
  provider: "openai",
  source: "gateway",
  exposure: "allowed",
  default: "zai-glm-5-4",
  choosable: true,
  models: [
    { id: "zai-glm-5-4", label: "zai-glm-5-4" },
    { id: "mistral-large-4-0", label: "mistral-large-4-0", vendor: "mistral" },
    {
      id: "mistral-small-2603",
      label: "mistral-small-2603",
      vendor: "mistral",
    },
    { id: "modele-jamais-essaye", label: "modele-jamais-essaye" },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
  ],
};

declare global {
  interface Window {
    choix: ModelPick[];
  }
}
window.choix = [];

function Page() {
  const [pick, setPick] = useState<ModelPick>({
    model: params.get("model") ?? catalogue.default,
    effort: null,
  });
  return (
    <TooltipProvider>
      <main className="flex min-h-dvh items-end bg-background p-2 text-foreground">
        <div data-slot="composer" className="w-full rounded-lg border p-2">
          <div data-slot="composer-input">
            {/* biome-ignore lint/a11y/useSemanticElements: la zone du message de la saisie est celle-ci. */}
            <div
              aria-label="Message"
              aria-multiline="true"
              contentEditable
              role="textbox"
              suppressContentEditableWarning
              tabIndex={0}
            />
          </div>
          <ModelPicker
            catalogue={catalogue}
            onChange={(next) => {
              window.choix.push(next);
              setPick(next);
            }}
            value={pick}
          />
        </div>
      </main>
    </TooltipProvider>
  );
}

const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(<Page />);
