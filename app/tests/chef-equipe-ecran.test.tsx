// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import type { HandoffGrants, TeamLead } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#81) : le marqueur de chef d'équipe sur la page d'un collègue IA, en français.
 *
 * Les tests hérités tournent en anglais (`preload.ts`) : sans celui-ci, un `t()` qui perdrait son
 * côté français passerait inaperçu. Le serveur est simulé : ce qu'il répond, et ce qu'il reçoit.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  // La langue des tests hérités, comme le demande `preload.ts`.
  setLocale("en");
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  queryClient.clear();
});

const roster = [
  {
    id: "courrier",
    name: "Courrier",
    title: "Courrier entrant",
    avatarSeed: "tete-02",
    hidden: false,
  },
  {
    id: "veille",
    name: "Veille",
    title: "Veille réglementaire",
    avatarSeed: "tete-03",
    hidden: false,
  },
];

const NOT_LEAD: TeamLead = {
  on: false,
  fromPackage: false,
  alsoByAdmin: false,
  markable: true,
};

/**
 * Le serveur de la page du collègue `chef`. Un `PUT` sur son marqueur change ce que la lecture
 * suivante renvoie, comme le vrai, sauf si `refuse` dit le refus à rendre.
 */
function serving(
  handoff: Partial<HandoffGrants>,
  options: { refuse?: string } = {},
) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  const state: HandoffGrants = {
    enabled: true,
    canGrant: true,
    reachable: [],
    grantable: true,
    teamLead: NOT_LEAD,
    fromPackage: [],
    ...handoff,
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/api/agents/chef/team-lead")) {
      const body = JSON.parse(String(init?.body)) as { teamLead: boolean };
      sent.push({ method, url, body });
      if (options.refuse)
        return Response.json({ error: options.refuse }, { status: 409 });
      state.teamLead = { ...NOT_LEAD, on: body.teamLead };
      return Response.json({ teamLead: state.teamLead });
    }
    if (url.endsWith("/api/agents/chef/handoff"))
      return Response.json({ handoff: state });
    if (url.includes("/api/agents?hidden=true"))
      return Response.json({ agents: [] });
    if (url.endsWith("/api/agents")) return Response.json({ agents: roster });
    return Response.json({ error: `inattendu : ${url}` }, { status: 500 });
  }) as unknown as typeof fetch;
  return sent;
}

/*
 * Le client de l'application, pas un client propre au test : les mutations de la page invalident
 * celui-là (`@/query-client`), et c'est cette invalidation qui fait relire la section après un geste.
 */
function draw() {
  return render(
    <QueryClientProvider client={queryClient}>
      <HandoffPanel agentId="chef" />
    </QueryClientProvider>,
  );
}

test("un administrateur marque un collègue intégré : la section s'intitule « Son équipe »", async () => {
  const sent = serving({ reachable: ["courrier"] });
  const view = draw();

  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  // Sous ce titre aussi, l'écran dit qu'un droit ne suffit pas à consulter.
  expect(view.container.textContent).toContain(
    "Seul un chef d'équipe peut aussi les consulter",
  );
  const marker = view.getByRole("switch", { name: "Chef d'équipe" });
  expect(marker.getAttribute("aria-checked")).toBe("false");
  // La phrase de la ligne décrit l'interrupteur.
  const described = marker.getAttribute("aria-describedby");
  expect(described).toBeTruthy();
  expect(document.getElementById(String(described))?.textContent).toBe(
    "Un chef d'équipe consulte les collègues IA de son équipe et reprend leurs réponses dans la sienne.",
  );

  fireEvent.click(marker);
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toEqual({
    method: "PUT",
    url: "/api/agents/chef/team-lead",
    body: { teamLead: true },
  });

  await view.findByRole("heading", { name: "Son équipe" });
  expect(view.container.textContent).toContain(
    "parce qu'il est chef d'équipe, il peut aussi les consulter",
  );
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Chef d'équipe" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
});

test("un administrateur retire un marqueur qu'il a posé", async () => {
  const sent = serving({
    reachable: ["courrier"],
    teamLead: { ...NOT_LEAD, on: true },
  });
  const view = draw();
  await view.findByRole("heading", { name: "Son équipe" });
  fireEvent.click(view.getByRole("switch", { name: "Chef d'équipe" }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]?.body).toEqual({ teamLead: false });
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
});

