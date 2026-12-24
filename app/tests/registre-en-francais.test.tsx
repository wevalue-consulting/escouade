// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  AUDIT_EVENT_VARIANTS,
  type AuditEffect,
  type AuditIntent,
  auditFiltersFromParams,
} from "@openbot/shared/audit-filters";
import { auditTypeWords as sharedTypeWords } from "@openbot/shared/audit-words";
import {
  DEPOT_A_VERIFIER,
  DEPOT_CONTREDIT,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  type AuditEvent,
  decisionDetails,
  decisionText,
  searchTextOf,
  subjectText,
  whatText,
} from "@/components/audit/audit-cells";
import {
  AuditFilterChips,
  type ChipFilters,
  chipText,
} from "@/components/audit/audit-filters";
import {
  AuditPage,
  withoutOpenBotWorking,
} from "@/components/manage/audit-page";
import { agentKeys } from "@/lib/agents/queries";
import {
  COMPUTER_ACTION_EVENT_TYPES,
  DID_NOT_HAPPEN_EVENT_TYPES,
  REFUSED_EVENT_TYPES,
} from "@/lib/audit/outcome";
import { deploymentKeys } from "@/lib/deployment/queries";
import { locale, setLocale } from "@/lib/i18n";
import { pluginKeys } from "@/lib/plugins/queries";
import { seedAuditPage } from "./seed-audit-page";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#189) : le registre d'audit en français.
 *
 * Relevé à l'audit de forme du 7 décembre : dans **Paramètres > Activité** comme dans
 * **Administration > Registre**, la colonne Action lisait « Save a file » à côté de « VALIDÉ PAR
 * L'AGENT », un choix de collègue IA « Choose a Bot for a message » et, dessous, « named by the person
 * asking ». Interface en français, la colonne, ce qu'elle dit de l'application ou des données en
 * cause, les filtres par type et la raison d'un choix de collègue IA sont en français ; la recherche
 * trouve encore une ligne par son nom enregistré, et Administration le montre au survol.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(() => cleanup());
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function row(
  id: string,
  minute: number,
  eventType: string,
  targetType: string,
  payload: Record<string, unknown>,
  targetId: string | null = "personal-assistant",
): AuditEvent {
  return {
    id,
    actorUserId: "dev",
    initiatorKind: "person",
    initiatorId: null,
    eventType,
    targetType,
    targetId,
    payload: { bot: "personal-assistant", ...payload },
    createdAt: `2026-12-07T11:${String(minute).padStart(2, "0")}:00Z`,
  };
}

const OPEN = row("e1", 59, "computer.action_allowed", "computer", {
  action: "computer_navigate",
  url: "https://www.service-public.fr/",
});
const SAVE = row("e2", 58, "approval.person_decided", "approval", {
  decision: "allow_once",
  tool: "computer_write_file",
  file: "reponse.txt",
});
const TEAM_LEAD = row("e3", 57, "bot.team_lead_marked", "agent", {});
const ROUTED = row("e4", 56, "channel.routed", "agent", {
  viaMention: true,
  reason: "named by the person asking",
});
const SEARCH = row(
  "e5",
  55,
  "mcp.call_succeeded",
  "mcp_tool",
  {},
  "parallel/web_search",
);

/*
 * Escouade (#573) : trois lignes d'un type que le registre ne connaît plus. La première n'enregistre
 * aucune action, la deuxième une action interne qui n'a pas de mots non plus, la troisième l'outil
 * d'une application, qui garde le nom que l'application lui donne.
 */
const ANCIEN = row("e10", 50, "agent.Legacy_Action.v1", "agent", {});
const ANCIEN_ACTION = row("e11", 49, "agent.Legacy_Action.v1", "agent", {
  action: "legacy_save_file",
});
const ANCIEN_OUTIL = row("e12", 48, "agent.Legacy_Action.v1", "agent", {
  action: "gmail/send_email",
});
const ANCIENS = [ANCIEN, ANCIEN_ACTION, ANCIEN_OUTIL];
const ROWS = [OPEN, SAVE, TEAM_LEAD, ROUTED, SEARCH, ...ANCIENS];

