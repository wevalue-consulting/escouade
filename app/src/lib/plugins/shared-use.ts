import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { sessionMutationOptions } from "@/lib/auth/session-mutation";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

export type SharedAudience = "owner" | "people" | "team";
export type ApprovalMember = { kind: "user" | "group"; value: string };
export type SharedUseApproval = {
  audience: SharedAudience;
  outsideInput: boolean;
  members: ApprovalMember[];
};
export type SharedUseRequestReason =
  | "refused_call"
  | "publish"
  | "trigger"
  | "grant";
export type SharedUseRequest = {
  id: string;
  botId: string;
  botName: string;
  ownerUserId: string | null;
  serverId: string;
  title: string;
  proposed: SharedUseApproval;
  current: SharedUseApproval | null;
  reason: SharedUseRequestReason;
  requestedBy: string;
  status: string;
  createdAt: string;
};
export type BotSharedApps = {
  apps: {
    serverId: string;
    title: string;
    approval: SharedUseApproval | null;
    needed: SharedUseApproval;
    covered: boolean;
  }[];
  pending: SharedUseRequest[];
};

/* Under ["approvals"], so the inbox's own refresh covers these too. */
export const sharedUseKeys = {
  requests: () => ["approvals", "shared-use"] as const,
  bot: (botId: string) => ["approvals", "shared-use", "bot", botId] as const,
};

export function sharedUseRequestsQueryOptions(enabled: boolean) {
  return queryOptions({
    queryKey: sharedUseKeys.requests(),
    queryFn: () =>
      client<SharedUseRequest[]>("/api/approvals/shared-use", "requests", {
        fallback: t(
          "Impossible de charger les demandes de compte partagé.",
          "Couldn't load shared account requests.",
        ),
      }),
    enabled,
    refetchInterval: 10_000,
  });
}

export function botSharedAppsQueryOptions(botId: string) {
  return queryOptions({
    queryKey: sharedUseKeys.bot(botId),
    queryFn: async (): Promise<BotSharedApps> => {
      const response = await client(
        `/api/approvals/shared-use/bot/${encodeURIComponent(botId)}`,
        {
          fallback: t(
            "Impossible de charger les applications partagées de ce collègue IA.",
            "Couldn't load this Bot's shared apps.",
          ),
        },
      );
      return response.json();
    },
  });
}

export function decideSharedUseMutationOptions(queryClient: QueryClient) {
  return sessionMutationOptions({
    mutationFn: async ({
      id,
      decision,
    }: {
      id: string;
      decision: "approve" | "decline";
    }) =>
      client(
        `/api/approvals/shared-use/${encodeURIComponent(id)}/${decision}`,
        {
          method: "POST",
          fallback: t(
            "Impossible d'enregistrer cette décision.",
            "Couldn't save that decision.",
          ),
        },
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["approvals"] }),
  });
}

export function requestSharedUseMutationOptions(queryClient: QueryClient) {
  return sessionMutationOptions({
    mutationFn: async (body: {
      botId: string;
      serverId: string;
      reason: "publish" | "trigger";
    }) =>
      client("/api/approvals/shared-use", {
        method: "POST",
        body,
        fallback: t(
          "Impossible d'envoyer la demande.",
          "Couldn't send the request.",
        ),
      }),
    onSettled: (_data, _error, body) =>
      queryClient.invalidateQueries({
        queryKey: sharedUseKeys.bot(body.botId),
      }),
  });
}

export function describeApproval(approval: SharedUseApproval): string {
  const outside = approval.outsideInput
    ? t(", et les contenus extérieurs", ", and outside input")
    : "";
  if (approval.audience === "owner")
    return t(
      `Son propriétaire seulement${outside}`,
      `Only its owner${outside}`,
    );
  if (approval.audience === "team")
    return t(`Tout le monde${outside}`, `Everyone${outside}`);
  const groups = approval.members
    .filter((member) => member.kind === "group")
    .map((member) => member.value);
  const people = approval.members.filter(
    (member) => member.kind === "user",
  ).length;
  const parts = [
    ...(groups.length
      ? [
          t(
            `${groups.length > 1 ? "Les groupes" : "Le groupe"} ${groups.join(", ")}`,
            `The group${groups.length > 1 ? "s" : ""} ${groups.join(", ")}`,
          ),
        ]
      : []),
    ...(people
      ? [
          t(
            `${people} ${people === 1 ? "personne" : "personnes"}`,
            `${people} ${people === 1 ? "person" : "people"}`,
          ),
        ]
      : []),
  ];
  return `${parts.join(t(" et ", " and ")) || t("Aucune personne désignée", "Nobody named")}${outside}`;
}
