// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { useMatches } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { defaultAgentId } from "@/lib/agents/default-agent";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { useConfirmedSession } from "@/lib/auth/session-watch";
import { channelQueryOptions } from "@/lib/channels/queries";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import {
  ecranAffiche,
  type TitreEcran,
  titreDocument,
} from "@/lib/screen-title";

type Params = Record<string, string | undefined>;

/**
 * Escouade (#1998) : écrit le titre du document de l'écran affiché. Monté une fois, à la racine, il
 * ne dessine rien. Ce que le titre porte et ne porte jamais : `lib/screen-title.ts`.
 */
export function ScreenTitle() {
  const ecran = ecranAffiche(useMatches());
  // Le départ d'un compte démonte l'application avant de quitter la page (`main.tsx`).
  useLayoutEffect(
    () => () => {
      document.title = PRODUCT;
    },
    [],
  );
  if (!ecran) return <Ecrit titre={titreDocument(PRODUCT)} />;
  if ("introuvable" in ecran)
    return (
      <Ecrit
        titre={titreDocument(PRODUCT, t("Page introuvable", "Page not found"))}
      />
    );
  const { titre, match } = ecran;
  if (!titre.collegue)
    return <Ecrit titre={titreDocument(PRODUCT, titre.ecran())} />;
  return (
    <TitreCollegue
      agent={(match.search as { agent?: string }).agent}
      collegue={titre.collegue}
      conversation={titre.conversation}
      ecran={titre.ecran()}
      params={match.params as Params}
    />
  );
}

/** Avant la peinture, pour que l'onglet ne montre jamais l'écran d'avant sous le nouveau. */
function Ecrit({ titre }: { titre: string }) {
  useLayoutEffect(() => {
    document.title = titre;
  }, [titre]);
  return null;
}

/**
 * Le nom du collègue IA vient de sa fiche, jamais du nom de la conversation : `AgentChannel` porte
 * aussi le titre du sujet. Il se lit dans ce que l'écran a déjà demandé (`enabled: false`), sans
 * requête de plus. Lecture refusée ou en échec, groupe, session terminée : le nom de l'écran seul.
 */
function TitreCollegue({
  agent,
  collegue,
  conversation,
  ecran,
  params,
}: {
  agent: string | undefined;
  collegue: NonNullable<TitreEcran["collegue"]>;
  conversation: boolean | undefined;
  ecran: string;
  params: Params;
}) {
  const session = useConfirmedSession();
  const liste = useQuery({ ...agentListQueryOptions(), enabled: false });
  const sujet = useQuery({
    ...channelQueryOptions(params.channelId ?? ""),
    enabled: false,
  });
  const seul =
    sujet.data?.agentIds.length === 1 && !sujet.isError
      ? sujet.data.agentIds[0]
      : undefined;
  const id = {
    agentId: params.agentId,
    channelId: seul,
    agent: agent || defaultAgentId(liste.data),
  }[collegue];
  const fiche = useQuery({ ...agentQueryOptions(id ?? ""), enabled: false });
  const listee = liste.data?.find((profil) => profil.id === id);
  const nom =
    session === null || !id || fiche.isError
      ? undefined
      : listee
        ? nomCollegue(listee)
        : fiche.data?.name;
  return (
    <Ecrit
      titre={
        conversation
          ? titreDocument(PRODUCT, nom?.trim() || ecran)
          : titreDocument(PRODUCT, ecran, nom)
      }
    />
  );
}
