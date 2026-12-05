import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  type ColleagueState,
  ColleagueStateMarker,
  colleagueStatus,
} from "@/components/agents/colleague-face";
import { agentListQueryOptions } from "@/lib/agents/queries";

/**
 * Memoized roster avatar. Row updates usually change preview/timestamp only, and
 * `use-channel-events` preserves participant id arrays for unchanged rows.
 *
 * `size-full` opts the generated SVG out of ancestor icon selectors such as
 * `[&_svg:not([class*='size-'])]:size-4`.
 *
 * `state` is what the conversation's Bot is doing (Escouade, #86, spec 07): drawn by the face itself
 * as a marker at its bottom-right, one shape per state. `typing`, kept for the screens that only
 * know a conversation is busy, reads as "working". A group's faces are cut into circles, which would
 * cut a corner marker, so a group draws one marker over the whole avatar instead.
 *
 * A single Bot marked team lead wears the beret badge, from the roster's `isTeamLead`.
 *
 * Where Bots are orbs (`useBotLook`), each is drawn from its `avatarSeed`, as `AbstractAvatar`
 * draws it, so a Bot is one color everywhere; a skin that has not opted in keeps the faces. The orbs
 * are hidden from screen readers: the row beside the avatar names the conversation, and an id read
 * aloud would name nothing. Where the avatar carries a state, what the orb shows besides the name —
 * team lead, state — is said in one hidden phrase instead (« Chef d'équipe, au travail… »).
 */
export const ChannelAvatar = memo(function ChannelAvatar({
  participantIds,
  size = 32,
  typing = false,
  state,
}: {
  participantIds: string[];
  size?: number;
  typing?: boolean;
  /** What the conversation's Bot is doing. Absent, `typing` decides between working and idle. */
  state?: ColleagueState;
}) {
  // Escouade : la tête du collègue IA dans tous les habillages.
  const orbs = true;
  const shown = state ?? (typing ? "working" : "idle");
  const single = participantIds.length === 1 ? participantIds[0] : undefined;
  const { data: lead } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) =>
      single !== undefined &&
      agents.some((agent) => agent.id === single && agent.isTeamLead === true),
  });
  const teamLead = lead === true;
  const avatar =
    single !== undefined ? (
      <OrbFace id={single} size={size} state={shown} teamLead={teamLead} />
    ) : (
      <GroupFaces
        face={orbFace}
        layout={orbs ? ORB_PAIR : participantIds.length === 2 ? 2 : 3}
        participantIds={participantIds}
        size={size}
      />
    );
  /*
   * Said only where the screen tells the Bot's state (the sidebar's rows, the conversation's header,
   * a busy badge): beside every answer of a transcript, "team lead" read again and again is noise.
   */
  const status =
    state !== undefined || typing
      ? colleagueStatus({ teamLead, state: shown })
      : null;

  return (
    <div className="relative" style={{ height: size, width: size }}>
      {avatar}
      {single === undefined && shown !== "idle" ? (
        <span className="absolute -right-0.5 -bottom-0.5 flex">
          <ColleagueStateMarker
            size={Math.max(8, Math.round(size * 0.4))}
            state={shown}
          />
        </span>
      ) : null}
      {status ? <span className="sr-only">{status}</span> : null}
    </div>
  );
});

/** Where each face sits in a group's avatar, as fractions of its size, back to front. */
const LAYOUTS = {
  2: {
    diameter: 0.68,
    at: [
      [0, 0],
      [0.32, 0.32],
    ],
  },
  3: {
    diameter: 0.56,
    at: [
      [0.22, 0],
      [0, 0.44],
      [0.44, 0.44],
    ],
  },
} as const;

type Layout = {
  diameter: number;
  at: readonly (readonly [number, number])[];
};

/** The orbs' group: the first two Bots side by side, overlapping by a third of an orb. */
const ORB_PAIR: Layout = {
  diameter: 0.6,
  at: [
    [0, 0.2],
    [0.4, 0.2],
  ],
};

/** A face in a group's avatar: no corner marks, which the group's circles would cut. */
function orbFace(id: string, size: number) {
  return <OrbFace id={id} size={size} />;
}

/**
 * A participant that is not a listed Bot, such as a computer, is seeded by its id. Its label is the
 * Bot's name and never the id, hidden or not: whatever reads the orb's label should hear a Bot.
 */
function OrbFace({
  id,
  size,
  state = "idle",
  teamLead = false,
}: {
  id: string;
  size: number;
  state?: ColleagueState;
  teamLead?: boolean;
}) {
  const { data: bot } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id),
  });
  return (
    <span aria-hidden="true" className="contents">
      <BotOrb
        name={bot?.name ?? ""}
        seed={bot?.avatarSeed ?? id}
        size={size}
        state={state}
        teamLead={teamLead}
      />
    </span>
  );
}

/**
 * A group's first Bots, as many as the layout places, overlapping inside the avatar's own square so
 * the row around it keeps its layout. Each face is cut out where a later one covers it, leaving a gap that reads
 * on any background — selected, hovered, or the conversation's header.
 */
function GroupFaces({
  face,
  layout: chosen,
  participantIds,
  size,
}: {
  face: (id: string, size: number) => ReactNode;
  layout: keyof typeof LAYOUTS | Layout;
  participantIds: string[];
  size: number;
}) {
  const layout: Layout = typeof chosen === "number" ? LAYOUTS[chosen] : chosen;
  const shown = participantIds.slice(0, layout.at.length);
  const diameter = Math.round(size * layout.diameter);
  const gap = Math.max(1, size * 0.05);
  const at = layout.at.map(([x, y]) => [x * size, y * size]);
  return (
    <div className="relative size-full">
      {shown.map((id, i) => {
        const cuts = at.slice(i + 1).map(([x, y]) => {
          const cx = x - at[i][0] + diameter / 2;
          const cy = y - at[i][1] + diameter / 2;
          const r = diameter / 2 + gap;
          return `radial-gradient(circle at ${cx}px ${cy}px, transparent ${r}px, #000 ${r + 0.5}px)`;
        });
        const mask = cuts.length > 0 ? cuts.join(", ") : undefined;
        return (
          <div
            className="absolute overflow-hidden rounded-full"
            key={id}
            style={{
              left: at[i][0],
              top: at[i][1],
              height: diameter,
              width: diameter,
              maskImage: mask,
              WebkitMaskImage: mask,
              maskComposite: "intersect",
              WebkitMaskComposite: "source-in",
            }}
          >
            {face(id, diameter)}
          </div>
        );
      })}
    </div>
  );
}
