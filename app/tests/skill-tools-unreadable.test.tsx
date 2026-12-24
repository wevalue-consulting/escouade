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
import { personError } from "@openbot/shared/person-messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { useState } from "react";
import { SkillTools } from "@/components/skills/skill-tools";
import { setLocale } from "@/lib/i18n";
import {
  type PluginServer,
  type PluginsPage,
  type PluginTool,
  pluginKeys,
} from "@/lib/plugins/queries";
import {
  toolsListError,
  unreadableToolsNotice,
} from "@/lib/plugins/tools-error";

/**
 * Escouade (#692) : une panne de la liste des collections Albert, dite au membre dans le choix des
 * outils d'une compétence.
 *
 * Le serveur remplace le diagnostic de la dernière lecture par un code du catalogue des messages
 * (`lastErrorCode`) pour une personne qui n'administre pas (`listServers`, essayé dans
 * `server/tests/source-service-scopes.integration.test.ts`). Ici, ce que l'écran en fait : une
 * ligne qui dit la panne et quand réessayer, en français, sans rien à ouvrir ; aucune ligne pour
 * une liste lue sans panne ; et jamais le diagnostic brut d'un administrateur.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
let page: PluginsPage;

beforeEach(() => {
  setLocale("fr");
  // La relecture au montage rend la même page : l'écran dessine ce que le serveur a dit.
  global.fetch = Object.assign(
    async () =>
      new Response(JSON.stringify(page), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  global.fetch = originalFetch;
  setLocale("en");
});

const MESSAGE =
  "La liste des collections Albert n'a pas pu être lue. Prévenez l'administrateur, puis réessayez quand il l'aura actualisée.";

/** Un diagnostic synthétique qui nomme une collection d'un autre service. */
const DIAGNOSTIC =
  'Albert answered 502. Search the documents of the Albert collection "Archives bleues".';

function tool(serverId: string, name: string): PluginTool {
  return {
    serverId,
    name,
    description: "Search the documents.",
    inputSchema: {},
    ref: `${serverId}/${name}`,
    effect: "read",
    destructive: false,
    grantedTo: [],
  };
}

function server(overrides: Partial<PluginServer> & { id: string }) {
  return {
    title: "Collections Albert",
    vendor: "Albert (DINUM)",
    url: "builtin://albert/",
    summary: "Recherche documentaire.",
    docsUrl: "",
    provenance: "first-party",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: null,
    dynamicClient: false,
    accountMode: null,
    sharedVendorConnected: false,
    ownerGrants: "admin",
    ownerGrantsChosen: null,
    authScheme: null,
    tools: [],
    withdrawn: [],
    ...overrides,
  } satisfies PluginServer;
}

function pluginsPage(servers: PluginServer[]): PluginsPage {
  return {
    catalogue: [],
    servers,
    skills: [],
    botsMayCallBack: true,
    redirectUri: null,
    composioConfigured: false,
    authorizesPerAction: false,
  };
}

/** Le formulaire en petit : il garde ce que la compétence déclare. */
function Formulaire({ declares }: { declares: string[] }) {
  const [refs, setRefs] = useState(declares);
  return <SkillTools onChange={setRefs} selected={refs} />;
}

function draw(servers: PluginServer[], declares: string[] = []) {
  page = pluginsPage(servers);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(pluginKeys.page(), page);
  return render(
    <QueryClientProvider client={queryClient}>
      <Formulaire declares={declares} />
    </QueryClientProvider>,
  );
}

const grist = server({
  id: "grist",
  title: "Grist",
  tools: [tool("grist", "list_records")],
});

describe("le choix des outils d'une compétence", () => {
  test("le membre lit la panne de la liste et quand réessayer, sur une ligne qui n'ouvre rien", () => {
    const indisponible = personError("albert.inventory_unavailable");
    const view = draw([
      server({
        id: "albert",
        lastError: indisponible.error,
        lastErrorCode: indisponible.code,
      }),
      grist,
    ]);
    const ligne = view.getByTestId("unreadable-albert");
    expect(ligne.textContent).toContain("Collections Albert");
    expect(ligne.textContent).toContain(MESSAGE);
    expect(ligne.textContent).toContain("Indisponible");
    expect(within(ligne).queryByRole("button")).toBeNull();
    // L'application qui propose des outils garde sa ligne à ouvrir.
    expect(view.getByRole("button", { name: /Grist/ })).toBeDefined();
  });

  test("une liste lue sans panne et vide ne dessine aucune ligne de panne", () => {
    const view = draw([server({ id: "albert" }), grist]);
    expect(view.queryByTestId("unreadable-albert")).toBeNull();
    expect(view.container.textContent).not.toContain("collections Albert");
  });

  test("le diagnostic d'un administrateur n'est pas repris dans ce choix", () => {
    const view = draw([server({ id: "albert", lastError: DIAGNOSTIC }), grist]);
    expect(view.queryByTestId("unreadable-albert")).toBeNull();
    expect(view.container.textContent).not.toContain("Archives bleues");
  });

  test("des outils encore tenus gardent leur ligne à ouvrir", () => {
    const indisponible = personError("albert.inventory_unavailable");
    const view = draw([
      server({
        id: "albert",
        lastError: indisponible.error,
        lastErrorCode: indisponible.code,
        tools: [tool("albert", "search_collection_12")],
      }),
    ]);
    expect(view.queryByTestId("unreadable-albert")).toBeNull();
    expect(
      view.getByRole("button", { name: /Collections Albert/ }),
    ).toBeDefined();
  });
});

