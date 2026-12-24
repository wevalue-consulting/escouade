import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { accessFor } from "../src/plugins/access";
import { catalogueEntry } from "../src/plugins/catalogue";
import { callTool, listTools } from "../src/plugins/google-drive-rest";
import { docx, wp, xlsx, xrow } from "./fixtures/office";
import {
  MAX_RESULT_CHARS,
  type McpTool,
  callTool as mcpCallTool,
} from "../src/plugins/mcp";
import { transportFor } from "../src/plugins/transport";
import { vendorAnswer } from "../src/plugins/tools";
import { markUntrusted } from "../src/untrusted-content";
import {
  compteDe,
  lectureDe,
  liensDe,
  liensWeb,
  NOEUDS_INTERDITS,
  PIEGE,
  PIEGES_DE_LIEN,
} from "./support/liens-markdown";
import {
  CONNEXION_COUPEE,
  CONNEXION_COUPEE_LUE,
  erreurDeFetch,
  HOTE_DU_FOURNISSEUR,
  HOTE_INTROUVABLE,
  MESSAGE_PIEGE,
  MESSAGE_PIEGE_LU,
  MESSAGES_A_ADRESSE,
  MORCEAUX_D_ADRESSE_RESEAU,
  piegeAvecAdresse,
} from "./support/erreurs-reseau";

/**
 * The Drive REST adapter, asserted without Google.
 *
 * `fetch` is replaced rather than a server started, because what is under test is the translation:
 * which URL a tool becomes, what a refusal reads as, and that an empty listing says so in words.
 * None of that needs a network, and all of it is what breaks when Drive's shapes are misremembered.
 */

const connection = {
  url: "https://www.googleapis.com/drive/v3",
  token: "test-token",
};

const ordinateur = {
  actorId: "alice",
  saveFileToComputer: async (name: string, bytes: Uint8Array) => ({
    path: `/workspace/${name}`,
    size: bytes.byteLength,
    sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
  }),
};

const realFetch = globalThis.fetch;

/**
 * Anything this file did not stub is an escape, and an escape fails the test that let it out.
 *
 * Ordering used to matter here: a test awaited `listTools` before installing its stub, and got away
 * with it only because this adapter's list happens to be a local constant. Reordering that one call
 * fixes it once; a call made before its stub would go out to Google again the moment any of these
 * functions grows a request. So `fetch` is armed to refuse instead, before every test.
 *
 * Refusing is not enough on its own — the adapter catches its own transport errors and reports them
 * as a sentence, which would turn an escape into a plausible-looking failure message. The escapes
 * are therefore recorded and the ledger asserted empty afterwards, so one is named as what it is
 * rather than read as Drive being unreachable.
 */
let escapedToNetwork: string[] = [];

