// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { ApprovalDetails } from "@/components/approvals/waiting";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * Une carte sans réponse permanente (fermée, celle d'une tâche : seulement « Autoriser une fois » ou
 * « Refuser ») montre dans la conversation ce qui partira : le titre, le contenu et le parent d'un
 * document Docs. Sans cela, la personne validait une création qu'elle ne voyait que dans la liste
 * d'attente. Une carte ordinaire d'une application reste comme avant ; celle d'une action d'un
 * ordinateur montre ce qui partira, elle aussi (#804, `ordinateur-carte-conversation.test.tsx`).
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

const PARENT = "5b0f7a52-3c1e-4d7a-9f60-2a7e1c9d4b18";

/** Vingt destinataires et plus de 2 000 caractères : le plus qu'un envoi reconnu montre (#485, #232). */
const DESTINATAIRES = Array.from(
  { length: 20 },
  (_, i) => `agent${i + 1}@atlas.test`,
);
const CORPS_LONG = `Bonjour, ${"x".repeat(2_500)} fin-du-corps-751`;

/** A pending request as `GET /api/approvals` returns it. */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  policy: Record<string, unknown>,
  notionDestination?: unknown,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-04T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope: toolRef.includes("/") ? toolRef.split("/")[0] : "workspace",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args,
    target: null,
    notionDestination,
    policy,
  },
});

function serving(linksToDocs = false) {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/approvals")
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          ...(linksToDocs
            ? [
                "messagerie/create_draft",
                "messagerie/send_mail",
                "microsoft-365/create_draft",
              ].map((toolRef) => {
                const row = request(
                  toolRef,
                  toolRef,
                  {
                    body: "Voir le document…",
                    ...(toolRef.startsWith("microsoft-365")
                      ? { replyToMessageId: "AB12" }
                      : { to: ["ines@atlas.test"], cc: ["marc@atlas.test"] }),
                  },
                  {
                    behaviour: "ask",
                    source: "personal_rule",
                    closed: toolRef === "messagerie/send_mail",
                  },
                );
                return { ...row, action: { ...row.action, linksToDocs: true } };
              })
            : []),
          request(
            "reponse",
            "microsoft-365/create_draft",
            {
              body: "Bonjour",
              replyToMessageId: "AB12",
              to: ["lea@atlas.test"],
            },
            { behaviour: "ask", source: "personal_rule" },
          ),
          ...["create_draft", "send_mail"].map((tool) => {
            const row = request(
              tool,
              `messagerie/${tool}`,
              {
                body: "Bonjour Camille",
                subject: "Comité Atlas",
                to: ["camille@atlas.test"],
              },
              {
                behaviour: "ask",
                source: "safety",
                closed: true,
                reason: "Vérifiez les adresses.",
              },
            );
            return {
              ...row,
              action: { ...row.action, mailSender: "service@atlas.test" },
            };
          }),
          request(
            "docs",
            "lasuite-docs/create_document",
            {
              title: "Relevé de décisions",
              content: "- Lancer le pilote en janvier",
              parentId: PARENT,
              parentTitle: "Comité",
              parentAccess: "Visible de toute personne qui a le lien.",
            },
            {
              behaviour: "ask",
              source: "safety",
              kind: "sending",
              closed: true,
              reason: "Chaque création vous est soumise.",
            },
          ),
          request(
            "drive",
            "lasuite-drive/upload_file",
            {
              content: "Ligne 1\nLigne 2",
              filename: "bilan.txt",
              folderId: PARENT,
              folderTitle: "Bilans",
              folderAccess: "Accès non précisé par Fichiers.",
            },
            {
              behaviour: "ask",
              source: "safety",
              closed: true,
              reason: "Chaque dépôt vous est soumis.",
            },
          ),
          request(
            "task",
            "lasuite-docs/create_document",
            { title: "Compte rendu de la tâche", content: "- Fait" },
            {
              behaviour: "ask",
              source: "task",
              reason: "Tasks started from a check-in ask before every change.",
            },
          ),
          request(
            "notion",
            "notion/notion-create-pages",
            {
              pages: [
                {
                  properties: { title: "Note de service" },
                  content: "Ordre du jour",
                },
              ],
            },
            { behaviour: "ask", source: "personal_rule" },
            { kind: "database", title: "Synthèses" },
          ),
          request(
            "notion-move",
            "notion/notion-move-pages",
            {
              page_or_database_ids: ["0123456789abcdef0123456789abcdef"],
              new_parent: { page_id: PARENT },
              notionDestination: { kind: "page", title: "Faux parent" },
            },
            { behaviour: "ask", source: "personal_rule" },
            { kind: "page", title: "Direction" },
          ),
          request(
            "notion-copy",
            "notion/notion-duplicate-page",
            {
              page_id: PARENT,
              notionDestination: { kind: "page", title: "Faux parent" },
            },
            { behaviour: "ask", source: "personal_rule" },
            { kind: "copy", title: "Budget" },
          ),
          request(
            "file",
            "computer_write_file",
            { path: "notes.md" },
            {
              behaviour: "ask",
              source: "personal_rule",
              reason: "A rule asks before this kind of action.",
            },
          ),
          // #751 : les envois rouverts par l'administrateur (« Les membres choisissent »), marqués par
          // le serveur (`publicApproval`).
          ...["envoi-rouvert", "envoi-ref"].map((id) => {
            const row = request(
              id,
              id === "envoi-ref" ? "forge/post_comment" : "slack/send_email",
              id === "envoi-ref"
                ? { ref: "refs/heads/budget", text: "Relu." }
                : {
                    to: DESTINATAIRES,
                    subject: "Réunion",
                    body: CORPS_LONG,
                  },
              {
                behaviour: "ask",
                source: "safety",
                kind: "sending",
                reason: "This sends something to other people.",
              },
            );
            return { ...row, action: { ...row.action, recognizedSend: true } };
          }),
          request(
            "tableur",
            "grist/add_records",
            { table: "Suivi", records: "Une ligne" },
            {
              behaviour: "ask",
              source: "personal_rule",
              reason: "A rule asks before this kind of action.",
            },
          ),
        ],
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

