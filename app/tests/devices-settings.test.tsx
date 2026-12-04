import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import { settleReactWork } from "./settle-react-work";

/** Settings → Notifications: the person's phones, and what was recently sent to them. */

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

const requests: string[] = [];
function serving() {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${String(input)}`);
    return Response.json({
      bindings: [],
      devices: [{ id: "d1", platform: "ios", enabled: true }],
      deliveries: [
        {
          id: "x",
          transport: "push",
          kind: "question",
          state: "sent",
          error: null,
          createdAt: "2026-10-09T10:00:00Z",
        },
      ],
      available: { slack: false, teams: false, sms: false, push: true },
    });
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

test("a registered phone is listed and can be removed", async () => {
  serving();
  const view = draw(<NativeDevices />);
  expect(await view.findByText("iOS")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(requests).toContain("DELETE /api/delivery/devices/d1"),
  );
});

test("recent deliveries are listed, each by its kind and channel", async () => {
  serving();
  const view = draw(<RecentDeliveries />);
  expect(await view.findByText("Question")).toBeTruthy();
  expect(view.getByText(/^Push · Sent · /)).toBeTruthy();
});

// Escouade : sans application mobile ni canal configuré, ces deux sections n'ont rien à montrer ni à
// faire ; elles disparaissent. Un appareil déjà inscrit, ou un envoi passé, les fait revenir.
function servingNothing(devices: unknown[] = [], deliveries: unknown[] = []) {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    requests.push(`GET ${String(input)}`);
    return Response.json({
      bindings: [],
      devices,
      deliveries,
      available: { slack: false, teams: false, sms: false, push: false },
    });
  }) as unknown as typeof fetch;
}

/** The answer has arrived and React has drawn what it draws with it. */
async function answered() {
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

test("Escouade : with no phone notifications and no device, Your devices is not shown", async () => {
  servingNothing();
  const view = draw(<NativeDevices />);
  await answered();
  expect(view.queryByText("Your devices")).toBeNull();
  expect(view.container.textContent).toBe("");
});

test("Escouade : a device already registered stays listed, so it can be removed", async () => {
  servingNothing([{ id: "d1", platform: "android", enabled: true }]);
  const view = draw(<NativeDevices />);
  expect(await view.findByText("Android")).toBeTruthy();
  expect(view.getByRole("button", { name: "Remove" })).toBeTruthy();
});

test("Escouade : with no channel set up and nothing sent, Recent deliveries is not shown", async () => {
  servingNothing();
  const view = draw(<RecentDeliveries />);
  await answered();
  expect(view.queryByText("Recent deliveries")).toBeNull();
  expect(view.container.textContent).toBe("");
});

test("Escouade : a past delivery keeps Recent deliveries, even with no channel left", async () => {
  servingNothing(
    [],
    [
      {
        id: "y",
        transport: "slack",
        kind: "reply",
        state: "delivered",
        error: null,
        createdAt: "2026-10-09T10:00:00Z",
      },
    ],
  );
  const view = draw(<RecentDeliveries />);
  expect(await view.findByText("Progress")).toBeTruthy();
});

// Escouade (#71) : sans réponse du serveur, rien ne dit qu'il n'y a ni canal ni appareil. Les deux
// sections restent, pour montrer l'erreur au lieu de disparaître sans un mot.
function failing() {
  requests.length = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    requests.push(`GET ${String(input)}`);
    return Response.json(
      { error: "Notifications could not be read." },
      { status: 500 },
    );
  }) as unknown as typeof fetch;
}

test("Escouade : when notifications cannot be read, Your devices stays to show the error", async () => {
  failing();
  const view = draw(<NativeDevices />);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Notifications could not be read.",
  );
  expect(view.getByText("Your devices")).toBeTruthy();
});

test("Escouade : when notifications cannot be read, Recent deliveries stays to show the error", async () => {
  failing();
  const view = draw(<RecentDeliveries />);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Notifications could not be read.",
  );
  expect(view.getByText("Recent deliveries")).toBeTruthy();
});