const WORDS = [
  "Ouvrir une page",
  "Enregistrer un fichier",
  "Faire d'un collègue IA un chef d'équipe",
  "Choisir un collègue IA pour un message",
  "Rechercher sur le web",
];

/** L'administration donne le type exact d'une ligne ancienne, pour la retrouver dans l'export. */
const WORDS_ADMIN = [
  ...WORDS,
  "Autre action (type enregistré : agent.Legacy_Action.v1)",
  "Autre action (type enregistré : agent.Legacy_Action.v1)",
  "Send email",
];

/** Activité, page de chacun, ne montre aucun code interne. */
const WORDS_ACTIVITE = [...WORDS, "Autre action", "Autre action", "Send email"];

const STORED = [
  "computer_navigate",
  "computer_write_file",
  "bot.team_lead_marked",
  "channel.routed",
  "parallel/web_search",
  "agent.Legacy_Action.v1",
  "legacy_save_file",
  "gmail/send_email",
];

test("chaque ligne dit en français ce qu'elle a fait, l'administration avec le type exact d'une ligne ancienne", () => {
  expect(ROWS.map((event) => whatText(event))).toEqual(WORDS_ADMIN);
});

test("Activité dit « Autre action » pour une ligne ancienne, sans son code interne", () => {
  expect(ROWS.map((event) => whatText(event, false))).toEqual(WORDS_ACTIVITE);
});

test("en anglais, une ligne ancienne garde ses mots historiques dans les deux éditions", () => {
  setLocale("en");
  try {
    for (const storedNames of [true, false])
      expect(ANCIENS.map((event) => whatText(event, storedNames))).toEqual([
        "Bot legacy action v1",
        "Legacy save file",
        "Send email",
      ]);
  } finally {
    setLocale("fr");
  }
});

test("la raison d'un choix de collègue IA est en français, apostrophe droite comprise", () => {
  expect(decisionDetails(ROUTED)).toEqual([
    "Nommé par la personne qui demande",
  ]);
  expect(decisionDetails(ROUTED, false)).toEqual([
    "Nommé par la personne qui demande",
  ]);
  const matched = row("e6", 54, "channel.routed", "agent", {
    viaNameMatch: true,
    reason: "matched a coworker’s name in the message",
  });
  expect(decisionDetails(matched)).toEqual(["Le message nomme ce collègue IA"]);
  const fallback = row("e7", 53, "channel.routed", "agent", {
    fallback: true,
    reason: "fallback: unreachable",
  });
  expect(decisionDetails(fallback)).toEqual([
    "Collègue IA par défaut : modèle injoignable",
  ]);
});

test("ce qu'une ligne a donné ou lu se dit en français, et l'action d'une application garde son nom", () => {
  const grant = row(
    "e8",
    52,
    "configuration.changed",
    "mcp_server",
    {
      change: "plugin_granted",
      refs: ["gmail/send_email", "gmail/list_messages"],
    },
    "gmail",
  );
  expect(whatText(grant, false)).toBe("Donner des outils à un collègue IA");
  expect(subjectText(grant, false)).toBe(
    "Send email et list messages sur Gmail",
  );
  const data = row(
    "e9",
    51,
    "component.function_granted",
    "component",
    { functions: ["botActivity", "recentRefusals"] },
    "showActivityReport",
  );
  expect(subjectText(data, false)).toEndWith(
    " · l'activité de vos collègues IA et ce qui a été refusé",
  );
});

test("la recherche trouve une ligne par ses mots comme par son nom enregistré", () => {
  const text = searchTextOf(SAVE, () => "Assistant général");
  expect(text).toContain("enregistrer un fichier");
  expect(text).toContain("computer_write_file");
  expect(searchTextOf(ROUTED, () => "")).toContain("channel.routed");
  // Une ligne ancienne se retrouve par son type exact comme par son action enregistrée.
  const ancienne = searchTextOf(ANCIEN_ACTION, () => "");
  expect(ancienne).toContain("agent.legacy_action.v1");
  expect(ancienne).toContain("legacy_save_file");
});

