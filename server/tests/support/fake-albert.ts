// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un faux Albert pour les tests des collections (#11) : l'API publique d'Albert (0.9.5,
 * `https://albert.api.etalab.gouv.fr/openapi.json`), sur un port local, sous `/v1`.
 *
 * Ce faux suit Albert sur ce que le transport utilise, et seulement là :
 * - une clé désigne un compte ; inconnue ou absente, elle reçoit un 401 ;
 * - `GET /v1/me` rend le compte de la clé (`MeResponse` : `id`, `email`…) ;
 * - `GET /v1/collections` est paginé par `offset` et `limit` (de 1 à 100, 10 par défaut, 422
 *   au-delà) et rend les collections du compte ET les collections publiques des autres comptes,
 *   chacune avec son `owner` : c'est ce que fait Albert (`DocumentManager.get_collections`
 *   d'OpenGateRAG 0.2.3, `etalab-ia/OpenGateRAG`) ;
 * - `GET /v1/collections/{id}` et `GET /v1/documents/{id}` répondent 404 pour ce que le compte ne
 *   voit pas ;
 * - `POST /v1/search` : une collection demandée que le compte ne voit pas répond 404 ; une liste
 *   `collection_ids` vide cherche dans TOUTES les collections visibles, publiques des autres
 *   comptes comprises (`search_chunks`, même source). Le score est le nombre de mots de la
 *   requête trouvés dans l'extrait ;
 * - un extrait (`Chunk`) porte `collection_id` et `document_id`, jamais le nom du document.
 *
 * Tout ce qui arrive est enregistré, y compris ce qui est refusé, pour vérifier ce qui n'a PAS été
 * appelé. Les chemins que le transport n'utilise jamais (création, modification, suppression)
 * répondent 405 et sont gardés à part.
 */

export const ALBERT_KEY = "cle-albert-du-deploiement";
export const OTHER_KEY = "cle-albert-d-un-autre-compte";

export type FakeAlbertAccount = { id: number; key: string; email: string };

export type FakeCollection = {
  id: number;
  name: string;
  description?: string | null;
  owner: number;
  visibility: "private" | "public";
};

export type FakeAlbertDocument = {
  id: number;
  name: string;
  collectionId: number;
  /** Les extraits du document, dans l'ordre. */
  chunks: { id: number; content: string }[];
};

export type AlbertRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  authorization: string | null;
  /** Le compte de la clé, ou null quand elle est inconnue ou absente. */
  account: number | null;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const notFound = (detail: string) => json(404, { detail });

const COLLECTION_PATH = /^\/v1\/collections\/(\d+)$/;
const DOCUMENT_PATH = /^\/v1\/documents\/(\d+)$/;

