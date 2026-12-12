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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { ApprentissageAdmin } from "@/components/apprentissage/apprentissage-admin";
import {
  ApprentissagePersonne,
  DemandePartageDialog,
} from "@/components/apprentissage/apprentissage-personne";
import { EditSkill } from "@/components/skills/edit-skill";
import { setLocale } from "@/lib/i18n";

/**
 * Les écrans de l'apprentissage (`docs/souverainete/apprentissage.md`, section 11), contre un faux
 * serveur qui note chaque requête. Le harnais est celui de `skills-read-failure.test.tsx`.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(() => {
  // La langue des tests hérités, comme le demande `preload.ts` : sans elle, les fichiers qui
  // tournent après celui-ci dans le même processus lisent leurs textes anglais en français.
  setLocale("en");
  GlobalRegistrator.unregister();
});

type Requete = { methode: string; chemin: string; corps: unknown };
let requetes: Requete[] = [];
let reponses: Record<string, unknown> = {};
/** Le statut d'une réponse, 200 par défaut. */
let statuts: Record<string, number> = {};
const originalFetch = global.fetch;

const instance = {
  actif: true,
  partage: true,
  analysesParPersonne: 5,
  inactiviteMinutes: 240,
};

beforeEach(() => {
  requetes = [];
  reponses = {};
  statuts = {};
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const chemin = String(input).split("?")[0] ?? "";
      const methode = init?.method ?? "GET";
      requetes.push({
        methode,
        chemin,
        corps: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const cle = `${methode} ${chemin}`;
      const corps = cle in reponses ? reponses[cle] : { ok: true };
      return new Response(JSON.stringify(corps), {
        status: statuts[cle] ?? 200,
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
});

function rendre(Component: ComponentType) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <Component /> }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const ecritures = () => requetes.filter((r) => r.methode !== "GET");

test("instance coupée : rien ne s'affiche chez la personne", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance: { ...instance, actif: false },
  };
  const page = rendre(ApprentissagePersonne);
  await waitFor(() =>
    expect(requetes.map((r) => r.chemin)).toContain(
      "/api/apprentissage/reglage",
    ),
  );
  expect(page.queryByText("Apprentissage automatique")).toBeNull();
  expect(page.queryByRole("switch")).toBeNull();
});

test("routes absentes (serveur sans câblage, ou plus ancien) : rien ne s'affiche, chez la personne comme chez l'administrateur", async () => {
  statuts["GET /api/apprentissage/reglage"] = 404;
  reponses["GET /api/apprentissage/reglage"] = { error: "Not Found" };
  for (const Component of [ApprentissagePersonne, ApprentissageAdmin]) {
    requetes = [];
    const page = rendre(Component);
    await waitFor(() =>
      expect(requetes.map((r) => r.chemin)).toContain(
        "/api/apprentissage/reglage",
      ),
    );
    await waitFor(() => expect(page.container.textContent).toBe(""));
    expect(page.queryByRole("switch")).toBeNull();
    page.unmount();
  }
});

test("une compétence apprise ne propose aucun collègue IA à sa page de modification", async () => {
  reponses["GET /api/plugins"] = {
    catalogue: [],
    servers: [],
    botsMayCallBack: true,
    redirectUri: null,
    skills: [
      {
        id: "atelier",
        slug: "atelier",
        ownerUserId: "moi",
        title: "Atelier",
        summary: "",
        instructions: "Des consignes.",
        origin: "apprentissage",
        installedBy: null,
        grantedTo: [],
        tools: [],
      },
    ],
  };
  const page = rendre(() => <EditSkill slug="atelier" />);
  await page.findByText("Compétence apprise", { exact: false });
  expect(page.getByText(/prochaine utilisation d'Atelier/)).toBeTruthy();
  expect(page.queryByText("Collègues IA")).toBeNull();
  expect(requetes.map((r) => r.chemin)).not.toContain("/api/agents");
});

test("activer envoie le réglage de la personne, et rien d'autre", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance,
  };
  reponses["GET /api/apprentissage/propositions"] = { propositions: [] };
  reponses["GET /api/apprentissage/partages"] = { demandes: [] };
  reponses["PUT /api/apprentissage/reglage"] = {
    reglage: { actif: true, actifDepuis: "2026-12-04T10:00:00Z" },
  };
  const page = rendre(ApprentissagePersonne);
  const interrupteur = await page.findByRole("switch");
  expect(
    page.getByText(
      "Désactivé. Aucune de vos conversations n'est relue, et vos compétences apprises ne servent plus.",
    ),
  ).toBeDefined();
  // Coupé et sans proposition : pas de section Propositions.
  expect(page.queryByText("Propositions")).toBeNull();
  fireEvent.click(interrupteur);
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "PUT",
        chemin: "/api/apprentissage/reglage",
        corps: { actif: true },
      },
    ]),
  );
});

