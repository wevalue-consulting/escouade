// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { misesAJour } from "@/components/admin/catalogue/catalogue-page";
import {
  confirmationDe,
  MiseAJourPage,
  resultat,
} from "@/components/admin/catalogue/mise-a-jour-page";
import {
  phraseDePartie,
  valeursDePartie,
} from "@/components/admin/catalogue/mise-a-jour-words";
import type {
  CollegueInstalle,
  Differentiel,
  PartieDuDifferentiel,
} from "@/lib/catalogue/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#98, spec 02 §4) : l'écran de mise à jour d'une installation du catalogue et son écran de
 * conflit. Le serveur est simulé à la frontière de `fetch`, avec la forme que
 * `GET /api/admin/catalogue/installations/:id/mise-a-jour` rend (`server/src/catalogue/mise-a-jour.ts`).
 * Les tests tournent en anglais, comme les autres.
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

function partie(
  valeurs: Pick<PartieDuDifferentiel, "id" | "genre" | "etat"> &
    Partial<PartieDuDifferentiel>,
): PartieDuDifferentiel {
  return {
    cle: null,
    libelle: null,
    regle: null,
    avant: null,
    apres: null,
    local: null,
    manque: null,
    elargit: false,
    droit: null,
    avec: [],
    ...valeurs,
  };
}

const OUTIL = "veille mcp searxng/news_search";
const REGLE = "veille rule messagerie/create_draft * * hand_off>none";

const SOLLICITER = "veille bot controle";

const DIFFERENTIEL: Differentiel = {
  installId: "install-1",
  entryId: "veille",
  entryName: "Veille",
  depuis: 1,
  vers: 2,
  empreinte: "a".repeat(64),
  membres: [
    {
      key: "veille",
      agentId: "agent_1",
      name: "Veille",
      avatarSeed: "tete-03",
      roleDescription: null,
      statut: "mis_a_jour",
      parties: [
        partie({
          id: "veille:title",
          genre: "title",
          avant: "Veille v1",
          apres: "Veille v2",
          local: "Veille v1",
          etat: "reportee",
        }),
        partie({
          id: "veille:systemPrompt",
          genre: "systemPrompt",
          avant: "Cherche.",
          apres: "Cherche et cite.",
          local: "Cherche, à ma façon.",
          etat: "conflit",
        }),
        partie({
          id: "veille:tool:searxng/news_search",
          genre: "tool",
          cle: "searxng/news_search",
          libelle: "SearXNG",
          apres: "present",
          etat: "reportee",
          elargit: true,
          droit: OUTIL,
        }),
        partie({
          id: "veille:rule:messagerie/create_draft|*|*",
          genre: "rule",
          cle: "messagerie/create_draft|*|*",
          regle: {
            toolRef: "messagerie/create_draft",
            effect: "*",
            scope: "*",
          },
          avant: "ask",
          apres: null,
          local: "hand_off",
          etat: "conflit",
          elargit: true,
          droit: REGLE,
        }),
        partie({
          id: "veille:tool:grist/add_records",
          genre: "tool",
          cle: "grist/add_records",
          libelle: "Grist",
          apres: "present",
          etat: "manquante",
          manque: "application",
        }),
      ],
    },
    {
      key: "archive",
      agentId: "agent_3",
      name: "Archive",
      avatarSeed: "tete-05",
      roleDescription: null,
      statut: "retire",
      parties: [
        partie({
          id: "archive:member",
          genre: "member",
          cle: "archive",
          avant: "present",
          local: "present",
          etat: "reportee",
        }),
      ],
    },
    {
      key: "controle",
      agentId: null,
      name: "Contrôle",
      avatarSeed: "tete-07",
      roleDescription: "Vérifie les synthèses.",
      statut: "absent",
      parties: [
        partie({
          id: "controle:member",
          genre: "member",
          cle: "controle",
          apres: "present",
          etat: "ajout",
          avec: ["controle:member"],
        }),
        partie({
          id: "controle:askedBy:veille",
          genre: "askedBy",
          cle: "veille",
          libelle: "Veille",
          apres: "present",
          etat: "ajout",
          elargit: true,
          droit: SOLLICITER,
          avec: ["controle:member"],
        }),
        partie({
          id: "controle:canAsk:archiviste",
          genre: "canAsk",
          cle: "archiviste",
          libelle: "Archiviste",
          apres: "present",
          etat: "ajout",
          elargit: true,
          droit: "controle bot archiviste",
          avec: ["controle:member", "archiviste:member"],
        }),
      ],
    },
  ],
  competences: [
    {
      slug: "synthese",
      title: "Synthèse",
      parties: [
        partie({
          id: "competence:synthese:skillInstructions",
          genre: "skillInstructions",
          cle: "synthese",
          libelle: "Synthèse",
          avant: "Résume.",
          apres: "Résume et cite.",
          local: "Résume.",
          etat: "conflit",
        }),
      ],
    },
  ],
};