describe("#939 : les outils déjà déclarés d'une application dont la liste est illisible", () => {
  const REF = "albert/search_collection_12";
  const indisponible = personError("albert.inventory_unavailable");
  const membre = {
    lastError: indisponible.error,
    lastErrorCode: indisponible.code,
  };

  test.each([
    ["le membre", membre, MESSAGE],
    [
      "l'administrateur",
      { lastError: DIAGNOSTIC },
      "La liste des outils de cette application n'a pas pu être lue.",
    ],
  ] as const)(
    "%s lit la panne, jamais que l'application manque",
    (_, panne, phrase) => {
      const view = draw([server({ id: "albert", ...panne }), grist], [REF]);
      const ligne = view.getByRole("button", { name: /Collections Albert/ });
      expect(ligne.textContent).toContain(phrase);
      expect(ligne.textContent).toContain("1 outil");
      fireEvent.click(ligne);
      const fenetre = within(view.getByRole("dialog"));
      expect(fenetre.getByText(new RegExp(phrase))).toBeDefined();
      const texte = document.body.textContent ?? "";
      expect(texte).not.toContain("Non disponible ici");
      expect(texte).not.toContain("ajouté l'application");
      expect(texte).not.toContain("Aucune application ici");
      expect(texte).not.toContain("Archives bleues");
      // L'outil se retire toujours ; il n'y a plus rien à montrer, la fenêtre se ferme.
      fireEvent.click(
        fenetre.getByRole("checkbox", { name: `Utiliser ${REF}` }),
      );
      expect(view.queryByRole("checkbox")).toBeNull();
    },
  );

  test("un outil d'une application qui manque vraiment reste sous « Non disponible ici »", () => {
    const view = draw(
      [server({ id: "albert", ...membre }), grist],
      [REF, "notion/notion-search"],
    );
    fireEvent.click(view.getByRole("button", { name: /Non disponible ici/ }));
    const fenetre = within(view.getByRole("dialog"));
    expect(fenetre.getByText("notion/notion-search")).toBeDefined();
    expect(fenetre.queryByText(REF)).toBeNull();
  });

  test("une liste lue sans panne ne parle pas de panne", () => {
    const view = draw([server({ id: "albert" }), grist], [REF]);
    expect(
      view.getByRole("button", { name: /Non disponible ici/ }),
    ).toBeDefined();
    expect(view.container.textContent).not.toContain("n'a pas pu être lue");
  });
});

describe("unreadableToolsNotice", () => {
  test("le texte du code, dans la langue de l'interface", () => {
    const indisponible = personError("albert.inventory_unavailable");
    expect(
      unreadableToolsNotice({
        lastError: indisponible.error,
        lastErrorCode: indisponible.code,
      }),
    ).toBe(MESSAGE);
    setLocale("en");
    expect(
      unreadableToolsNotice({
        lastError: indisponible.error,
        lastErrorCode: indisponible.code,
      }),
    ).toBe(
      "Albert's list of collections couldn't be read. Let an admin know, then try again once they have refreshed it.",
    );
  });

  test("sans code, rien : le diagnostic reste à l'administrateur", () => {
    expect(unreadableToolsNotice({ lastError: DIAGNOSTIC })).toBeNull();
    expect(unreadableToolsNotice({ lastError: null })).toBeNull();
  });

  test("la page d'une application lit aussi le code dans la langue de l'interface", () => {
    const indisponible = personError("albert.inventory_unavailable");
    const lecteur = { title: "Collections Albert", personal: false };
    expect(toolsListError(indisponible.error, lecteur, indisponible.code)).toBe(
      MESSAGE,
    );
    // Sans code, le diagnostic, tel que l'administrateur le lit depuis toujours.
    expect(toolsListError(DIAGNOSTIC, lecteur)).toBe(DIAGNOSTIC);
  });

  test("un code que l'interface ne connaît pas encore rend la phrase de repli du serveur", () => {
    expect(
      unreadableToolsNotice({
        lastError: "The list couldn't be read.",
        lastErrorCode: "albert.newer_reason",
      }),
    ).toBe("The list couldn't be read.");
  });
});