test("accepter une proposition n'envoie que les champs corrigés", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: true, actifDepuis: "2026-12-01T10:00:00Z" },
    instance,
  };
  reponses["GET /api/apprentissage/propositions"] = {
    propositions: [
      {
        id: "p1",
        titre: "Préparer un atelier",
        resume: "Une méthode.",
        consignes: "1. Fixe l'objectif.",
        commande: "preparer-atelier",
        statut: "en_attente",
        conversation: { channelId: "c1" },
        createdAt: "2026-12-04T08:00:00Z",
        decidedAt: null,
      },
    ],
  };
  reponses["GET /api/apprentissage/partages"] = { demandes: [] };
  reponses["POST /api/apprentissage/propositions/p1/accepter"] = {
    slug: "preparer-atelier",
  };
  const page = rendre(ApprentissagePersonne);
  fireEvent.click(await page.findByText("Préparer un atelier"));
  const dialogue = within(await page.findByRole("dialog"));
  expect(dialogue.getByText("Voir la conversation d'origine")).toBeDefined();
  {
    const user = userEvent.setup({ document });
    const champ = dialogue.getByLabelText("Consignes");
    await user.clear(champ);
    await user.type(champ, "1. Fixe l'objectif. 2. Invite trois personnes.");
  }
  fireEvent.click(dialogue.getByRole("button", { name: "Accepter" }));
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "POST",
        chemin: "/api/apprentissage/propositions/p1/accepter",
        corps: { consignes: "1. Fixe l'objectif. 2. Invite trois personnes." },
      },
    ]),
  );
});

test("une demande de partage attend la case cochée, puis envoie le texte figé", async () => {
  reponses["POST /api/apprentissage/partages/relecture"] = {
    alertes: [{ genre: "courriel", extrait: "jean@exemple.fr" }],
  };
  reponses["POST /api/apprentissage/partages"] = {
    demande: { id: "d1" },
  };
  const Dialogue = () => (
    <DemandePartageDialog
      competence={{
        slug: "atelier",
        title: "Préparer un atelier",
        summary: "",
        instructions: "Écrire à jean@exemple.fr.",
      }}
      onClose={() => {}}
    />
  );
  const page = rendre(Dialogue);
  const dialogue = within(await page.findByRole("dialog"));
  expect(
    await dialogue.findByText("courriel : « jean@exemple.fr »"),
  ).toBeDefined();
  const envoyer = dialogue.getByRole("button", { name: "Demander le partage" });
  expect(envoyer.hasAttribute("disabled")).toBe(true);

  {
    const user = userEvent.setup({ document });
    const champ = dialogue.getByLabelText("Consignes");
    await user.clear(champ);
    // `{{` tape une accolade : user-event lit `{…}` comme une touche.
    await user.type(champ, "Écrire à {{contact}.");
  }
  fireEvent.click(
    dialogue.getByText("Ce texte ne contient aucune donnée de mission."),
  );
  await waitFor(() => expect(envoyer.hasAttribute("disabled")).toBe(false));
  fireEvent.click(envoyer);
  await waitFor(() =>
    expect(
      ecritures().find((r) => r.chemin === "/api/apprentissage/partages"),
    ).toEqual({
      methode: "POST",
      chemin: "/api/apprentissage/partages",
      corps: {
        slug: "atelier",
        titre: "Préparer un atelier",
        resume: "",
        consignes: "Écrire à {contact}.",
        confirmation: true,
      },
    }),
  );
  // La commande est relue avec le texte : elle se lit avec la demande.
  expect(
    ecritures().find(
      (r) => r.chemin === "/api/apprentissage/partages/relecture",
    )?.corps,
  ).toMatchObject({ commande: "atelier" });
});

