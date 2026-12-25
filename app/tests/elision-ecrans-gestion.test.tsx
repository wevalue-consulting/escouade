// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { EMPTY_WHAT_IF_ACTION } from "@openbot/shared/what-if";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PermissionsPreview } from "@/components/admin/controls/describe-capabilities";
import { DescribeGrants } from "@/components/manage/describe-grants";
import { Triggers } from "@/components/responsibilities/triggers";
import { ActionChips } from "@/components/what-if/action-chips";
import { appGrantKeys } from "@/lib/app-grants/queries";
import type { CapabilityPreview } from "@/lib/capability-changes/queries";
import { locale, setLocale } from "@/lib/i18n";
import {
  type ResponsibilityRecord,
  triggersQueryOptions,
} from "@/lib/responsibilities";
import { settleReactWork } from "./settle-react-work";

const langue = locale();
beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale(langue);
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function cache() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}
test("la simulation nomme le groupe choisi dans la puce", () => {
  const page = render(
    <ActionChips
      action={{ ...EMPTY_WHAT_IF_ACTION, group: "Archives" }}
      vocabulary={undefined}
      onChange={() => {}}
    />,
  );
  expect(page.getByText("Tout membre d'Archives")).toBeTruthy();
});

test("l'aperçu des autorisations nomme celles sans activité enregistrée, sans élision à faire", () => {
  const aperçu: CapabilityPreview = {
    check: { ok: true },
    counts: { people: 0, losing: 0, gaining: 0, keeping: 0, unchanged: 0 },
    people: [],
    warning: null,
    activity: {
      days: 30,
      unmapped: [{ capability: "localComputer", title: "Ordinateur" }],
    },
  };
  function Aperçu() {
    const preview = useQuery({ queryKey: ["aperçu"], initialData: aperçu });
    return <PermissionsPreview preview={preview} />;
  }
  const page = render(
    <QueryClientProvider client={cache()}>
      <Aperçu />
    </QueryClientProvider>,
  );
  expect(
    page.getByText(/l'utilisation de ces autorisations : Ordinateur\./),
  ).toBeTruthy();
});

test("les déclencheurs élident le dépôt et le premier expéditeur sans modifier leur nom", () => {
  const client = cache();
  const objectif: ResponsibilityRecord = {
    id: "suivi",
    agentId: "anne",
    title: "Suivi",
    instruction: "",
    successCriteria: "",
    status: "active",
    channelId: "salon",
    threadId: "fil",
    progress: "",
    lastResult: null,
    subscriptions: [],
    updatedAt: "2026-01-01",
  };
  const ligne = {
    responsibilityId: objectif.id,
    hasSecret: false,
    enabled: true,
    path: null,
    address: null,
    createdAt: objectif.updatedAt,
  };
  client.setQueryData(triggersQueryOptions(objectif.id).queryKey, [
    {
      ...ligne,
      id: "depot",
      kind: "github",
      config: {
        kind: "github",
        repository: "atelier/dossiers",
        filter: { eventTypes: [] },
      },
    },
    {
      ...ligne,
      id: "courriel",
      kind: "email",
      config: {
        kind: "email",
        allowedSenders: ["anne@example.test", "zoe@example.test"],
        filter: { eventTypes: [] },
      },
    },
  ]);
  const page = render(
    <QueryClientProvider client={client}>
      <Triggers goal={objectif} />
    </QueryClientProvider>,
  );
  expect(page.getByText("tous les événements d'atelier/dossiers")).toBeTruthy();
  expect(
    page.getByText(
      "tous les événements d'anne@example.test, zoe@example.test (authentifiés)",
    ),
  ).toBeTruthy();
});

test("la relecture des droits nomme le collègue dont elle affiche l'activité", async () => {
  const client = cache();
  const action = {
    ref: "documents.lire",
    name: "Lire",
    effect: "read",
    destructive: false,
  };
  const grants = [action.ref];
  client.setQueryData(appGrantKeys.replay("anne", "documents", grants), {
    check: { ok: true },
    changes: { added: [action], removed: [] },
    report: null,
    warning: null,
  });
  const original = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      expect(String(input)).toEndWith(
        "/api/plugins/for/anne/apps/documents/grants/translate",
      );
      return Response.json({
        actions: ["lire"],
        grants,
        otherApps: [],
        summary: null,
        explanation: null,
        check: { ok: true },
        warning: null,
      });
    },
    { preconnect: original.preconnect },
  );
  try {
    const page = render(
      <QueryClientProvider client={client}>
        <DescribeGrants
          agentId="anne"
          botName="Anne"
          appKey="documents"
          appTitle="Documents"
          sharedNeeded={null}
        />
      </QueryClientProvider>,
    );
    // #760 : « que » s'élide devant le nom du collègue IA, dans le libellé et l'aide du champ.
    expect(page.getByText("Décrire ce qu'Anne peut faire")).toBeTruthy();
    expect(
      page.getByText(
        /^Dites en une phrase ce qu'Anne peut faire dans Documents,/,
      ),
    ).toBeTruthy();
    const user = userEvent.setup({ document: page.container.ownerDocument });
    await user.type(page.getByRole("textbox"), "Lire");
    await user.click(page.getByRole("button", { name: "Choisir les actions" }));
    expect(await page.findByText("Sur l'activité récente d'Anne")).toBeTruthy();
  } finally {
    globalThis.fetch = original;
  }
});
