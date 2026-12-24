import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryList, RememberFact } from "@/components/memory/memories";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/** Settings → Memory: what the person's Bots know about them, and which Bot learned it. */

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

const memory = (overrides: Record<string, unknown>) => ({
  id: "m1",
  content: "I prefer mornings.",
  provenance: "You told a Bot",
  sourceId: null,
  enabled: true,
  reviewState: "confirmed",
  formedBy: "person",
  formedByAgentId: null,
  sourceApp: null,
  sourceLink: null,
  observedAt: null,
  updatedAt: "2026-10-09T10:00:00Z",
  ...overrides,
});

const writes: { request: string; body: unknown }[] = [];
/** A refusal the server gives the next write, or none. */
let refuseWrite: string | null = null;
function serving() {
  writes.length = 0;
  refuseWrite = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${url}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      if (refuseWrite) {
        const error = refuseWrite;
        refuseWrite = null;
        return Response.json({ error }, { status: 400 });
      }
      return Response.json({ ok: true });
    }
    if (url.startsWith("/api/agents")) {
      return Response.json({
        agents: [{ id: "expenses", name: "Expenses", mine: true }],
      });
    }
    return Response.json({
      memories: [
        memory({}),
        memory({
          id: "m2",
          content: "Receipts go to finance@.",
          formedBy: "bot",
          formedByAgentId: "expenses",
          sourceApp: "Gmail",
          reviewState: "unreviewed",
        }),
      ],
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

test("a memory a Bot formed names the Bot that formed it", async () => {
  serving();
  const view = draw(<MemoryList />);
  expect(await view.findByText(/Formed by Expenses/)).toBeTruthy();
});

test("remembering a fact saves it", async () => {
  serving();
  const view = draw(<RememberFact />);
  const user = userEvent.setup({ document });
  // The form lives in a dialog behind the page's action, not on the page.
  fireEvent.click(view.getByRole("button", { name: "Remember a fact" }));
  await user.type(
    await view.findByRole("textbox", {
      name: "Something you want your Bots to know",
    }),
    "I work from Lisbon.",
  );
  fireEvent.click(view.getByRole("button", { name: "Remember" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: "POST /api/memory",
      body: { content: "I work from Lisbon." },
    }),
  );
});

test("each memory's switch is named for the memory it turns on or off", async () => {
  serving();
  const view = draw(<MemoryList />);
  expect(
    await view.findByRole("switch", {
      name: "Use this memory: I prefer mornings.",
    }),
  ).toBeTruthy();
  expect(
    view.getByRole("switch", {
      name: "Use this memory: Receipts go to finance@.",
    }),
  ).toBeTruthy();
});

test("reopening Remember a fact after a failure starts clean", async () => {
  serving();
  refuseWrite = "Memory is full.";
  const view = draw(<RememberFact />);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Remember a fact" }));
  await user.type(
    await view.findByRole("textbox", {
      name: "Something you want your Bots to know",
    }),
    "I work from Lisbon.",
  );
  await user.click(view.getByRole("button", { name: "Remember" }));
  expect((await view.findByRole("alert")).textContent).toBe("Memory is full.");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(view.getByRole("button", { name: "Remember a fact" }));
  const field = (await view.findByRole("textbox", {
    name: "Something you want your Bots to know",
  })) as HTMLTextAreaElement;
  expect(field.value).toBe("");
  expect(view.queryByRole("alert")).toBeNull();
});

/**
 * Escouade (#629) : un fait observé dans un service que la personne a quitté reste dans sa liste,
 * marqué, et elle peut l'oublier. Le serveur dit pourquoi il n'est plus rendu (`withheld`).
 */
function servingWithheld() {
  serving();
  const answer = global.fetch;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (
      (init?.method ?? "GET") !== "GET" ||
      !String(input).endsWith("/api/memory")
    )
      return answer(input, init);
    return Response.json({
      memories: [
        memory({
          id: "quitte",
          content: "Montant engagé : 12 400 euros.",
          formedBy: "bot",
          formedByAgentId: "expenses",
          sourceApp: "Grist",
          withheld: "left_service",
        }),
        memory({
          id: "ancien",
          content: "Réunion budgétaire le mardi.",
          formedBy: "bot",
          formedByAgentId: "expenses",
          withheld: "service_unknown",
        }),
        memory({
          id: "rendu",
          content: "Je préfère le matin.",
          withheld: null,
        }),
      ],
    });
  }) as unknown as typeof fetch;
}

