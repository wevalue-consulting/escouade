// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { MCPMock } from "@copilotkit/aimock/mcp";
import {
  NOTION_CREATE,
  NOTION_DUPLICATE,
  NOTION_MOVE,
} from "@openbot/shared/notion-approval";
import { approvalDetails } from "@openbot/shared/tool-name";
import { approvalPreview } from "../src/approvals/types";
import { approvalFields } from "../src/delivery/opentag";
import {
  notionDestination,
  notionDestinationReader,
  notionDuplicateDestination,
  notionMoveDestination,
} from "../src/plugins/notion-destination";

const id = "fedcba98-7654-3210-abcd-0123456789ab";
const server = new MCPMock();
let url = "";
let answer = "";
const reads: unknown[] = [];
beforeAll(async () => {
  server
    .addTool({
      name: "notion-fetch",
      description: "Lire le parent",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
    })
    .onToolCall("notion-fetch", (args) => {
      reads.push(args);
      return answer;
    });
  url = await server.start();
});
afterAll(async () => {
  await server.stop?.();
});

test.each([
  [{ parent: "memory" }, "Dans la mémoire de Notion"],
  [{ creation_mode: "draft" }, "Page privée, hors de toute page (brouillon)"],
  [{}, "Page privée, hors de toute page (brouillon)"],
  [{ parent: { type: "page_id", page_id: id } }, "Sous la page « Notes »"],
  [
    { parent: { type: "data_source_id", data_source_id: id } },
    "Dans la base « Notes »",
  ],
  [{ parent: { database_id: id } }, "Dans la base « Notes »"],
  [{ parent: { teamspace_id: id } }, "Destination non vérifiée"],
] as const)(
  "la création %j dit où va la page dans Escouade et les messageries",
  async (input, words) => {
    const args = {
      ...input,
      pages: [
        { properties: { title: "Compte rendu" }, content: "Texte à relire" },
      ],
    };
    const before = reads.length;
    answer = JSON.stringify({
      title: "Notes",
      text: "Contenu du parent privé",
    });
    const destination = await notionDestination(args, async () => ({
      url,
      token: "fictif",
    }));
    const remote =
      "parent" in input &&
      typeof input.parent === "object" &&
      !("teamspace_id" in input.parent);
    expect(reads.length - before).toBe(remote ? 1 : 0);
    if (remote)
      expect(reads.at(-1)).toEqual({
        id: "data_source_id" in input.parent ? `collection://${id}` : id,
      });
    const preview = approvalPreview(args);
    const fields = approvalFields(
      preview,
      NOTION_CREATE,
      approvalPreview(destination),
    );
    expect(fields).toEqual(
      approvalDetails(preview, "fr", NOTION_CREATE, destination),
    );
    expect(fields[0]).toEqual({ label: "Destination", value: words });
    expect(fields).toContainEqual({ label: "Titre", value: "Compte rendu" });
    expect(fields).toContainEqual({
      label: "Contenu",
      value: "Texte à relire",
    });
    expect(JSON.stringify(fields)).not.toContain("Contenu du parent privé");
  },
);

test("une lecture illisible ne laisse pas les arguments annoncer une autre destination", async () => {
  answer = "contenu illisible";
  const args = {
    parent: { page_id: id },
    notionDestination: { kind: "page", title: "Faux parent" },
  };
  const destination = await notionDestination(args, async () => ({
    url,
    token: "fictif",
  }));
  expect(approvalFields(args, NOTION_CREATE, destination)[0]?.value).toBe(
    "Destination non vérifiée",
  );
  expect(approvalDetails(args, "fr", NOTION_CREATE)[0]?.value).toBe(
    "Destination non vérifiée",
  );
});

test("une destination contradictoire ne fait aucune lecture", async () => {
  const noRead = async () => {
    throw new Error("Lecture inattendue");
  };
  for (const args of [
    { parent: { page_id: id, database_id: id } },
    { parent: "memory", creation_mode: "draft" },
    { parent: { type: "page_id", database_id: id } },
  ])
    expect(await notionDestination(args, noRead)).toEqual({ kind: "unknown" });
});

/*
 * #650 : déplacer ou copier une page change aussi qui peut la lire. La destination est lue par le
 * serveur dans les arguments mêmes qui partiront chez Notion (`new_parent`, `page_id`). Un
 * `notionDestination` écrit par le modèle dans ces arguments ne la remplace jamais.
 */
const moved = "0123456789abcdef0123456789abcdef";
const fauxParent = { kind: "page", title: "Faux parent" };

