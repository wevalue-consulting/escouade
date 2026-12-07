// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

export const NOTION_CREATE = "notion/notion-create-pages";
export type NotionDestination =
  | { kind: "draft" | "memory" | "unknown" }
  | { kind: "page" | "database"; title: string };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** La cible est construite par le serveur. Une ancienne carte sans cette cible reste explicite. */
function destinationText(destination: unknown, fr: boolean): string {
  const { kind, title } = record(destination);
  if (kind === "memory")
    return fr ? "Dans la mémoire de Notion" : "In Notion memory";
  if (kind === "draft")
    return fr
      ? "Page privée, hors de toute page (brouillon)"
      : "Private workspace draft, outside any page";
  if (typeof title === "string" && title) {
    if (kind === "database")
      return fr ? `Dans la base « ${title} »` : `In database “${title}”`;
    if (kind === "page")
      return fr ? `Sous la page « ${title} »` : `Under page “${title}”`;
  }
  return fr ? "Destination non vérifiée" : "Destination could not be verified";
}

/** Les champs viennent de l'aperçu déjà masqué. Chaque autre propriété écrite reste consultable. */
export function notionApprovalDetails(
  args: unknown,
  destination: unknown,
  fr: boolean,
) {
  const lines = [
    { label: "Destination", value: destinationText(destination, fr) },
  ];
  function field(label: string, value: unknown) {
    if (value !== undefined)
      lines.push({
        label,
        value: typeof value === "string" ? value : JSON.stringify(value),
      });
  }
  const { pages, ...options } = record(args);
  if (Array.isArray(pages)) {
    for (const [index, page] of pages.entries()) {
      const prefix = pages.length > 1 ? `Page ${index + 1} · ` : "";
      const { properties, content, ...extra } = record(page);
      if (typeof page !== "object" || page === null || Array.isArray(page)) {
        field(`Page ${index + 1}`, page);
        continue;
      }
      for (const [name, value] of Object.entries(record(properties))) {
        const label =
          name === "title"
            ? fr
              ? "Titre"
              : "Title"
            : `${fr ? "Propriété" : "Property"} · ${name}`;
        field(prefix + label, value);
      }
      if (
        properties !== undefined &&
        Object.keys(record(properties)).length === 0
      )
        field(prefix + (fr ? "Propriétés" : "Properties"), properties);
      field(prefix + (fr ? "Contenu" : "Content"), content);
      for (const [name, value] of Object.entries(extra))
        field(`${prefix}Page · ${name}`, value);
    }
  } else field("Pages", pages);
  for (const [name, value] of Object.entries(options))
    field(`Notion · ${name}`, value);
  return lines;
}