test("l'administrateur valide vers les collègues IA choisis, sans voir la conversation", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance,
  };
  reponses["GET /api/apprentissage/admin/partages"] = {
    demandes: [
      {
        id: "d1",
        skillSlug: "atelier",
        titre: "Préparer un atelier",
        resume: "",
        consignes: "1. Fixe l'objectif.",
        alertes: [],
        statut: "demandee",
        motif: null,
        createdAt: "2026-12-04T08:00:00Z",
        decidedAt: null,
        demandeur: { id: "u1", nom: "Alice Martin", email: "alice@exemple.fr" },
      },
    ],
  };
  reponses["GET /api/apprentissage/admin/consommation"] = {
    consommation: {
      jour: { analyses: 3, entree: 18_000, caches: 0, sortie: 360 },
      mois: { analyses: 40, entree: 240_000, caches: 0, sortie: 4_800 },
      plafonds: { parPersonne: 5, parInstance: 50 },
      propositions: { faites: 6, acceptees: 2 },
      demandesEnAttente: 1,
    },
  };
  reponses["GET /api/agents"] = {
    agents: [
      { id: "bot-a", name: "Rédacteur", title: "Rédacteur" },
      { id: "bot-b", name: "Analyste", title: "Analyste" },
    ],
  };
  reponses["POST /api/apprentissage/admin/partages/d1/valider"] = {
    demande: { id: "d1" },
  };
  // Escouade (#630) : une instance sans services n'a pas de service à choisir.
  reponses["GET /api/apprentissage/admin/services"] = { services: [] };
  const page = rendre(ApprentissageAdmin);
  expect(await page.findByText("3 sur 50")).toBeDefined();
  fireEvent.click(await page.findByText("Préparer un atelier"));
  const dialogue = within(await page.findByRole("dialog"));
  expect(dialogue.queryByText("Voir la conversation d'origine")).toBeNull();
  expect(dialogue.queryByLabelText("Service de cette compétence")).toBeNull();
  const valider = dialogue.getByRole("button", {
    name: "Valider et partager",
  });
  expect(valider.hasAttribute("disabled")).toBe(true);
  fireEvent.click(await dialogue.findByText("Analyste"));
  await waitFor(() => expect(valider.hasAttribute("disabled")).toBe(false));
  fireEvent.click(valider);
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "POST",
        chemin: "/api/apprentissage/admin/partages/d1/valider",
        corps: { collegues: ["bot-b"] },
      },
    ]),
  );
});

// Escouade (#630) : sur une instance à services, le service de la compétence se choisit, et un
// service choisi ne propose que les collègues IA qui le servent.
test("l'administrateur choisit le service de la compétence, et seuls les collègues IA de ce service sont proposés", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance,
  };
  reponses["GET /api/apprentissage/admin/partages"] = {
    demandes: [
      {
        id: "d3",
        skillSlug: "ecarts",
        titre: "Analyser les écarts",
        resume: "",
        consignes: "1. Compare au budget voté.",
        alertes: [],
        statut: "demandee",
        motif: null,
        createdAt: "2026-12-04T08:00:00Z",
        decidedAt: null,
        demandeur: { id: "u1", nom: "Alice Martin", email: "alice@exemple.fr" },
      },
    ],
  };
  reponses["GET /api/apprentissage/admin/consommation"] = {
    consommation: {
      jour: { analyses: 0, entree: 0, caches: 0, sortie: 0 },
      mois: { analyses: 0, entree: 0, caches: 0, sortie: 0 },
      plafonds: { parPersonne: 5, parInstance: 50 },
      propositions: { faites: 0, acceptees: 0 },
      demandesEnAttente: 1,
    },
  };
  reponses["GET /api/agents"] = {
    agents: [
      { id: "bot-budget", name: "Budget", title: "Budget" },
      { id: "bot-paie", name: "Paie", title: "Paie" },
      { id: "bot-accueil", name: "Accueil", title: "Accueil" },
    ],
  };
  reponses["GET /api/apprentissage/admin/services"] = {
    services: [
      { nom: "Finances", collegues: ["bot-accueil", "bot-budget"] },
      { nom: "Ressources humaines", collegues: ["bot-accueil", "bot-paie"] },
    ],
  };
  reponses["POST /api/apprentissage/admin/partages/d3/valider"] = {
    demande: { id: "d3" },
  };
  const page = rendre(ApprentissageAdmin);
  fireEvent.click(await page.findByText("Analyser les écarts"));
  const dialogue = within(await page.findByRole("dialog"));
  const valider = dialogue.getByRole("button", {
    name: "Valider et partager",
  });
  const service = (await dialogue.findByLabelText(
    "Service de cette compétence",
  )) as HTMLSelectElement;
  // Rien n'est choisi d'avance : cocher un collègue IA ne suffit pas.
  expect(service.value).toBe("");
  expect(service.required).toBe(true);
  fireEvent.click(await dialogue.findByText("Paie"));
  fireEvent.click(dialogue.getByText("Accueil"));
  expect(valider.hasAttribute("disabled")).toBe(true);

  // Au service des finances : Paie n'est plus proposé, ni envoyé.
  fireEvent.change(service, { target: { value: "service:Finances" } });
  expect(dialogue.queryByText("Paie")).toBeNull();
  expect(dialogue.getByText("Budget")).toBeDefined();
  expect(
    dialogue.getByText(
      "Seules les personnes du service Finances liront ses consignes. Seuls les collègues IA qu'elles peuvent utiliser sont proposés.",
    ),
  ).toBeDefined();
  await waitFor(() => expect(valider.hasAttribute("disabled")).toBe(false));
  fireEvent.click(valider);
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "POST",
        chemin: "/api/apprentissage/admin/partages/d3/valider",
        corps: { collegues: ["bot-accueil"], service: "Finances" },
      },
    ]),
  );
});