test("a card with no standing answer shows what it would create; an ordinary app card does not, a computer's does", async () => {
  serving();
  const view = draw(
    <>
      <section aria-label="docs">
        <InlineApproval approvalId="docs" fallback={null} />
      </section>
      <section aria-label="task">
        <InlineApproval approvalId="task" fallback={null} />
      </section>
      <section aria-label="file">
        <InlineApproval approvalId="file" fallback={null} />
      </section>
      <section aria-label="tableur">
        <InlineApproval approvalId="tableur" fallback={null} />
      </section>
    </>,
  );
  await view.findAllByRole("region", { name: "Waiting for your approval" });

  const docs = within(view.getByRole("region", { name: "docs" }));
  const details = within(docs.getByLabelText(/^What it would send/));
  expect(details.getByText("Relevé de décisions")).toBeTruthy();
  expect(details.getByText("- Lancer le pilote en janvier")).toBeTruthy();
  expect(details.getByText(PARENT)).toBeTruthy();
  expect(
    docs.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label")),
  ).toEqual(["Allow once", "Deny"]);

  // Une tâche n'offre pas non plus de réponse permanente : sa carte montre aussi ce qui partira.
  const task = within(view.getByRole("region", { name: "task" }));
  const taskDetails = within(task.getByLabelText(/^What it would send/));
  expect(taskDetails.getByText("Compte rendu de la tâche")).toBeTruthy();
  expect(taskDetails.getByText("- Fait")).toBeTruthy();

  // Une carte ordinaire d'une application ne change pas : pas de détail dans la conversation.
  const tableur = within(view.getByRole("region", { name: "tableur" }));
  expect(
    tableur
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toContain("Always allow here");
  expect(tableur.queryByLabelText(/^What it would send/)).toBeNull();

  // #804 : celle d'une action d'un ordinateur, même avec ses réponses permanentes, montre ce qui
  // partira, comme la liste d'attente.
  const file = within(view.getByRole("region", { name: "file" }));
  expect(
    file.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label")),
  ).toContain("Always allow here");
  const fileDetails = within(file.getByLabelText(/^What it would send/));
  expect(fileDetails.getByText("notes.md")).toBeTruthy();
});

test("#751 : sous une catégorie rouverte, la carte d'un envoi montre ses destinataires et tout son contenu dans la conversation", async () => {
  serving();
  const view = draw(
    <InlineApproval approvalId="envoi-rouvert" fallback={null} />,
  );
  const details = within(await view.findByLabelText(/^What it would send/));
  // La carte offre toujours ses réponses permanentes.
  expect(
    view.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label")),
  ).toContain("Always allow here");
  expect(details.getByText(DESTINATAIRES.join(", "))).toBeTruthy();
  expect(details.getByText("Réunion")).toBeTruthy();
  expect(details.getByText(CORPS_LONG)).toBeTruthy();
});

test("#751 : l'argument `ref` d'une application apparaît sur la carte", async () => {
  serving();
  const view = draw(<InlineApproval approvalId="envoi-ref" fallback={null} />);
  const details = within(await view.findByLabelText(/^What it would send/));
  expect(details.getByText("refs/heads/budget")).toBeTruthy();
});

test("la carte Notion ouverte dit le rangement et le contenu avant l'accord", async () => {
  serving();
  const view = draw(<InlineApproval approvalId="notion" fallback={null} />);
  const details = within(await view.findByLabelText(/^What it would send/));
  expect(details.getByText("In database “Synthèses”")).toBeTruthy();
  expect(details.getByText("Note de service")).toBeTruthy();
  expect(details.getByText("Ordre du jour")).toBeTruthy();
});

/*
 * #650 : déplacer ou copier une page Notion dit, sur la carte ouverte dans la conversation, la
 * destination que le serveur a lue. Celle que le modèle glisse dans ses arguments reste une ligne
 * d'argument, jamais la destination.
 */
test.each([
  ["notion-move", "Under page “Direction”"],
  ["notion-copy", "Chosen by Notion for the copy of page “Budget”"],
])(
  "la carte Notion %s dit la destination lue avant l'accord",
  async (approvalId, words) => {
    serving();
    const view = draw(
      <InlineApproval approvalId={approvalId} fallback={null} />,
    );
    const details = await view.findByLabelText(/^What it would send/);
    const destinations = within(details).getAllByText("Destination", {
      selector: "dt",
    });
    expect(destinations).toHaveLength(1);
    expect(destinations[0]?.nextElementSibling?.textContent).toBe(words);
    expect(details.textContent ?? "").not.toContain("Under page “Faux parent”");
  },
);

test("les cartes françaises présentent la destination et les accès avant le contenu", async () => {
  serving();
  setLocale("fr");
  try {
    const view = draw(
      <>
        <InlineApproval approvalId="docs" fallback={null} />
        <InlineApproval approvalId="drive" fallback={null} />
      </>,
    );
    await view.findByText("Créer un document dans Docs");
    await view.findByText("Déposer un fichier dans Fichiers");
    const cards = view.getAllByLabelText(/^Ce qui serait envoyé/);
    // #1080. Même sans lien ni nombre d'accès, le rappel reste visible hors de l'aperçu.
    const notice = view.getByText(
      /Le nombre d'accès ne dit pas qui peut lire le fichier/,
    );
    expect(notice.textContent).toContain("les équipes et les dossiers parents");
    expect(notice.closest("section[tabindex]")).toBeNull();
    expect(cards[1]?.getAttribute("aria-describedby")).toBe(notice.id);
    expect(cards[0]?.hasAttribute("aria-describedby")).toBe(false);
    expect(view.queryByRole("link")).toBeNull();
    expect(
      cards.map((card) =>
        Array.from(card.querySelectorAll("dt"), (dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      ),
    ).toEqual([
      [
        ["Document parent", "Comité"],
        [
          "Accès au document parent",
          "Visible de toute personne qui a le lien.",
        ],
        ["Identifiant du document parent", PARENT],
        ["Titre du document", "Relevé de décisions"],
        ["Contenu", "- Lancer le pilote en janvier"],
      ],
      [
        ["Dossier de destination", "Bilans"],
        ["Accès au dossier", "Accès non précisé par Fichiers."],
        ["Identifiant du dossier", PARENT],
        ["Nom du fichier", "bilan.txt"],
        ["Contenu", "Ligne 1\nLigne 2"],
      ],
    ]);
    expect(view.getAllByRole("radio")).toHaveLength(4);
  } finally {
    setLocale("en");
  }
});

test("#1284, le rappel de défilement reste visible hors du long document Docs sous parent", () => {
  setLocale("fr");
  try {
    const content = `${"x".repeat(1_997)}\nFin`;
    const docs = "lasuite-docs/create_document";
    const args = { title: "Compte rendu", parentId: PARENT, content };
    const view = draw(
      <>
        <ApprovalDetails subject="carte" toolRef={docs} args={args} />
        <ApprovalDetails
          subject="carte"
          toolRef={docs}
          args={{ ...args, parentId: null }}
        />
        <ApprovalDetails
          subject="carte"
          toolRef={docs}
          args={{ ...args, content: content.slice(1) }}
        />
        <ApprovalDetails
          subject="carte"
          toolRef="autre/create_document"
          args={args}
        />
      </>,
    );
    const notice = view.getByText(
      "Faites défiler le texte pour relire le document jusqu'à la fin.",
    );
    expect(notice.closest("section[tabindex]")).toBeNull();
    const cards = view.getAllByLabelText(/^Ce qui serait envoyé/);
    expect(cards.map((card) => card.getAttribute("aria-describedby"))).toEqual([
      notice.id,
      null,
      null,
      null,
    ]);
    const card = cards[0];
    expect(card?.textContent).toContain(content);
    expect(card?.getAttribute("tabindex")).toBe("0");
    card?.focus();
    expect(document.activeElement).toBe(card);
  } finally {
    setLocale("en");
  }
});

test("#1080, seul un dépôt dans un dossier de Fichiers invite à vérifier les accès", () => {
  const fichier = { filename: "bilan.txt", content: "Contenu" };
  const view = draw(
    <>
      {[undefined, null, "", PARENT].map((folderId) => (
        <ApprovalDetails
          subject="carte"
          key={String(folderId)}
          args={{ ...fichier, ...(folderId === undefined ? {} : { folderId }) }}
          toolRef="lasuite-drive/upload_file"
        />
      ))}
      <ApprovalDetails
        subject="carte"
        args={{ ...fichier, folderId: PARENT }}
        toolRef="autre/upload_file"
      />
    </>,
  );
  const reminder = view.getByText(
    /The access count does not tell you who can read the file/,
  );
  const cards = view.getAllByLabelText(/^What it would send/);
  expect(cards.map((card) => card.getAttribute("aria-describedby"))).toEqual([
    null,
    null,
    null,
    reminder.id,
    null,
  ]);
  expect(view.queryByRole("link")).toBeNull();
});

test("lien vers le parent vérifié de la demande, sans reprendre les liens des arguments", async () => {
  const docs = `https://docs.mairie.test/docs/${PARENT}/`;
  const drive = `https://fichiers.mairie.test/explorer/items/${PARENT}/`;
  const pending = [
    ["parent", "lasuite-docs/create_document", docs],
    ["dossier", "lasuite-drive/upload_file", drive],
    ["racine", "lasuite-docs/create_document", undefined],
  ] as const;
  const requests = pending.map(([id, tool, url]) => {
    const row = request(
      id,
      tool,
      {
        ...(id === "dossier"
          ? { filename: "bilan.txt", folderId: PARENT }
          : {
              title: "Comité",
              ...(id === "parent" ? { parentId: PARENT } : {}),
            }),
        content: "Contenu",
        suiteDestinationUrl: "https://exemple.test/faux-parent",
      },
      { behaviour: "ask", source: "safety", closed: true },
    );
    return { ...row, action: { ...row.action, suiteDestinationUrl: url } };
  });
  const writes: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") writes.push(init.method);
    return String(input) === "/api/approvals"
      ? Response.json({
          enabled: true,
          rules: [],
          teamRules: [],
          questions: [],
          requests,
        })
      : new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  setLocale("fr");
  try {
    const view = draw(
      requests.map(({ id }) => (
        <InlineApproval key={id} approvalId={id} fallback={null} />
      )),
    );
    const parent = await view.findByRole("link", {
      name: /Ouvrir le document parent dans Docs/,
    });
    const dossier = await view.findByRole("link", {
      name: /Ouvrir le dossier dans Fichiers/,
    });
    expect(view.getAllByRole("link")).toHaveLength(2);
    expect(parent.getAttribute("href")).toBe(docs);
    expect(dossier.getAttribute("href")).toBe(drive);
    const notice = view.getByText(
      /Le nombre d'accès ne dit pas qui peut lire le fichier/,
    );
    expect(dossier.nextElementSibling).toBe(notice);
    expect(notice.nextElementSibling?.getAttribute("aria-describedby")).toBe(
      notice.id,
    );
    for (const lien of [parent, dossier]) {
      expect(lien.getAttribute("target")).toBe("_blank");
      expect(lien.getAttribute("rel")).toBe("noopener noreferrer");
      lien.focus();
      const enter = new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      });
      expect(lien.dispatchEvent(enter)).toBe(true);
    }
    expect(view.queryAllByRole("radio", { checked: true })).toHaveLength(0);
    expect(writes).toEqual([]);
  } finally {
    setLocale("en");
  }
});

test("courriel en français : différencier le brouillon de l'envoi avant de valider", async () => {
  serving();
  setLocale("fr");
  try {
    const view = draw(
      <>
        <InlineApproval approvalId="create_draft" fallback={null} />
        <InlineApproval approvalId="send_mail" fallback={null} />
      </>,
    );
    await view.findByText("Enregistrer un brouillon sur Messagerie");
    await view.findByText("Envoyer un courriel sur Messagerie");
    const cards = [
      view.getByLabelText(/^Détails du brouillon/),
      view.getByLabelText(/^Ce qui serait envoyé/),
    ];
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(
        Array.from(card.querySelectorAll("dt"), (dt) => [
          dt.textContent,
          dt.nextElementSibling?.textContent,
        ]),
      ).toEqual([
        ["Expéditeur", "service@atlas.test"],
        ["Destinataires", "camille@atlas.test"],
        ["En copie", "Aucune adresse indiquée"],
        ["Objet", "Comité Atlas"],
        ["Message", "Bonjour Camille"],
      ]);
    }
    expect(view.getAllByRole("radio")).toHaveLength(4);
  } finally {
    setLocale("en");
  }
});

