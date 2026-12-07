// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { MCPMock } from "@copilotkit/aimock/mcp";
import { NOTION_CREATE } from "@openbot/shared/notion-approval";
import { approvalDetails } from "@openbot/shared/tool-name";
import { approvalPreview } from "../src/approvals/types";
import { approvalFields } from "../src/delivery/opentag";
import { notionDestination } from "../src/plugins/notion-destination";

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
