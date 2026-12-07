// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PasswordsPage } from "@/components/passwords/passwords-page";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * L'écran Mots de passe montre les accords et permet de les retirer (#231, spec 13 §6) : sous chaque
 * identifiant, le collègue IA, sa dernière utilisation, une suspension et sa raison, et « Retirer »,
 * qui dit à côté que le retrait ne déconnecte pas. Capacité fermée, accords et identifiants restent
 * à l'écran.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const LOGIN = {
  id: "login-1",
  origin: "https://portail.exemple.fr",
  username: "agent@exemple.fr",
  createdAt: "2026-12-01T10:00:00Z",
  updatedAt: "2026-12-01T10:00:00Z",
  lastUsedAt: "2026-12-06T10:00:00Z",
};
const GRANT = {
  id: "grant-1",
  loginId: LOGIN.id,
  botId: "bot-1",
  botName: "Agent Démarches" as string | null,
  origin: LOGIN.origin,
  createdAt: "2026-12-01T10:00:00Z",
  confirmedAt: "2026-12-01T10:00:00Z",
  firstUsedAt: "2026-12-05T10:00:00Z",
  lastUsedAt: "2026-12-05T10:00:00Z" as string | null,
  suspendedAt: null as string | null,
  suspendedReason: null as string | null,
};

function serving(body: {
  passwordManager: boolean;
  savedLoginGrants: boolean;
  logins: (typeof LOGIN)[];
  grants: (typeof GRANT)[];
}) {
  const state = { ...body };
  const deleted: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://127.0.0.1").pathname;
      if (init?.method === "DELETE") {
        deleted.push(path);
        state.grants = state.grants.filter(
          (grant) => path !== `/api/passwords/grants/${grant.id}`,
        );
        return Response.json({ deleted: true });
      }
      if (path === "/api/passwords") return Response.json(state);
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return { deleted };
}

function show() {
  return render(
    <QueryClientProvider client={queryClient}>
      <PasswordsPage />
    </QueryClientProvider>,
  );
}

test("la description dit qu'on choisit les collègues IA qui s'en servent sans redemander", async () => {
  serving({
    passwordManager: true,
    savedLoginGrants: true,
    logins: [],
    grants: [],
  });
  const tree = show();
  expect(
    await tree.findByText(
      "Gérez les identifiants de sites web enregistrés. Les collègues IA ne voient pas vos mots de passe. Vous choisissez ceux qui peuvent s'en servir sans vous redemander.",
    ),
  ).toBeTruthy();
});

test("sous l'identifiant, l'accord : le collègue IA, sa dernière utilisation, et Retirer, qui dit ne pas déconnecter", async () => {
  const server = serving({
    passwordManager: true,
    savedLoginGrants: true,
    logins: [LOGIN],
    grants: [GRANT],
  });
  const user = userEvent.setup({ document });
  const tree = show();
  expect(
    await tree.findByText(
      "Agent Démarches peut s'en servir sans vous redemander",
    ),
  ).toBeTruthy();
  expect(
    tree.getByText(
      `Dernière utilisation le ${new Date(GRANT.lastUsedAt ?? "").toLocaleDateString("fr-FR")}.`,
    ),
  ).toBeTruthy();
  const button = tree.getByRole("button", {
    name: "Retirer l'accord donné à Agent Démarches pour https://portail.exemple.fr",
  });
  const note = document.getElementById(
    button.getAttribute("aria-describedby") ?? "",
  );
  expect(note?.textContent).toContain(
    "Retirer un accord ne déconnecte pas le collègue IA du site",
  );
  await user.click(button);
  await waitFor(() =>
    expect(server.deleted).toEqual(["/api/passwords/grants/grant-1"]),
  );
  await waitFor(() =>
    expect(
      tree.queryByText("Agent Démarches peut s'en servir sans vous redemander"),
    ).toBeNull(),
  );
  // L'identifiant, lui, reste.
  expect(tree.getByText(LOGIN.origin)).toBeTruthy();
});

test("un accord suspendu dit sa raison et comment il reprend", async () => {
  serving({
    passwordManager: true,
    savedLoginGrants: true,
    logins: [LOGIN],
    grants: [
      {
        ...GRANT,
        suspendedAt: "2026-12-06T10:00:00Z",
        suspendedReason: "failed",
      },
      {
        ...GRANT,
        id: "grant-2",
        botId: "bot-2",
        botName: null,
        lastUsedAt: null,
        suspendedAt: "2026-12-06T10:00:00Z",
        suspendedReason: "bot_changed",
      },
    ],
  });
  const tree = show();
  expect(
    await tree.findByText("Agent Démarches : accord suspendu"),
  ).toBeTruthy();
  const date = new Date("2026-12-06T10:00:00Z").toLocaleDateString("fr-FR");
  expect(
    tree.getByText(
      new RegExp(`Suspendu le ${date} : la dernière connexion a échoué\\.`),
    ),
  ).toBeTruthy();
  expect(
    tree.getByText(/Suspendu le .* : le collègue IA a été modifié\./),
  ).toBeTruthy();
  expect(
    tree.getByText("Un collègue IA supprimé : accord suspendu"),
  ).toBeTruthy();
  expect(
    tree.getAllByText(/Il reprend quand vous cochez la case/),
  ).toHaveLength(2);
});

