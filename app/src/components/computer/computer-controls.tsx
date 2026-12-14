import { IconDeviceDesktop } from "@tabler/icons-react";
import { useEffect, useRef } from "react";
import { ComputerUnavailable } from "./computer-unavailable";
import { Button } from "@/components/ui/button";
import { useComputerControl } from "@/lib/computers/use-control";
import { t } from "@/lib/i18n";

/** The same ownership action appears in chat, the computer sidebar, and the full-size viewer. */
export function ComputerControlButton({
  computerId,
  onTakeControl,
  prominent = false,
}: {
  computerId: string;
  onTakeControl?: () => void;
  /** Take control drawn solid rather than outlined: where it is the one action offered, over the Bot's screen. */
  prominent?: boolean;
}) {
  const { control, busy, problem, change, someoneElse } =
    useComputerControl(computerId);
  // Someone else's wheel is not the person's to hand back, and not theirs to take from under them either.
  const human = control?.holder === "human" && !someoneElse;
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant={human || prominent ? "default" : "outline"}
        disabled={busy || !control || control.transitioning || someoneElse}
        aria-busy={busy || control?.transitioning}
        onClick={async () => {
          if (await change?.(human ? "release" : "take")) {
            if (!human) onTakeControl?.();
          }
        }}
      >
        {human
          ? t("Rendre la main", "Hand back")
          : t("Prendre la main", "Take control")}
      </Button>
      {control?.transitioning ? (
        <span className="text-xs text-muted-foreground" role="status">
          {t("Fin de l'action en cours…", "Finishing the current action…")}
        </span>
      ) : null}
      {problem ? (
        <span className="max-w-64 text-xs text-destructive" role="alert">
          {problem}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The header's way into the Computer: an icon that opens and closes it, with a dot when the
 * Computer wants the person. Taking and handing back control happen inside the Computer, where the
 * person can see what they are taking over; the Computer opens itself once for each new prompt.
 */
export function ComputerChatControls({
  computerId,
  accessDenied,
  open,
  onOpenChange,
}: {
  computerId?: string;
  accessDenied?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { control, someoneElse } = useComputerControl(
    computerId ?? "",
    Boolean(computerId),
  );
  const needsYou = Boolean(
    control &&
      (control.requested ||
        (control.holder === "human" && !someoneElse) ||
        control.recoveryRequired ||
        control.secretWanted !== undefined),
  );
  const promptKey = needsYou
    ? `${computerId}:${control?.secretWanted ?? control?.request?.id ?? "human"}`
    : null;
  const shownPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (shownPrompt.current === promptKey) return;
    shownPrompt.current = promptKey;
    // Surface each new prompt once; closing the Computer remains a real dismissal.
    if (promptKey) onOpenChange(true);
  }, [promptKey, onOpenChange]);
  if (accessDenied) return <ComputerUnavailable />;
  return (
    <Button
      aria-expanded={open}
      aria-label={
        open
          ? t("Fermer l'ordinateur du collègue IA", "Close Computer")
          : t("Ouvrir l'ordinateur du collègue IA", "Open Computer")
      }
      className={open ? "relative bg-foreground/5" : "relative"}
      disabled={!computerId}
      onClick={() => onOpenChange(!open)}
      size="icon"
      variant="ghost"
    >
      <IconDeviceDesktop className="size-4.5" />
      {needsYou ? (
        <span
          aria-label={t("Vous êtes attendu", "Needs you")}
          className="absolute top-1 right-1 size-2 rounded-full bg-decision ring-2 ring-background"
          role="img"
        />
      ) : null}
    </Button>
  );
}
