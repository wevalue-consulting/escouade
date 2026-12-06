import { IconDatabaseOff, IconListCheck } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { PageRows } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { RecorderState } from "../../protocol/messages";
import { KEPT_FOR_PERSON_DAYS } from "../../shared/limits";
import {
  CaptureRows,
  KeptLearningRow,
  stripCaptureStatus,
  type VoiceActions,
  VoiceRow,
} from "../ui/capture-rows";

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function elapsed(startedAt: number | undefined, now: number): string {
  const seconds = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

type RecordingActions = {
  onStop: () => void;
  onRestart: () => void;
  onNotice: (choice: "stop" | "restart" | "continue") => void;
  voice?: VoiceActions;
};

/** What the popup shows while a recording runs: time, actions, the voice, the capture rows, and Stop or Start over. */
export function RecordingView({
  state,
  busy,
  actions,
}: {
  state: RecorderState;
  busy: boolean;
  actions: RecordingActions;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const stopping = state.phase === "stopping" || state.phase === "starting";
  return (
    <>
      <div className="mt-6">
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconListCheck />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{state.title ?? "Recording"}</ItemTitle>
              <ItemDescription>
                {state.phase === "starting"
                  ? "Starting the recording"
                  : state.phase === "stopping"
                    ? "Stopping the recording"
                    : `${elapsed(state.startedAt, now)} · ${plural(state.actions, "action", "actions")}`}
              </ItemDescription>
            </ItemContent>
          </Item>
          {state.capture.voice ? (
            <>
              <Separator />
              <VoiceRow
                voice={state.capture.voice}
                actions={
                  state.phase === "recording" ? actions.voice : undefined
                }
              />
            </>
          ) : null}
          {/* The service worker says while it is open: any choice, in a tab or here, Stop and Start over close it, and
              its buttons wait while a choice is being sent, as the card stays until the next state says so. */}
          {state.noticeOpen ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  {/* The same words as the notice on the page, which shows once at the threshold. */}
                  <ItemTitle>{`You have recorded ${state.noticeAt ?? state.actions} or more actions`}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    Click Stop if the task is done, start over if it went wrong,
                    or keep going if it needs more.
                  </ItemDescription>
                </ItemContent>
                <ItemFooter className="justify-end">
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => actions.onNotice("stop")}
                  >
                    Stop
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => actions.onNotice("restart")}
                  >
                    Start over
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => actions.onNotice("continue")}
                  >
                    Keep going
                  </Button>
                </ItemFooter>
              </Item>
            </>
          ) : null}
        </PageRows>
      </div>
      {state.phase === "starting" ? null : (
        <div className="mt-6">
          <CaptureRows capture={state.capture} />
        </div>
      )}
      {/* Kept in view at the bottom of the popup: Chrome caps a popup at 600px, and with the 50-action notice open the
          rows above can run past it. */}
      <div className="sticky bottom-0 -mx-4 -mb-4 mt-6 flex flex-col gap-2 bg-background px-4 pt-3 pb-4">
        <Button size="lg" disabled={busy || stopping} onClick={actions.onStop}>
          Stop
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || stopping}
          onClick={actions.onRestart}
        >
          Start over
        </Button>
      </div>
    </>
  );
}

/** "<events> events from <recordings> recordings", or only the recordings when no event is counted, and its verb. */
function keptCounts(kept: NonNullable<RecorderState["kept"]>) {
  const recordings = plural(kept.recordings, "recording", "recordings");
  return kept.events > 0
    ? {
        counts: `${plural(kept.events, "event", "events")} from ${recordings}`,
        verb: kept.events === 1 ? "is" : "are",
      }
    : { counts: recordings, verb: kept.recordings === 1 ? "is" : "are" };
}

function keptSentence(kept: NonNullable<RecorderState["kept"]>): string {
  const { counts, verb } = keptCounts(kept);
  return kept.waitingFor
    ? `${counts} by ${kept.waitingFor.name} ${verb} kept in this browser for up to ${KEPT_FOR_PERSON_DAYS} days. Connect this browser to OpenBot again as ${kept.waitingFor.name} to keep them longer.`
    : `${counts} ${verb} kept in this browser: ${stripCaptureStatus(kept.reason)}`;
}

/**
 * After Stop: the events kept in the browser, if any. A recording has no destination in Escouade
 * (`shared/destination.ts`), so nothing is ever sent: a stopped recording is kept here until the person discards it.
 * Signed out, only the kept row shows, for the person who recorded them.
 */
export function AfterStop({
  state,
  connected,
  onDiscard,
}: {
  state: RecorderState;
  connected: boolean;
  onDiscard: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { kept } = state;
  // Kept recordings of the connected person show why they are kept; ones kept for a person who signed out wait for
  // them (the kept row below says so).
  const keptRecordings = kept?.recordings ?? 0;
  const keptHere =
    connected && keptRecordings > (kept?.waitingFor?.recordings ?? 0);
  if (!kept) return null;
  return (
    <div className="mb-6">
      <PageRows>
        {keptHere ? (
          <>
            <KeptLearningRow kept={kept} />
            <Separator />
          </>
        ) : null}
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconDatabaseOff />
          </ItemMedia>
          <ItemContent>
            <ItemDescription className="line-clamp-none">
              {keptSentence(kept)}
            </ItemDescription>
          </ItemContent>
          <ItemFooter className="justify-end">
            <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
              Discard kept events
            </Button>
          </ItemFooter>
        </Item>
      </PageRows>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard kept events?</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 text-sm">
            They are deleted from this browser, and cannot be recovered.
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                setAsking(false);
                onDiscard();
              }}
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