const FAITE = {
  installId: "install-2",
  entryId: "veille",
  depuis: 1,
  vers: 2,
  collegues: [
    { agentId: "agent_1", key: "veille", name: "Veille" },
    { agentId: "agent_3", key: "archive", name: "Archive" },
  ],
  ajoutes: [],
  appliquees: ["veille:title"],
  gardees: ["veille:systemPrompt", "veille:rule:messagerie/create_draft|*|*"],
};

const CHEMIN = "/api/admin/catalogue/installations/install-1/mise-a-jour";
const requests: { request: string; body: unknown }[] = [];
let refus: { status: number; body: unknown } | null = null;

function serving() {
  requests.length = 0;
  refus = null;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET")
      requests.push({
        request: `${method} ${path}`,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
    if (method === "GET" && path === CHEMIN)
      return Response.json({ differentiel: DIFFERENTIEL });
    if (method === "POST" && path === CHEMIN)
      return refus
        ? Response.json(refus.body, { status: refus.status })
        : Response.json({ miseAJour: FAITE });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <MiseAJourPage installId="install-1" />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function bouton(view: Awaited<ReturnType<typeof draw>>) {
  return view.getByRole("button", { name: "Move to version 2" });
}

test("the page shows, Bot by Bot, each part the new version changes, with the installed and the new version", async () => {
  const view = await draw();
  await view.findByRole("heading", { name: 'Update "Veille"' });
  // Une compétence déjà écrite ne change que sur un choix : la page le dit, avant toute confirmation.
  expect(
    view.getByText(
      "Version 1 installed, version 2 offered. Nothing changes until you confirm. A skill already written keeps your version unless you choose the entry's.",
    ),
  ).toBeTruthy();
  expect(view.getByText("Veille v1")).toBeTruthy();
  expect(view.getByText("Veille v2")).toBeTruthy();
  expect(
    view.getByText("The new version replaces the installed one."),
  ).toBeTruthy();
  // Une partie que ce déploiement ne peut pas donner le dit, sans case à cocher.
  expect(
    view.getByText(
      "Not granted: Grist isn't set up on this deployment, or doesn't list this tool.",
    ),
  ).toBeTruthy();
  // Un collègue que la nouvelle version retire de l'équipe reste installé : la page le dit.
  expect(view.getByRole("heading", { name: "Archive" })).toBeTruthy();
  expect(view.getByText(/It stays installed, on its own/)).toBeTruthy();
  // Une place que personne n'occupe, ajoutée par la fiche ou d'un collègue supprimé : proposée.
  expect(view.getByRole("heading", { name: "Contrôle" })).toBeTruthy();
  expect(
    view.getByText(
      "The new version has this Bot in the team, but it isn't installed: the version adds it, or it was deleted. You can add it to the team.",
    ),
  ).toBeTruthy();
});

test("a conflict shows the version here beside both, and keeps the administrator's by default", async () => {
  const view = await draw();
  await view.findByText("Cherche, à ma façon.");
  const groupe = view.getByRole("group", {
    name: "Entry instructions: version to keep",
  });
  const [ici, fiche] = [
    ...groupe.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ];
  expect(ici?.checked).toBe(true);
  expect(fiche?.checked).toBe(false);
  expect(view.getByText("Cherche.")).toBeTruthy();
  expect(view.getByText("Cherche et cite.")).toBeTruthy();
});

test("a corrected skill shows both versions, keeps yours by default, and sends the choice", async () => {
  const view = await draw();
  await view.findByRole("heading", { name: 'Skill "Synthèse"' });
  expect(
    view.getByText(
      "The new version of the entry has different content for this skill. It's shared: the version you keep applies to every Bot that has it.",
    ),
  ).toBeTruthy();
  expect(
    view.getByText(
      "Your version differs from the entry's. Choose the version to keep: without a choice, yours stays.",
    ),
  ).toBeTruthy();
  // Pareille à la version installée, celle d'ici n'est montrée qu'une fois.
  expect(view.getAllByText("Résume.")).toHaveLength(1);
  expect(view.getByText("Résume et cite.")).toBeTruthy();
  const groupe = view.getByRole("group", {
    name: "Skill instructions: version to keep",
  });
  const [ici, fiche] = [
    ...groupe.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
  ];
  expect(ici?.checked).toBe(true);
  fireEvent.click(fiche as HTMLInputElement);
  fireEvent.click(view.getByRole("checkbox", { name: "I grant this" }));
  fireEvent.click(bouton(view));
  await waitFor(() =>
    expect(requests[0]?.body).toMatchObject({
      choix: ["competence:synthese:skillInstructions"],
    }),
  );
});

test("a skill's values name the entry's previous version only when it is known and differs from yours, and never claim yours was changed here", () => {
  const valeurs = (avant: string | null, local: string) => {
    const competence = partie({
      id: "competence:synthese:skillInstructions",
      genre: "skillInstructions",
      avant,
      local,
      apres: "Résume et cite.",
      etat: "conflit",
    });
    return {
      libelles: valeursDePartie(competence).map(({ libelle }) => libelle),
      phrase: phraseDePartie(competence),
    };
  };
  expect(valeurs("Résume.", "À ma façon.")).toEqual({
    libelles: ["The entry's previous version", "Yours", "New version"],
    phrase:
      "Your version differs from the entry's. Choose the version to keep: without a choice, yours stays.",
  });
  expect(valeurs(null, "À ma façon.")).toEqual({
    libelles: ["Yours", "New version"],
    phrase:
      "Your version differs from the entry's. Choose the version to keep: without a choice, yours stays.",
  });
});

test("a Bot the new version brings is left out by default; ticked, each of its grants asks for its own box", async () => {
  const view = await draw();
  const ajouter = await view.findByRole("checkbox", {
    name: "Add this Bot to the team",
  });
  expect((ajouter as HTMLInputElement).checked).toBe(false);
  // Facultatif : la page part sans lui.
  expect(ajouter.hasAttribute("required")).toBe(false);
  expect(view.getByText("Vérifie les synthèses.")).toBeTruthy();
  expect(view.getByText("Be asked by Veille")).toBeTruthy();
  expect(
    view.getByText("Granted only if you also add Archiviste."),
  ).toBeTruthy();
  // Une seule case de droit tant qu'il n'est pas ajouté : celle de la Veille.
  expect(view.getAllByRole("checkbox", { name: "I grant this" })).toHaveLength(
    1,
  );
  fireEvent.click(ajouter);
  const cases = view.getAllByRole("checkbox", { name: "I grant this" });
  // Le droit qui dépend d'un autre collègue absent ne se confirme pas encore.
  expect(cases).toHaveLength(2);
  for (const droit of cases) {
    expect(droit.hasAttribute("required")).toBe(true);
    fireEvent.click(droit);
  }
  fireEvent.click(bouton(view));
  await waitFor(() =>
    expect(requests[0]?.body).toMatchObject({
      choix: ["controle:member"],
      droits: [OUTIL, SOLLICITER],
    }),
  );
});

test("a grant ticked for a Bot that is no longer added is not sent", () => {
  expect(
    confirmationDe(DIFFERENTIEL, new Set(), new Set([OUTIL, SOLLICITER])),
  ).toMatchObject({ choix: [], droits: [OUTIL] });
});

test("each new or wider grant has its own required box, and the form doesn't leave without it", async () => {
  const view = await draw();
  const outil = await view.findByRole("checkbox", { name: "I grant this" });
  expect(outil.hasAttribute("required")).toBe(true);
  // La règle en conflit gardée telle quelle n'élargit rien : pas de case.
  expect(
    view.queryByRole("checkbox", {
      name: "I accept that this Bot asks for fewer approvals",
    }),
  ).toBeNull();
  fireEvent.click(bouton(view));
  await settleReactWork();
  expect(requests).toEqual([]);
});

test("taking the entry's side of a conflict that widens a rule asks for its own confirmation", async () => {
  const view = await draw();
  const groupe = await view.findByRole("group", {
    name: "Rule on messagerie/create_draft: version to keep",
  });
  fireEvent.click(
    [
      ...groupe.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ][1] as HTMLInputElement,
  );
  const regle = await view.findByRole("checkbox", {
    name: "I accept that this Bot asks for fewer approvals",
  });
  expect(regle.hasAttribute("required")).toBe(true);
});

test("Confirm sends the version, the fingerprint, the conflicts taken from the entry and each grant confirmed, then says what was done", async () => {
  const view = await draw();
  fireEvent.click(await view.findByRole("checkbox", { name: "I grant this" }));
  const groupe = view.getByRole("group", {
    name: "Entry instructions: version to keep",
  });
  fireEvent.click(
    [
      ...groupe.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ][1] as HTMLInputElement,
  );
  fireEvent.click(bouton(view));
  await waitFor(() =>
    expect(requests).toEqual([
      {
        request: `POST ${CHEMIN}`,
        body: {
          version: 2,
          empreinte: "a".repeat(64),
          choix: ["veille:systemPrompt"],
          droits: [OUTIL],
        },
      },
    ]),
  );
  await view.findByText(
    "Veille, Archive moved to version 2. 2 settings stayed as you had them.",
  );
  expect(view.getByRole("status").textContent).toContain("moved to version 2");
  expect(view.queryByRole("button", { name: "Move to version 2" })).toBeNull();
});

test("a refusal from the server is shown, and nothing is said to be done", async () => {
  const view = await draw();
  fireEvent.click(await view.findByRole("checkbox", { name: "I grant this" }));
  refus = {
    status: 409,
    body: {
      error:
        "The entry or these Bots changed since the page was shown. Reload the page and read the update again.",
      code: "catalogue.update_changed",
      params: {},
    },
  };
  fireEvent.click(bouton(view));
  const alerte = await view.findByRole("alert");
  expect(alerte.textContent).toBe(
    "The entry or these Bots changed since the page was shown. Reload the page and read the update again.",
  );
  expect(view.getByRole("status").textContent).toBe("");
});

test("a grant is sent only for a part that is applied: a box ticked, then the administrator's side kept, grants nothing", () => {
  const confirmation = confirmationDe(
    DIFFERENTIEL,
    new Set(),
    new Set([OUTIL, REGLE]),
  );
  expect(confirmation).toEqual({
    installId: "install-1",
    version: 2,
    empreinte: "a".repeat(64),
    choix: [],
    droits: [OUTIL],
  });
  expect(
    confirmationDe(
      DIFFERENTIEL,
      new Set(["veille:rule:messagerie/create_draft|*|*", "veille:title"]),
      new Set([OUTIL, REGLE]),
    ),
  ).toEqual({
    installId: "install-1",
    version: 2,
    empreinte: "a".repeat(64),
    // Seul un conflit se choisit : une partie reportée n'a pas de choix à renvoyer.
    choix: ["veille:rule:messagerie/create_draft|*|*"],
    droits: [OUTIL, REGLE],
  });
});

test("the sentence after an update counts what was kept", () => {
  expect(resultat({ ...FAITE, gardees: [] })).toBe(
    "Veille, Archive moved to version 2.",
  );
  expect(resultat({ ...FAITE, gardees: ["veille:title"] })).toBe(
    "Veille, Archive moved to version 2. One setting stayed as you had it.",
  );
  expect(
    resultat({
      ...FAITE,
      ajoutes: [{ agentId: "agent_9", key: "controle", name: "Contrôle" }],
      gardees: [],
    }),
  ).toBe("Veille, Archive moved to version 2. Contrôle joined the team.");
});

test("the catalogue lists one update per installation, never one with no newer version", () => {
  const installe = (
    valeurs: Partial<CollegueInstalle> &
      Pick<CollegueInstalle, "agentId" | "name">,
  ): CollegueInstalle => ({
    avatarSeed: "tete-01",
    entryId: "veille",
    entryName: "Veille",
    memberKey: "veille",
    version: 1,
    installId: "install-1",
    installedAt: "2026-12-09T10:00:00.000Z",
    regles: 0,
    miseAJour: { version: 2 },
    ...valeurs,
  });
  expect(
    misesAJour([
      installe({ agentId: "agent_1", name: "Veille" }),
      installe({ agentId: "agent_2", name: "Synthèse", memberKey: "synthese" }),
      installe({
        agentId: "agent_3",
        name: "Autre",
        installId: "install-9",
        miseAJour: null,
      }),
    ]),
  ).toEqual([
    {
      installId: "install-1",
      entryName: "Veille",
      depuis: 1,
      vers: 2,
      noms: ["Veille", "Synthèse"],
    },
  ]);
});
