import { IconPinFilled } from "@tabler/icons-react";
import {
  ColleagueKind,
  type ColleagueState,
} from "@/components/agents/colleague-face";
import { ChannelAvatar } from "@/components/channels/avatar";
import { useNomCollegue } from "@/lib/agents/nom-collegue";
import { t } from "@/lib/i18n";
import type { MessageListEmphasis } from "@/lib/settings/message-list";

/** Shared by live conversations and the appearance preference previews. */
export function ChannelItemContent({
  participantIds,
  name,
  title,
  displayedTitle = title,
  lastMessageAt,
  emphasis,
  busy = false,
  state,
  unread = false,
  pinned = false,
  revealing = false,
}: {
  participantIds: string[];
  name: string;
  title: string;
  displayedTitle?: string;
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  /** Escouade (#86) : ce que fait son collègue IA. Absent, `busy` dit « au travail ». */
  state?: ColleagueState;
  unread?: boolean;
  pinned?: boolean;
  revealing?: boolean;
}) {
  const libelle = useNomCollegue(
    participantIds.length === 1 ? participantIds[0] : undefined,
    name,
  );
  const primaryText = `text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText = "text-[12px] leading-4 text-muted-foreground";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <div className="shrink-0">
        <ChannelAvatar
          participantIds={participantIds}
          size={32}
          state={state}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {/*
           * Escouade (#1456) : `relative`, pour que le texte masqué qui suit le nom (`ColleagueKind`,
           * en position absolue) soit coupé avec le nom tronqué, sans faire défiler en largeur.
           */}
          <span
            className={`relative min-w-0 flex-1 truncate ${emphasis === "agent" ? primaryText : secondaryText}`}
            title={libelle}
          >
            {libelle}
            {/*
             * Escouade (#1456) : la ligne d'un collègue IA seul le dit à un lecteur d'écran, après son
             * nom. Celle d'un groupe porte le nom du groupe : rien.
             */}
            {participantIds.length === 1 ? <ColleagueKind /> : null}
          </span>
          {/*
           * While a Bot works on it, the row says so where its time goes, in the one colour that means a Bot is acting
           * right now: said as well as shown by the orb, and the time is news only once the work is done.
           */}
          {busy ? (
            <span className="shrink-0 whitespace-nowrap font-medium text-[12px] text-link leading-4">
              {t("En cours", "Working")}
            </span>
          ) : (
            <span className="shrink-0 whitespace-nowrap text-[12px] leading-4 text-muted-foreground">
              {lastMessageAt}
            </span>
          )}
          {unread ? (
            <span className="size-2 shrink-0 rounded-full bg-primary">
              {/* Escouade (#506) : dit, pas seulement montré par la couleur du point. */}
              <span className="sr-only">{t("Non lu", "Unread")}</span>
            </span>
          ) : null}
          {pinned ? (
            <IconPinFilled className="size-3 shrink-0 text-muted-foreground/70" />
          ) : null}
        </div>
        <div
          className={`mt-px truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
          title={title}
        >
          {displayedTitle}
          {revealing ? (
            <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
          ) : null}
        </div>
      </div>
    </div>
  );
}