test("un filtre par type nomme ses lignes en français", () => {
  const names = {
    labels: { bots: {}, people: {}, apps: {}, rules: {} },
    vocabulary: undefined,
    nameFor: () => "",
  };
  const chip = (types: string[]) =>
    chipText("eventType", { eventType: types }, names);
  expect(chip([ANCIEN.eventType])).toBe(
    "Type : Autre action (type enregistré : agent.Legacy_Action.v1)",
  );
  expect(chip(["computer.action_allowed"])).toBe(
    "Type : Actions de l'ordinateur, autorisées",
  );
  expect(chip(["mcp.call_succeeded"])).toBe(
    "Type : Appels d'application, réussis",
  );
  expect(chip(["mcp.call_rejected"])).toBe(
    "Type : Appels d'application, bloqués",
  );
  expect(chip(["mcp.call_failed"])).toBe(
    "Type : Appels d'application, en échec",
  );
  expect(chip(["configuration.changed:host_access_refused"])).toBe(
    "Type : Anciennes actions sur un dossier, bloquées",
  );
});

/*
 * Escouade (#573) : « Autre action » est réservé à un ancien type que le registre ne connaît plus.
 * Chaque nom que demandent les groupes du filtre Type (« Refusé », « Non abouti », « Actions sur
 * ordinateur ») et chaque variante du registre a son libellé français : relevé à la revue de
 * 1eab300, les trois variantes des anciennes actions sur un dossier se lisaient « Autre action (type
 * enregistré : configuration.changed:host_access_refused) » dans le menu du filtre.
 */
test("chaque type des groupes du filtre Type et chaque variante ont un libellé français", () => {
  const types = new Set<string>([
    ...AUDIT_EVENT_VARIANTS.keys(),
    ...REFUSED_EVENT_TYPES,
    ...DID_NOT_HAPPEN_EVENT_TYPES,
    ...COMPUTER_ACTION_EVENT_TYPES,
  ]);
  const sansLibelle = [...types].filter((type) =>
    sharedTypeWords(type, "fr").startsWith("Autre action"),
  );
  expect(sansLibelle).toEqual([]);
});

/**
 * La page du registre, dans l'édition d'équipe (Administration) ou personnelle (Activité), avec
 * `rows` comme réponse du serveur. Activité demande ses lignes sans le travail d'OpenBot lui-même.
 */
