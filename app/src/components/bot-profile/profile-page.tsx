// SPDX-License-Identifier: EUPL-1.2 AND MIT
// Copyright (c) 2026 WeValue Consulting
// Le corps de la page vient de la route `bots.$agentId.index.tsx` d'OpenBot v1.0.3 (MIT,
// voir LICENSES/MIT-OpenBot.txt), modifié pour Escouade.

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ManageSection } from "@/components/bot-profile/manage";
import {
  BotProfile,
  useBotPageSettled,
} from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { PageShell } from "@/components/layout/page-shell";
import { agentQueryOptions } from "@/lib/agents/queries";
import { t } from "@/lib/i18n";

/**
 * La page d'un collègue IA (`/bots/$agentId`), hors de sa route pour qu'un test la monte
 * (`place-reservee.test.tsx`). Escouade (#530) : rien ne se dessine sous le titre avant que la forme
 * de la page soit connue (`useBotPageSettled`), pour que rien ne bouge sous les yeux.
 */
export function BotProfilePage({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const agent = useQuery(agentQueryOptions(agentId));
  // Escouade (#530) : the Bot is drawn once its page's shape is known, so nothing moves under it.
  const settled = useBotPageSettled(agentId, agent.data?.canManage === true);
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <PageShell
      backButton={{
        label: t("Collègues IA", "Bots"),
        linkProps: { to: "/bots" },
      }}
      // No description: the Bot's own role, under its orb just below, says what this page is about.
      title={agent.data?.name ?? t("Collègue IA", "Bot")}
    >
      {agent.isPending ? null : agent.error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {t(
            "Impossible d'ouvrir ce collègue IA. Il n'est peut-être pas partagé avec vous.",
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : !settled ? null : (
        <BotProfile
          agent={agent.data}
          manage={
            <ManageSection
              agent={agent.data}
              onDeleted={toRoster}
              onDuplicated={(copyId) =>
                void navigate({
                  params: { agentId: copyId },
                  to: "/bots/$agentId",
                })
              }
              onHidden={toRoster}
            />
          }
          settings={<BotSettingsRows agent={agent.data} />}
        />
      )}
    </PageShell>
  );
}
