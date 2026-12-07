import { useContext, useState } from "react";
import { z } from "zod";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { plural, t } from "@/lib/i18n";
import { FailedCard, UNREADABLE } from "./failed";
import { Badge, GalleryFrame } from "./frame";
import { GalleryMarkdown } from "./markdown";
import { byPosition } from "./positions";
import { GalleryStreamingContext } from "./streaming";

const TITLE = t("Tableau de données", "Data table");

export const DataTableProps = z
  .object({
    title: z.string().trim().min(1).max(120),
    caption: z.string().max(500).optional(),
    columns: z
      .array(z.string().trim().min(1).max(80))
      .min(1)
      .max(8)
      .describe("Unique column labels, in display order"),
    rows: z
      .array(
        z.object({
          cells: z
            .array(z.union([z.string().max(2000), z.number()]))
            .min(1)
            .max(8),
        }),
      )
      .max(100)
      .describe(
        "One cell per column. Use numbers for numeric sorting; strings for formatted values.",
      ),
  })
  .refine(
    (table) =>
      new Set(table.columns).size === table.columns.length &&
      table.rows.every((row) => row.cells.length === table.columns.length),
    "Column labels must be unique and every row must have one cell per column",
  );

/**
 * The table without its last row while that row is still being written.
 *
 * The table is validated whole, and a row must have one cell per column, so a row half written made
 * the whole table invalid: it dropped to "Waiting for complete table data" every time a new row
 * started, and a table whose last column is a number (held back while it arrives) never drew until
 * the call ended. Only a short LAST row, and only while the call streams, is set aside: a short row
 * anywhere else, or in a finished table, is still wrong.
 */
function withoutArrivingRow(props: Record<string, unknown>): {
  table: Record<string, unknown>;
  arriving: boolean;
} {
  const { columns, rows } = props;
  if (!Array.isArray(columns) || !Array.isArray(rows) || rows.length === 0) {
    return { table: props, arriving: false };
  }
  const last = rows.at(-1) as { cells?: unknown } | undefined;
  const cells = Array.isArray(last?.cells) ? last.cells.length : 0;
  if (cells >= columns.length) return { table: props, arriving: false };
  return { table: { ...props, rows: rows.slice(0, -1) }, arriving: true };
}

