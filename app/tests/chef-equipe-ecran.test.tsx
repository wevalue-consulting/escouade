// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import type { HandoffGrants } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#81, spec 16) : la section « Collègues IA qu'il peut solliciter » de la page d'un collègue
 * IA, en français. Le marqueur de chef d'équipe n'existe plus : un droit `bot` permet le relais, `@Nom`
 * en groupe et la consultation. Le fichier garde son nom, celui que cite le banc de mutants.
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

/** Combien de fois la page a lu les applications du collègue, depuis le dernier `serving`. */
let pluginReads = 0;

/**
 * Le serveur de la page du collègue `chef`. Tout ce que la page envoie est noté, pour vérifier
 * qu'aucune requête ne vise plus le marqueur.
 */
function serving(
  handoff: Partial<HandoffGrants>,
  options: {
    /** Escouade (#151) : les outils d'application du collègue, que la page relit. Aucun par défaut. */
    tools?: string[];
  } = {},
) {
  const requested: { method: string; url: string }[] = [];
  pluginReads = 0;
  const state: HandoffGrants = {
    enabled: true,
    canGrant: true,
    reachable: [],
    grantable: true,
    fromPackage: [],
    ...handoff,
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requested.push({ method, url });
    if (url.endsWith("/api/agents/chef/handoff"))
      return Response.json({ handoff: state });
    if (url.endsWith("/api/plugins/for/chef")) {
      pluginReads += 1;
      return Response.json({
        tools: (options.tools ?? []).map((ref) => ({
          ref,
          toolName: ref,
          description: "",
          inputSchema: {},
        })),
        skills: [],
      });
    }
    if (url.startsWith("/api/plugins/grants")) {
      if (method === "POST") {
        const body = JSON.parse(String(init?.body)) as { ref: string };
        state.reachable = [...state.reachable, body.ref];
      }
      return Response.json({ ok: true });
    }
    if (url.includes("/api/agents?hidden=true"))
      return Response.json({ agents: [] });
    if (url.endsWith("/api/agents")) return Response.json({ agents: roster });
    return Response.json({ error: `inattendu : ${url}` }, { status: 500 });
  }) as unknown as typeof fetch;
  return requested;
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

const DESCRIPTION =
  "Choisissez les collègues IA à qui celui-ci peut demander de l'aide. Il peut leur passer le relais : ils répondent dans la même conversation, sous leur propre nom. Il peut aussi les consulter et reprendre leurs réponses dans la sienne. Cela ne change pas qui peut lui demander de l'aide.";

test("la section garde son titre et dit qu'un droit permet le relais et la consultation, sans marqueur", async () => {
  const requested = serving({ reachable: ["courrier"] });
  const view = draw();

  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(view.container.textContent).toContain(DESCRIPTION);
  expect(view.queryByText("Chef d'équipe")).toBeNull();
  expect(view.queryByText("Son équipe")).toBeNull();
  expect(view.container.textContent).not.toContain("chef d'équipe");
  // Deux interrupteurs, un par collègue : aucun pour un marqueur.
  expect(view.getAllByRole("switch")).toHaveLength(2);
  expect(requested.some(({ url }) => url.includes("team-lead"))).toBe(false);
});

test("accorder un droit n'envoie que le droit : aucune requête ne vise le marqueur", async () => {
  const requested = serving({});
  const view = draw();
  fireEvent.click(
    await view.findByRole("switch", {
      name: "Permettre à ce collègue IA de solliciter Veille",
    }),
  );
  await waitFor(() =>
    expect(
      requested.some(
        ({ method, url }) =>
          method === "POST" && url.startsWith("/api/plugins/grants"),
      ),
    ).toBe(true),
  );
  expect(requested.some(({ url }) => url.includes("team-lead"))).toBe(false);
});

test("un droit du paquet : « Fixé par la configuration », sans interrupteur ; un droit posé à l'écran garde le sien", async () => {
  serving({
    reachable: ["courrier", "veille"],
    fromPackage: ["courrier"],
  });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(
    view.queryByRole("switch", {
      name: "Permettre à ce collègue IA de solliciter Courrier",
    }),
  ).toBeNull();
  const veille = view.getByRole("switch", {
    name: "Permettre à ce collègue IA de solliciter Veille",
  });
  expect(veille.getAttribute("aria-checked")).toBe("true");
  expect(view.getAllByText("Fixé par la configuration")).toHaveLength(1);
});

test("une personne qui n'est pas administratrice lit qui décide, sans parler de chef d'équipe", async () => {
  serving({ canGrant: false, reachable: ["courrier"] });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(view.container.textContent).toContain(
    "Un administrateur décide quels collègues IA celui-ci peut solliciter.",
  );
  expect(view.container.textContent).not.toContain("chef d'équipe");
});

/*
 * Escouade (#151, spec 16 question 8) : un collègue qui a des applications et au moins un droit
 * `bot`. Un collègue consulté ne fait que lire, mais il a pu lire un contenu piégé que l'autre
 * reprend : l'écran le dit.
 */
const AVERTISSEMENT =
  "Ce collègue IA a des applications et peut consulter d'autres collègues IA. Si l'un d'eux lit un contenu piégé, sa réponse peut pousser ce collègue à agir avec ses applications. Gardez-lui des règles d'action qui demandent votre validation.";

test("un collègue qui a une application et un droit `bot` : l'écran prévient", async () => {
  serving(
    { reachable: ["courrier"] },
    { tools: ["notion/notion-update-page"] },
  );
  const view = draw();
  expect(await view.findByText(AVERTISSEMENT)).toBeTruthy();
});

test("un droit `bot` venu du paquet suffit à l'avertissement", async () => {
  serving(
    { reachable: ["courrier"], fromPackage: ["courrier"] },
    { tools: ["notion/notion-update-page"] },
  );
  const view = draw();
  expect(await view.findByText(AVERTISSEMENT)).toBeTruthy();
});

test("un collègue qui a un droit `bot` sans application n'a pas d'avertissement", async () => {
  serving({ reachable: ["courrier"] });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  await waitFor(() => expect(pluginReads).toBeGreaterThan(0));
  await settleReactWork();
  expect(view.queryByText(AVERTISSEMENT)).toBeNull();
});

test("un collègue qui a des applications sans droit `bot` n'a pas d'avertissement", async () => {
  serving({ reachable: [] }, { tools: ["notion/notion-update-page"] });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  await settleReactWork();
  expect(view.queryByText(AVERTISSEMENT)).toBeNull();
  // Ses applications ne sont même pas lues : l'avertissement ne regarde qu'un collègue qui consulte.
  expect(pluginReads).toBe(0);
});

test("une réponse sans `fromPackage` se lit comme « aucun droit du paquet »", async () => {
  serving({ reachable: ["courrier"], fromPackage: undefined });
  const view = draw();
  await view.findByRole("heading", {
    name: "Collègues IA qu'il peut solliciter",
  });
  expect(
    view.getByRole("switch", {
      name: "Permettre à ce collègue IA de solliciter Courrier",
    }),
  ).toBeTruthy();
});
