import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { BotPausedBanner } from "@/components/bot-profile/pause-banner";
import { ChannelAvatar } from "@/components/channels/avatar";
import { GroupChat } from "@/components/channels/group-chat";
import { GroupPeopleButton } from "@/components/channels/group-people";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { channelQueryOptions, channelReadDenied } from "@/lib/channels/queries";
import { groupQueryOptions } from "@/lib/groups";
import { t } from "@/lib/i18n";

/** A conversation with several Bots. The channel is an ordinary channel with more than one Bot. */
export const Route = createFileRoute("/_authed/_app/group/$channelId")({
  component: RouteComponent,
});

function RouteComponent() {
  const { channelId } = Route.useParams();
  const channel = useQuery({
    ...channelQueryOptions(channelId),
    retry: (count, error) => !channelReadDenied(error) && count < 1,
  });
  // #1276. Le titre et le fil viennent de deux lectures distinctes. Observer
  // celle du fil sans la relancer ni ajouter de minuterie.
  const group = useQuery({
    ...groupQueryOptions(channelId),
    enabled: false,
    select: (data) => data !== null,
  });
  const available = channel.isSuccess && group.isSuccess && group.data;
  const header = available ? channel.data : undefined;
  useMarkOpenChannelRead(channelId);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className="sticky top-0 flex min-h-12 flex-row items-center gap-1.5 border-b border-border px-3 py-2"
        data-slot="conversation-header"
      >
        <SidebarToggle />
        {header ? (
          <ChannelAvatar participantIds={header.agentIds} size={22} />
        ) : null}
        {/* Escouade (#2194) : le titre de l'écran. */}
        <h1 className="min-w-0 truncate font-normal font-sans text-sm tracking-tight">
          {header?.name ?? t("Groupe", "Group")}
        </h1>
        {available ? (
          <GroupPeopleButton channelId={channelId} key={channelId} />
        ) : null}
      </div>
      {(header?.agentIds ?? []).map((agentId) => (
        <BotPausedBanner agentId={agentId} key={agentId} />
      ))}
      {/* Remounted per channel so one group's transcript never flashes in another. */}
      <GroupChat channelId={channelId} channel={channel} key={channelId} />
    </div>
  );
}