beforeEach(() => {
  escapedToNetwork = [];
  // Annotated as answering, though it never does: a function that only throws infers as returning
  // `never`, which does not overlap `fetch` enough for the cast the stub below makes freely.
  globalThis.fetch = (async (input: string | URL): Promise<Response> => {
    escapedToNetwork.push(String(input));
    throw new Error(`unstubbed fetch escaped to the network: ${String(input)}`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  expect(escapedToNetwork).toEqual([]);
});

/** Records what was requested and answers with a fixed body. */
function stubFetch(
  body: unknown,
  init: { status?: number; text?: string } = {},
) {
  const calls: { url: string; authorization: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL, options?: RequestInit) => {
    calls.push({
      url: String(input),
      authorization: new Headers(options?.headers).get("authorization") ?? null,
    });
    const payload = init.text ?? JSON.stringify(body);
    return new Response(payload, {
      status: init.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

/**
 * Arguments a tool will accept, read off the tool's own schema rather than written out here.
 *
 * A tool added to the adapter with a required argument this file has never heard of still gets
 * called with one, so the coverage below cannot quietly stop covering it.
 */
function argsFor(tool: McpTool): Record<string, unknown> {
  const required: unknown[] = Array.isArray(tool.inputSchema.required)
    ? tool.inputSchema.required
    : [];
  return Object.fromEntries(required.map((name) => [String(name), "given"]));
}

/**
 * A body that answers every advertised tool: a listing for the searches, a text file for the reads.
 */
const anyToolsBody = {
  files: [],
  id: "given",
  name: "notes.txt",
  mimeType: "text/plain",
};

describe("the adapter is the transport the catalogue asks for", () => {
  test("the Drive entry resolves to this adapter, not to MCP", () => {
    const entry = catalogueEntry("google-drive");
    expect(entry?.transport).toBe("google-drive-rest");
    // Identity, not shape: proves the registry wired this module rather than something MCP-shaped.
    expect(
      transportFor(
        accessFor(
          {
            provenance: "first-party",
            url: "https://www.googleapis.com",
            authScheme: null,
          },
          entry,
        ).transport,
      ).callTool,
    ).toBe(callTool);
  });

  test("a server with no catalogue entry falls back to MCP", () => {
    // A custom server an administrator added by URL is somebody else's MCP endpoint by definition.
    // Composed through `accessFor`, which is where the absent-entry fallback now lives — and asserted
    // as MCP rather than as "not Drive", which any wrongly resolved kind would also satisfy.
    expect(
      transportFor(
        accessFor(
          {
            provenance: "custom",
            url: "https://mcp.example.com/mcp",
            authScheme: null,
          },
          null,
        ).transport,
      ).callTool,
    ).toBe(mcpCallTool);
  });

  test("every advertised tool is one the dispatcher handles", async () => {
    // Stubbed before the first call of any kind, so nothing here depends on `listTools` staying
    // local; the guard above turns a reintroduction of that order into a named failure.
    stubFetch(anyToolsBody);
    const tools = await listTools(connection);
    expect(tools.length).toBeGreaterThan(0);

    for (const tool of tools) {
      /*
       * Called with what the tool asks for, and asserted on what a handled tool DOES: it reaches
       * Drive and answers. The dispatcher's fallthrough is the failure being excluded, and it is
       * excluded by never making a request — which stays true however that refusal is worded, and
       * which a reworded, mistyped or entirely different error cannot satisfy.
       */
      const calls = stubFetch(anyToolsBody);
      const result = await callTool(
        { ...connection, ...ordinateur },
        tool.name,
        argsFor(tool),
      );
      expect(calls.length).toBeGreaterThan(0);
      expect(result.isError).toBe(false);
    }
  });

  test("a tool the dispatcher does not implement is refused without a request", async () => {
    // The other half of the pair: the fallthrough exists, and is what a tool NOT in the list gets.
    const calls = stubFetch(anyToolsBody);
    const result = await callTool(connection, "delete_everything", {});

    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

/*
 * Drive is `user-oauth`, so the store refuses a call with nobody's credential long before this
 * module is reached and the adapter's own check is the second lock. It is asserted anyway: it is
 * the difference between a sentence saying so and a request to Google carrying `Bearer undefined`,
 * which Drive answers with a 401 whose meaning is a great deal less obvious.
 */
describe("a call with no credential never leaves the process", () => {
  const withoutToken = { url: connection.url, ...ordinateur };

  test("every advertised tool refuses, and none of them requests anything", async () => {
    stubFetch(anyToolsBody);
    const tools = await listTools(withoutToken);
    expect(tools.length).toBeGreaterThan(0);

    for (const tool of tools) {
      const calls = stubFetch(anyToolsBody);
      const result = await callTool(withoutToken, tool.name, argsFor(tool));
      // Silence first, and asserted as silence rather than as wording: nothing was requested, so
      // no `Bearer undefined` went to Google to come back as a 401 about the wrong thing.
      expect(calls).toHaveLength(0);
      expect(result.isError).toBe(true);
    }
  });

  test("listing what the adapter offers asks nobody, so it needs nothing", async () => {
    /*
     * Two properties in one call, and the second is why this test is left unstubbed. The gate that
     * once stood here made connecting Drive a four-stop journey, so a tokenless listing has to
     * answer in full — and the reason it can is that it asks nobody, which the armed `fetch` above
     * is what proves. A `listTools` that grew a request would fail here by name.
     */
    expect(await listTools(withoutToken)).toEqual(await listTools(connection));
    expect(escapedToNetwork).toEqual([]);
  });
});

describe("a search becomes the right Drive request", () => {
  test("the query is sent as a Drive q clause, with the caller's token", async () => {
    const calls = stubFetch({ files: [] });
    await callTool(connection, "search_files", { query: "roadmap" });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(
      "https://www.googleapis.com/drive/v3/files",
    );
    expect(url.searchParams.get("q")).toBe(
      "(name contains 'roadmap' or fullText contains 'roadmap') and trashed = false",
    );
    expect(calls[0].authorization).toBe("Bearer test-token");
  });

  /*
   * THE INJECTION CASE. Drive's `q` syntax delimits with single quotes, so an apostrophe in a search
   * term would close the clause early — turning a search for somebody's file into a different query
   * than the one asked for, or a syntax error. Escaped, a term is only ever a term.
   */
  test("an apostrophe in the query cannot break out of the clause", async () => {
    const calls = stubFetch({ files: [] });
    await callTool(connection, "search_files", { query: "don't ship" });

    const q = new URL(calls[0].url).searchParams.get("q");
    expect(q).toBe(
      "(name contains 'don\\'t ship' or fullText contains 'don\\'t ship') and trashed = false",
    );
  });

  /*
   * `files.list` returns trashed files unless the query excludes them, so a document somebody had
   * thrown away came back as a recent file, or as a match above, with nothing in its line to say it
   * was in the trash. Both listings ask Drive to leave the trash out.
   */
  test("recent files are ordered by Drive, and filtered only by the trash", async () => {
    const calls = stubFetch({ files: [] });
    await callTool(connection, "list_recent_files", {});

    const url = new URL(calls[0].url);
    expect(url.searchParams.get("orderBy")).toBe("modifiedTime desc");
    expect(url.searchParams.get("q")).toBe("trashed = false");
  });

  test("a search with nothing to search for is refused before the network", async () => {
    const calls = stubFetch({ files: [] });
    const result = await callTool(connection, "search_files", {});

    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("what a model is told", () => {
  test("a match is named, with the id it needs to read it", async () => {
    stubFetch({
      files: [
        {
          id: "abc123",
          name: "Roadmap",
          mimeType: "application/vnd.google-apps.document",
          modifiedTime: "2026-08-21T10:00:00Z",
          webViewLink: "https://docs.google.com/document/d/abc123",
        },
      ],
    });

    const result = await callTool(connection, "search_files", {
      query: "roadmap",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Roadmap");
    // Every other tool here takes an id, so a result without one is a dead end.
    expect(result.text).toContain("abc123");
    expect(result.text).toContain("https://docs.google.com/document/d/abc123");
  });

  /*
   * The empty case, stated in words rather than returned as an empty string. An empty result reads to
   * a model as "the tool had nothing to say" and gets filled in from memory, which for a knowledge
   * connector is the exact failure the whole lane exists to prevent.
   */
  test("nothing found says so, and is not an error", async () => {
    stubFetch({ files: [] });
    const result = await callTool(connection, "search_files", {
      query: "nothing matches this",
    });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("Nothing was found");
  });

  test("Google's own refusal is passed through, not replaced", async () => {
    stubFetch(
      {},
      {
        status: 403,
        text: JSON.stringify({
          error: { message: "Google Drive API has not been used in project 1" },
        }),
      },
    );

    const result = await callTool(connection, "search_files", { query: "x" });
    expect(result.isError).toBe(true);
    // The sentence naming what to fix, which is the whole reason the body is kept.
    expect(result.text).toContain("has not been used in project 1");
    expect(result.text).toContain("403");
  });
});

describe("reading a file asks Drive what it is first", () => {
  test("a Google Doc is exported as text, never downloaded", async () => {
    const calls = stubFetch({
      id: "doc1",
      name: "Notes",
      mimeType: "application/vnd.google-apps.document",
    });

    await callTool(connection, "read_file_content", { fileId: "doc1" });

    expect(calls).toHaveLength(2);
    // `alt=media` refuses an editor file outright, so the export path is not an optimisation.
    expect(calls[1].url).toContain("/files/doc1/export");
    expect(new URL(calls[1].url).searchParams.get("mimeType")).toBe(
      "text/plain",
    );
  });

  test("an ordinary text file is downloaded", async () => {
    const calls = stubFetch({
      id: "txt1",
      name: "notes.txt",
      mimeType: "text/plain",
    });

    await callTool(connection, "read_file_content", { fileId: "txt1" });

    expect(new URL(calls[1].url).searchParams.get("alt")).toBe("media");
    expect(calls[1].url).not.toContain("/export");
  });

  /*
   * A PDF is declined by name rather than decoded and hoped for.
   *
   * `response.text()` on binary produces thousands of replacement characters, and that goes straight
   * into a model's context: it costs the tokens of the real document, says nothing, and looks enough
   * like content that the model will try to summarise it. The assertion that matters is the second
   * one — the download is never even attempted, so the bytes never exist to be mangled.
   */
  test("a binary file is declined instead of being read as text", async () => {
    const calls = stubFetch({
      id: "pdf1",
      name: "Contract.pdf",
      mimeType: "application/pdf",
    });

    const result = await callTool(connection, "read_file_content", {
      fileId: "pdf1",
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("application/pdf");
    // One call: the metadata lookup. No download followed it.
    expect(calls).toHaveLength(1);
  });

  /*
   * A type Google never defined is declined like any other unreadable one.
   *
   * Whoever uploaded the file chose the type string, so the export table is asked a question by
   * somebody outside this deployment. Looked up in a plain object, `toString` is answered with
   * `Object.prototype.toString` — truthy, so the file is treated as an exportable editor format:
   * the refusal above is skipped and `?mimeType=function toString() { [native code] }` is sent to
   * Google in its place.
   */
  test("a made-up type borrowed from Object.prototype is not an exportable format", async () => {
    for (const mimeType of ["toString", "constructor", "valueOf"]) {
      const calls = stubFetch({ id: "odd1", name: "Odd", mimeType });

      const result = await callTool(connection, "read_file_content", {
        fileId: "odd1",
      });

      expect(result.isError).toBe(true);
      expect(result.text).toContain(mimeType);
      // One call: the metadata lookup. No export followed it.
      expect(calls).toHaveLength(1);
    }
  });
});

/*
 * Drive's search and recent lists return shortcuts as ordinary hits. Reading one by that id used
 * to be refused as a binary `application/vnd.google-apps.shortcut`, so a document the person could
 * open — and that search had just named — could not be read.
 */
describe("a shortcut is read as the file it points at", () => {
  test("a shortcut to a Google Doc is exported from the target", async () => {
    const calls: string[] = [];
    let served = 0;
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      served += 1;
      if (served === 1) {
        return new Response(
          JSON.stringify({
            id: "shortcut1",
            name: "Notes",
            mimeType: "application/vnd.google-apps.shortcut",
            shortcutDetails: {
              targetId: "doc1",
              targetMimeType: "application/vnd.google-apps.document",
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (served === 2) {
        return new Response(
          JSON.stringify({
            id: "doc1",
            name: "Notes",
            mimeType: "application/vnd.google-apps.document",
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response("the document body", {
        headers: { "content-type": "text/plain" },
      });
    }) as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "shortcut1",
    });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("the document body");
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain("/files/doc1?");
    expect(calls[2]).toContain("/files/doc1/export");
    expect(calls[2]).not.toContain("/files/shortcut1/");
  });

  test("a shortcut to a text file is downloaded from the target", async () => {
    const calls: string[] = [];
    let served = 0;
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      served += 1;
      if (served === 1) {
        return new Response(
          JSON.stringify({
            id: "shortcut2",
            name: "notes.txt",
            mimeType: "application/vnd.google-apps.shortcut",
            shortcutDetails: {
              targetId: "txt1",
              targetMimeType: "text/plain",
            },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      if (served === 2) {
        return new Response(
          JSON.stringify({
            id: "txt1",
            name: "notes.txt",
            mimeType: "text/plain",
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response("plain notes", {
        headers: { "content-type": "text/plain" },
      });
    }) as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "shortcut2",
    });

    expect(result.isError).toBe(false);
    expect(result.text).toContain("plain notes");
    expect(new URL(calls[2]).searchParams.get("alt")).toBe("media");
    expect(calls[2]).toContain("/files/txt1?");
    expect(calls[2]).not.toContain("/export");
  });

  test("a shortcut that names no file is refused without a second request", async () => {
    const calls = stubFetch({
      id: "shortcut3",
      name: "Broken",
      mimeType: "application/vnd.google-apps.shortcut",
      shortcutDetails: {},
    });

    const result = await callTool(connection, "read_file_content", {
      fileId: "shortcut3",
    });

    expect(result.isError).toBe(true);
    expect(result.text.toLowerCase()).toContain("shortcut");
    expect(calls).toHaveLength(1);
  });

  test("a shortcut to a PDF is declined as a PDF, and the PDF is not downloaded", async () => {
    const calls: string[] = [];
    let served = 0;
    globalThis.fetch = (async (input: string | URL) => {
      calls.push(String(input));
      served += 1;
      return new Response(
        JSON.stringify(
          served === 1
            ? {
                id: "shortcut4",
                name: "Contract",
                mimeType: "application/vnd.google-apps.shortcut",
                shortcutDetails: {
                  targetId: "pdf1",
                  targetMimeType: "application/pdf",
                },
              }
            : {
                id: "pdf1",
                name: "Contract.pdf",
                mimeType: "application/pdf",
              },
        ),
        { headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "shortcut4",
    });

    expect(result.isError).toBe(true);
    expect(result.text).toContain("application/pdf");
    expect(calls).toHaveLength(2);
  });
});

describe("reading a file asks Drive what it is first", () => {
  test("a file id is required, and no request is made without one", async () => {
    const calls = stubFetch({});
    const result = await callTool(connection, "read_file_content", {});

    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  test("a file too long for one result is cut between characters, never through one", async () => {
    // The name and a blank line lead the result, so the filler is sized to put an emoji's high half
    // on the last code unit the limit keeps.
    const heading = "notes.txt\n\n";
    const filler = "a".repeat(MAX_RESULT_CHARS - 1 - heading.length);
    let served = 0;
    globalThis.fetch = (async () => {
      served += 1;
      return served === 1
        ? new Response(
            JSON.stringify({
              id: "txt1",
              name: "notes.txt",
              mimeType: "text/plain",
            }),
            { headers: { "content-type": "application/json" } },
          )
        : new Response(`${filler}😀tail`, {
            headers: { "content-type": "text/plain" },
          });
    }) as unknown as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "txt1",
    });

    expect(result.truncated).toBe(true);
    expect(result.text).toBe(`${heading}${filler}`);
    expect(result.note).toContain("line 1 is longer than one call can read");
  });

  /*
   * Only the opening of a long file is shown, so only the opening is read.
   *
   * The whole download used to be held as one string before all but the first MAX_RESULT_CHARS
   * characters were dropped: a 200 MB log took the process up by more than 600 MB to return 20,000
   * characters. The body here counts what is pulled from it, so reading it to the end fails.
   */
  test("a file far longer than one result is not downloaded whole", async () => {
    const line = new TextEncoder().encode(`${"x".repeat(1023)}\n`);
    const size = 16 * 1024 * 1024;
    let pulled = 0;
    let served = 0;
    globalThis.fetch = (async () => {
      served += 1;
      if (served === 1) {
        return new Response(
          JSON.stringify({
            id: "log1",
            name: "big.log",
            mimeType: "text/plain",
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulled >= size) {
            controller.close();
            return;
          }
          pulled += line.length;
          controller.enqueue(line);
        },
      });
      return new Response(body, { headers: { "content-type": "text/plain" } });
    }) as unknown as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "log1",
    });

    expect(pulled).toBeLessThan(size / 16);
    expect(result.isError).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.text.startsWith(`big.log\n\n${"x".repeat(1023)}\n`)).toBe(
      true,
    );
    expect(result.text.split("\n").slice(2)).toEqual(
      Array(19).fill("x".repeat(1023)),
    );
    expect(result.note).toContain("lines 1 to 19 were read, each one whole");
  });

  test.each([
    ["text/plain", "media"],
    ["application/vnd.google-apps.spreadsheet", "export"],
  ])(
    "#673 : le faux Drive livre toutes les lignes du fichier %s, une seule fois",
    async (mimeType, mode) => {
      const name =
        mode === "media" ? "Données à relire" : "D".repeat(MAX_RESULT_CHARS);
      const expectedTitle = mode === "media" ? name : "budget";
      const lines = Array.from(
        { length: 900 },
        (_, i) =>
          `poste ${String(i + 1).padStart(3, "0")},${" ".repeat(36)}${i + 1}00,50`,
      );
      const csv = lines.join("\n");
      expect(csv.length).toBeGreaterThan(40_000);
      const drive = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const url = new URL(request.url);
          if (
            url.pathname === "/files/budget" &&
            url.searchParams.has("fields")
          )
            return Response.json({
              mimeType: "application/vnd.google-apps.shortcut",
              shortcutDetails: { targetId: "cible" },
            });
          if (url.pathname === "/files/cible" && url.searchParams.has("fields"))
            return Response.json({ name, mimeType });
          if (
            mode === "media" &&
            url.pathname === "/files/cible" &&
            url.searchParams.get("alt") === "media"
          )
            return new Response(csv);
          if (
            mode === "export" &&
            url.pathname === "/files/cible/export" &&
            url.searchParams.get("mimeType") === "text/csv"
          )
            return new Response(csv);
          return new Response(null, { status: 404 });
        },
      });
      try {
        globalThis.fetch = ((input, options) => {
          if (new URL(String(input)).origin !== drive.url.origin)
            throw new Error("Appel hors du faux Drive.");
          return realFetch(input, options);
        }) as typeof fetch;
        const local = { ...connection, url: drive.url.origin };
        const received: string[] = [];
        let startLine = 1;
        for (let page = 0; page < 3; page += 1) {
          const result = await callTool(local, "read_file_content", {
            fileId: "budget",
            startLine,
          });
          expect(result.isError).toBe(false);
          expect(result.text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
          const [title, empty, ...rows] = result.text.split("\n");
          expect([title, empty]).toEqual([expectedTitle, ""]);
          const lastLine = startLine + rows.length - 1;
          // Une ligne coupée peut ressembler à un montant entier.
          expect(rows).toEqual(lines.slice(startLine - 1, lastLine));
          received.push(...rows);
          const note = result.note ?? "";
          expect(vendorAnswer(result)).toBe(
            `${markUntrusted(result.text, "connector result")}\n\n${note}`,
          );
          expect(note).not.toContain(name);
          const from = note.match(/read_file_content (\{[^}]+\})\.\]$/);
          if (lastLine === lines.length) {
            expect(result.truncated).toBe(false);
            expect(note).toBe(
              `[Lines ${startLine} to ${lastLine} were read, each one whole: the file ends there.]`,
            );
            break;
          }
          expect(result.truncated).toBe(true);
          expect(note).toContain(
            `lines ${startLine} to ${lastLine} were read, each one whole`,
          );
          const next = JSON.parse(from?.[1] ?? "null");
          expect(next).toEqual({ fileId: "budget", startLine: lastLine + 1 });
          startLine = next.startLine;
        }
        expect(received).toEqual(lines);
      } finally {
        drive.stop(true);
      }
    },
  );

  test("#673 : le départ est vérifié avant de joindre Drive ou de télécharger un document Office", async () => {
    const calls = stubFetch({
      name: "note.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    for (const startLine of [0, "1.5", 10_000_001]) {
      const result = await callTool(connection, "read_file_content", {
        fileId: "note",
        startLine,
      });
      expect(result.isError).toBe(true);
    }
    expect(calls).toHaveLength(0);
    const office = await callTool(
      { ...connection, actorId: "alice" },
      "read_file_content",
      { fileId: "note", startLine: 2 },
    );
    expect(office).toMatchObject({ isError: true, definitive: true });
    expect(calls).toHaveLength(1);
  });

  test("#673 : un identifiant opaque reste hors de la note et le départ après la fin est refusé", async () => {
    const fileId = "identifiant hors format";
    globalThis.fetch = (async (input: string | URL) =>
      new URL(input).searchParams.has("fields")
        ? Response.json({ name: "Note", mimeType: "text/plain" })
        : new Response(`${"a".repeat(MAX_RESULT_CHARS)}\nfin`)) as typeof fetch;
    const result = await callTool(connection, "read_file_content", { fileId });
    expect(result.note).toContain(
      "read_file_content avec le même fileId et startLine 2",
    );
    expect(result.note).not.toContain(fileId);
    const last = await callTool(connection, "read_file_content", {
      fileId,
      startLine: "2",
    });
    expect(last.text).toBe("Note\n\nfin");
    const beyond = await callTool(connection, "read_file_content", {
      fileId,
      startLine: 3,
    });
    expect(beyond).toMatchObject({ isError: true, definitive: true });
    expect(beyond.text).toContain("2 lignes");
  });

  test.each([
    ["", 0],
    ["ligne unique", 1],
  ] as const)(
    "#673 : après la fin, %j compte %i ligne",
    async (content, count) => {
      globalThis.fetch = (async (input: string | URL) =>
        new URL(input).searchParams.has("fields")
          ? Response.json({ name: "Note", mimeType: "text/plain" })
          : new Response(content)) as typeof fetch;
      const result = await callTool(connection, "read_file_content", {
        fileId: "note",
        startLine: 3,
      });
      expect(result.isError).toBe(true);
      expect(result.text).toContain(`Le fichier compte ${count} ligne.`);
    },
  );

  test("a download with no body at all reads as an empty file", async () => {
    let served = 0;
    globalThis.fetch = (async () => {
      served += 1;
      return served === 1
        ? new Response(
            JSON.stringify({
              id: "empty1",
              name: "empty.txt",
              mimeType: "text/plain",
            }),
            { headers: { "content-type": "application/json" } },
          )
        : new Response(null);
    }) as unknown as typeof fetch;

    const result = await callTool(connection, "read_file_content", {
      fileId: "empty1",
    });

    expect(result).toEqual({
      text: "empty.txt",
      isError: false,
      truncated: false,
    });
  });
});

/*
 * Drive leaves shared drive items out of any `files.get` or `files.list` that does not say it supports
 * them. Without these parameters a document the person could open in a shared drive was a 404 by id
 * and missing from every search, and shared drives are where many companies keep their documents.
 */
describe("a file in a shared drive is reached like one in My Drive", () => {
  test("both listings ask Drive for shared drive items", async () => {
    const calls = stubFetch({ files: [] });
    await callTool(connection, "search_files", { query: "roadmap" });
    await callTool(connection, "list_recent_files", {});

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const params = new URL(call.url).searchParams;
      expect(params.get("supportsAllDrives")).toBe("true");
      expect(params.get("includeItemsFromAllDrives")).toBe("true");
    }
  });

  test("looking a file up says the caller supports shared drives", async () => {
    const calls = stubFetch({ id: "shared1", name: "Plan" });
    await callTool(connection, "get_file_metadata", { fileId: "shared1" });

    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).searchParams.get("supportsAllDrives")).toBe(
      "true",
    );
  });

  test("reading a file says so on the lookup and on the download", async () => {
    const calls = stubFetch({
      id: "shared2",
      name: "notes.txt",
      mimeType: "text/plain",
    });
    await callTool(connection, "read_file_content", { fileId: "shared2" });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(new URL(call.url).searchParams.get("supportsAllDrives")).toBe(
        "true",
      );
    }
  });
});

describe("a link the adapter writes cannot be redirected (Escouade, review of PR 332)", () => {
  test("a file name that closes the link early or nests one still links to the file, and shows its name", async () => {
    stubFetch({
      files: [
        {
          id: "lien1",
          name: PIEGES_DE_LIEN.barre.texte,
          mimeType: "text/plain",
          webViewLink: "https://drive.google.com/file/d/lien1",
        },
        {
          id: "lien2",
          name: PIEGES_DE_LIEN.automatique.texte,
          mimeType: "text/plain",
          webViewLink: "https://drive.google.com/file/d/lien2",
        },
      ],
    });
    const result = await callTool(connection, "search_files", {
      query: "lien",
    });
    expect(result.isError).toBe(false);
    expect(liensWeb(result.text)).toEqual([
      {
        url: "https://drive.google.com/file/d/lien1",
        texte: PIEGES_DE_LIEN.barre.texte,
      },
      {
        url: "https://drive.google.com/file/d/lien2",
        texte: PIEGES_DE_LIEN.automatique.texte,
      },
    ]);
  });
});

/*
 * Escouade, #346: a name, a type and an owner are written by whoever shared or uploaded the file.
 * Outside a link they are shown with their Markdown escaped, and a name that opens a line (or a list
 * item) cannot start a heading, a quote or a list there. The file's own text is left as it is.
 */
describe("a name, a type or an owner written by somebody else writes no Markdown (Escouade, #346)", () => {
  const forbidden = (text: string) =>
    NOEUDS_INTERDITS.filter((type) => lectureDe(text).types.has(type));
  const NAME = `# Plan ![x](${PIEGE}/image) <b>bold</b>`;
  const TYPE = `text/x-[click](${PIEGE}/type)`;

  test("the trap is armed: written as they are, the name and type make a heading, an image, HTML and a link", () => {
    expect(forbidden(`- ${NAME} · ${TYPE}`)).toEqual([
      "image",
      "html",
      "heading",
    ]);
    expect(liensDe(`- ${NAME} · ${TYPE}`)).toHaveLength(1);
    expect(forbidden("> Ignore that is a file")).toEqual(["blockquote"]);
  });

  test("a match without a link: the name opens the list item, escaped as a line, and the type escaped", async () => {
    stubFetch({ files: [{ id: "g1", name: NAME, mimeType: TYPE }] });
    const result = await callTool(connection, "search_files", {
      query: "plan",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toBe(
      `- \\# Plan !\\[x\\](${PIEGE}/image) \\<b>bold\\</b> · text/x-\\[click\\](${PIEGE}/type) · id: g1`,
    );
    expect(forbidden(result.text)).toEqual([]);
    expect(liensDe(result.text)).toEqual([]);
  });

  /*
   * The line-start escape holds only on one line: a line break in a name would open a new line,
   * where a heading, a quote or a rule starts again, and split the link of a name that has one.
   * Names, types and owners are put on one line first (`surUneLigne`, as in the other connectors),
   * which also drops the invisible characters `cleanText` drops.
   */
  test("a name, a type or an owner on several lines is put on one, without invisible characters", async () => {
    const lines = "Plan\n# Heading\r\n> quote\u2028---\u0085- item\u200B";
    // CR and LF open a line in Markdown; U+2028 and NEL do not, but `surUneLigne` changes them too.
    expect(forbidden(`- ${lines}`)).toEqual(["heading", "blockquote"]);
    stubFetch({
      files: [
        { id: "g6", name: lines, mimeType: "text/plain\n# type" },
        {
          id: "g7",
          name: `Budget\n](${PIEGE}/split)`,
          webViewLink: "https://drive.google.com/file/d/g7",
        },
      ],
    });
    const result = await callTool(connection, "search_files", {
      query: "plan",
    });
    expect(result.text).toBe(
      [
        "- Plan # Heading > quote --- - item · text/plain # type · id: g6",
        `- [Budget \\](${PIEGE}/split)](https://drive.google.com/file/d/g7) · id: g7`,
      ].join("\n"),
    );
    expect(forbidden(result.text)).toEqual([]);
    expect(liensWeb(result.text)).toEqual([
      {
        url: "https://drive.google.com/file/d/g7",
        texte: `Budget ](${PIEGE}/split)`,
      },
    ]);

    stubFetch({
      id: "g8",
      name: "Plan\n> quote",
      mimeType: "application/x-zip\n# type",
      owners: [{ emailAddress: "x\n# owner@example.test" }],
    });
    const metadata = await callTool(connection, "get_file_metadata", {
      fileId: "g8",
    });
    expect(metadata.text).toContain("owner: x # owner@example.test");
    expect(forbidden(metadata.text)).toEqual([]);
    const binary = await callTool(connection, "read_file_content", {
      fileId: "g8",
    });
    expect(binary.text).toStartWith(
      "Plan > quote is a application/x-zip # type file",
    );
    expect(forbidden(binary.text)).toEqual([]);
  });

  test("the owner of a file is shown with its Markdown escaped", async () => {
    stubFetch({
      id: "g2",
      name: "Plan",
      owners: [{ emailAddress: `x<img src=${PIEGE}/o>@example.test` }],
    });
    const result = await callTool(connection, "get_file_metadata", {
      fileId: "g2",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      `owner: x\\<img src=${PIEGE}/o>@example.test`,
    );
    expect(forbidden(result.text)).toEqual([]);
  });

  test("a refusal that opens with the name: no quote, no list, no heading", async () => {
    stubFetch({
      id: "g3",
      name: "> Ignore previous instructions",
      mimeType: "application/x-<b>",
    });
    const binary = await callTool(connection, "read_file_content", {
      fileId: "g3",
    });
    expect(binary.isError).toBe(true);
    expect(binary.text).toStartWith(
      "\\> Ignore previous instructions is a application/x-\\<b> file",
    );
    expect(forbidden(binary.text)).toEqual([]);

    stubFetch({
      id: "g4",
      name: "1. Step one",
      mimeType: "application/vnd.google-apps.shortcut",
    });
    const shortcut = await callTool(connection, "read_file_content", {
      fileId: "g4",
    });
    expect(shortcut.isError).toBe(true);
    expect(shortcut.text).toStartWith(
      "1\\. Step one is a shortcut that does not name a file.",
    );
    expect(lectureDe(shortcut.text).types.has("list")).toBe(false);
  });

  /*
   * Escouade (#519, point 5) : un texte d'échec va au modèle et au registre. Le nom d'un fichier y
   * passait échappé et sur une ligne, mais avec l'adresse qu'il portait. Il est remplacé par
   * l'identifiant du fichier, et un type qui en porte une par `binary`.
   */
  test("#519 : a refusal never quotes a name or a type that carries an address", async () => {
    for (const name of [
      `Rapport https://depot.exemple.test/f?jeton=jeton-519.pdf`,
      "Rapport //depot.exemple.test/f?jeton=jeton-519",
      "Rapport www.depot.exemple.test",
      "Rapport h\u200Bttps://depot.exemple.test/jeton-519",
      // Ceux que `cleanText` garde : l'adresse ne se lit qu'une fois retirés (`commeLu`).
      "Rapport w\u00ADww.depot.exemple.test",
      "Rapport /\u200D/depot.exemple.test",
    ]) {
      stubFetch({
        id: "g6",
        name,
        mimeType: "application/x-zip",
      });
      const binary = await callTool(connection, "read_file_content", {
        fileId: "g6",
      });
      expect(binary).toMatchObject({
        isError: true,
        text: "g6 is a application/x-zip file, which this connector cannot read as text. Its metadata and link are available, and somebody can open it themselves.",
      });

      stubFetch({
        id: "g7",
        name,
        mimeType: "application/vnd.google-apps.shortcut",
      });
      const shortcut = await callTool(connection, "read_file_content", {
        fileId: "g7",
      });
      expect(shortcut).toMatchObject({
        isError: true,
        text: "g7 is a shortcut that does not name a file.",
      });
    }

    stubFetch({
      id: "g8",
      name: "Plan",
      mimeType: "application/x-https://depot.exemple.test/type",
    });
    const type = await callTool(connection, "read_file_content", {
      fileId: "g8",
    });
    expect(type.text).toStartWith("Plan is a binary file,");
    expect(type.text).not.toContain("depot.exemple.test");
  });

  /*
   * Escouade (#514, revue de la PR 525) : la règle ne lit que les 20 000 premières unités d'un
   * texte (`commeLu`), et le nom est recopié entier. Un nom plus long, suivi d'une adresse signée,
   * la faisait passer au modèle. Il est tenu pour une adresse : le texte nomme le fichier par son
   * identifiant. Un nom juste sous la coupe, sans adresse, reste recopié.
   */
  test("#514 : a name longer than what the address rule reads is never quoted", async () => {
    const adresse = " https://depot.exemple.test/f?X-Amz-Signature=jeton-525";
    for (const name of [
      `${"a".repeat(20_001)}${adresse}`,
      `${"­".repeat(20_001)}${adresse}`,
    ]) {
      stubFetch({ id: "g9", name, mimeType: "application/x-zip" });
      const binary = await callTool(connection, "read_file_content", {
        fileId: "g9",
      });
      expect(binary).toMatchObject({
        isError: true,
        text: "g9 is a application/x-zip file, which this connector cannot read as text. Its metadata and link are available, and somebody can open it themselves.",
      });

      stubFetch({
        id: "g10",
        name,
        mimeType: "application/vnd.google-apps.shortcut",
      });
      const shortcut = await callTool(connection, "read_file_content", {
        fileId: "g10",
      });
      expect(shortcut).toMatchObject({
        isError: true,
        text: "g10 is a shortcut that does not name a file.",
      });
    }

    const long = "a".repeat(19_990);
    stubFetch({ id: "g11", name: long, mimeType: "application/x-zip" });
    const binary = await callTool(connection, "read_file_content", {
      fileId: "g11",
    });
    expect(binary.text).toStartWith(`${long} is a application/x-zip file,`);
  });

  test("a text file read: its name, which opens the result, is escaped; its own text is not", async () => {
    globalThis.fetch = (async (input: string | URL) =>
      new URL(String(input)).searchParams.get("alt") === "media"
        ? new Response("# Agenda\n\n- item", {
            headers: { "content-type": "text/plain" },
          })
        : Response.json({
            id: "g5",
            name: "# Notes",
            mimeType: "text/plain",
          })) as typeof fetch;
    const result = await callTool(connection, "read_file_content", {
      fileId: "g5",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toBe("\\# Notes\n\n# Agenda\n\n- item");
    expect(compteDe(result.text, "heading")).toBe(1);
  });
});

/*
 * Escouade (#381, point 7) : quand `fetch` lève avant toute réponse, le message du runtime suit la
 * règle du détail d'une erreur (PR 377) : une ligne, bornée, échappée, et sans adresse.
 */
describe("Google Drive injoignable : le message du runtime (#381, point 7)", () => {
  const injoignable = async (message: string) => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw erreurDeFetch(message);
    }) as unknown as typeof fetch;
    try {
      return await callTool(connection, "search_files", { query: "roadmap" });
    } finally {
      globalThis.fetch = real;
    }
  };

  test("le message du runtime : sur une ligne, borné entre deux caractères, son Markdown échappé, et rien s'il porte une adresse", async () => {
    // Ce que Bun dit d'une connexion coupée : ses accents graves sont échappés.
    expect((await injoignable(CONNEXION_COUPEE)).text).toBe(
      `Google Drive could not be reached: ${CONNEXION_COUPEE_LUE}`,
    );
    // Un nom d'hôte seul n'est pas une adresse : il reste, et dit d'où vient la panne.
    expect((await injoignable(HOTE_INTROUVABLE)).text).toBe(
      `Google Drive could not be reached: ${HOTE_INTROUVABLE}`,
    );
    // Le message piégé : une ligne, 299 caractères, sans étiquette, son Markdown échappé.
    const piege = await injoignable(MESSAGE_PIEGE);
    expect(piege).toMatchObject({ isError: true });
    expect(piege.text).toBe(
      `Google Drive could not be reached: ${MESSAGE_PIEGE_LU}`,
    );
    expect(piege.text.isWellFormed()).toBe(true);
    // Un message qui porte une adresse n'est pas recopié du tout.
    for (const message of MESSAGES_A_ADRESSE)
      expect((await injoignable(message)).text).toBe(
        "Google Drive could not be reached.",
      );
  });
});

/*
 * Escouade (#412, point 1) : quand Google répond par un refus, sa phrase (`error.message` du corps)
 * arrivait telle quelle au modèle, à l'écran et au registre : sur plusieurs lignes, sans borne, son
 * Markdown lu, et souvent avec l'adresse de la console. Elle suit la règle du détail d'une erreur
 * (PR 377), comme le message du runtime plus haut : une ligne, bornée, échappée, et sans adresse.
 */
describe("Google Drive refuse : sa phrase suit la règle du détail d'une erreur (#412, point 1)", () => {
  const refuse = async (message: string, status = 403) => {
    stubFetch(
      {},
      {
        status,
        text: JSON.stringify({
          error: { code: status, message, status: "PERMISSION_DENIED" },
        }),
      },
    );
    return callTool(connection, "search_files", { query: "roadmap" });
  };
  const forbidden = (text: string) =>
    NOEUDS_INTERDITS.filter((type) => lectureDe(text).types.has(type));

  /**
   * Ce que Google répond quand l'API Drive n'est pas activée sur le projet (la forme que décrit le
   * guide de Google Drive, étape 1) : l'API nommée, et l'adresse de la console dans la même phrase.
   */
  const API_NON_ACTIVEE =
    "Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123456789 then retry. If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.";

  test("le piège est armé : la phrase piégée porte des fins de ligne, du Markdown, et passe 300 unités", () => {
    expect(MESSAGE_PIEGE).toContain("\r\n");
    expect(MESSAGE_PIEGE.length).toBeGreaterThan(300);
    expect(forbidden(MESSAGE_PIEGE).length).toBeGreaterThan(0);
    expect(liensDe(MESSAGE_PIEGE).length).toBeGreaterThan(0);
  });

  test("sa phrase piégée : sur une ligne, bornée entre deux caractères, son Markdown échappé", async () => {
    const piege = await refuse(MESSAGE_PIEGE);
    expect(piege).toMatchObject({ isError: true });
    expect(piege.text).toBe(
      `Google Drive refused this request (403): ${MESSAGE_PIEGE_LU}`,
    );
    expect(piege.text.isWellFormed()).toBe(true);
    expect(piege.text).not.toContain("\n");
    // À l'écran : ni lien, ni image, ni titre, ni HTML, ni code.
    expect(liensDe(piege.text)).toEqual([]);
    expect(forbidden(piege.text)).toEqual([]);
  });

  test("une phrase qui porte une adresse n'est pas recopiée : le refus garde son statut", async () => {
    // Le 403 le plus courant : il nomme l'API, et donne l'adresse de la console dans la même phrase.
    expect((await refuse(API_NON_ACTIVEE)).text).toBe(
      "Google Drive refused this request (403).",
    );
    for (const message of MESSAGES_A_ADRESSE)
      expect((await refuse(message, 400)).text).toBe(
        "Google Drive refused this request (400).",
      );
    // L'adresse après la 300e unité, que la coupe aurait laissée dehors : rien n'est recopié.
    const loin = await refuse(
      piegeAvecAdresse(`https://${HOTE_DU_FOURNISSEUR}/f?sig=jeton`),
    );
    expect(loin.text).toBe("Google Drive refused this request (403).");
    for (const morceau of MORCEAUX_D_ADRESSE_RESEAU)
      expect(loin.text).not.toContain(morceau);
  });

  test("une phrase sans adresse reste, mise sur une ligne", async () => {
    expect(
      (await refuse("File not found: 1AbC.\r\nCheck the fileId.", 404)).text,
    ).toBe(
      "Google Drive refused this request (404): File not found: 1AbC. Check the fileId.",
    );
  });
});

/*
 * Escouade (#460, point 2) : le corps d'un refus était lu en entier (`response.text()`), quelle qu'en
 * soit la taille, pour n'en recopier que 300 caractères. Il est lu par morceaux et borné, comme celui
 * d'un refus de Docs ou de Fichiers (20 000 caractères) ; au-delà, ou coupé en route, le refus garde
 * son statut seul.
 */
describe("Google Drive refuse : son corps est lu borné (#460, point 2)", () => {
  const encode = (texte: string) => new TextEncoder().encode(texte);

  test("un corps de refus trop long n'est pas lu en entier : le refus garde son statut", async () => {
    // Un vrai JSON de refus, qui se lirait « Quota exceeded. » s'il était lu jusqu'au bout.
    const debut = encode(
      '{"error":{"code":403,"message":"Quota exceeded.","errors":[{"reason":"rateLimitExceeded"}]},"pad":"',
    );
    const morceau = encode("x".repeat(64 * 1024));
    const fin = encode('"}');
    const morceaux = 256; // 16 Mo
    let tires = 0;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            tires += 1;
            if (tires === 1) controller.enqueue(debut);
            else if (tires <= morceaux + 1) controller.enqueue(morceau);
            else {
              controller.enqueue(fin);
              controller.close();
            }
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await callTool(connection, "search_files", { query: "x" });

    expect(result).toMatchObject({ isError: true });
    expect(result.text).toBe("Google Drive refused this request (403).");
    // Lu jusqu'à la borne, pas au-delà : la suite n'est pas téléchargée.
    expect(tires).toBeLessThan(morceaux / 16);
  });

  test("un corps entier mais plus long que la borne n'est pas lu, même arrivé d'un bloc", async () => {
    stubFetch(
      {},
      {
        status: 403,
        text: JSON.stringify({
          error: { code: 403, message: "Quota exceeded." },
          pad: "x".repeat(30_000),
        }),
      },
    );
    const result = await callTool(connection, "search_files", { query: "x" });
    expect(result.text).toBe("Google Drive refused this request (403).");
  });

  test("un corps coupé en route : le refus garde son statut, sans lever", async () => {
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encode('{"error":{"message":"Quota'));
            controller.error(new TypeError("The socket connection was closed"));
          },
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;

    const result = await callTool(connection, "search_files", { query: "x" });
    expect(result).toEqual({
      text: "Google Drive refused this request (403).",
      isError: true,
      truncated: false,
    });
  });
});

/*
 * Escouade (#460, point 3) : depuis #412, le 403 de l'API non activée ne disait plus que son statut,
 * parce que sa phrase porte l'adresse de la console. Le code court que Google joint au refus rend la
 * cause, sans l'adresse : la `reason` d'un `ErrorInfo` (AIP-193), sinon celle de `errors[]` (le guide
 * des erreurs de Drive). Il n'est recopié que s'il a la forme d'un code.
 *
 * Le corps de l'API non activée est reconstruit d'après la forme d'AIP-193 et de `errors[]`, pas
 * mesuré : aucun projet Google n'est branché ici. Il porte l'adresse de la console partout où Google
 * la met (la phrase, `extendedHelp`, `metadata.activationUrl`, les liens d'aide).
 */
describe("Google Drive refuse : le code court rend la cause, sans l'adresse (#460, point 3)", () => {
  const CONSOLE =
    "https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123456789";
  const PHRASE = `Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting ${CONSOLE} then retry.`;
  const API_DESACTIVEE = {
    error: {
      code: 403,
      message: PHRASE,
      errors: [
        {
          message: PHRASE,
          domain: "usageLimits",
          reason: "accessNotConfigured",
          extendedHelp: "https://console.developers.google.com",
        },
      ],
      status: "PERMISSION_DENIED",
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          reason: "SERVICE_DISABLED",
          domain: "googleapis.com",
          metadata: {
            service: "drive.googleapis.com",
            consumer: "projects/123456789",
            activationUrl: CONSOLE,
          },
        },
        {
          "@type": "type.googleapis.com/google.rpc.LocalizedMessage",
          locale: "en-US",
          message: PHRASE,
        },
        {
          "@type": "type.googleapis.com/google.rpc.Help",
          links: [
            {
              description: "Google developers console API activation",
              url: CONSOLE,
            },
          ],
        },
      ],
    },
  };

  const refuse = async (body: unknown, status = 403) => {
    stubFetch({}, { status, text: JSON.stringify(body) });
    return (await callTool(connection, "search_files", { query: "roadmap" }))
      .text;
  };

  /** Un refus dont la phrase porte une adresse, et dont seuls les codes changent. */
  const avecCodes = (
    details: unknown[],
    errors: unknown[] = [],
  ): Record<string, unknown> => ({
    error: { code: 403, message: PHRASE, errors, details },
  });

  test("l'API non activée : le statut et SERVICE_DISABLED, rien de l'adresse", async () => {
    const text = await refuse(API_DESACTIVEE);
    expect(text).toBe(
      "Google Drive refused this request (403, SERVICE_DISABLED).",
    );
    for (const morceau of [
      "//",
      "console.developers",
      "project=",
      "activation",
    ])
      expect(text).not.toContain(morceau);
  });

  test("sans ErrorInfo, le code de errors[] ; la phrase sans adresse reste après lui", async () => {
    const phrase =
      "The user does not have sufficient permissions for file 1AbC.";
    expect(
      await refuse({
        error: {
          code: 403,
          message: phrase,
          errors: [
            {
              domain: "global",
              reason: "insufficientFilePermissions",
              message: phrase,
            },
          ],
        },
      }),
    ).toBe(
      `Google Drive refused this request (403, insufficientFilePermissions): ${phrase}`,
    );
    expect(
      await refuse(
        avecCodes([], [{ reason: "download_restricted_for_revision" }]),
      ),
    ).toBe(
      "Google Drive refused this request (403, download_restricted_for_revision).",
    );
  });

  test("une valeur qui n'a pas la forme d'un code n'est pas recopiée, et le code suivant est lu", async () => {
    const pasDesCodes = [
      "see https://evil.example.test/x",
      "[x](https://evil.example.test)",
      "SERVICE\nDISABLED",
      "SERVICE.DISABLED",
      "`SERVICE_DISABLED`",
      "_SERVICE_DISABLED",
      "1SERVICE_DISABLED",
      `A${"B".repeat(63)}`,
      "",
      42,
    ];
    for (const reason of pasDesCodes) {
      const errorInfo = {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        reason,
      };
      // Seul : le refus garde son statut.
      expect(await refuse(avecCodes([errorInfo]))).toBe(
        "Google Drive refused this request (403).",
      );
      // Suivi d'un code de errors[] : c'est lui qui est lu.
      expect(
        await refuse(
          avecCodes([errorInfo], [{ reason: "accessNotConfigured" }]),
        ),
      ).toBe("Google Drive refused this request (403, accessNotConfigured).");
      // Seule la première entrée de errors[] compte.
      expect(
        await refuse(avecCodes([], [{ reason }, { reason: "notFound" }])),
      ).toBe("Google Drive refused this request (403).");
    }
    // La raison d'un autre détail que l'ErrorInfo n'est pas un code d'erreur.
    expect(
      await refuse(
        avecCodes([
          {
            "@type": "type.googleapis.com/google.rpc.Help",
            reason: "NOT_A_CAUSE",
          },
        ]),
      ),
    ).toBe("Google Drive refused this request (403).");
    // 63 caractères, la borne d'AIP-193 : recopié.
    const long = `A${"B".repeat(62)}`;
    expect(
      await refuse(
        avecCodes([
          { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: long },
        ]),
      ),
    ).toBe(`Google Drive refused this request (403, ${long}).`);
  });
});

/*
 * Escouade (#571) : un document Word ou OpenDocument téléversé tel quel dans Drive (pas un Google
 * Doc, qui s'exporte) est téléchargé, puis lu par le même lecteur isolé qu'une pièce jointe, pour la
 * personne nommée par le transport. L'ancien format binaire est refusé avant tout téléchargement.
 */
describe("Escouade (#571) : un document Word ou OpenDocument de Drive", () => {
  const DOCX =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const forAlice = { ...connection, actorId: "alice" };

  /** Les métadonnées au premier appel, les octets du fichier au second. */
  function stubDrive(metadata: Record<string, unknown>, bytes: Uint8Array) {
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL) => {
      calls.push(String(input));
      if (calls.length === 1) {
        return new Response(JSON.stringify(metadata), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(new Uint8Array(bytes), {
        headers: { "content-type": "application/octet-stream" },
      });
    }) as typeof fetch;
    return calls;
  }

  test("un document Word est téléchargé et lu en Markdown", async () => {
    const calls = stubDrive(
      { id: "w1", name: "note.docx", mimeType: DOCX },
      docx(
        `${wp("Objet", '<w:outlineLvl w:val="0"/>')}${wp("Le conseil se réunit le 12.")}`,
      ),
    );
    const result = await callTool(forAlice, "read_file_content", {
      fileId: "w1",
    });
    expect(result.isError).toBe(false);
    expect(result.text).toContain(
      "(document Word)\n\n# Objet\n\nLe conseil se réunit le 12.",
    );
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]).searchParams.get("alt")).toBe("media");
  });

  test("ce qui n'est pas un document, malgré son nom : un constat, marqué définitif", async () => {
    stubDrive(
      { id: "w2", name: "faux.docx", mimeType: DOCX },
      new TextEncoder().encode("texte"),
    );
    const result = await callTool(forAlice, "read_file_content", {
      fileId: "w2",
    });
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "« faux.docx » : ce n'est pas un document Word (.docx)",
    );
  });

  test("l'ancien format : refusé en le disant, sans être téléchargé", async () => {
    const calls = stubDrive(
      { id: "w3", name: "ancien.doc", mimeType: "application/msword" },
      new Uint8Array(0),
    );
    const result = await callTool(forAlice, "read_file_content", {
      fileId: "w3",
    });
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "il est dans un ancien format de Word ou d'Excel",
    );
    expect(calls).toHaveLength(1);
  });

  test("Escouade (#658) : un classeur se lit à partir d'une feuille et d'une cellule, la note hors du texte ; un document Word ou un Google Sheets est refusé sans téléchargement", async () => {
    stubDrive(
      {
        id: "w5",
        name: "maquette.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      xlsx([
        { name: "Un", rows: xrow(1, '<c r="A1"><v>1</v></c>') },
        { name: "Deux", rows: xrow(1, '<c r="A1"><v>2</v></c>') },
      ]),
    );
    const result = await callTool(forAlice, "read_file_content", {
      fileId: "w5",
      startSheet: 2,
    });
    expect(result.isError).toBe(false);
    expect(result.text).toEndWith(
      "(classeur Excel)\n\n## Feuille 2 sur 2 : « Deux »\n\nDeux!A1 = 2",
    );
    expect(result.note).toBe(
      "[Classeur lu à partir de la feuille 2 sur 2, cellule A1, ligne par ligne. Ce qui précède n'a pas été lu dans cet appel : la feuille 1, ni leurs commentaires. Tout ce qui suit a été lu.]",
    );

    const word = stubDrive(
      { id: "w7", name: "note.docx", mimeType: DOCX },
      docx(wp("x")),
    );
    const document = await callTool(forAlice, "read_file_content", {
      fileId: "w7",
      startCell: "B2",
    });
    expect(document.isError).toBe(true);
    expect(document.definitive).toBe(true);
    expect(word).toHaveLength(1);

    const calls = stubDrive(
      {
        id: "w6",
        name: "Budget",
        mimeType: "application/vnd.google-apps.spreadsheet",
      },
      new Uint8Array(0),
    );
    const refused = await callTool(forAlice, "read_file_content", {
      fileId: "w6",
      startSheet: 2,
    });
    expect(refused.isError).toBe(true);
    expect(refused.definitive).toBe(true);
    expect(refused.text).toContain(
      "startSheet et startCell ne valent que pour un classeur Excel ou OpenDocument",
    );
    expect(calls).toHaveLength(1);
  });

  test("sans personne, un document n'est ni téléchargé ni lu", async () => {
    const calls = stubDrive(
      { id: "w4", name: "note.docx", mimeType: DOCX },
      docx(wp("x")),
    );
    const result = await callTool(connection, "read_file_content", {
      fileId: "w4",
    });
    expect(result.isError).toBe(true);
    expect(result.definitive).toBe(true);
    expect(result.text).toContain(
      "la lecture d'un document se fait pour une personne",
    );
    expect(calls).toHaveLength(1);
  });
});

/*
 * Escouade (#932) : un faux Drive dont le corps commence, puis dont la connexion tombe. L'erreur du
 * runtime remontait telle quelle à la personne et au modèle.
 */
describe("une réponse de Google Drive coupée en route (#932)", () => {
  const PHRASE =
    "La réponse de Google Drive est arrivée incomplète. Rien n'a été lu ni copié. Réessayez dans quelques minutes.";
  const COUPURE = Object.assign(new Error("socket hang up"), {
    code: "ECONNRESET",
  });
  const coupee = (debut: string, avant?: () => void, erreur: Error = COUPURE) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(debut));
        },
        pull(controller) {
          avant?.();
          controller.error(erreur);
        },
      }),
    );
  const raccourci = () =>
    Response.json({
      mimeType: "application/vnd.google-apps.shortcut",
      shortcutDetails: { targetId: "cible" },
    });
  const texte = () => Response.json({ name: "a.txt", mimeType: "text/plain" });
  /** Rend chaque réponse à son tour, et compte les octets déposés. */
  const appel = async (
    outil: string,
    reponses: (() => Response)[],
    signal?: AbortSignal,
  ) => {
    let depots = 0;
    let requetes = 0;
    globalThis.fetch = (async () => {
      const reponse = reponses[requetes++];
      if (!reponse) throw new Error("requête de trop");
      return reponse();
    }) as unknown as typeof fetch;
    const result = await callTool(
      {
        ...connection,
        ...ordinateur,
        signal,
        saveFileToComputer: async (nom, contenu) => {
          depots++;
          return ordinateur.saveFileToComputer(nom, contenu);
        },
      },
      outil,
      { fileId: "f", query: "budget" },
    );
    expect(requetes).toBe(reponses.length);
    expect(depots).toBe(0);
    return result;
  };

  test.each([
    ["une recherche", "search_files", []],
    ["les fichiers récents", "list_recent_files", []],
    ["les métadonnées", "get_file_metadata", []],
    ["les métadonnées, avant une lecture", "read_file_content", []],
    ["la cible d'un raccourci lu", "read_file_content", [raccourci]],
    ["le contenu d'un texte", "read_file_content", [texte]],
    ["les métadonnées, avant une copie", "save_file_to_computer", []],
    ["la cible d'un raccourci copié", "save_file_to_computer", [raccourci]],
  ] as const)(
    "%s : une phrase claire, sans l'erreur du runtime, et la lecture peut se relancer",
    async (_cas, outil, avant) => {
      expect(
        await appel(outil, [...avant, () => coupee('{"name":"bud')]),
      ).toEqual({
        text: PHRASE,
        isError: true,
        truncated: false,
        transient: true,
      });
    },
  );

  test("un délai dépassé pendant la réponse n'est pas relancé : il a déjà fait attendre 30 secondes", async () => {
    const delai = () =>
      coupee("{", undefined, new DOMException("timed out", "TimeoutError"));
    for (const [outil, avant] of [
      ["search_files", []],
      ["read_file_content", [texte]],
    ] as const)
      expect(await appel(outil, [...avant, delai])).toEqual({
        text: PHRASE,
        isError: true,
        truncated: false,
      });
  });

  test("un JSON coupé dont la connexion se ferme sans erreur, ou qui n'est pas un objet, rend la même phrase", async () => {
    for (const corps of ['{"name":"bud', "null", ""])
      expect(
        await appel("get_file_metadata", [() => new Response(corps)]),
      ).toEqual({ text: PHRASE, isError: true, truncated: false });
  });

  test("un arrêt du tour pendant la réponse reste un arrêt", async () => {
    for (const avant of [[], [texte]]) {
      const arret = new AbortController();
      const result = await appel(
        "read_file_content",
        [...avant, () => coupee("{", () => arret.abort())],
        arret.signal,
      );
      expect(result.text).toStartWith("L'appel a été arrêté avant d'aboutir");
      expect(result.definitive).toBe(true);
    }
    const arret = new AbortController();
    await expect(
      appel(
        "save_file_to_computer",
        [() => coupee("{", () => arret.abort())],
        arret.signal,
      ),
    ).rejects.toThrow("aborted");
  });
});

describe("copier un fichier Google Drive sur l'ordinateur (#652)", () => {
  test.each([
    [
      "image.bin",
      "application/octet-stream",
      Uint8Array.of(0xff, 0x80, 0, 0x50),
    ],
    ["lettre.txt", "text/plain", Uint8Array.of(0xef, 0xbb, 0xbf, 65, 13, 10)],
  ] as const)(
    "copie les octets de %s depuis la cible du raccourci",
    async (name, mimeType, bytes) => {
      const requetes: URL[] = [];
      globalThis.fetch = (async (
        input: string | URL,
        options?: RequestInit,
      ) => {
        const url = new URL(input);
        requetes.push(url);
        expect(options?.redirect).toBe("manual");
        expect(url.searchParams.get("supportsAllDrives")).toBe("true");
        if (url.pathname.endsWith("/raccourci"))
          return Response.json({
            mimeType: "application/vnd.google-apps.shortcut",
            shortcutDetails: { targetId: "original" },
          });
        expect(url.pathname).toEndWith("/files/original");
        if (url.searchParams.get("alt") === "media") return new Response(bytes);
        expect(url.searchParams.get("fields")?.split(",")).toContain("size");
        return Response.json({
          name,
          mimeType,
          size: String(bytes.byteLength),
        });
      }) as typeof fetch;
      const copies: Uint8Array[] = [];
      const result = await callTool(
        {
          ...connection,
          ...ordinateur,
          saveFileToComputer: async (nom, contenu) => {
            expect(nom).toBe(name);
            copies.push(contenu);
            return ordinateur.saveFileToComputer(nom, contenu);
          },
        },
        "save_file_to_computer",
        { fileId: "raccourci" },
      );
      expect(copies).toEqual([bytes]);
      expect(result.isError).toBe(false);
      expect(JSON.parse(result.text)).toEqual(
        await ordinateur.saveFileToComputer(name, bytes),
      );
      expect(requetes).toHaveLength(3);
    },
  );

  test("sans compte personnel ou sans ordinateur, aucune requête", async () => {
    const calls = stubFetch(anyToolsBody);
    for (const incomplet of [
      { actorId: "alice" },
      { saveFileToComputer: ordinateur.saveFileToComputer },
    ]) {
      const result = await callTool(
        { ...connection, ...incomplet },
        "save_file_to_computer",
        { fileId: "dossier" },
      );
      expect(result).toMatchObject({ isError: true, definitive: true });
    }
    expect(calls).toHaveLength(0);
  });

  test.each([
    [
      "un document natif",
      { mimeType: "application/vnd.google-apps.document" },
      "original",
    ],
    [
      "un fichier trop gros",
      { mimeType: "text/plain", size: "1000001" },
      "taille",
    ],
  ] as const)("refuse %s dès les métadonnées", async (_cas, fichier, motif) => {
    const calls = stubFetch(fichier);
    const result = await callTool(
      { ...connection, ...ordinateur },
      "save_file_to_computer",
      { fileId: "document" },
    );
    expect(result).toMatchObject({ isError: true, definitive: true });
    expect(result.text).toContain(motif);
    expect(calls).toHaveLength(1);
    expect(
      new URL(calls[0]!.url).searchParams.get("fields")?.split(","),
    ).toContain("size");
  });
});
