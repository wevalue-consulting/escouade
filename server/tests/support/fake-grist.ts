// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un faux Grist pour les tests de l'application Grist : l'API REST de Grist 1.7.23, sur un port
 * local, sur ce que l'application utilise et seulement là.
 *
 * Ce faux suit la source de Grist 1.7.23 (voir l'en-tête de `server/src/plugins/grist.ts`) :
 * - une clé d'API désigne un compte ; inconnue ou absente, 401 ;
 * - `GET /api/orgs/{nom}` : l'organisation, si le compte en est membre, 404 sinon ;
 * - `GET /api/orgs/{nom}/workspaces` : les dossiers et documents de l'organisation, plus le dossier
 *   d'exemples de l'organisation de support (`isSupportWorkspace`), comme Grist ;
 * - `GET /api/docs/{id}` : le document avec `workspace.org`, si le compte y a accès (membre de son
 *   organisation, document public, ou partagé directement avec lui), 403 sinon, 404 s'il n'existe
 *   pas. Le nom de l'organisation y est rendu `o-<id>`, comme Grist le fait pour une organisation
 *   dont l'offre n'a pas de nom propre ;
 * - `GET /api/docs/{id}/tables?expand=column` : les tables et leurs colonnes (`isFormula`,
 *   `formula`, `type`, `label`) ;
 * - `GET .../records` avec `filter`, `sort`, `limit` ; `POST .../records` rend les identifiants
 *   créés ; `PUT .../records` compare une ligne sans ajout. Grist refuse une colonne inconnue (400), comme ici.
 *
 * Tout ce qui arrive est enregistré, y compris ce qui est refusé. Tout autre chemin (suppression,
 * colonnes, tables, SQL…) répond 405 et est gardé à part : aucun test ne doit en voir.
 */

export type FakeColumn = {
  id: string;
  label?: string;
  type?: string;
  isFormula?: boolean;
  formula?: string;
};

export type FakeTable = {
  id: string;
  columns: FakeColumn[];
  records: { id: number; fields: Record<string, unknown> }[];
};

export type FakeGristDocument = {
  id: string;
  name: string;
  /** L'organisation du document, par son nom (`domain`). */
  org: string;
  workspace: string;
  /** Ouvert à tous (comme un document public de Grist). */
  public?: boolean;
  /** Partagé directement avec le compte de service, hors de son organisation. */
  sharedWithService?: boolean;
  tables: FakeTable[];
};

export type GristRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  authorization: string | null;
  body: unknown;
};

export const SERVICE_KEY = "cle-de-service-escouade-0123456789abcdef";