test("#758 : sur un fait qui ne sert plus, la ligne dit que l'interrupteur ne le fait pas servir", async () => {
  servingWithheld();
  setLocale("fr");
  try {
    const view = draw(<MemoryList />);
    const phrase =
      "Allumé ou éteint, l'interrupteur ne les fait pas s'en servir de nouveau.";
    const interrupteur = (contenu: string) =>
      view.findByRole("switch", { name: `Utiliser ce souvenir : ${contenu}` });
    const raisonDe = (element: HTMLElement) =>
      (element.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    const quitte = await interrupteur("Montant engagé : 12 400 euros.");
    expect(raisonDe(quitte)).toBe(
      `D'un service que vous avez quitté : vos collègues IA ne s'en servent plus. ${phrase}`,
    );
    expect(raisonDe(await interrupteur("Réunion budgétaire le mardi."))).toBe(
      `Formé avant la prise en compte de vos services : vos collègues IA ne s'en servent plus. ${phrase}`,
    );
    // Une phrase par fait marqué, aucune sur celui qui sert.
    expect(view.queryAllByText(phrase)).toHaveLength(2);
    const actif = await interrupteur("Je préfère le matin.");
    expect(actif.getAttribute("aria-describedby")).toBeNull();

    // Le vrai choix se voit et se change : éteint, le texte ne part pas au rappel par le sens.
    expect(quitte.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(quitte);
    await waitFor(() =>
      expect(writes).toContainEqual({
        request: "PATCH /api/memory/quitte",
        body: { enabled: false },
      }),
    );
  } finally {
    setLocale("en");
  }
});

test("#629 : un fait d'un service quitté est marqué, et la personne l'oublie", async () => {
  servingWithheld();
  setLocale("fr");
  try {
    const view = draw(<MemoryList />);
    const ligneDe = async (contenu: string) => {
      const ligne = (await view.findByText(contenu)).closest(
        '[data-slot="item-content"]',
      );
      if (!(ligne instanceof HTMLElement)) throw new Error("ligne introuvable");
      return within(ligne);
    };
    const quitte = await ligneDe("Montant engagé : 12 400 euros.");
    expect(
      quitte.getByText(
        "D'un service que vous avez quitté : vos collègues IA ne s'en servent plus.",
      ),
    ).toBeTruthy();
    expect(
      (await ligneDe("Réunion budgétaire le mardi.")).getByText(
        "Formé avant la prise en compte de vos services : vos collègues IA ne s'en servent plus.",
      ),
    ).toBeTruthy();
    // Une mention par fait retenu, aucune sur le fait que les collègues IA reçoivent.
    expect(view.queryAllByText(/ne s'en servent plus/)).toHaveLength(2);
    expect(
      (await ligneDe("Je préfère le matin.")).queryByText(
        /ne s'en servent plus/,
      ),
    ).toBeNull();
    fireEvent.click(quitte.getByRole("button", { name: "Oublier" }));
    await waitFor(() =>
      expect(writes).toContainEqual({
        request: "DELETE /api/memory/quitte",
        body: null,
      }),
    );
  } finally {
    setLocale("en");
  }
});

test("#629 : the mention reads in English too", async () => {
  servingWithheld();
  const view = draw(<MemoryList />);
  expect(
    await view.findByText(
      "From a service you have left: your Bots no longer use it.",
    ),
  ).toBeTruthy();
});
