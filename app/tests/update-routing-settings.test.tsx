import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { UpdateRoutingSection } from "@/components/settings/update-routing";
import { deliveryQueryOptions } from "@/lib/delivery";
import { settleReactWork } from "./settle-react-work";

/**
 * Where updates go, now in Settings: one decision for all of a person's Bots, so it is no longer
 * repeated on every Bot's page.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const writes: { request: string; body: unknown }[] = [];
const everyKind = {
  progress: ["push"],
  decision: "all",
  question: "all",
  attention: "all",
};
const everyChannel = { slack: true, teams: true, sms: true, push: true };
let routing: Record<string, unknown> = everyKind;
let available: Record<string, boolean> = everyChannel;
let deliveryFails = false;
afterEach(() => {
  routing = everyKind;
  available = everyChannel;
  deliveryFails = false;
});
function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({ ok: true });
    }
    // Every channel set up unless a case says otherwise, so each switch reflects the person's preference.
    if (String(input).endsWith("/api/delivery")) {
      if (deliveryFails)
        return Response.json({ error: "unavailable" }, { status: 503 });
      return Response.json({
        bindings: [],
        devices: [],
        deliveries: [],
        available,
      });
    }
    return Response.json({ routing });
  }) as unknown as typeof fetch;
}

test("switching a transport on for one kind of update saves that kind's transports", async () => {
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("switch", { name: "Progress by SMS" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    request: "PUT /api/bots/routing/progress",
    body: { transports: ["push", "sms"] },
  });
});

test("pings get their own row, Something needs you", async () => {
  routing = {
    progress: ["push"],
    decision: "all",
    question: "all",
    attention: ["push", "slack"],
  };
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Something needs you")).toBeTruthy();
  const sms = view.getByRole("switch", { name: "Something needs you by SMS" });
  expect(sms.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(sms);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    request: "PUT /api/bots/routing/attention",
    body: { transports: ["push", "slack", "sms"] },
  });
});

/**
 * The section, beside a mark that appears once the deployment's channels have been read (or could
 * not be), so a test can tell a section that is not there from one still waiting for its read.
 */
function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
      <ChannelsRead />
    </QueryClientProvider>,
  );
}

function ChannelsRead() {
  const reach = useQuery(deliveryQueryOptions());
  return reach.isFetched ? <output aria-label="Channels read" /> : null;
}

test("only channels that are set up get a switch, and a save keeps the others as they were", async () => {
  available = { slack: true, teams: false, sms: false, push: true };
  routing = { ...everyKind, progress: ["push", "sms"] };
  serving();
  const view = draw();
  const slack = await view.findByRole("switch", { name: "Progress by Slack" });
  expect(view.queryByRole("switch", { name: "Progress by SMS" })).toBeNull();
  expect(view.queryByText("Microsoft Teams")).toBeNull();
  expect(view.queryByText("Not set up")).toBeNull();
  fireEvent.click(slack);
  await waitFor(() => expect(writes).toHaveLength(1));
  // SMS is not set up and has no switch, but the person's choice for it is still saved as it was.
  expect(writes[0]).toEqual({
    request: "PUT /api/bots/routing/progress",
    body: { transports: ["push", "slack", "sms"] },
  });
});

test("the section asks where updates go above the switches", async () => {
  serving();
  const view = draw();
  await view.findByRole("switch", { name: "Progress by Slack" });
  expect(
    view.getByText(/Choose where to receive each type of update/),
  ).toBeTruthy();
});

/*
 * Escouade (#182, spec 09) : les notifications sur téléphone, Slack, Teams et les SMS ne sont pas
 * retenus. Sans aucun d'eux configuré, la section n'a rien à proposer et n'apparaît pas, et rien ne
 * renvoie à la documentation de l'amont. Un seul canal la fait revenir ; un serveur qui ne répond
 * pas la laisse, comme avant.
 */
const NONE = { slack: false, teams: false, sms: false, push: false };

test("with no channel set up, the section is not there, nor any link", async () => {
  available = NONE;
  serving();
  const view = draw();
  await view.findByLabelText("Channels read");
  await settleReactWork();
  expect(view.queryByText("Where updates go")).toBeNull();
  expect(view.queryAllByRole("switch")).toHaveLength(0);
  expect(view.queryByRole("link")).toBeNull();
  expect(view.container.textContent).toBe("");
});

test("nothing is drawn while the deployment's channels are being read", () => {
  serving();
  const view = draw();
  expect(view.queryByText("Where updates go")).toBeNull();
});

test("one channel set up brings the section back, with that channel's switches", async () => {
  available = { ...NONE, sms: true };
  serving();
  const view = draw();
  expect(await view.findByText("Where updates go")).toBeTruthy();
  expect(view.getAllByRole("switch")).toHaveLength(4);
  expect(view.getByRole("switch", { name: "Progress by SMS" })).toBeTruthy();
});

test("when the deployment's channels can't be read, the section stays as it was", async () => {
  deliveryFails = true;
  serving();
  const view = draw();
  expect(await view.findByText("Where updates go")).toBeTruthy();
  expect(
    await view.findByRole("switch", { name: "Progress by Slack" }),
  ).toBeTruthy();
});
