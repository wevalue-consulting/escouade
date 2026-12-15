import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HandoffResumeNotice } from "@/components/computer/handoff-resume-notice";
import { useComputerControl } from "@/lib/computers/use-control";

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

const HUMAN = {
  holder: "human",
  since: new Date(0).toISOString(),
  requested: false,
};

/** Who holds the wheel, as the screen reads it, and how many times it was drawn. */
function Probe({
  computerId,
  seen,
}: {
  computerId: string;
  seen: Array<string | null>;
}) {
  const { control, problem } = useComputerControl(computerId);
  seen.push(problem ?? control?.holder ?? null);
  return null;
}

/** A computer that answers the control read with each of `answers` in turn, the last one forever after. */
function answering(answers: Array<"human" | "fails">) {
  let reads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).endsWith("/control"))
      return new Response(null, { status: 401 });
    const answer = answers[Math.min(reads, answers.length - 1)];
    reads += 1;
    return answer === "human"
      ? Response.json(HUMAN)
      : new Response(null, { status: 502 });
  }) as typeof fetch;
  return () => reads;
}

test("one read that does not come back leaves the wheel where it was", async () => {
  // Blanking it at once took the wheel off a person mid-sentence, for a hiccup the next read fixed.
  const reads = answering(["human", "fails", "human"]);
  const seen: Array<string | null> = [];
  render(<Probe computerId="control-hiccup" seen={seen} />);
  await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3), {
    timeout: 4_000,
  });
  expect(
    seen.filter((holder) => holder !== "human" && holder !== null),
  ).toEqual([]);
});

test("reads that keep failing pause input", async () => {
  const reads = answering(["human", "fails"]);
  const seen: Array<string | null> = [];
  render(<Probe computerId="control-gone" seen={seen} />);
  await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3), {
    timeout: 4_000,
  });
  await waitFor(() =>
    expect(seen.at(-1)).toStartWith("Reconnecting: browser ownership"),
  );
});

test("the same answer every second draws the screen once", async () => {
  const reads = answering(["human"]);
  const seen: Array<string | null> = [];
  render(<Probe computerId="control-steady" seen={seen} />);
  await waitFor(() => expect(reads()).toBeGreaterThanOrEqual(3), {
    timeout: 4_000,
  });
  expect(seen.filter((holder) => holder === "human")).toHaveLength(1);
});

// #1067. Faire avancer les intervalles du fil sans attendre cent secondes.
function clock() {
  const start = globalThis.setInterval;
  const stop = globalThis.clearInterval;
  const ticks = new Map<
    number,
    { run: () => void; period: number; next: number }
  >();
  let id = 0;
  let now = 0;
  globalThis.setInterval = ((run: () => void, period: number) => {
    ticks.set(--id, { run, period, next: now + period });
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((
    handle?: Parameters<typeof clearInterval>[0],
  ) => {
    if (typeof handle === "number" && ticks.delete(handle)) return;
    stop(handle);
  }) as typeof clearInterval;
  return {
    async seconds(count: number) {
      for (let i = 0; i < count; i++) {
        now += 1000;
        await act(async () => {
          for (const tick of ticks.values()) {
            if (tick.next > now) continue;
            tick.next += tick.period;
            tick.run();
          }
        });
      }
    },
    restore() {
      globalThis.setInterval = start;
      globalThis.clearInterval = stop;
    },
  };
}

test("un seul suivi du poste avec le bandeau, ralenti sur absence et repris au retour", async () => {
  const botId = "controle-1067";
  const seen: Array<string | null> = [];
  let status = 404;
  let reads = 0;
  const request = {
    id: "request-1067",
    toolCallId: "tool-1067",
    status: "taken",
  };
  globalThis.fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0]) => {
      if (String(url) !== `/api/computers/${botId}/control`)
        return new Response(null, { status: 401 });
      reads++;
      return Response.json({ ...HUMAN, request }, { status });
    },
    { preconnect: originalFetch.preconnect },
  );
  const agent = {
    messages: [
      {
        role: "assistant" as const,
        id: "message-1067",
        toolCalls: [
          {
            id: request.toolCallId,
            type: "function" as const,
            function: { name: "computer_request_help", arguments: "{}" },
          },
        ],
      },
    ],
    isRunning: false,
    setMessages: () => {},
  };
  const time = clock();
  try {
    const view = render(
      <>
        <Probe computerId={botId} seen={seen} />
        <HandoffResumeNotice
          agent={agent}
          botId={botId}
          ready
          run={async () => {}}
        />
      </>,
    );
    await act(async () => {});
    expect(reads).toBe(1);
    await time.seconds(100);
    expect(reads).toBe(7);
    expect(view.queryByRole("button")).toBeNull();

    // Le poste devient disponible depuis un autre onglet.
    status = 200;
    await time.seconds(5);
    expect(reads).toBe(8);
    expect(seen.at(-1)).toBe("human");
    expect(view.getByRole("button", { name: "Resume task" })).toBeTruthy();
    await time.seconds(10);
    expect(reads).toBe(18);

    // Perdre le droit doit retirer la main sans attendre la prochaine lecture.
    status = 403;
    await time.seconds(1);
    expect(seen.at(-1)).not.toBe("human");
    expect(view.queryByRole("button")).toBeNull();
    await time.seconds(12);
    expect(reads).toBe(19);
    status = 503;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(reads).toBe(20);
    expect(view.queryByRole("button")).toBeNull();
    status = 200;
    await time.seconds(1);
    expect(reads).toBe(21);
    expect(seen.at(-1)).toBe("human");

    expect(view.getByRole("button", { name: "Resume task" })).toBeTruthy();
    view.unmount();
    await time.seconds(20);
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(reads).toBe(21);
  } finally {
    cleanup();
    time.restore();
    sessionStorage.clear();
  }
});
