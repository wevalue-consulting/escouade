// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { revocationNotRecorded } from "@/lib/audit/not-recorded-words";
import {
  type CredentialRevocation,
  revokeConfirmation,
  revokeOutcome,
} from "@/lib/credentials/revoke-words";
import { deploymentKeys } from "@/lib/deployment/queries";
import { type Locale, locale, setLocale } from "@/lib/i18n";
import { deProduit } from "@/lib/product-name";
import { Route as CredentialsRoute } from "@/routes/_authed/admin/credentials";
import { settleReactWork } from "./settle-react-work";

/**
 * #494 : la page Identifiants (Administration › Identifiants) demande confirmation avant
 * « Révoquer », puis dit en français ce qui s'est passé, chez le fournisseur pour le jeton d'une
 * personne (accepté, non abouti, sans révocation possible). Avant, un clic révoquait sans rien
 * demander, et la réponse du fournisseur ne se lisait que dans le registre.
 *
 * Ce qui est vérifié : rien ne part avant la confirmation ; Annuler n'envoie rien ; la demande
 * `POST /api/admin/credentials/:id/revoke`, et elle seule ; ce que la page dit après, selon ce que
 * le serveur répond ; un refus du serveur dit dans le dialogue, en français.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const PERSON_TOKEN = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "mcp_user_token",
  provider: "google-drive",
  keyId: "personne-1",
  metadata: {},
  revokedAt: null,
  // #522 : les noms que le serveur donne, ceux des pages Connecteurs et Personnes.
  providerName: "Google Drive",
  ownerName: "Dana Martin",
};
const MODEL_KEY = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "model",
  provider: "albert",
  keyId: "albert-1",
  metadata: {},
  revokedAt: null,
};

const GOOGLE_DRIVE = {
  key: "google-drive",
  title: "Google Drive",
  vendor: "Google",
};

const writes: string[] = [];
/** Ce que le serveur répond à la révocation. */
let answer: { status: number; body: unknown };
let before: Locale;
let ownerName: string;

