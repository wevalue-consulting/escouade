// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AuditPage } from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import { type Locale, setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1643, suite de #679) : le filtre « Type » du registre propose les paramètres des
 * validations, ce qu'un administrateur change dans Administration → Validations : une règle
 * (`approval.rule_changed`), un paramètre (`approval.settings_changed`), les consignes de la relecture
 * automatique (`approval.guidance_changed`).
 *
 * Le RSSI doit pouvoir relever, depuis l'écran, qui a enregistré quelle consigne : #679 garde au
 * registre ce que le relecteur décide sur les actions des autres, et cette trace est ce qui le rend
 * acceptable. Le filtre ne le proposait pas, et le guide RSSI renvoyait à l'API.
 *
 * La page est la vraie, avec ses vraies requêtes ; seul `fetch` répond, comme le serveur. Dans les
 * deux langues de l'interface : le menu, la puce, la requête envoyée au serveur, le lien de l'export,
 * puis la puce rouverte, où l'on ne garde que les consignes.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  setLocale("en");
});

const originalFetch = globalThis.fetch;
afterAll(async () => {
  globalThis.fetch = originalFetch;
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const ligne = (
  n: number,
  eventType: string,
  targetType: string,
  payload: Record<string, unknown>,
) => ({
  id: `00000000-0000-4000-8000-00000000164${n}`,
  actorUserId: "admin-1",
  initiatorKind: "person",
  initiatorId: null,
  eventType,
  targetType,
  targetId: "team",
  payload,
  createdAt: `2026-12-15T1${n}:00:00.000Z`,
});

/** Une consigne enregistrée, un paramètre changé, une règle changée, et une action sans rapport. */
const LIGNES = [
  ligne(1, "approval.guidance_changed", "approval_settings", {
    actor: "admin-1",
    change: "saved",
    before: null,
    after: "Demande toujours avant un envoi hors de l'administration.",
  }),
  ligne(2, "approval.settings_changed", "approval_settings", {
    actor: "admin-1",
  }),
  ligne(3, "approval.rule_changed", "team", { actor: "admin-1" }),
  ligne(4, "mcp.call_succeeded", "mcp_tool", {
    bot: "relecture",
    server: "grist",
    tool: "list_records",
    effect: "read",
  }),
];

const PARAMETRES =
  "approval.rule_changed,approval.settings_changed,approval.guidance_changed";

type Mots = {
  quatre: string;
  trois: string;
  une: string;
  ajouter: string;
  type: string;
  groupe: string;
  puce: string;
  regle: string;
  parametres: string;
  consignes: string;
  puceConsignes: string;
  exporter: string;
};

const MOTS: Record<Locale, Mots> = {
  fr: {
    quatre: "4 événements",
    trois: "3 événements",
    une: "1 événement",
    ajouter: "Ajouter un filtre",
    type: "Type",
    groupe: "Paramètres des validations",
    puce: "Type : Paramètres des validations",
    regle: "Modifier une règle de validation",
    parametres: "Modifier les paramètres de validation",
    consignes: "Modifier les consignes de la relecture automatique",
    puceConsignes: "Type : Modifier les consignes de la relecture automatique",
    exporter: "Exporter en CSV",
  },
  en: {
    quatre: "4 events",
    trois: "3 events",
    une: "1 event",
    ajouter: "Add filter",
    type: "Type",
    groupe: "Approval settings",
    puce: "Type: Approval settings",
    regle: "Change an approval rule",
    parametres: "Change approval settings",
    consignes: "Change guidance for auto-review",
    puceConsignes: "Type: Change guidance for auto-review",
    exporter: "Export CSV",
  },
};

/** La page du registre d'Administration, dans `langue`, avec ce que le serveur répond. */
function registre(langue: Locale) {
  setLocale(langue);
  const listed: URL[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://127.0.0.1");
      if (url.pathname === "/api/admin/audit-events/vocabulary")
        return Response.json({
          bots: [],
          people: [],
          apps: [],
          tools: [],
          rules: [],
        });
      if (url.pathname === "/api/admin/audit-events") {
        listed.push(url);
        // Le serveur : les types demandés choisissent les lignes.
        const types = url.searchParams.get("eventType")?.split(",");
        const events = LIGNES.filter(
          (event) => !types || types.includes(event.eventType),
        );
        return Response.json({ events });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: "relecture", name: "Relecture" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage ask /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, listed };
}

/** Le compte de lignes que la barre d'outils affiche. */
const compte = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-audit-count]")?.textContent;

/** Les puces posées, par leur texte. */
const puces = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("[data-audit-chip]")].map(
    (chip) => chip.textContent,
  );

/** Les types que le lien « Exporter en CSV » demande au serveur : l'export suit le même filtre. */
function typesExportes(view: ReturnType<typeof render>, mots: Mots) {
  const lien = view.getByRole("link", { name: mots.exporter });
  const url = new URL(lien.getAttribute("href") ?? "", "http://127.0.0.1");
  return [url.searchParams.get("format"), url.searchParams.get("eventType")];
}

for (const langue of ["fr", "en"] as const) {
  const mots = MOTS[langue];

  test(`[${langue}] Ajouter un filtre › Type propose les paramètres des validations, et les demande au serveur`, async () => {
    const { view, listed } = registre(langue);
    await waitFor(() => expect(compte(view)).toBe(mots.quatre));
    const user = userEvent.setup({ document });

    await user.click(await view.findByRole("button", { name: mots.ajouter }));
    await user.click(await view.findByRole("menuitem", { name: mots.type }));
    // Un clic direct : le sous-menu ouvert au survol ne prend pas le clic de `user-event` sous happy-dom.
    fireEvent.click(await view.findByRole("menuitem", { name: mots.groupe }));

    await waitFor(() =>
      expect(listed.at(-1)?.searchParams.get("eventType")).toBe(PARAMETRES),
    );
    await waitFor(() => expect(puces(view)).toEqual([mots.puce]));
    await waitFor(() => expect(compte(view)).toBe(mots.trois));
    expect(typesExportes(view, mots)).toEqual(["csv", PARAMETRES]);

    // La puce rouverte nomme chacun des trois types, cochés ; on ne garde que les consignes.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    fireEvent.click(view.getByRole("button", { name: mots.puce }));
    const choix = await view.findAllByRole("menuitemcheckbox");
    expect(
      choix.map((option) => [
        option.textContent,
        option.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      [mots.regle, "true"],
      [mots.parametres, "true"],
      [mots.consignes, "true"],
    ]);
    fireEvent.click(
      await view.findByRole("menuitemcheckbox", { name: mots.regle }),
    );
    fireEvent.click(
      await view.findByRole("menuitemcheckbox", { name: mots.parametres }),
    );
    await waitFor(() =>
      expect(listed.at(-1)?.searchParams.get("eventType")).toBe(
        "approval.guidance_changed",
      ),
    );
    await waitFor(() => expect(compte(view)).toBe(mots.une));
    await waitFor(() => expect(puces(view)).toEqual([mots.puceConsignes]));
    expect(typesExportes(view, mots)).toEqual([
      "csv",
      "approval.guidance_changed",
    ]);
  });
}