test("#1286, un ancien courriel ne déduit pas l'expéditeur des arguments", () => {
  const args = {
    to: ["lea@atlas.test"],
    sender: "tiers@atlas.test",
    mailSender: "autre@atlas.test",
  };
  for (const language of ["fr", "en"] as const) {
    setLocale(language);
    try {
      const view = draw(
        <>
          <ApprovalDetails
            subject="carte"
            toolRef="messagerie/send_mail"
            args={args}
          />
          <ApprovalDetails
            subject="carte"
            toolRef="messagerie/create_draft"
            args={args}
            mailSender="service@atlas.test"
          />
          <ApprovalDetails
            subject="carte"
            toolRef="microsoft-365/create_draft"
            args={{ to: args.to }}
            mailSender="inattendu@atlas.test"
          />
        </>,
      );
      const labels = view.getAllByText(
        language === "fr" ? "Expéditeur" : "Sender",
        { selector: "dt" },
      );
      expect(labels).toHaveLength(2);
      expect(labels[0]?.nextElementSibling?.textContent).toMatch(
        language === "fr"
          ? /Adresse non vérifiée. Refusez/
          : /Unverified address. Decline/,
      );
      expect(labels[1]?.nextElementSibling?.textContent).toBe(
        "service@atlas.test",
      );
      expect(view.queryByText("inattendu@atlas.test")).toBeNull();
    } finally {
      cleanup();
      setLocale("en");
    }
  }
});

