import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auditActionWords, auditEventWords } from "@openbot/shared/audit-words";
import { createApp } from "../src/app";
import {
  AUDIT_EXPORT_COLUMNS,
  type AuditEvent,
  type AuditEventInput,
  type AuditEventQuery,
  type AuditExportSummary,
  type AuditReader,
  type AuditStore,
  auditEventsToCsv,
  auditExportStream,
} from "../src/audit";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * CSV export for the admin audit trail.
 *
 * Admin > Audit was the only read surface, so a review that needed evidence — a compliance
 * pull, an incident timeline — had nowhere to take it. `?format=csv` answers the same
 * filtered query as the JSON list as RFC 4180 CSV.
 *
 * Escouade (#549) : sans plafond, en flux, et l'empreinte SHA-256 du fichier écrite au registre.
 */

const config = loadConfig({ ...testEnvironment() });

const adminAuth = {
  handler: () => new Response(null, { status: 204 }),
  api: {
    getSession: async () => ({
      user: { id: "admin", email: "admin@openbot.test" },
    }),
  },
};

const event = (overrides: Partial<AuditEvent> = {}): AuditEvent => ({
  id: "6f1b7f28-6b2d-4d1b-9a2a-1c0b4b2c8a11",
  actorUserId: "user-1",
  initiatorKind: "person",
  initiatorId: null,
  eventType: "computer.action_allowed",
  targetType: "computer",
  targetId: null,
  payload: { action: "computer_click", bot: "bot-1" },
  createdAt: "2026-08-13T12:00:00.000Z",
  ...overrides,
});

const readerOf = (pages: { events: AuditEvent[]; nextCursor?: string }[]) => {
  const seen: AuditEventQuery[] = [];
  let call = 0;
  const reader: AuditReader = {
    list: async (query) => {
      seen.push(query);
      const page = pages[Math.min(call, pages.length - 1)];
      call += 1;
      return page;
    },
  };
  return { reader, seen };
};

const appWith = (reader: AuditReader, store?: AuditStore) =>
  createApp(
    config,
    adminAuth,
    { rolesForUser: async () => ["admin"] },
    reader,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    store,
  );

const storeOf = () => {
  const recorded: AuditEventInput[] = [];
  const store: AuditStore = {
    insert: async (input) => {
      recorded.push(input);
    },
  };
  return { store, recorded };
};

describe("auditEventsToCsv", () => {
  // Text people and Bots control opens in a spreadsheet as text, never as a formula.
  test("a cell a spreadsheet would run as a formula is neutralised", () => {
    const csv = auditEventsToCsv([
      event({
        targetId: '=HYPERLINK("https://example.test","x")',
        actorUserId: "@admin",
        payload: { bot: "+cmd", decision: { allowed: true, rule: "-1+1" } },
      }),
    ]);
    const row = csv.split("\n")[1] as string;
    expect(row).toContain(`"'=HYPERLINK(""https://example.test"",""x"")"`);
    expect(row).toContain(",'@admin,");
    expect(row).toContain(",'-1+1,'+cmd,");
    // What the trail writes itself is left alone: the ID, the time and the JSON payload.
    expect(row.startsWith("6f1b7f28-")).toBe(true);
    expect(row).toContain(",2026-08-13T12:00:00.000Z,");
  });

  test("an empty trail is a header, so an empty export still opens as a table", () => {
    expect(auditEventsToCsv([])).toBe(`${AUDIT_EXPORT_COLUMNS.join(",")}\n`);
  });

  test("one row carries the filterable columns plus the redacted payload as JSON", () => {
    const csv = auditEventsToCsv([
      event({
        payload: {
          bot: "bot-1",
          decision: { allowed: false, rule: "deny-outside-hours" },
        },
      }),
    ]);
    const [header, row] = csv.trim().split("\n");
    expect(header).toBe(AUDIT_EXPORT_COLUMNS.join(","));
    expect(row).toContain("computer.action_allowed");
    expect(row).toContain("bot-1");
    expect(row).toContain("false");
    expect(row).toContain("deny-outside-hours");
  });

  test("commas, quotes and newlines are quoted rather than split into columns", () => {
    const csv = auditEventsToCsv([
      event({
        eventType: 'weird,"type"',
        targetId: "line1\nline2",
        payload: { note: 'say "hi", then go' },
      }),
    ]);
    const [, row = ""] = csv.trim().split("\n");
    // The row is still one line per field-join: embedded newline is inside quotes.
    expect(row).toContain('"weird,""type"""');
    expect(csv).toContain('"line1\nline2"');
    // The payload travels as one JSON column, CSV-quoted: quotes doubled, JSON's own
    // backslash-escapes intact. Assert the shape rather than the full escape stack.
    expect(csv).toContain('"{""note""');
    expect(csv).toContain("hi");
  });

  /*
   * Escouade (#189) : la colonne Action se lit en français dans l'interface, l'export garde les noms
   * enregistrés, ceux qu'un collecteur et la recherche connaissent, et aucun des mots de la colonne,
   * dans aucune langue.
   */
  test("keeps the stored names, never the What column's words in either language", () => {
    const csv = auditEventsToCsv([
      event({ payload: { action: "computer_write_file", bot: "bot-1" } }),
      event({
        eventType: "bot.team_lead_marked",
        targetType: "agent",
        targetId: "bot-1",
        payload: {},
      }),
    ]);
    const [, first = "", second = ""] = csv.trim().split("\n");
    expect(first.split(",")[2]).toBe("computer.action_allowed");
    expect(first).toContain("computer_write_file");
    expect(second.split(",")[2]).toBe("bot.team_lead_marked");
    for (const language of ["en", "fr"] as const)
      for (const words of [
        auditEventWords("computer.action_allowed", language),
        auditActionWords("computer_write_file", language),
        auditEventWords("bot.team_lead_marked", language),
      ])
        expect(csv).not.toContain(words);
  });

  test("a missing decision or bot leaves its column empty instead of guessing", () => {
    const [, row = ""] = auditEventsToCsv([event({ payload: {} })])
      .trim()
      .split("\n");
    const cells = row.split(",");
    // decisionAllowed, decisionRule, bot are columns 9-11 of 12.
    expect(cells.slice(8, 11)).toEqual(["", "", ""]);
  });
});

/*
 * Escouade (#549) : l'export d'une période entière, en flux, sans plafond, et l'empreinte du
 * fichier au registre.
 */
const sha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** `count` événements, en pages de `pageSize`, avec des identifiants distincts. */
const pagedReader = (count: number, pageSize: number) => {
  const all = Array.from({ length: count }, (_, index) =>
    event({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    }),
  );
  const seen: AuditEventQuery[] = [];
  const reader: AuditReader = {
    list: async (query) => {
      seen.push(query);
      const start = query.cursor ? Number(query.cursor) : 0;
      const end = start + (query.limit ?? pageSize);
      return {
        events: all.slice(start, end),
        ...(end < all.length ? { nextCursor: String(end) } : {}),
      };
    },
  };
  return { reader, seen, all };
};

const ended = () => {
  const summaries: AuditExportSummary[] = [];
  return {
    summaries,
    onEnd: async (summary: AuditExportSummary) => {
      summaries.push(summary);
    },
  };
};

describe("auditExportStream", () => {
  test("walks every matching page and drops the list's own paging", async () => {
    const { reader, seen } = readerOf([
      { events: [event()], nextCursor: "page-2" },
      { events: [event({ id: "second" })] },
    ]);
    const base: AuditEventQuery = {
      limit: 1,
      cursor: "stale-bookmark",
      eventType: "computer.action_allowed",
    };
    const { onEnd } = ended();
    const text = await new Response(
      auditExportStream(reader, base, { onEnd, pageSize: 1 }),
    ).text();
    const ids = text
      .trim()
      .split("\n")
      .slice(1)
      .map((row) => row.split(",")[0]);
    expect(ids).toEqual(["6f1b7f28-6b2d-4d1b-9a2a-1c0b4b2c8a11", "second"]);
    // Filters travel; the JSON list's cursor/limit do not.
    const [first, second] = seen;
    if (!first || !second) throw new Error("two pages were not read");
    expect(first.eventType).toBe("computer.action_allowed");
    expect(first.limit).toBe(1);
    expect(first.cursor).toBeUndefined();
    expect(second.cursor).toBe("page-2");
  });

  test("a period of more than 5,000 rows comes out whole, with no cap", async () => {
    const { reader, all } = pagedReader(12_345, 500);
    const { summaries, onEnd } = ended();
    const bytes = new Uint8Array(
      await new Response(
        auditExportStream(reader, { limit: 50 }, { onEnd }),
      ).arrayBuffer(),
    );
    const text = new TextDecoder().decode(bytes);
    // Byte for byte the file the capped export wrote for a short trail.
    expect(text).toBe(auditEventsToCsv(all));
    expect(text.trim().split("\n")).toHaveLength(12_345 + 1);
    expect(summaries).toEqual([
      {
        complete: true,
        rows: 12_345,
        bytes: bytes.byteLength,
        sha256: sha256(bytes),
      },
    ]);
  });

  test("the fingerprint is the one sha256sum prints for the file, accents included", async () => {
    const { reader } = readerOf([
      { events: [event({ payload: { note: "Clé « révoquée » ✓" } })] },
    ]);
    const { summaries, onEnd } = ended();
    const text = await new Response(
      auditExportStream(reader, { limit: 50 }, { onEnd }),
    ).text();
    const summary = summaries[0];
    expect(summary?.complete).toBe(true);
    expect(summary && "sha256" in summary ? summary.sha256 : "").toBe(
      sha256(new TextEncoder().encode(text)),
    );
    expect(summary?.bytes).toBe(new TextEncoder().encode(text).byteLength);
    expect(summary?.bytes).toBeGreaterThan(text.length);
  });

  test("an empty period is the header alone, and still a complete export", async () => {
    const { reader } = readerOf([{ events: [] }]);
    const { summaries, onEnd } = ended();
    const text = await new Response(
      auditExportStream(reader, { limit: 50 }, { onEnd }),
    ).text();
    expect(text).toBe(`${AUDIT_EXPORT_COLUMNS.join(",")}\n`);
    expect(summaries).toEqual([
      {
        complete: true,
        rows: 0,
        bytes: text.length,
        sha256: sha256(text),
      },
    ]);
  });

  test("reads a page only when the previous one has been taken, so memory stays bounded", async () => {
    const { reader, seen } = pagedReader(10_000, 500);
    const { onEnd } = ended();
    const stream = auditExportStream(
      reader,
      { limit: 50 },
      { onEnd, pageSize: 500 },
    );
    const chunks = stream.getReader();
    // The header, then one page per read: never the whole period ahead of the client.
    await chunks.read();
    await chunks.read();
    await chunks.read();
    await Bun.sleep(20);
    expect(seen.length).toBeLessThanOrEqual(3);
    await chunks.cancel();
  });

  test("a client that leaves part way is on the trail as an incomplete export, without a fingerprint", async () => {
    const { reader } = pagedReader(10_000, 500);
    const { summaries, onEnd } = ended();
    const chunks = auditExportStream(
      reader,
      { limit: 50 },
      { onEnd },
    ).getReader();
    await chunks.read();
    await chunks.read();
    await chunks.cancel();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({ complete: false });
    expect(summaries[0]?.rows).toBeGreaterThan(0);
    expect(summaries[0]?.rows).toBeLessThan(10_000);
    expect(summaries[0]).not.toHaveProperty("sha256");
  });

  test("a database error part way ends the file in error and is on the trail as incomplete", async () => {
    let call = 0;
    const reader: AuditReader = {
      list: async () => {
        call += 1;
        if (call === 2) throw new Error("connexion perdue");
        return { events: [event()], nextCursor: "next" };
      },
    };
    const { summaries, onEnd } = ended();
    await expect(
      new Response(auditExportStream(reader, { limit: 50 }, { onEnd })).text(),
    ).rejects.toThrow("connexion perdue");
    expect(summaries).toEqual([
      expect.objectContaining({ complete: false, rows: 1 }),
    ]);
  });

  test("a file whose end cannot be written to the trail ends in error, not as a complete file", async () => {
    const { reader } = readerOf([{ events: [event()] }]);
    const errors: string[] = [];
    const realError = console.error;
    console.error = (line: string) => errors.push(line);
    try {
      await expect(
        new Response(
          auditExportStream(
            reader,
            { limit: 50 },
            {
              onEnd: async () => {
                throw new Error("registre indisponible");
              },
            },
          ),
        ).text(),
      ).rejects.toThrow("registre indisponible");
    } finally {
      console.error = realError;
    }
    expect(errors.join("\n")).toContain("audit-export-non-inscrit");
  });
});

describe("GET /api/admin/audit-events?format=csv", () => {
  test("answers CSV with a download disposition for the same filtered query", async () => {
    const { reader, seen } = readerOf([
      { events: [event()], nextCursor: undefined },
    ]);
    const response = await appWith(reader).request(
      "http://openbot.local/api/admin/audit-events?format=csv&eventType=computer.action_allowed",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("content-disposition")).toContain(
      "registre-audit-",
    );
    expect(await response.text()).toContain("computer.action_allowed");
    expect(seen[0]?.eventType).toBe("computer.action_allowed");
  });

  test("a period of more than 5,000 rows downloads whole, with no cap and no truncation header", async () => {
    const { reader, all } = pagedReader(6_001, 500);
    const response = await appWith(reader).request(
      "http://openbot.local/api/admin/audit-events?format=csv",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-audit-export-truncated")).toBeNull();
    expect(await response.text()).toBe(auditEventsToCsv(all));
  });

  test("taking the trail out is itself on the trail: who and which filter first, then how much and its fingerprint", async () => {
    const { reader } = readerOf([{ events: [event(), event()] }]);
    const { store, recorded } = storeOf();
    const response = await appWith(reader, store).request(
      "http://openbot.local/api/admin/audit-events?format=csv&eventType=computer.action_allowed&limit=5",
    );
    // Written before the first byte leaves: an export the trail cannot record does not start.
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      eventType: "audit.export_started",
      targetType: "audit_trail",
      actorUserId: "admin",
      payload: {
        format: "csv",
        filters: { eventType: "computer.action_allowed" },
      },
    });
    const file = new Uint8Array(await response.arrayBuffer());
    expect(recorded).toHaveLength(2);
    expect(recorded[1]).toMatchObject({
      eventType: "audit.exported",
      targetType: "audit_trail",
      actorUserId: "admin",
      payload: {
        format: "csv",
        complete: true,
        rows: 2,
        bytes: file.byteLength,
        sha256: sha256(file),
        filters: { eventType: "computer.action_allowed" },
      },
    });
    // Paging belongs to the table, not the export, so it is not part of what was taken.
    for (const row of recorded)
      expect(
        (row.payload as { filters?: Record<string, unknown> } | undefined)
          ?.filters,
      ).not.toHaveProperty("limit");

    // Reading the table is not an export.
    await appWith(reader, store).request(
      "http://openbot.local/api/admin/audit-events",
    );
    expect(recorded).toHaveLength(2);
  });

  test("an export the trail cannot record does not start", async () => {
    const { reader, seen } = readerOf([{ events: [event()] }]);
    const store: AuditStore = {
      insert: async () => {
        throw new Error("registre indisponible");
      },
    };
    const response = await appWith(reader, store).request(
      "http://openbot.local/api/admin/audit-events?format=csv",
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type") ?? "").not.toContain(
      "text/csv",
    );
    expect(seen).toHaveLength(0);
  });

  test("an unknown format is a 400 naming the parameter", async () => {
    const { reader } = readerOf([{ events: [] }]);
    const response = await appWith(reader).request(
      "http://openbot.local/api/admin/audit-events?format=xlsx",
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: 'Query parameter "format" must be "json" or "csv".',
    });
  });

  test("a bad date filter is still a 400 on the export path, not a downloaded error", async () => {
    const { reader } = readerOf([{ events: [] }]);
    const response = await appWith(reader).request(
      "http://openbot.local/api/admin/audit-events?format=csv&from=not-a-date",
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  test("the JSON list is unchanged when no format is asked for", async () => {
    const { reader } = readerOf([{ events: [event()] }]);
    const response = await appWith(reader).request(
      "http://openbot.local/api/admin/audit-events?eventType=computer.action_allowed",
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { events: AuditEvent[] };
    expect(body.events).toHaveLength(1);
  });
});