const originalFetch = global.fetch;
beforeEach(() => {
  before = locale();
  ownerName = PERSON_TOKEN.ownerName;
  setLocale("fr");
  writes.length = 0;
  answer = {
    status: 200,
    body: {
      credential: { id: PERSON_TOKEN.id, revokedAt: "2026-12-07T10:00:00Z" },
      vendorRevocation: { vendorRevocationRequested: true },
      connector: GOOGLE_DRIVE,
      disconnect: "revoked",
    } satisfies CredentialRevocation,
  };
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      if (init?.method && init.method !== "GET") {
        writes.push(`${init.method} ${path}`);
        return Response.json(answer.body, { status: answer.status });
      }
      if (path === "/api/admin/credentials")
        return Response.json({
          credentials: [{ ...PERSON_TOKEN, ownerName }, MODEL_KEY],
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
  setLocale(before);
});

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const page = (
    CredentialsRoute as unknown as { update: (o: unknown) => unknown }
  ).update({
    id: "/admin/credentials",
    path: "/admin/credentials",
    getParentRoute: () => authed,
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([page as never])]),
    history: createMemoryHistory({ initialEntries: ["/admin/credentials"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

/** « Révoquer » sur la ligne de cet identifiant : la n-ième ligne, dans l'ordre du serveur. */
async function askToRevoke({ view, user }: ReturnType<typeof draw>, row = 0) {
  const buttons = await view.findAllByRole("button", { name: "Révoquer" });
  await user.click(buttons[row] as HTMLElement);
  return view.findByRole("dialog");
}

/**
 * La région d'état de la page. Elle est là avant toute révocation, vide, pour qu'un lecteur d'écran
 * annonce le texte qui y arrive (revue de la PR 513). `hidden` : le dialogue ouvert peut cacher le
 * reste de la page aux technologies d'assistance, et la région doit se trouver quand même.
 */
function statusOf({ view }: ReturnType<typeof draw>) {
  return view.getByRole("status", { hidden: true });
}

describe("#494 : « Révoquer » sur la page Identifiants", () => {
  test("rien ne part avant la confirmation, et le dialogue dit, en français, ce que la révocation fera", async () => {
    const drawn = draw();
    const dialog = await askToRevoke(drawn);

    expect(writes).toEqual([]);
    // #522 : le connecteur par son titre, la personne par son nom.
    expect(dialog.textContent).toContain(
      "Révoquer l'identifiant Google Drive ?",
    );
    expect(dialog.textContent).toContain(revokeConfirmation(PERSON_TOKEN));
    expect(dialog.textContent).toContain(
      "C'est le jeton de Dana Martin pour Google Drive.",
    );
    expect(dialog.textContent).toContain(
      "demande d'abord au fournisseur de le révoquer",
    );
  });

  test("#557 : le dialogue de révocation nomme Anne Dupont", async () => {
    ownerName = "Anne Dupont";
    const dialog = await askToRevoke(draw());
    expect(dialog.textContent).toContain(
      "C'est le jeton d'Anne Dupont pour Google Drive.",
    );
  });

  test("#522 : la liste nomme le connecteur et la personne, et garde la clé de ce qu'elle ne sait pas nommer", async () => {
    const { view } = draw();

    expect(await view.findByText("Google Drive")).toBeTruthy();
    expect(view.getByText(/Dana Martin/)).toBeTruthy();
    expect(view.queryByText(/personne-1/)).toBeNull();
    // La clé de modèle n'a pas de nom à montrer : sa clé reste.
    expect(view.getByText("albert")).toBeTruthy();
    expect(view.getByText(/albert-1/)).toBeTruthy();
  });

  test("Annuler n'envoie rien, et l'identifiant reste actif", async () => {
    const drawn = draw();
    await askToRevoke(drawn);

    await drawn.user.click(drawn.view.getByRole("button", { name: "Annuler" }));

    await waitFor(() => expect(drawn.view.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual([]);
    expect(drawn.view.getByRole("status").textContent).toBe("");
  });

  test("Révoquer envoie la révocation de cet identifiant, et la page dit ce que Google a fait", async () => {
    const drawn = draw();
    const dialog = await askToRevoke(drawn);
    const said = statusOf(drawn);
    expect(said.textContent).toBe("");

    await drawn.user.click(
      within(dialog).getByRole("button", { name: "Révoquer" }),
    );

    await waitFor(() =>
      expect(writes).toEqual([
        `POST /api/admin/credentials/${PERSON_TOKEN.id}/revoke`,
      ]),
    );
    await waitFor(() =>
      expect(said.textContent).toBe(
        revokeOutcome(answer.body as CredentialRevocation),
      ),
    );
    expect(statusOf(drawn)).toBe(said);
    expect(said.textContent).toContain(
      `Google a révoqué l'accès ${deProduit()} au compte Google Drive de cette personne.`,
    );
    await waitFor(() => expect(drawn.view.queryByRole("dialog")).toBeNull());
  });

  test("un fournisseur qui n'a pas confirmé : la page le dit « Non abouti », et où couper l'accès", async () => {
    answer = {
      status: 200,
      body: {
        credential: { id: PERSON_TOKEN.id, revokedAt: "2026-12-07T10:00:00Z" },
        vendorRevocation: {
          vendorRevocationRequested: false,
          revocationFailure: "status_503",
        },
        connector: GOOGLE_DRIVE,
        disconnect: "revoked",
      } satisfies CredentialRevocation,
    };
    const drawn = draw();
    const dialog = await askToRevoke(drawn);

    await drawn.user.click(
      within(dialog).getByRole("button", { name: "Révoquer" }),
    );

    const said = statusOf(drawn);
    await waitFor(() =>
      expect(said.textContent).toContain(
        "Google n'a pas confirmé la révocation",
      ),
    );
    expect(said.textContent).toContain("« Non abouti »");
    expect(said.textContent).not.toContain("status_503");
  });

  test("une clé de modèle : la confirmation et la page n'en disent que ce qui la concerne", async () => {
    answer = {
      status: 200,
      body: {
        credential: { id: MODEL_KEY.id, revokedAt: "2026-12-07T10:00:00Z" },
      },
    };
    const drawn = draw();
    const dialog = await askToRevoke(drawn, 1);

    expect(dialog.textContent).toContain(revokeConfirmation(MODEL_KEY));
    expect(dialog.textContent).not.toContain("fournisseur");
    await drawn.user.click(
      within(dialog).getByRole("button", { name: "Révoquer" }),
    );

    await waitFor(() =>
      expect(writes).toEqual([
        `POST /api/admin/credentials/${MODEL_KEY.id}/revoke`,
      ]),
    );
    await waitFor(() =>
      expect(statusOf(drawn).textContent).toBe("Identifiant révoqué."),
    );
  });

  test("#522 : une clé de modèle dont le registre a échoué : révoquée, et le registre en échec dit à part", async () => {
    answer = {
      status: 200,
      body: {
        credential: { id: MODEL_KEY.id, revokedAt: "2026-12-07T10:00:00Z" },
        notRecorded: true,
      },
    };
    const drawn = draw();
    const dialog = await askToRevoke(drawn, 1);
    await drawn.user.click(
      within(dialog).getByRole("button", { name: "Révoquer" }),
    );

    await waitFor(() =>
      expect(statusOf(drawn).textContent).toBe(
        `Identifiant révoqué. ${revocationNotRecorded()}`,
      ),
    );
    // Une révocation faite, pas une erreur : rien n'est dit dans le dialogue, qui se ferme.
    await waitFor(() => expect(drawn.view.queryByRole("dialog")).toBeNull());
  });

  test("un second clic, déjà révoqué ailleurs : le refus est dit dans le dialogue, en français", async () => {
    answer = {
      status: 404,
      body: { error: "Credential was not found or already revoked" },
    };
    const drawn = draw();
    const dialog = await askToRevoke(drawn);

    await drawn.user.click(
      within(dialog).getByRole("button", { name: "Révoquer" }),
    );

    const refused = await within(dialog).findByRole("alert");
    expect(refused.textContent).toBe(
      "Cet identifiant n'existe plus, ou il est déjà révoqué.",
    );
    expect(statusOf(drawn).textContent).toBe("");
  });
});

describe("#494 : ce que la page dit, selon le fournisseur", () => {
  test("Microsoft, sans révocation possible ; Docs, avec la session ; un jeton qui expire", () => {
    const microsoft = {
      key: "microsoft-365",
      title: "Microsoft 365",
      vendor: "Microsoft",
    };
    expect(
      revokeOutcome({
        vendorRevocation: { vendorRevocationRequested: false },
        connector: microsoft,
        disconnect: "consent_page",
      }),
    ).toContain("« Mes applications »");
    expect(
      revokeOutcome({
        vendorRevocation: { vendorRevocationRequested: true },
        connector: {
          key: "lasuite-docs",
          title: "Docs",
          vendor: "La Suite numérique",
        },
        disconnect: "revoked_session",
        // #522 : Fichiers, éprouvé après la révocation, est tombé avec.
        alsoEnded: [{ key: "lasuite-drive", title: "Fichiers" }],
      }),
    ).toContain(
      "Sa connexion Fichiers est tombée avec : elle devra la reconnecter si un collègue IA en a besoin.",
    );
    // Éprouvé et encore valable, ou pas connecté : rien n'en est dit.
    expect(
      revokeOutcome({
        vendorRevocation: { vendorRevocationRequested: true },
        connector: {
          key: "lasuite-docs",
          title: "Docs",
          vendor: "La Suite numérique",
        },
        disconnect: "revoked_session",
      }),
    ).not.toContain("tombée");
    expect(
      revokeOutcome({
        vendorRevocation: { vendorRevocationRequested: false },
        connector: {
          key: "lasuite-docs",
          title: "Docs",
          vendor: "La Suite numérique",
        },
        disconnect: "expires",
      }),
    ).toContain("il y reste valable jusqu'à son expiration");
  });
});