/** A real table: header buttons sort while the native row/column relationships stay intact. */
export function DataTable(props: Record<string, unknown>) {
  const [sort, setSort] = useState<{
    column: number;
    ascending: boolean;
  } | null>(null);
  const streaming = useContext(GalleryStreamingContext);
  const { table, arriving } = streaming
    ? withoutArrivingRow(props)
    : { table: props, arriving: false };
  const parsed = DataTableProps.safeParse(table);
  if (!parsed.success) {
    // Only a table still being written is waited for. Once its arguments are final, nothing more
    // is coming, and waiting would last for good.
    if (!streaming) return <FailedCard reason={UNREADABLE} title={TITLE} />;
    return (
      <GalleryFrame title={t("Tableau", "Table")}>
        <p className="text-sm text-muted-foreground">
          {t(
            "En attente des données complètes du tableau…",
            "Waiting for complete table data…",
          )}
        </p>
      </GalleryFrame>
    );
  }
  const { title, caption, columns, rows } = parsed.data;
  const ordered = rows.map((row, position) => ({ ...row, position }));
  if (sort) {
    ordered.sort((left, right) => {
      const a = left.cells[sort.column];
      const b = right.cells[sort.column];
      const order =
        typeof a === "number" && typeof b === "number"
          ? a - b
          : String(a).localeCompare(String(b), undefined, { numeric: true });
      return (
        (sort.ascending ? order : -order) || left.position - right.position
      );
    });
  }
  return (
    <GalleryFrame
      title={title}
      caption={caption}
      action={
        <Badge>
          {rows.length} {plural(rows.length, "ligne", "lignes", "row", "rows")}
        </Badge>
      }
    >
      <section
        className="overflow-x-auto rounded-lg border border-border focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={t(
          `Tableau ${title}, faites défiler pour voir plus de colonnes`,
          `${title} table, scroll for more columns`,
        )}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Overflow regions need keyboard focus to scroll in Safari; the region has an accessible name.
        tabIndex={0}
      >
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">
            {t(
              `${title}. Sélectionnez un en-tête de colonne pour trier.`,
              `${title}. Select a column heading to sort.`,
            )}
          </caption>
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              {byPosition(columns).map(({ item: column, key }, index) => (
                <th
                  key={key}
                  scope="col"
                  aria-sort={
                    sort?.column === index
                      ? sort.ascending
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                  className="border-b border-border font-medium"
                >
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-3 whitespace-nowrap px-3 py-2.5 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                    onClick={() =>
                      setSort({
                        column: index,
                        ascending:
                          sort?.column === index ? !sort.ascending : true,
                      })
                    }
                  >
                    {column}
                    <span aria-hidden="true" className="text-muted-foreground">
                      {sort?.column === index
                        ? sort.ascending
                          ? "↑"
                          : "↓"
                        : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ordered.map((row) => (
              <tr
                key={row.position}
                className="even:bg-muted/20 hover:bg-muted/40"
              >
                {byPosition(columns).map(({ key }, index) => (
                  <td
                    key={key}
                    className={`min-w-24 max-w-xs break-words px-3 py-2.5 align-top ${typeof row.cells[index] === "number" ? "text-right tabular-nums" : ""}`}
                  >
                    {row.cells[index] === "" ? (
                      <>
                        <span
                          className="text-muted-foreground"
                          aria-hidden="true"
                        >
                          —
                        </span>
                        <span className="sr-only">{t("Vide", "Empty")}</span>
                      </>
                    ) : typeof row.cells[index] === "string" ? (
                      <GalleryMarkdown>{row.cells[index]}</GalleryMarkdown>
                    ) : (
                      row.cells[index]
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {arriving ? (
              // The row still being written, holding its place rather than the whole table waiting.
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-3 py-2.5 text-muted-foreground"
                >
                  <span aria-hidden="true">…</span>
                </td>
              </tr>
            ) : null}
            {rows.length === 0 && !arriving && (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-3 py-8 text-center text-muted-foreground"
                >
                  {t("Aucune ligne à afficher.", "No rows to show.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      {rows.length > 1 && (
        <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
          {sort
            ? t(
                `Trié par ${columns[sort.column]}, ${sort.ascending ? "croissant" : "décroissant"}.`,
                `Sorted by ${columns[sort.column]}, ${sort.ascending ? "ascending" : "descending"}.`,
              )
            : t(
                "Sélectionnez un en-tête de colonne pour trier.",
                "Select a column heading to sort.",
              )}
        </p>
      )}
    </GalleryFrame>
  );
}

export const GALLERY: GalleryComponent[] = [
  {
    name: "showTable",
    title: TITLE,
    kind: "card",
    summary: t(
      "Montre un tableau triable par colonne, pour comparer des éléments côte à côte.",
      "Shows a table you can sort by any column, for comparing records side by side.",
    ),
    description:
      "Show a sortable table to compare records, plans, or other structured facts. Use when there are enough rows or fields that a Markdown list would be hard to compare. Supply up to eight columns and 100 rows, with exactly one cell per column. Use numbers for quantities so sorting is numeric. Show only data you have; do not invent rows.",
    parameters: DataTableProps,
    Component: DataTable,
    confirmation: "The sortable table is now on screen for the person.",
    // Escouade (#197) : en français, un exemple d'administration (spec 11, question 2).
    preview: {
      title: t("Charge des services", "Team capacity"),
      caption: t(
        "Trois services, une même échéance. Heures disponibles cette semaine.",
        "Three teams, one shared launch. Hours available this week.",
      ),
      columns: [
        t("Service", "Team"),
        t("Heures disponibles", "Available hours"),
        t("Priorité", "Focus"),
      ],
      rows: [
        {
          cells: [
            t("Urbanisme", "Product"),
            24,
            t("Permis en attente", "Customer onboarding"),
          ],
        },
        {
          cells: [
            t("État civil", "Engineering"),
            72,
            t("Élections", "Release readiness"),
          ],
        },
        {
          cells: [
            t("Communication", "Design"),
            18,
            t("Bulletin municipal", "Workspace polish"),
          ],
        },
      ],
    },
  },
];
