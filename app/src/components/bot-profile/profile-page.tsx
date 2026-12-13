// SPDX-License-Identifier: EUPL-1.2 AND MIT
// Copyright (c) 2026 WeValue Consulting
// Le corps de la page vient de la route `bots.$agentId.index.tsx` d'OpenBot v1.0.3 (MIT,
// voir LICENSES/MIT-OpenBot.txt), modifié pour Escouade.

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { ManageSection } from "@/components/bot-profile/manage";
import {
  BotProfile,
  useBotPageSettled,
} from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { PageShell } from "@/components/layout/page-shell";
import { useNomCollegue } from "@/lib/agents/nom-collegue";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { t } from "@/lib/i18n";

/** Escouade (#540) : la taille de la tête qui ouvre la page d'un collègue IA (de 64 à 96 px). */
export const PROFILE_FACE = 80;

/**
 * Escouade (#540) : ce qu'il fait, sous son nom : son sous-titre, puis la description de son rôle,
 * en entier. C'est sa page : on y lit tout ce qu'il dit de lui. Rien s'il n'en dit rien, plutôt
 * qu'un paragraphe vide sous le titre.
 */
function profileDescription(agent: AgentProfile): ReactNode {
  const subtitle = agent.title ? shownSubtitle(agent.title) : "";
  if (!subtitle && !agent.roleDescription?.trim()) return undefined;
  return (
    <>
      {subtitle ? (
        <span className="block font-medium text-foreground">{subtitle}</span>
      ) : null}
      {agent.roleDescription?.trim() ? (
        <span className="block">{agent.roleDescription}</span>
      ) : null}
    </>
  );
}

/**
 * La page d'un collègue IA (`/bots/$agentId`), hors de sa route pour qu'un test la monte
 * (`place-reservee.test.tsx`). Escouade (#530) : rien ne se dessine sous le titre avant que la forme
 * de la page soit connue (`useBotPageSettled`), pour que rien ne bouge sous les yeux.
 *
 * Escouade (#540) : la page s'ouvre sur lui, sa tête (80 px), son nom et ce qu'il fait, avant ses
 * réglages (audit de forme du 7 décembre, F10). La place de la tête est gardée pendant le
 * chargement, pour que le titre ne descende pas quand elle arrive. La tête est cachée aux lecteurs
 * d'écran : le titre, juste dessous, dit son nom.
 */
export function BotProfilePage({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const agent = useQuery(agentQueryOptions(agentId));
  const libelle = useNomCollegue(
    agent.isError ? undefined : agentId,
    agent.data?.name ?? t("Collègue IA", "Bot"),
  );
  const canManage = agent.data ? agent.data.canManage === true : undefined;
  const settled = useBotPageSettled(agentId, canManage);
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <PageShell
      backButton={{
        label: t("Collègues IA", "Bots"),
        linkProps: { to: "/bots" },
      }}
      // Escouade (#540) : sa tête au-dessus de son nom, et ce qu'il fait dessous.
      media={
        agent.data ? (
          <span aria-hidden="true" className="flex">
            <ColleagueFace
              name={agent.data.name}
              seed={agent.data.avatarSeed || agent.data.id}
              size={PROFILE_FACE}
            />
          </span>
        ) : agent.isPending ? (
          <span
            aria-hidden="true"
            className="block"
            style={{ height: PROFILE_FACE, width: PROFILE_FACE }}
          />
        ) : undefined
      }
      description={agent.data ? profileDescription(agent.data) : undefined}
      title={libelle}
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
          libelle={libelle}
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