test("mots de passe enregistrés fermés : identifiants et accords restent à l'écran, pour les supprimer et les retirer", async () => {
  // Ce que le serveur écrit vraiment : la fermeture de `passwordManager` suspend les accords avec
  // `capability_closed` (`suspendGrantsOfClosedCapabilities`), et `savedLoginGrants` reste ouverte.
  const server = serving({
    passwordManager: false,
    savedLoginGrants: true,
    logins: [LOGIN],
    grants: [
      {
        ...GRANT,
        suspendedAt: "2026-12-06T10:00:00Z",
        suspendedReason: "capability_closed",
      },
    ],
  });
  const user = userEvent.setup({ document });
  const tree = show();
  expect(
    await tree.findByText(
      /L'administrateur a désactivé les mots de passe enregistrés\. .* Vous pouvez encore les supprimer et les retirer\./,
    ),
  ).toBeTruthy();
  // La raison ne nomme pas l'autre capacité, et l'écran ne promet pas une reprise impossible.
  expect(
    tree.getByText(
      /Suspendu le .* : l'administrateur a désactivé une fonction dont l'accord dépend\./,
    ),
  ).toBeTruthy();
  expect(tree.queryByText(/connexions sans redemander/)).toBeNull();
  expect(tree.queryByText(/Il reprend quand vous cochez la case/)).toBeNull();
  expect(tree.getByText(LOGIN.origin)).toBeTruthy();
  expect(
    tree.getByRole("button", {
      name: "Supprimer l'identifiant de https://portail.exemple.fr",
    }),
  ).toBeTruthy();
  await user.click(
    tree.getByRole("button", {
      name: /^Retirer l'accord donné à Agent Démarches/,
    }),
  );
  await waitFor(() =>
    expect(server.deleted).toEqual(["/api/passwords/grants/grant-1"]),
  );
});

test("seule la capacité des accords fermée : l'écran le dit, et l'accord reste à retirer", async () => {
  serving({
    passwordManager: true,
    savedLoginGrants: false,
    logins: [LOGIN],
    grants: [
      {
        ...GRANT,
        suspendedAt: "2026-12-06T10:00:00Z",
        suspendedReason: "capability_closed",
      },
    ],
  });
  const tree = show();
  expect(
    await tree.findByText(
      "L'administrateur a désactivé les connexions sans redemander. Vos accords sont suspendus. Vous pouvez encore les retirer.",
    ),
  ).toBeTruthy();
  expect(
    tree.getByRole("button", {
      name: /^Retirer l'accord donné à Agent Démarches/,
    }),
  ).toBeTruthy();
  expect(tree.queryByText(/Il reprend quand vous cochez la case/)).toBeNull();
});

test("capacité fermée par un rôle ou un groupe, accord pas encore suspendu : l'écran le dit suspendu", async () => {
  serving({
    passwordManager: true,
    savedLoginGrants: false,
    logins: [LOGIN],
    grants: [GRANT],
  });
  const tree = show();
  expect(
    await tree.findByText("Agent Démarches : accord suspendu"),
  ).toBeTruthy();
  expect(
    tree.queryByText("Agent Démarches peut s'en servir sans vous redemander"),
  ).toBeNull();
  expect(tree.queryByText(/Il reprend quand vous cochez la case/)).toBeNull();
});

test("deux identifiants : chaque accord sous le sien", async () => {
  const OTHER = {
    ...LOGIN,
    id: "login-2",
    origin: "https://autre.exemple.fr",
    username: "agent@autre.exemple.fr",
  };
  serving({
    passwordManager: true,
    savedLoginGrants: true,
    logins: [LOGIN, OTHER],
    grants: [GRANT],
  });
  const tree = show();
  await tree.findByText(OTHER.origin);
  const buttons = tree.getAllByRole("button", { name: /^Retirer l'accord/ });
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Retirer l'accord donné à Agent Démarches pour https://portail.exemple.fr",
  ]);
  // Le bouton est dans la ligne de son identifiant, pas dans celle de l'autre.
  const row = (origin: string) =>
    tree.getByText(origin).closest("[data-slot='item']");
  expect(row(LOGIN.origin)?.contains(buttons[0] ?? null)).toBe(true);
  expect(
    row(OTHER.origin)?.querySelector("[aria-describedby]") ?? null,
  ).toBeNull();
});