test("une compétence commune s'envoie sans service, à tous les collègues IA cochés", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance,
  };
  reponses["GET /api/apprentissage/admin/partages"] = {
    demandes: [
      {
        id: "d4",
        skillSlug: "relances",
        titre: "Relancer un dossier",
        resume: "",
        consignes: "1. Rappelle la date.",
        alertes: [],
        statut: "demandee",
        motif: null,
        createdAt: "2026-12-04T08:00:00Z",
        decidedAt: null,
        demandeur: null,
      },
    ],
  };
  reponses["GET /api/agents"] = {
    agents: [{ id: "bot-paie", name: "Paie", title: "Paie" }],
  };
  reponses["GET /api/apprentissage/admin/services"] = {
    services: [{ nom: "Finances", collegues: [] }],
  };
  reponses["POST /api/apprentissage/admin/partages/d4/valider"] = {
    demande: { id: "d4" },
  };
  const page = rendre(ApprentissageAdmin);
  fireEvent.click(await page.findByText("Relancer un dossier"));
  const dialogue = within(await page.findByRole("dialog"));
  const service = await dialogue.findByLabelText("Service de cette compétence");
  // Un service sans personne qui utilise un collègue IA le dit.
  fireEvent.change(service, { target: { value: "service:Finances" } });
  expect(
    dialogue.getByText(
      "Aucune personne du service Finances ne peut utiliser de collègue IA pour l'instant.",
    ),
  ).toBeDefined();
  fireEvent.change(service, { target: { value: "commune" } });
  fireEvent.click(await dialogue.findByText("Paie"));
  const valider = dialogue.getByRole("button", {
    name: "Valider et partager",
  });
  await waitFor(() => expect(valider.hasAttribute("disabled")).toBe(false));
  fireEvent.click(valider);
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "POST",
        chemin: "/api/apprentissage/admin/partages/d4/valider",
        corps: { collegues: ["bot-paie"], service: null },
      },
    ]),
  );
});

test("un refus de l'administrateur demande un motif", async () => {
  reponses["GET /api/apprentissage/reglage"] = {
    reglage: { actif: false, actifDepuis: null },
    instance,
  };
  reponses["GET /api/apprentissage/admin/partages"] = {
    demandes: [
      {
        id: "d2",
        skillSlug: "veille",
        titre: "Faire une veille",
        resume: "",
        consignes: "1. Liste les sources.",
        alertes: [],
        statut: "demandee",
        motif: null,
        createdAt: "2026-12-04T08:00:00Z",
        decidedAt: null,
        demandeur: null,
      },
    ],
  };
  reponses["GET /api/apprentissage/admin/consommation"] = {
    consommation: {
      jour: { analyses: 0, entree: 0, caches: 0, sortie: 0 },
      mois: { analyses: 0, entree: 0, caches: 0, sortie: 0 },
      plafonds: { parPersonne: 5, parInstance: 50 },
      propositions: { faites: 0, acceptees: 0 },
      demandesEnAttente: 1,
    },
  };
  reponses["GET /api/agents"] = { agents: [] };
  reponses["POST /api/apprentissage/admin/partages/d2/refuser"] = {
    demande: { id: "d2" },
  };
  const page = rendre(ApprentissageAdmin);
  fireEvent.click(await page.findByText("Faire une veille"));
  const dialogue = within(await page.findByRole("dialog"));
  fireEvent.click(dialogue.getByRole("button", { name: "Refuser…" }));
  const confirmer = await dialogue.findByRole("button", {
    name: "Refuser la demande",
  });
  expect(confirmer.hasAttribute("disabled")).toBe(true);
  const user = userEvent.setup({ document });
  await user.type(
    dialogue.getByLabelText("Motif, que la personne lira"),
    "Déjà couverte par une compétence de l'équipe.",
  );
  await waitFor(() => expect(confirmer.hasAttribute("disabled")).toBe(false));
  fireEvent.click(confirmer);
  await waitFor(() =>
    expect(ecritures()).toEqual([
      {
        methode: "POST",
        chemin: "/api/apprentissage/admin/partages/d2/refuser",
        corps: { motif: "Déjà couverte par une compétence de l'équipe." },
      },
    ]),
  );
});