async function drawn(edition: "team" | "personal", rows: AuditEvent[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: edition === "personal",
    edition,
  });
  seedAuditPage(
    queryClient,
    edition === "personal" ? withoutOpenBotWorking("") : "",
    { events: rows },
  );
  queryClient.setQueryData(pluginKeys.page(), {
    catalogue: [],
    servers: [],
    skills: [],
  });
  queryClient.setQueryData(agentKeys.list(false), [
    { id: "personal-assistant", name: "Assistant général" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <AuditPage /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const whats = () =>
    [...view.container.querySelectorAll("tbody tr")].map(
      (tr) => tr.querySelector("[data-column=what] > div") as HTMLElement,
    );
  await waitFor(() => expect(whats()).toHaveLength(rows.length));
  return {
    whats: whats(),
    table: view.container.querySelector("tbody")?.textContent ?? "",
  };
}

test("Administration lit la colonne Action en français, et garde le nom enregistré au survol", async () => {
  const { whats, table } = await drawn("team", ROWS);
  expect(whats.map((line) => line.textContent)).toEqual(WORDS_ADMIN);
  expect(whats.map((line) => line.getAttribute("title"))).toEqual(STORED);
  expect(table).toContain("Nommé par la personne qui demande");
  for (const english of [
    "Open a page",
    "Save a file",
    "Make a Bot a team lead",
    "Choose a Bot for a message",
    "named by the person asking",
    "Search the web",
    "Legacy save file",
    "Bot legacy action v1",
  ])
    expect(table).not.toContain(english);
});

test("Activité lit « Autre action » pour une ligne ancienne, sans code interne ni survol", async () => {
  const { whats, table } = await drawn("personal", ANCIENS);
  expect(whats.map((line) => line.textContent)).toEqual([
    "Autre action",
    "Autre action",
    "Send email",
  ]);
  expect(whats.map((line) => line.getAttribute("title"))).toEqual([
    null,
    null,
    null,
  ]);
  for (const code of [
    "agent.Legacy_Action.v1",
    "type enregistré",
    "legacy_save_file",
    "Legacy save file",
    "Bot legacy action v1",
  ])
    expect(table).not.toContain(code);
});

test("une ancienne adresse du registre conserve les codes inconnus dans les deux filtres", () => {
  const filtres = auditFiltersFromParams(
    new URLSearchParams({
      intent: "ancienne_action,toString",
      effect: "constructor",
    }),
  );
  const langue = locale();
  try {
    for (const [choix, action, effet] of [
      ["fr", "Action : ancienne_action, toString", "Effet : constructor"],
      ["en", "Action: ancienne_action, toString", "Effect: constructor"],
    ] as const) {
      setLocale(choix);
      const view = render(
        <AuditFilterChips
          filters={filtres}
          labels={{ bots: {}, people: {}, apps: {}, rules: {} }}
          vocabulary={undefined}
          nameFor={() => ""}
          onChange={() => {}}
          onOpen={() => {}}
        />,
      );
      expect(view.getByRole("button", { name: action })).toBeTruthy();
      expect(view.getByRole("button", { name: effet })).toBeTruthy();
      view.unmount();
    }
  } finally {
    setLocale(langue);
  }
});

const ACTIONS = {
  activate: "Activer un bouton ou un lien",
  type: "Saisir du texte ou appuyer sur une touche",
  unreadable_key: "Presser une combinaison de touches illisible",
  navigate: "Ouvrir une page",
  read: "Faire défiler ou lire une page",
  read_file: "Lire un fichier",
  download_file: "Télécharger un fichier",
  write_file: "Enregistrer un fichier",
  list_files: "Lister les fichiers",
  run_command: "Exécuter une commande",
  read_tool: "Consulter des données dans une application",
  write_tool: "Apporter une modification dans une application",
} satisfies Record<AuditIntent, string>;

const EFFETS = {
  read: "Lecture",
  write: "Modification",
} satisfies Record<AuditEffect, string>;

for (const [cle, titre, choix, role] of [
  ["intent", "Action", ACTIONS, "menuitemcheckbox"],
  ["effect", "Effet", EFFETS, "menuitemradio"],
] as const) {
  test(`les choix du filtre ${titre} et ses libellés actifs sont en français`, async () => {
    let selection: ChipFilters = {};
    const filtres = (valeur: ChipFilters) => (
      <AuditFilterChips
        filters={valeur}
        onChange={(suivant) => {
          selection = suivant;
        }}
        onOpen={() => {}}
        labels={{ bots: {}, people: {}, apps: {}, rules: {} }}
        vocabulary={undefined}
        nameFor={() => ""}
      />
    );
    const user = userEvent.setup({ document });
    const optionsAttendues = Object.entries(choix);
    for (const [index, [code, libelle]] of optionsAttendues.entries()) {
      const actifs = { [cle]: cle === "intent" ? [code] : code };
      const view = render(filtres(actifs));
      await user.click(
        view.getByRole("button", { name: `${titre} : ${libelle}` }),
      );
      if (index === 0) {
        const options = await view.findAllByRole(role);
        expect(options.map((option) => option.textContent)).toEqual(
          Object.values(choix),
        );
      }
      expect(
        (await view.findByRole(role, { name: libelle })).getAttribute(
          "aria-checked",
        ),
      ).toBe("true");
      const [autreCode, autreLibelle] =
        optionsAttendues[(index + 1) % optionsAttendues.length]!;
      fireEvent.click(await view.findByRole(role, { name: autreLibelle }));
      expect(selection).toEqual({
        [cle]: cle === "intent" ? [code, autreCode] : autreCode,
      });
      view.unmount();
    }
  });
}

test("#1241, le registre donne le bilan du serveur sans révéler d'adresse ou de réponse SMTP", () => {
  for (const [type, smtpOutcome, label] of [
    [
      "mcp.call_succeeded",
      "partial",
      "Courriel accepté en partie par le serveur",
    ],
    ["mcp.call_succeeded", "accepted", "Courriel accepté par le serveur"],
    ["mcp.call_failed", "rejected", "Courriel refusé par le serveur"],
    ["mcp.call_failed", "not_sent", "Courriel non envoyé"],
    ["mcp.call_failed", "uncertain", "Envoi incertain"],
    ["mcp.call_succeeded", undefined, "Envoi incertain"],
  ] as const) {
    const event = row(
      "envoi",
      20,
      type,
      "mcp_tool",
      {
        identifiers: { smtpOutcome, recipients: ["ines@atlas.test"] },
        failure: "SMTP 550 marc@atlas.test https://externe.test",
      },
      "messagerie/send_mail",
    );
    for (const admin of [true, false]) {
      expect(decisionText(event, admin)).toBe(label);
      if (smtpOutcome === "not_sent")
        expect(decisionDetails(event, admin)).toEqual([
          "Vérifiez votre accès à la messagerie avant de réessayer.",
        ]);
      if (smtpOutcome === "partial")
        expect(decisionDetails(event, admin)).toEqual([
          "Livraison non confirmée. Ne renvoyez pas le message au groupe.",
        ]);
    }
    const search = searchTextOf(event, () => "Assistant général");
    expect(search).toContain(label.toLowerCase());
    expect(search).not.toMatch(/@|externe|550/);
    expect(
      decisionText({ ...event, targetId: "messagerie/create_draft" }),
    ).not.toBe(label);
  }
});

test("#1253, le registre dit en français que le stockage a refusé le dépôt", () => {
  for (const motif of Object.values(REFUS_STOCKAGE)) {
    const event = row(
      "stockage",
      23,
      "mcp.call_failed",
      "mcp_tool",
      { failure: motif, identifiers: { fileId: "id-reserve" } },
      "lasuite-drive/upload_file",
    );
    for (const admin of [true, false]) {
      expect(decisionText(event, admin)).toBe("Dépôt impossible");
      expect(decisionDetails(event, admin)).toEqual([motif]);
    }
    for (const autre of [
      { ...event, eventType: "mcp.call_succeeded" },
      { ...event, targetId: "lasuite-docs/create_document" },
      { ...event, payload: { failure: `${motif} ` } },
    ])
      expect(decisionText(autre)).not.toBe("Dépôt impossible");
  }
});

test("#1244, le registre recommande de vérifier le dépôt seulement si la confirmation manque", () => {
  const event = row(
    "copie",
    21,
    "mcp.call_failed",
    "mcp_tool",
    { failure: DEPOT_A_VERIFIER, identifiers: { fileId: "id-prive" } },
    "lasuite-drive/upload_file",
  );
  for (const admin of [true, false]) {
    expect(decisionText(event, admin)).toBe("Dépôt à vérifier");
    expect(decisionDetails(event, admin)).toEqual([DEPOT_A_VERIFIER]);
  }
  expect(searchTextOf(event, () => "Assistant général")).toContain(
    "dépôt à vérifier",
  );
  for (const autre of [
    { ...event, eventType: "mcp.call_succeeded" },
    { ...event, targetId: "lasuite-docs/create_document" },
    { ...event, payload: { failure: "Dépôt refusé" } },
  ])
    expect(decisionText(autre)).not.toBe("Dépôt à vérifier");
});

test("#1246, le registre garde le conseil de vérification quand la confirmation nomme un autre fichier", () => {
  const event = row(
    "contredit",
    22,
    "mcp.call_failed",
    "mcp_tool",
    { failure: DEPOT_CONTREDIT, identifiers: { fileId: "id-reserve" } },
    "lasuite-drive/upload_file",
  );
  for (const admin of [true, false]) {
    expect(decisionText(event, admin)).toBe("Dépôt à vérifier");
    expect(decisionDetails(event, admin)).toEqual([DEPOT_CONTREDIT]);
  }
  for (const autre of [
    { ...event, eventType: "mcp.call_succeeded" },
    { ...event, targetId: "lasuite-docs/create_document" },
    { ...event, payload: { failure: `${DEPOT_CONTREDIT} ` } },
  ])
    expect(decisionText(autre)).not.toBe("Dépôt à vérifier");
});
