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
import { PRODUCT } from "@/lib/product-name";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#711) : le filtre « Lancé par » du registre propose la consultation entre collègues IA.
 *
 * Le serveur accepte sept origines (`auditInitiatorKinds`, server/src/audit.ts) ; le menu en
 * proposait six. La consultation (`consultation`, #82) manquait, et la puce d'une question au
 * registre qui la choisissait affichait son code. Exemple fictif : un collègue IA consulte un
 * spécialiste pour relire une note, et l'administrateur retrouve les lignes de ce tour en choisissant
 * leur origine.
 *
 * Les deux entrées, dans les deux langues de l'interface : Administration → Registre → Ajouter un
 * filtre → Lancé par, puis une question au registre. Chaque fois le menu, la puce, la requête
 * envoyée au serveur et le lien de l'export. La page est la vraie, avec ses vraies requêtes ; seul
 * `fetch` répond, comme le serveur.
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

/** La lecture d'une note par le spécialiste consulté : la ligne du tour de consultation. */
const CONSULTEE = {
  id: "00000000-0000-4000-8000-000000000711",
  actorUserId: "camille",
  initiatorKind: "consultation",
  initiatorId: "run-du-collegue-qui-consulte",
  eventType: "mcp.call_succeeded",
  targetType: "mcp_tool",
  targetId: "grist/list_records",
  payload: {
    bot: "relecture",
    server: "grist",
    tool: "list_records",
    effect: "read",
  },
  createdAt: "2026-12-09T10:00:00.000Z",
};
/** Un relais entre collègues IA, l'autre origine qui part d'un collègue IA. */
const RELAYEE = {
  id: "00000000-0000-4000-8000-000000000712",
  actorUserId: "camille",
  initiatorKind: "handoff",
  initiatorId: "accueil",
  eventType: "mcp.call_succeeded",
  targetType: "mcp_tool",
  targetId: "grist/add_records",
  payload: {
    bot: "relecture",
    server: "grist",
    tool: "add_records",
    effect: "write",
  },
  createdAt: "2026-12-09T09:00:00.000Z",
};

type Mots = {
  /** Le compte de la barre d'outils : les deux lignes, puis celle de la consultation seule. */
  deux: string;
  une: string;
  ajouter: string;
  lancePar: string;
  choix: string[];
  consultation: string;
  relais: string;
  puce: string;
  interroger: string;
  demander: string;
  exporter: string;
};

const MOTS: Record<Locale, Mots> = {
  fr: {
    deux: "2 événements",
    une: "1 événement",
    ajouter: "Ajouter un filtre",
    lancePar: "Lancé par",
    choix: [
      "Une personne",
      "Une tâche programmée",
      "Un autre collègue IA",
      "Une consultation entre collègues IA",
      "Un objectif",
      "Une source de mémoire",
      PRODUCT,
    ],
    consultation: "Une consultation entre collègues IA",
    relais: "Un autre collègue IA",
    puce: "Lancé par : Une consultation entre collègues IA",
    interroger: "Interroger le registre",
    demander: "Demander",
    exporter: "Exporter en CSV",
  },
  en: {
    deux: "2 events",
    une: "1 event",
    ajouter: "Add filter",
    lancePar: "Started by",
    choix: [
      "A person",
      "A routine",
      "Another Bot",
      "A consultation between Bots",
      "A goal",
      "A memory source",
      PRODUCT,
    ],
    consultation: "A consultation between Bots",
    relais: "Another Bot",
    puce: "Started by: A consultation between Bots",
    interroger: "Ask about the audit trail",
    demander: "Ask",
    exporter: "Export CSV",
  },
};

/** Ce que `POST /api/admin/audit-events/ask` répond quand la question choisit cette origine. */
const REPONSE = {
  answerable: "yes",
  unanswered: null,
  filters: { initiatorKind: ["consultation"] },
  reading: "Rows started by a consulting Bot.",
  labels: { bots: {}, people: {}, apps: {}, rules: {} },
};

/** La page du registre d'Administration, dans `langue`, avec ce que le serveur répond. */
function registre(langue: Locale) {
  setLocale(langue);
  const listed: URL[] = [];
  const asked: unknown[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      if (url.pathname === "/api/admin/audit-events/ask") {
        asked.push(JSON.parse(String(init?.body)));
        return Response.json(REPONSE);
      }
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
        // Le serveur : le code demandé choisit les lignes de cette origine.
        const kinds = url.searchParams.get("initiatorKind")?.split(",");
        const events = [CONSULTEE, RELAYEE].filter(
          (event) => !kinds || kinds.includes(event.initiatorKind),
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
  return { view, listed, asked };
}

/** Le compte de lignes que la barre d'outils affiche. */
const compte = (view: ReturnType<typeof render>) =>
  view.container.querySelector("[data-audit-count]")?.textContent;

/** L'origine que le lien « Exporter en CSV » demande au serveur : l'export suit le même filtre. */
function origineExportee(view: ReturnType<typeof render>, mots: Mots) {
  const lien = view.getByRole("link", { name: mots.exporter });
  const url = new URL(lien.getAttribute("href") ?? "", "http://127.0.0.1");
  return [
    url.pathname,
    url.searchParams.get("format"),
    url.searchParams.get("initiatorKind"),
  ];
}

const EXPORT_DE_LA_CONSULTATION = [
  "/api/admin/audit-events",
  "csv",
  "consultation",
];

/** Les puces posées, par leur texte. */
function puces(view: ReturnType<typeof render>): (string | null)[] {
  return [...view.container.querySelectorAll("[data-audit-chip]")].map(
    (chip) => chip.textContent,
  );
}

/** La puce « Lancé par » ouverte : chaque choix, et s'il est coché. */
async function choixDeLaPuce(view: ReturnType<typeof render>, mots: Mots) {
  fireEvent.click(view.getByRole("button", { name: mots.puce }));
  const options = await view.findAllByRole("menuitemcheckbox");
  return options.map((option) => [
    option.textContent,
    option.getAttribute("aria-checked"),
  ]);
}

/** Ce que la puce, une fois posée, montre coché : la consultation seule. */
const cocheLaConsultation = (mots: Mots) =>
  mots.choix.map((label) => [
    label,
    label === mots.consultation ? "true" : "false",
  ]);

for (const langue of ["fr", "en"] as const) {
  const mots = MOTS[langue];

  test(`[${langue}] Ajouter un filtre › ${mots.lancePar} propose la consultation, et la demande au serveur par son code`, async () => {
    const { view, listed } = registre(langue);
    await waitFor(() => expect(compte(view)).toBe(mots.deux));
    const user = userEvent.setup({ document });

    await user.click(await view.findByRole("button", { name: mots.ajouter }));
    await user.click(
      await view.findByRole("menuitem", { name: mots.lancePar }),
    );
    const libelles = (await view.findAllByRole("menuitemcheckbox")).map(
      (option) => option.textContent,
    );
    // Les sept origines que le serveur enregistre, chacune avec son libellé : la consultation n'a
    // pas celui du relais.
    expect(libelles).toEqual(mots.choix);
    expect(new Set(libelles).size).toBe(libelles.length);
    expect(libelles).toContain(mots.relais);

    // Un clic direct : le sous-menu ouvert au survol ne prend pas le clic de `user-event` sous happy-dom.
    fireEvent.click(
      await view.findByRole("menuitemcheckbox", { name: mots.consultation }),
    );

    await waitFor(() =>
      expect(listed.at(-1)?.searchParams.get("initiatorKind")).toBe(
        "consultation",
      ),
    );
    await waitFor(() => expect(puces(view)).toEqual([mots.puce]));
    // La ligne de la consultation, et elle seule.
    await waitFor(() => expect(compte(view)).toBe(mots.une));
    // L'export demande la même origine, par son code.
    expect(origineExportee(view, mots)).toEqual(EXPORT_DE_LA_CONSULTATION);

    // La puce rouverte coche la consultation, et elle seule.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    expect(await choixDeLaPuce(view, mots)).toEqual(cocheLaConsultation(mots));
  });

  test(`[${langue}] une question au registre qui choisit la consultation pose la même puce, et la même requête`, async () => {
    const { view, listed, asked } = registre(langue);
    await waitFor(() => expect(compte(view)).toBe(mots.deux));
    const user = userEvent.setup({ document });

    const question = await view.findByLabelText(mots.interroger);
    await user.type(question, "Qu'a lu le spécialiste consulté pour la note ?");
    await user.click(view.getByRole("button", { name: mots.demander }));

    await waitFor(() => expect(asked).toHaveLength(1));
    await waitFor(() => expect(puces(view)).toEqual([mots.puce]));
    // La puce dit l'origine par son libellé, jamais par son code enregistré.
    expect(puces(view)[0]).not.toMatch(/:\s*consultation$/);
    await waitFor(() =>
      expect(listed.at(-1)?.searchParams.get("initiatorKind")).toBe(
        "consultation",
      ),
    );
    await waitFor(() => expect(compte(view)).toBe(mots.une));
    expect(origineExportee(view, mots)).toEqual(EXPORT_DE_LA_CONSULTATION);
    expect(await choixDeLaPuce(view, mots)).toEqual(cocheLaConsultation(mots));
  });
}