export function startFakeGrist(input: {
  /** Les organisations ; le compte de service n'est membre que de celles marquées `member`. */
  orgs: { id: number; domain: string; member: boolean }[];
  documents: FakeGristDocument[];
}) {
  const orgs = new Map(input.orgs.map((org) => [org.domain, org]));
  const documents = new Map(
    input.documents.map((document) => [
      document.id,
      structuredClone(document) as FakeGristDocument,
    ]),
  );
  const requests: GristRequest[] = [];
  const forbiddenRequests: GristRequest[] = [];
  /** Quand une adresse est posée, chaque requête y est renvoyée (302). */
  let redirectEverythingTo: string | null = null;
  /** Quand posé, chaque requête reçoit un JSON valide de `size` caractères, avec ce statut. */
  let answerEverythingWith: { status: number; size: number } | null = null;
  /**
   * Quand posée, chaque requête lui est d'abord soumise : une réponse qu'elle rend remplace celle du
   * faux (une réponse mal formée de Grist, un 429, un document désigné par un autre identifiant).
   */
  let answerFirst: ((request: GristRequest) => Response | undefined) | null =
    null;
  /** Quand vrai, plus aucune requête ne reçoit de réponse. */
  let silent = false;
  /** Quand vrai, les requêtes qui écrivent ne reçoivent pas de réponse. */
  let silentOnWrite = false;
  const pending: (() => void)[] = [];
  let nextRecordId = 1000;

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const never = () =>
    new Promise<Response>((resolve) => {
      pending.push(() => resolve(json(503, { error: "arrêté" })));
    });

  const memberOf = (domain: string) => orgs.get(domain)?.member === true;
  const canOpen = (document: FakeGristDocument) =>
    memberOf(document.org) ||
    document.public === true ||
    document.sharedWithService === true;
  const orgOf = (document: FakeGristDocument) =>
    orgs.get(document.org) ?? { id: 0, domain: document.org, member: false };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const authorization = request.headers.get("authorization");
      let body: unknown = null;
      if (request.method !== "GET") {
        const text = await request.text();
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = text;
        }
      }
      const record: GristRequest = {
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        authorization,
        body,
      };
      requests.push(record);

      const first = answerFirst?.(record);
      if (first) return first;
      if (silent) return never();
      if (redirectEverythingTo) {
        return new Response(null, {
          status: 302,
          headers: { location: `${redirectEverythingTo}${url.pathname}` },
        });
      }
      if (answerEverythingWith) {
        // Un JSON valide, pour que seule sa taille le fasse refuser.
        const wrapping = '{"error":""}'.length;
        return new Response(
          JSON.stringify({
            error: "x".repeat(
              Math.max(0, answerEverythingWith.size - wrapping),
            ),
          }),
          {
            status: answerEverythingWith.status,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(401, { error: "Bad request: invalid API key" });
      }

      const parts = url.pathname.split("/").filter(Boolean).map(decodeURI);
      // /api/orgs/{nom}
      if (
        request.method === "GET" &&
        parts[0] === "api" &&
        parts[1] === "orgs"
      ) {
        const org = orgs.get(parts[2] ?? "");
        if (!org?.member) return json(404, { error: "organization not found" });
        if (parts.length === 3) {
          return json(200, {
            id: org.id,
            name: org.domain,
            domain: org.domain,
          });
        }
        if (parts.length === 4 && parts[3] === "workspaces") {
          const workspaces = new Map<string, FakeGristDocument[]>();
          for (const document of documents.values()) {
            if (document.org !== org.domain) continue;
            workspaces.set(document.workspace, [
              ...(workspaces.get(document.workspace) ?? []),
              document,
            ]);
          }
          return json(200, [
            ...[...workspaces].map(([name, docs], index) => ({
              id: index + 1,
              name,
              orgDomain: org.domain,
              docs: docs.map((document) => ({
                id: document.id,
                name: document.name,
                urlId: null,
              })),
            })),
            // Le dossier d'exemples de l'organisation de support, que Grist ajoute.
            {
              id: 999,
              name: "Examples & Templates",
              orgDomain: "templates",
              isSupportWorkspace: true,
              docs: [{ id: "ExempleSupport1", name: "Exemple de Grist" }],
            },
          ]);
        }
      }

      if (parts[0] === "api" && parts[1] === "docs") {
        const document = documents.get(parts[2] ?? "");
        if (!document) return json(404, { error: "document not found" });
        if (!canOpen(document)) return json(403, { error: "access denied" });

        if (request.method === "GET" && parts.length === 3) {
          const org = orgOf(document);
          return json(200, {
            id: document.id,
            name: document.name,
            urlId: null,
            access: memberOf(document.org) ? "editors" : "viewers",
            workspace: {
              id: 1,
              name: document.workspace,
              org: { id: org.id, name: org.domain, domain: `o-${org.id}` },
            },
          });
        }
        if (
          request.method === "GET" &&
          parts.length === 4 &&
          parts[3] === "tables"
        ) {
          return json(200, {
            tables: document.tables.map((table) => ({
              id: table.id,
              fields: { tableRef: 1, onDemand: false },
              ...(url.searchParams.get("expand") === "column"
                ? {
                    columns: table.columns.map((column, index) => ({
                      id: column.id,
                      fields: {
                        colRef: index + 1,
                        label: column.label ?? column.id,
                        isFormula: column.isFormula ?? false,
                        type: column.type ?? "Text",
                        formula: column.formula ?? "",
                      },
                    })),
                  }
                : {}),
            })),
          });
        }
        if (
          parts.length === 6 &&
          parts[3] === "tables" &&
          parts[5] === "records"
        ) {
          const table = document.tables.find(
            (candidate) => candidate.id === parts[4],
          );
          if (!table)
            return json(404, { error: `Table not found "${parts[4]}"` });
          const known = new Set(table.columns.map((column) => column.id));

          if (request.method === "GET") {
            let records = [...table.records];
            const filter = url.searchParams.get("filter");
            if (filter) {
              const wanted = JSON.parse(filter) as Record<string, unknown[]>;
              records = records.filter((recordRow) =>
                Object.entries(wanted).every(([column, values]) =>
                  values.includes(
                    column === "id" ? recordRow.id : recordRow.fields[column],
                  ),
                ),
              );
            }
            const sort = url.searchParams.get("sort");
            if (sort) {
              const keys = sort.split(",");
              records.sort((a, b) => {
                for (const key of keys) {
                  const descending = key.startsWith("-");
                  const column = key.replace(/^-/, "");
                  const left = String(a.fields[column] ?? "");
                  const right = String(b.fields[column] ?? "");
                  if (left !== right)
                    return (left < right ? -1 : 1) * (descending ? -1 : 1);
                }
                return 0;
              });
            }
            const limit = url.searchParams.get("limit");
            if (limit) records = records.slice(0, Number(limit));
            return json(200, { records });
          }

          if (!memberOf(document.org))
            return json(403, { error: "No write access" });
          if (silentOnWrite) return never();
          const sent = (body as { records?: unknown } | null)?.records;
          if (!Array.isArray(sent))
            return json(400, { error: "Invalid payload" });
          for (const item of sent as { fields?: Record<string, unknown> }[]) {
            for (const column of Object.keys(item.fields ?? {})) {
              if (!known.has(column))
                return json(400, { error: `Invalid column "${column}"` });
            }
          }
          if (request.method === "POST") {
            const created = (sent as { fields: Record<string, unknown> }[]).map(
              (item) => {
                nextRecordId += 1;
                table.records.push({
                  id: nextRecordId,
                  fields: { ...item.fields },
                });
                return { id: nextRecordId };
              },
            );
            return json(200, { records: created });
          }
          if (
            request.method === "PUT" &&
            sent.length === 1 &&
            record.query.noadd === "true" &&
            record.query.onmany === "none" &&
            record.query.noparse === "true"
          ) {
            const item = sent[0];
            const existing = table.records.find(
              (row) => row.id === item.require.id,
            );
            if (
              !existing ||
              !Object.entries(item.require).every(
                ([name, value]) =>
                  name === "id" || existing.fields[name] === value,
              )
            )
              return json(200, {
                recordIds: [[]],
                addRecordIds: [],
                updateRecordIds: [],
              });
            Object.assign(existing.fields, item.fields);
            return json(200, {
              recordIds: [[existing.id]],
              addRecordIds: [],
              updateRecordIds: [[existing.id]],
            });
          }
        }
      }

      forbiddenRequests.push(record);
      return json(405, { error: "not offered by this fake" });
    },
  });

  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    apiUrl: `${origin}/api`,
    /** La configuration Grist qui désigne ce faux, en http admis par `MCP_ALLOWED_HOSTS`. */
    environment(org = "escouade"): Record<string, string> {
      return {
        LASUITE_GRIST_URL: origin,
        LASUITE_GRIST_API_KEY: SERVICE_KEY,
        LASUITE_GRIST_ORG: org,
        MCP_ALLOWED_HOSTS: `127.0.0.1:${server.port}`,
      };
    },
    documents,
    requests,
    forbiddenRequests,
    redirectEverythingTo(target: string | null) {
      redirectEverythingTo = target;
    },
    answerEverythingWith(answer: { status: number; size: number } | null) {
      answerEverythingWith = answer;
    },
    answerFirst(
      answer: ((request: GristRequest) => Response | undefined) | null,
    ) {
      answerFirst = answer;
    },
    setSilent(value: boolean) {
      silent = value;
      if (!value) for (const release of pending.splice(0)) release();
    },
    setSilentOnWrite(value: boolean) {
      silentOnWrite = value;
      if (!value) for (const release of pending.splice(0)) release();
    },
    stop() {
      for (const release of pending.splice(0)) release();
      server.stop(true);
    },
  };
}