test("une carte avec choix permanent montre aussi la réponse Outlook", async () => {
  serving();
  setLocale("fr");
  try {
    const view = draw(<InlineApproval approvalId="reponse" fallback={null} />);
    const card = within(await view.findByLabelText(/^Détails du brouillon/));
    expect(card.getByText("AB12")).toBeTruthy();
    expect(
      card.getByText("Destinataires proposés (ignorés par Outlook)"),
    ).toBeTruthy();
    expect(card.getByText("lea@atlas.test")).toBeTruthy();
    expect(card.queryByText("Destinataires")).toBeNull();
    expect(view.getAllByRole("radio")).toHaveLength(4);
  } finally {
    setLocale("en");
  }
});

test("accès Docs non vérifié : rappel accessible sur les trois cartes, seulement sur signal du serveur", async () => {
  serving(true);
  for (const language of ["fr", "en"] as const) {
    setLocale(language);
    try {
      const view = draw(
        <>
          <InlineApproval
            approvalId="messagerie/create_draft"
            fallback={null}
          />
          <InlineApproval approvalId="messagerie/send_mail" fallback={null} />
          <InlineApproval
            approvalId="microsoft-365/create_draft"
            fallback={null}
          />
          <InlineApproval approvalId="create_draft" fallback={null} />
        </>,
      );
      const notices = await view.findAllByText(
        language === "fr"
          ? /Accès Docs non vérifié/
          : /Docs access not verified/,
      );
      expect(notices).toHaveLength(3);
      const cards = view
        .getAllByRole("region")
        .filter((card) => card.hasAttribute("aria-describedby"));
      expect(
        cards.map((card) => card.getAttribute("aria-describedby")),
      ).toEqual(notices.map((note) => note.id));
      for (const notice of notices)
        expect(notice.closest("section[tabindex]")).toBeNull();
      expect(view.getAllByText("ines@atlas.test")).toHaveLength(2);
      expect(view.getAllByText("marc@atlas.test")).toHaveLength(2);
      expect(view.getByText("AB12")).toBeTruthy();
      expect(view.getByText("Bonjour Camille")).toBeTruthy();
    } finally {
      cleanup();
      setLocale("en");
    }
  }
});