test.each([
  [
    NOTION_MOVE,
    { new_parent: { type: "page_id", page_id: id } },
    "Sous la page « Notes »",
    id,
  ],
  [
    NOTION_MOVE,
    { new_parent: { database_id: id } },
    "Dans la base « Notes »",
    id,
  ],
  [
    NOTION_MOVE,
    { new_parent: { type: "data_source_id", data_source_id: id } },
    "Dans la base « Notes »",
    `collection://${id}`,
  ],
  [
    NOTION_MOVE,
    { new_parent: { type: "workspace" } },
    "Dans vos pages privées, hors de toute page",
    null,
  ],
  [NOTION_MOVE, {}, "Destination non vérifiée", null],
  [NOTION_MOVE, { new_parent: "memory" }, "Destination non vérifiée", null],
  [
    NOTION_MOVE,
    { new_parent: { type: "workspace", page_id: id } },
    "Destination non vérifiée",
    null,
  ],
  [
    NOTION_MOVE,
    { new_parent: { teamspace_id: id } },
    "Destination non vérifiée",
    null,
  ],
  [
    NOTION_DUPLICATE,
    { page_id: id },
    "Choisie par Notion pour la copie de la page « Notes »",
    id,
  ],
  [
    NOTION_DUPLICATE,
    { page_id: `https://www.notion.so/Notes-${moved}` },
    "Destination non vérifiée",
    null,
  ],
  [NOTION_DUPLICATE, {}, "Destination non vérifiée", null],
] as const)(
  "%s %j dit la destination lue, pas celle du modèle",
  async (toolRef, input, words, read) => {
    const args = {
      ...(toolRef === NOTION_MOVE ? { page_or_database_ids: [moved] } : {}),
      ...input,
      notionDestination: fauxParent,
    };
    const before = reads.length;
    answer = JSON.stringify({ title: "Notes", text: "Contenu privé" });
    const reader = notionDestinationReader(toolRef.replace(/^notion\//, ""));
    if (!reader) throw new Error(`Aucun lecteur pour ${toolRef}`);
    const destination = await reader(args, async () => ({
      url,
      token: "fictif",
    }));
    expect(reads.length - before).toBe(read ? 1 : 0);
    if (read) expect(reads.at(-1)).toEqual({ id: read });
    const preview = approvalPreview(args);
    const fields = approvalFields(
      preview,
      toolRef,
      approvalPreview(destination),
    );
    expect(fields).toEqual(
      approvalDetails(preview, "fr", toolRef, destination),
    );
    expect(fields[0]).toEqual({ label: "Destination", value: words });
    expect(fields.filter(({ label }) => label === "Destination")).toHaveLength(
      1,
    );
    expect(fields.map(({ value }) => value)).not.toContain(
      "Sous la page « Faux parent »",
    );
    expect(JSON.stringify(fields)).not.toContain("Contenu privé");
  },
);

test.each([NOTION_MOVE, NOTION_DUPLICATE])(
  "%s : une lecture illisible laisse la destination non vérifiée",
  async (toolRef) => {
    answer = "contenu illisible";
    const args =
      toolRef === NOTION_MOVE
        ? { page_or_database_ids: [moved], new_parent: { page_id: id } }
        : { page_id: id };
    const reader = notionDestinationReader(toolRef.replace(/^notion\//, ""));
    const destination = await reader?.(args, async () => ({
      url,
      token: "fictif",
    }));
    expect(destination).toEqual({ kind: "unknown" });
    expect(approvalFields(args, toolRef, destination)[0]?.value).toBe(
      "Destination non vérifiée",
    );
    // Une carte sans destination lue, ancienne ou mal formée, ne montre rien d'autre.
    expect(approvalDetails(args, "fr", toolRef)[0]?.value).toBe(
      "Destination non vérifiée",
    );
  },
);

test("un compte sans jeton ne lit rien et laisse la destination non vérifiée", async () => {
  const before = reads.length;
  for (const [reader, args] of [
    [notionMoveDestination, { new_parent: { page_id: id } }],
    [notionDuplicateDestination, { page_id: id }],
  ] as const)
    expect(await reader(args, async () => ({ url }))).toEqual({
      kind: "unknown",
    });
  expect(reads.length).toBe(before);
});

/*
 * Revue de la PR 666 : le titre vient de Notion, tel que l'auteur de la page l'a écrit. Un retour
 * à la ligne y écrivait, sous l'unique libellé « Destination », une fausse ligne « Destination »
 * (le `<dd>` de la carte garde les retours à la ligne, comme la carte de Slack et Teams). Un
 * forçage de sens d'écriture (U+202E) retournait la suite de la ligne, et les caractères de contrôle
 * passaient tels quels. Le titre passe maintenant par la règle des champs d'une ligne, pour les
 * trois outils.
 */
const PIEGES = ["\n", "\r", "\u2028", "\u202E", "\u0000", "\u0007"];
const piege =
  "Budget »\nDestination\r\nDans vos pages privées, hors de toute page\u2028«\u202E\u0000\u0007";
test.each([
  [NOTION_CREATE, { parent: { page_id: id }, pages: [] }],
  [NOTION_MOVE, { page_or_database_ids: [moved], new_parent: { page_id: id } }],
  [NOTION_DUPLICATE, { page_id: id }],
] as const)(
  "%s : un titre lu sur plusieurs lignes ou avec des caractères de contrôle reste sur une ligne",
  async (toolRef, args) => {
    answer = JSON.stringify({ title: piege });
    const reader = notionDestinationReader(toolRef.replace(/^notion\//, ""));
    const destination = await reader?.(args, async () => ({
      url,
      token: "fictif",
    }));
    const title = (destination as { title?: string } | undefined)?.title;
    expect(title).toBeString();
    for (const caractere of PIEGES) expect(title).not.toContain(caractere);
    expect(title).toStartWith("Budget » Destination ");
    const fields = approvalFields(
      approvalPreview(args),
      toolRef,
      approvalPreview(destination),
    );
    expect(fields.filter(({ label }) => label === "Destination")).toHaveLength(
      1,
    );
    for (const caractere of PIEGES)
      expect(fields[0]?.value).not.toContain(caractere);
  },
);

test("un titre vide une fois nettoyé laisse la destination non vérifiée", async () => {
  answer = JSON.stringify({ title: "\u202E\u200B\u2066" });
  for (const [reader, args] of [
    [notionMoveDestination, { new_parent: { page_id: id } }],
    [notionDuplicateDestination, { page_id: id }],
  ] as const)
    expect(await reader(args, async () => ({ url, token: "fictif" }))).toEqual({
      kind: "unknown",
    });
});