test("un marqueur qui vient du paquet : « Vient du paquet », sans interrupteur", async () => {
  serving({
    reachable: ["courrier"],
    teamLead: {
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    },
  });
  const view = draw();
  await view.findByRole("heading", { name: "Son équipe" });
  expect(view.getByText("Chef d'équipe")).toBeTruthy();
  expect(view.queryByRole("switch", { name: "Chef d'équipe" })).toBeNull();
  expect(view.getAllByText("Vient du paquet")).toHaveLength(1);
  expect(view.container.textContent).toContain(
    "Le paquet de déploiement le déclare chef d'équipe : il le redevient à chaque démarrage.",
  );
});

test("un marqueur du paquet qu'un administrateur avait posé avant : sans interrupteur, et il le dit", async () => {
  serving({
    teamLead: {
      on: true,
      fromPackage: true,
      alsoByAdmin: true,
      markable: true,
    },
  });
  const view = draw();
  await view.findByRole("heading", { name: "Son équipe" });
  expect(view.queryByRole("switch", { name: "Chef d'équipe" })).toBeNull();
  expect(view.container.textContent).toContain(
    "Un administrateur l'avait marqué avant : il le restera si le paquet cesse de le déclarer.",
  );
});

test("un droit du paquet : « Vient du paquet », sans interrupteur ; un droit posé à l'écran garde le sien", async () => {
  serving({
    reachable: ["courrier", "veille"],
    fromPackage: ["courrier"],
    teamLead: { ...NOT_LEAD, on: true },
  });
  const view = draw();
  await view.findByRole("heading", { name: "Son équipe" });
  expect(
    view.queryByRole("switch", {
      name: "Permettre à ce collègue IA de solliciter Courrier",
    }),
  ).toBeNull();
  const veille = view.getByRole("switch", {
    name: "Permettre à ce collègue IA de solliciter Veille",
  });
  expect(veille.getAttribute("aria-checked")).toBe("true");
  // Une seule mention : le droit vers Courrier. Le marqueur, posé à l'écran, garde son interrupteur.
  expect(view.getAllByText("Vient du paquet")).toHaveLength(1);
  expect(view.getByRole("switch", { name: "Chef d'équipe" })).toBeTruthy();
});

test("un collègue distant n'a pas d'interrupteur de marqueur ; l'administrateur lit pourquoi", async () => {
  serving({
    reachable: ["courrier"],
    teamLead: { ...NOT_LEAD, markable: false },
  });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(view.queryByRole("switch", { name: "Chef d'équipe" })).toBeNull();
  expect(view.container.textContent).toContain(
    "Un collègue IA distant ne peut pas être chef d'équipe",
  );
});

test("une personne qui n'est pas administratrice voit le marqueur sans pouvoir le changer", async () => {
  serving({
    canGrant: false,
    reachable: ["courrier"],
    teamLead: { ...NOT_LEAD, on: true },
  });
  const view = draw();
  await view.findByRole("heading", { name: "Son équipe" });
  const marker = view.getByRole("switch", { name: "Chef d'équipe" });
  expect(marker.getAttribute("aria-checked")).toBe("true");
  expect(marker.hasAttribute("data-disabled")).toBe(true);
});

test("une personne qui n'est pas administratrice ne lit rien sur un collègue distant", async () => {
  serving({
    canGrant: false,
    reachable: ["courrier"],
    teamLead: { ...NOT_LEAD, markable: false },
  });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(view.queryByText("Chef d'équipe")).toBeNull();
});

test("un refus du serveur se lit en français", async () => {
  serving(
    { reachable: ["courrier"] },
    {
      refuse:
        "A Bot that runs at its own address can't be a team lead: its instructions and tools live there.",
    },
  );
  const view = draw();
  fireEvent.click(await view.findByRole("switch", { name: "Chef d'équipe" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "Un collègue IA distant ne peut pas être chef d'équipe : ses consignes et ses outils sont chez lui.",
  );
});

test("une réponse d'un serveur d'avant #81 se lit comme « pas chef d'équipe, pas marquable »", async () => {
  serving({
    reachable: ["courrier"],
    teamLead: undefined,
    fromPackage: undefined,
  });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(view.queryByRole("switch", { name: "Chef d'équipe" })).toBeNull();
  expect(
    view.getByRole("switch", {
      name: "Permettre à ce collègue IA de solliciter Courrier",
    }),
  ).toBeTruthy();
});