test("#1151, la carte dit en mots l'accès de chaque destinataire lu dans Docs, et que faire si l'un n'en a pas ; une réponse Outlook, qu'ils n'ont pas été vérifiés", async () => {
  serving(true);
  const inbox = global.fetch;
  const lus: string[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const chemin = String(input);
    if (!chemin.endsWith("/acces-docs")) return inbox(input, init);
    lus.push(chemin);
    if (chemin.includes(encodeURIComponent("microsoft-365/create_draft")))
      return Response.json({ destinataires: [], incomplet: true });
    return chemin.includes(encodeURIComponent("messagerie/send_mail"))
      ? Response.json({ error: "Docs indisponible" }, { status: 500 })
      : Response.json({
          destinataires: [
            { adresse: "ines@atlas.test", acces: "confirme" },
            { adresse: "marc@atlas.test", acces: "aucun" },
            { adresse: "zoe@atlas.test", acces: "inconnu" },
          ],
          incomplet: true,
        });
  }) as unknown as typeof fetch;
  setLocale("fr");
  try {
    const view = draw(
      <>
        <InlineApproval approvalId="messagerie/create_draft" fallback={null} />
        <InlineApproval approvalId="messagerie/send_mail" fallback={null} />
        <InlineApproval
          approvalId="microsoft-365/create_draft"
          fallback={null}
        />
        <InlineApproval approvalId="tableur" fallback={null} />
      </>,
    );
    const liste = await view.findByRole("list");
    expect(
      within(liste)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "ines@atlas.test : peut ouvrir le document dans Docs",
      "marc@atlas.test : aucun accès dans Docs",
      "zoe@atlas.test : accès inconnu",
    ]);
    expect(
      view.getByText(/Refusez pour garder le document privé/),
    ).toBeTruthy();
    // Une invitation Docs en attente n'est pas un accès : la carte le dit.
    expect(
      view.getByText(/ne compte qu'après la première connexion/),
    ).toBeTruthy();
    expect(
      view.getByText(
        /Certains destinataires ou documents n'ont pas été vérifiés/,
      ),
    ).toBeTruthy();
    // La réponse Outlook n'a aucune adresse à comparer : ni liste, ni conseil, seulement la mention.
    await view.findByText(/Les destinataires n'ont pas été vérifiés/);
    expect(view.getAllByRole("list")).toHaveLength(1);
    await view.findByText(/n'a pas pu être lu dans Docs/);
    // Seules les trois cartes qui citent Docs lisent l'accès, une fois chacune.
    expect(lus.sort()).toEqual([
      `/api/approvals/${encodeURIComponent("messagerie/create_draft")}/acces-docs`,
      `/api/approvals/${encodeURIComponent("messagerie/send_mail")}/acces-docs`,
      `/api/approvals/${encodeURIComponent("microsoft-365/create_draft")}/acces-docs`,
    ]);
  } finally {
    cleanup();
    setLocale("en");
  }
});
