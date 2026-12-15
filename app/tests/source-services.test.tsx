// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SourceServices } from "@/components/plugins/source-services";
import { setLocale } from "@/lib/i18n";

const original = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
});
afterEach(() => {
  cleanup();
  globalThis.fetch = original;
});
afterAll(() => {
  setLocale("en");
  GlobalRegistrator.unregister();
});

function ecran(
  respond: (init?: RequestInit) => Response | Promise<Response>,
  toolNames?: string[],
) {
  const calls: string[] = [];
  globalThis.fetch = Object.assign(
    async (path: RequestInfo | URL, init?: RequestInit) => {
      calls.push(String(path));
      return respond(init);
    },
    { preconnect: original.preconnect },
  );
  const cache = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  return {
    calls,
    cache,
    view: render(
      <QueryClientProvider client={cache}>
        <SourceServices serverId="source/locale" toolNames={toolNames} />
      </QueryClientProvider>,
    ),
  };
}

const declaration = (scope: unknown, toolName: string | null = null) => ({
  services: ["Finances", "common"],
  sources: [{ toolName, scope }],
});

test("l'administrateur choisit le service déclaré, une source commune ou sans service", async () => {
  const writes: unknown[] = [];
  const { view, calls } = ecran((init) => {
    if (init?.method !== "PUT") return Response.json(declaration(null));
    const body = JSON.parse(String(init.body));
    writes.push(body);
    return Response.json(declaration(body.scope));
  });
  const select = (await view.findByRole("combobox", {
    name: "Service de l'application",
  })) as HTMLSelectElement;
  expect(Array.from(select.options, (o) => o.textContent)).toEqual([
    "Sans service",
    "Commune à tous les services",
    "Finances",
    "common",
  ]);
  expect(view.queryByRole("textbox")).toBeNull();
  const button = view.getByRole("button", {
    name: "Enregistrer le service",
  }) as HTMLButtonElement;
  for (const [value, scope] of [
    ["service:common", { kind: "service", name: "common" }],
    ["common", { kind: "common" }],
    ["none", null],
  ] as const) {
    fireEvent.change(select, { target: { value } });
    expect(writes.length).toBe(
      ["service:common", "common", "none"].indexOf(value),
    );
    fireEvent.click(button);
    await waitFor(() => {
      expect(button.disabled).toBe(true);
      expect(writes.at(-1)).toEqual({ toolName: null, scope });
      expect(view.queryByRole("status")).toBeNull();
    });
  }
  expect(new Set(calls)).toEqual(
    new Set(["/api/plugins/servers/source%2Flocale/source-services"]),
  );
});

test("une instance sans liste de services garde son écran ordinaire", async () => {
  const { view, cache } = ecran(() =>
    Response.json({
      services: [],
      sources: [{ toolName: null, scope: null }],
    }),
  );
  await waitFor(() =>
    expect(
      cache.getQueryState(["plugins", "source-services", "source/locale"])
        ?.status,
    ).toBe("success"),
  );
  expect(view.queryByRole("combobox")).toBeNull();
  expect(view.queryByText("Sans service")).toBeNull();
});

test("les droits ordinaires d'une application ne chargent aucun périmètre de collection", () => {
  const { calls, view } = ecran(
    () => new Response(null, { status: 500 }),
    ["list_channels"],
  );
  expect(calls).toEqual([]);
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("combobox")).toBeNull();
});

test("la déclaration accompagne la collection accordée et conserve son identifiant au serveur", async () => {
  const cible = "search_collection_17";
  const autres = { toolName: "search_collection_3", scope: { kind: "common" } };
  const writes: unknown[] = [];
  const { view } = ecran(
    (init) => {
      if (init?.method !== "PUT")
        return Response.json({
          services: ["Finances"],
          sources: [{ toolName: cible, scope: null }, autres],
        });
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json(declaration(body.scope, cible));
    },
    [cible],
  );
  const select = await view.findByRole("combobox", {
    name: "Service de la collection Albert 17",
  });
  expect(
    view.queryByRole("combobox", { name: "Service de la collection Albert 3" }),
  ).toBeNull();
  fireEvent.change(select, { target: { value: "service:Finances" } });
  fireEvent.click(view.getByRole("button", { name: "Enregistrer le service" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { toolName: cible, scope: { kind: "service", name: "Finances" } },
    ]),
  );
});

test("deux collections se reconnaissent par leur nom, et leur numéro reste lisible (#687)", async () => {
  const { view } = ecran(
    () =>
      Response.json({
        services: ["Finances"],
        sources: [
          {
            toolName: "search_collection_17",
            title: "Archives bleues",
            scope: null,
          },
          {
            toolName: "search_collection_18",
            title: "Archives bleues",
            scope: { kind: "common" },
          },
          { toolName: "search_collection_19", title: null, scope: null },
        ],
      }),
    ["search_collection_17", "search_collection_18", "search_collection_19"],
  );
  const premiere = (await view.findByRole("combobox", {
    name: "Service de la collection Albert « Archives bleues » (n° 17)",
  })) as HTMLSelectElement;
  const seconde = view.getByRole("combobox", {
    name: "Service de la collection Albert « Archives bleues » (n° 18)",
  }) as HTMLSelectElement;
  expect([premiere.value, seconde.value]).toEqual(["none", "common"]);
  // Sans nom relu par le serveur, le numéro suffit encore.
  view.getByRole("combobox", { name: "Service de la collection Albert 19" });
});

