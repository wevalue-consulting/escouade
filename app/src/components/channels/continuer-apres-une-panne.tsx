// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { Button } from "@/components/ui/button";
import { useConversation } from "@/lib/copilot/conversation";
import { t } from "@/lib/i18n";

/**
 * Escouade (#2181) : sous l'avis d'une reprise que le modèle a fait échouer, le geste qui la relance.
 * Il envoie le mot que l'avis donne. Le message parti, l'avis n'est plus la dernière réponse et le
 * bouton s'en va ; le second clic d'un double-clic ne compte pas. Un envoi que la conversation refuse,
 * occupée, laisse le bouton.
 */
export function ContinuerApresUnePanne() {
  const ask = useConversation()?.ask;
  if (!ask) return null;
  return (
    <div className="pt-2">
      <Button
        onClick={({ detail }) => {
          if (detail < 2) ask(t("Continuez.", "Continue."));
        }}
        size="sm"
      >
        {t("Continuer", "Continue")}
      </Button>
    </div>
  );
}