export function startFakeAlbert(input: {
  accounts?: FakeAlbertAccount[];
  collections: FakeCollection[];
  documents: FakeAlbertDocument[];
}) {
  const accounts = input.accounts ?? [
    { id: 7, key: ALBERT_KEY, email: "service@example.test" },
    { id: 8, key: OTHER_KEY, email: "autre@example.test" },
  ];
  const collections = input.collections.map((collection) => ({
    ...collection,
  }));
  const documents = input.documents.map((document) => ({ ...document }));
  const requests: AlbertRequest[] = [];
  const forbiddenRequests: AlbertRequest[] = [];
  let redirectEverythingTo: string | null = null;

  const accountOf = (authorization: string | null) => {
    const key = (authorization ?? "").match(/^Bearer (.+)$/)?.[1];
    return accounts.find((account) => account.key === key) ?? null;
  };
  const visibleTo = (account: number) =>
    collections.filter(
      (collection) =>
        collection.owner === account || collection.visibility === "public",
    );
  const asCollection = (collection: FakeCollection) => ({
    object: "collection",
    id: collection.id,
    name: collection.name,
    owner: collection.owner,
    description: collection.description ?? null,
    visibility: collection.visibility,
    created: 1_764_000_000,
    updated: 1_764_000_000,
    documents: documents.filter(
      (document) => document.collectionId === collection.id,
    ).length,
    size: 0,
  });
  const words = (text: string) =>
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2);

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
      const account = accountOf(authorization);
      const record: AlbertRequest = {
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body,
        authorization,
        account: account?.id ?? null,
      };
      requests.push(record);

      if (redirectEverythingTo)
        return new Response(null, {
          status: 302,
          headers: { location: redirectEverythingTo },
        });
      if (!account) return json(401, { detail: "Invalid API key." });

      const path = url.pathname;
      if (request.method === "GET" && path === "/v1/me")
        return json(200, {
          object: "userInfo",
          id: account.id,
          email: account.email,
          name: null,
          organization_id: 1,
          permissions: [],
          limits: [],
          expires: null,
        });

      if (request.method === "GET" && path === "/v1/collections") {
        const limit = Number(url.searchParams.get("limit") ?? "10");
        const offset = Number(url.searchParams.get("offset") ?? "0");
        if (
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          !Number.isInteger(offset) ||
          offset < 0
        )
          return json(422, { detail: "limit must be between 1 and 100." });
        const visible = visibleTo(account.id).sort((a, b) => a.id - b.id);
        return json(200, {
          object: "list",
          data: visible.slice(offset, offset + limit).map(asCollection),
        });
      }

      const collectionId = path.match(COLLECTION_PATH)?.[1];
      if (request.method === "GET" && collectionId) {
        const collection = visibleTo(account.id).find(
          (candidate) => candidate.id === Number(collectionId),
        );
        return collection
          ? json(200, asCollection(collection))
          : notFound("Collection not found.");
      }

      const documentId = path.match(DOCUMENT_PATH)?.[1];
      if (request.method === "GET" && documentId) {
        const visible = new Set(
          visibleTo(account.id).map((collection) => collection.id),
        );
        const document = documents.find(
          (candidate) =>
            candidate.id === Number(documentId) &&
            visible.has(candidate.collectionId),
        );
        return document
          ? json(200, {
              object: "document",
              id: document.id,
              name: document.name,
              collection_id: document.collectionId,
              created: 1_764_000_000,
              chunks: document.chunks.length,
              size: 0,
            })
          : notFound("Document not found.");
      }

      if (request.method === "POST" && path === "/v1/search") {
        const asked = (body ?? {}) as Record<string, unknown>;
        const visible = visibleTo(account.id).map(
          (collection) => collection.id,
        );
        const askedIds = Array.isArray(asked.collection_ids)
          ? (asked.collection_ids as number[])
          : [];
        for (const id of askedIds)
          if (!visible.includes(id))
            return notFound(`Collection ${id} not found.`);
        // Albert : une liste vide cherche partout où le compte voit.
        const searched = askedIds.length > 0 ? askedIds : visible;
        const query = typeof asked.query === "string" ? asked.query : "";
        const limit = typeof asked.limit === "number" ? asked.limit : 10;
        const wanted = new Set(words(query));
        const hits = documents
          .filter((document) => searched.includes(document.collectionId))
          .flatMap((document) =>
            document.chunks.map((chunk) => ({
              score: words(chunk.content).filter((word) => wanted.has(word))
                .length,
              chunk: {
                object: "chunk",
                id: chunk.id,
                collection_id: document.collectionId,
                document_id: document.id,
                content: chunk.content,
                metadata: null,
              },
            })),
          )
          .filter((hit) => hit.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit);
        return json(200, {
          object: "list",
          data: hits.map((hit) => ({
            method: asked.method ?? "semantic",
            score: hit.score,
            chunk: hit.chunk,
          })),
          usage: { prompt_tokens: 0, total_tokens: 0 },
        });
      }

      forbiddenRequests.push(record);
      return json(405, { detail: "Method Not Allowed" });
    },
  });

  const origin = `http://127.0.0.1:${server.port}`;
  return {
    origin,
    apiUrl: `${origin}/v1`,
    /** La configuration des modèles qui désigne ce faux, en http admis par `MCP_ALLOWED_HOSTS`. */
    environment(key = ALBERT_KEY): Record<string, string> {
      return {
        OPENAI_BASE_URL: `${origin}/v1`,
        OPENAI_API_KEY: key,
        MCP_ALLOWED_HOSTS: `127.0.0.1:${server.port}`,
      };
    },
    collections,
    documents,
    requests,
    forbiddenRequests,
    /** Toutes les requêtes reçues vers `/v1/search`. */
    searches() {
      return requests.filter((request) => request.path === "/v1/search");
    },
    redirectEverythingTo(target: string | null) {
      redirectEverythingTo = target;
    },
    stop() {
      server.stop(true);
    },
  };
}
