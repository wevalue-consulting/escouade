// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  createFileRoute,
  Link,
  redirect,
  useRouter,
} from "@tanstack/react-router";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { Button } from "@/components/ui/button";
import { currentSubjectQueryOptions } from "@/lib/channels/queries";
import { t } from "@/lib/i18n";

/**
 * Escouade (#505, spec 15 §2) : l'adresse d'un collègue IA, là où mènent « Écrire à <Nom> », la fin
 * de la première connexion et les cartes de l'accueil.
 *
 * Elle ne s'affiche jamais : avant de charger, elle lit le sujet en cours sur le serveur, relu à
 * chaque fois, et remplace l'adresse par lui, ou par `/channel/new?agent=` quand la personne n'en a
 * aucun. Elle ne crée rien : c'est le premier envoi qui crée un sujet, comme avant.
 *
 * Pour un collègue IA supprimé, ou que la personne ne peut plus utiliser, le serveur rend encore son
 * dernier sujet, qui s'ouvre en lecture. Sans sujet, `/channel/new?agent=` dit qu'il n'est pas
 * accessible et n'ouvre pas l'envoi.
 *
 * Si le serveur ne répond pas, l'adresse le dit, plutôt que d'ouvrir un nouveau sujet à la place de
 * celui que la personne venait retrouver.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/conversation",
)({
  staticData: {
    titre: {
      ecran: () => t("Conversation", "Channel"),
      collegue: "agentId",
      conversation: true,
    },
  },
  beforeLoad: async ({ context, params }) => {
    const channelId = await context.queryClient.fetchQuery({
      ...currentSubjectQueryOptions(params.agentId),
      staleTime: 0,
    });
    throw channelId
      ? redirect({
          to: "/channel/$channelId",
          params: { channelId },
          replace: true,
        })
      : redirect({
          to: "/channel/new",
          search: { agent: params.agentId },
          replace: true,
        });
  },
  errorComponent: CurrentSubjectUnreachable,
});

function CurrentSubjectUnreachable() {
  const router = useRouter();
  const { agentId } = Route.useParams();
  return (
    <div className="flex flex-col">
      <div className="min-h-12 border-b border-border flex items-center px-3 py-2">
        <SidebarToggle />
      </div>
      <div className="grid gap-3 p-8 justify-items-start">
        <p className="text-sm text-destructive" role="alert">
          {t(
            "Impossible de retrouver votre sujet en cours. Réessayez, ou commencez un nouveau sujet.",
            "Couldn't find your current topic. Try again, or start a new topic.",
          )}
        </p>
        <div className="flex flex-row gap-2">
          <Button
            onClick={() => {
              void router.invalidate();
            }}
            size="sm"
            variant="outline"
          >
            {t("Réessayer", "Try again")}
          </Button>
          <Button
            render={<Link search={{ agent: agentId }} to="/channel/new" />}
            size="sm"
            variant="ghost"
          >
            {t("Nouveau sujet", "New topic")}
          </Button>
        </div>
      </div>
    </div>
  );
}