test("un service retiré se distingue d'une source jamais classée, et l'administrateur la reclasse (#687)", async () => {
  const retiree = "search_collection_17";
  const jamais = "search_collection_18";
  const writes: unknown[] = [];
  let ancien: unknown = { kind: "service", name: "Ancien" };
  const { view } = ecran(
    (init) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        ancien = body.scope;
      }
      return Response.json({
        services: ["Finances"],
        sources: [
          { toolName: retiree, title: "Archives bleues", scope: ancien },
          { toolName: jamais, title: "Archives vertes", scope: null },
        ],
      });
    },
    [retiree, jamais],
  );
  const select = (await view.findByRole("combobox", {
    name: "Service de la collection Albert « Archives bleues » (n° 17)",
  })) as HTMLSelectElement;
  const autre = view.getByRole("combobox", {
    name: "Service de la collection Albert « Archives vertes » (n° 18)",
  }) as HTMLSelectElement;

  // Classée dans un service retiré : nommé, non proposé, et la lecture dite refusée.
  expect(select.value).toBe("service:Ancien");
  const option = select.selectedOptions[0];
  expect(option?.textContent).toBe("Ancien (service retiré)");
  expect(option?.disabled).toBe(true);
  expect(
    Array.from(select.options, (o) => [o.textContent, o.disabled]),
  ).toEqual([
    ["Sans service", false],
    ["Commune à tous les services", false],
    ["Ancien (service retiré)", true],
    ["Finances", false],
  ]);
  const raison = select
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(raison).toContain(
    "Le service « Ancien » n'est plus déclaré : la lecture reste refusée.",
  );
  // Jamais classée : « Sans service », sans service retiré ni sa phrase.
  expect(autre.value).toBe("none");
  expect(
    Array.from(autre.options, (o) => o.textContent).some((text) =>
      text?.includes("service retiré"),
    ),
  ).toBe(false);
  expect(view.getAllByText(/n'est plus déclaré/)).toHaveLength(1);

  // L'administrateur choisit un service actuel, ou la source commune.
  const boutons = view.getAllByRole("button", {
    name: "Enregistrer le service",
  }) as HTMLButtonElement[];
  expect(boutons[0]?.disabled).toBe(true);
  fireEvent.change(select, { target: { value: "common" } });
  // Tant que le choix n'est pas enregistré, la lecture reste refusée, et l'écran le dit encore.
  expect(view.getByRole("status").textContent).toContain(
    "n'est pas enregistré",
  );
  expect(view.getAllByText(/n'est plus déclaré/)).toHaveLength(1);
  if (!boutons[0]) throw new Error("Bouton d'enregistrement absent.");
  fireEvent.click(boutons[0]);
  await waitFor(() => {
    expect(writes).toEqual([{ toolName: retiree, scope: { kind: "common" } }]);
    expect(select.value).toBe("common");
    expect(view.queryByText(/n'est plus déclaré/)).toBeNull();
    expect(
      Array.from(select.options, (o) => o.textContent).includes(
        "Ancien (service retiré)",
      ),
    ).toBe(false);
  });
});

test("une lecture en attente ou en échec ne fait pas croire que la source est sans service", async () => {
  let repondre: (response: Response) => void = () => {};
  const { view } = ecran(
    () =>
      new Promise((resolve) => {
        repondre = resolve;
      }),
  );
  expect(view.queryByRole("combobox")).toBeNull();
  repondre(new Response(null, { status: 503 }));
  await view.findByRole("alert");
  expect(view.queryByText("Sans service")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
  repondre(Response.json(declaration({ kind: "common" })));
  const select = (await view.findByRole("combobox")) as HTMLSelectElement;
  expect(select.value).toBe("common");
});

test("un enregistrement refusé conserve le choix à reprendre et signale son échec", async () => {
  const { view } = ecran((init) =>
    init?.method === "PUT"
      ? new Response(null, { status: 500 })
      : Response.json(declaration({ kind: "service", name: "Finances" })),
  );
  const select = (await view.findByRole("combobox")) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "common" } });
  fireEvent.click(view.getByRole("button", { name: "Enregistrer le service" }));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Impossible d'enregistrer",
  );
  expect(view.getByRole("status").textContent).toContain(
    "n'est pas enregistré",
  );
  expect(
    (
      view.getByRole("button", {
        name: "Enregistrer le service",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

test("une réponse de lecture incomplète laisse une alerte et permet de recharger les services", async () => {
  let response: unknown = { catalogue: [], servers: [] };
  const { view } = ecran(() => Response.json(response));
  expect((await view.findByRole("alert")).textContent).toContain(
    "Impossible de charger",
  );
  expect(view.queryByRole("combobox")).toBeNull();
  response = declaration({ kind: "service", name: "Finances" });
  fireEvent.click(view.getByRole("button", { name: "Réessayer" }));
  const select = (await view.findByRole("combobox")) as HTMLSelectElement;
  expect(select.value).toBe("service:Finances");
});

test.each([
  {
    services: ["Finances"],
    sources: [{ toolName: null, scope: { kind: "service" } }],
  },
  { services: ["Finances"], sources: [] },
])(
  "une réponse sans confirmation du choix conserve le changement à enregistrer",
  async (incomplete) => {
    const { view } = ecran((init) =>
      Response.json(init?.method === "PUT" ? incomplete : declaration(null)),
    );
    const select = (await view.findByRole("combobox")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "service:Finances" } });
    fireEvent.click(
      view.getByRole("button", { name: "Enregistrer le service" }),
    );
    expect((await view.findByRole("alert")).textContent).toContain(
      "Impossible d'enregistrer",
    );
    expect(view.getByRole("status").textContent).toContain(
      "n'est pas enregistré",
    );
    expect(select.value).toBe("service:Finances");
  },
);
