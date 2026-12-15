// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import * as ReactCoreV2 from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SandboxedTools } from "@/lib/copilot/sandboxed-tools";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * #1041 : les composants du banc d'essai (`custom_*`) ne sont ni demandés au serveur, ni proposés au
 * modèle, ni dessinés, tant que l'exploitant ne les a pas ouverts (`OPENBOT_SANDBOXED_COMPONENTS`,
 * lu par `capabilities.sandboxedComponents`). Leur code tourne dans un cadre qui charge ce qu'il
 * demande, avec des arguments écrits par le modèle ; ce qui part alors est mesuré dans Chromium par
 * `images-exterieures-navigateur.test.tsx`, qui ne tourne que dans la file de fusion et sur `main`.
 *
 * Le serveur de ce test rend toujours un composant publié : seule la porte du navigateur est
 * jugée ici. Celle du serveur (`/api/sandboxed/published` vide quand c'est fermé) est tenue par
 * `server/tests/sandboxed-routes.test.ts`.
 *
 * Espionne le module du SDK plutôt que `mock.module`, que bun ne sait pas retirer (voir
 * `approval-tools.test.tsx`) ; les espions sont remis à la fin.
 */

const PUBLIE = {
  name: "custom_carte",
  html: '<img id="i" alt="">',
  css: "",
  jsFunctions: "document.getElementById('i').src = window.__args.adresse;",
  argumentSchema: {
    type: "object",
    properties: { adresse: { type: "string" } },
  },
};

const proposes: string[] = [];
const useFrontendToolSpy = spyOn(
  ReactCoreV2,
  "useFrontendTool",
).mockImplementation((tool: { name: string }) => {
  if (!proposes.includes(tool.name)) proposes.push(tool.name);
});

const originalFetch = globalThis.fetch;
const demandes: string[] = [];
/** Ce que le serveur du test annonce sur `/api/capabilities`, quand la page le lui demande. */
let annonce: Record<string, unknown> = {};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (entree: RequestInfo | URL) => {
      const adresse =
        typeof entree === "string"
          ? entree
          : entree instanceof URL
            ? entree.href
            : entree.url;
      const chemin = new URL(adresse, "http://localhost/").pathname;
      demandes.push(chemin);
      if (chemin === "/api/capabilities") return Response.json(annonce);
      if (chemin === "/api/sandboxed/published")
        return Response.json({ components: [PUBLIE] });
      return Response.json({ components: [] });
    },
    { preconnect: originalFetch.preconnect },
  );
});

beforeEach(() => {
  proposes.length = 0;
  demandes.length = 0;
  annonce = {};
});

afterEach(cleanup);

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  useFrontendToolSpy.mockRestore();
  GlobalRegistrator.unregister();
});

const CAPACITES: DeploymentCapabilities = {
  generativeUi: false,
  localEvaluation: false,
  edition: "team",
};

function monter(capacites?: DeploymentCapabilities) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  if (capacites)
    queryClient.setQueryData(deploymentKeys.capabilities(), capacites);
  render(
    <QueryClientProvider client={queryClient}>
      <SandboxedTools />
    </QueryClientProvider>,
  );
  return queryClient;
}

/** Le temps qu'une requête partie et un outil proposé arrivent, s'ils devaient arriver. */
const laisserPasser = () => new Promise((fin) => setTimeout(fin, 100));

test("fermés (le défaut) : le navigateur ne demande pas les composants publiés et n'en propose aucun", async () => {
  const queryClient = monter({ ...CAPACITES, sandboxedComponents: false });
  try {
    await laisserPasser();
    expect(demandes).toEqual([]);
    expect(proposes).toEqual([]);
  } finally {
    queryClient.clear();
  }
});

test("un serveur qui ne les annonce pas les laisse fermés", async () => {
  annonce = { generativeUi: true, generativeHtml: true, edition: "team" };
  const queryClient = monter();
  try {
    await waitFor(() => expect(demandes).toContain("/api/capabilities"));
    await laisserPasser();
    expect(demandes).toEqual(["/api/capabilities"]);
    expect(proposes).toEqual([]);
  } finally {
    queryClient.clear();
  }
});

test("ouverts par l'exploitant : le composant publié est proposé au modèle", async () => {
  const queryClient = monter({ ...CAPACITES, sandboxedComponents: true });
  try {
    await waitFor(() => expect(proposes).toEqual([PUBLIE.name]));
    expect(demandes).toContain("/api/sandboxed/published");
  } finally {
    queryClient.clear();
  }
});

/*
 * Revue de la PR 1631 : la réouverture, lue telle que le serveur l'annonce, et non posée dans le cache.
 * Sans ce test, une app qui ne lirait plus `sandboxedComponents` sur `/api/capabilities` les
 * laisserait fermés pour de bon, malgré `OPENBOT_SANDBOXED_COMPONENTS=true`.
 */
test("ouverts sur /api/capabilities : la page les lit, puis propose le composant publié", async () => {
  annonce = { generativeUi: false, sandboxedComponents: true, edition: "team" };
  const queryClient = monter();
  try {
    await waitFor(() => expect(proposes).toEqual([PUBLIE.name]));
    expect(demandes.slice(0, 2)).toEqual([
      "/api/capabilities",
      "/api/sandboxed/published",
    ]);
  } finally {
    queryClient.clear();
  }
});
