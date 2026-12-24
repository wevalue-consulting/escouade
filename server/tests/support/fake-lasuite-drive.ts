// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#76) : un faux Fichiers (Drive, La Suite numérique) pour les tests du connecteur, sur le
 * modèle du faux Docs (`fake-lasuite.ts`). Trois serveurs locaux :
 * - Fichiers : son API externe (`/external_api/v1.0`, serveur de ressources OIDC) et la route de ses
 *   fichiers (`/media/item/<id>/<nom>`), comme le proxy de Drive les sert ;
 * - le stockage objet (S3), où part le contenu d'un dépôt, à l'adresse pré-signée que Fichiers rend ;
 * - « ailleurs » : un serveur qui ne doit jamais rien recevoir. Une adresse pré-signée ou une adresse
 *   de contenu qui y mène doit être refusée avant le réseau ; il enregistre tout, pour le vérifier.
 *
 * Et un fournisseur d'identité, comme celui du faux Docs : son point de jetons, avec rotation du
 * jeton de rafraîchissement, pour les tests qui passent par le magasin de connecteurs.
 *
 * Ce faux suit Drive v1.1.1 (vérifié sur une vraie instance de `docker/lasuite/`) sur ce que le
 * connecteur utilise, et seulement là :
 * - un jeton inconnu reçoit un 401 ; une personne ne voit que les éléments auxquels elle a accès, et
 *   un élément qu'elle ne peut pas ouvrir répond 403, un inconnu 404 ; les erreurs ont la forme de
 *   drf-standardized-errors (`{"type", "errors": [{"code", "detail", "attr"}]}`) ;
 * - une liste est paginée et ne montre que les éléments de premier niveau ; `?title=` filtre sans
 *   tenir compte de la casse ; `search` cherche dans toute l'arborescence, s'il est ouvert, sinon 403 ;
 * - avec un indexeur (`setIndexedSearch`, Fichiers v1.2.0), `search` répond 401 à un jeton accepté,
 *   comme le refus de session de django-lasuite (#355) ; les listes ne changent pas ;
 * - `retrieve` rend `type`, `mimetype`, `size`, `upload_state`, `url` (la route du fichier),
 *   `computed_link_reach`, `nb_accesses`, `abilities.children_create` et `abilities.update` ;
 * - créer un fichier (`POST /items/` ou `/items/{dossier}/children/`) demande `type: file`, un nom et
 *   une taille ; l'élément naît `pending`, invisible des listes, et la réponse porte `policy`, une
 *   adresse pré-signée du stockage objet, qui signe `content-length`, `host` et `x-amz-acl` ;
 * - le stockage objet refuse un PUT dont la taille ou l'ACL ne sont pas celles signées ;
 * - `upload-ended` vérifie que l'objet reçu a la taille réservée, puis passe l'élément `ready` (Drive
 *   l'analyse d'abord ; le faux saute cette étape) et le rend, avec l'`id` de l'adresse appelée
 *   (`ItemSerializer`, v1.1.1 et v1.2.0) ;
 * - la route d'un fichier ne sert son contenu qu'à un jeton qui a le droit de le lire, quand la
 *   lecture par jeton est ouverte (`media_auth`) ; sinon 403, comme la configuration livrée par Drive.
 *
 * Tout ce qui arrive est enregistré. Ce que le connecteur ne doit jamais demander (partage,
 * suppression, modification, déplacement, `download`) répond 405 et est gardé à part.
 */

export type FakeItem = {
  id: string;
  title: string;
  type: "file" | "folder";
  /** Pour un fichier : son contenu. */
  content?: string | Uint8Array;
  mimetype?: string;
  /** Les personnes qui peuvent l'ouvrir. La première en est propriétaire. */
  readers: string[];
  /** Les personnes qui peuvent y déposer (un dossier) ou le modifier. */
  editors: string[];
  parentId?: string;
  updatedAt?: string;
  uploadState?: "pending" | "analyzing" | "ready" | "suspicious";
  linkReach?: "restricted" | "authenticated" | "public";
  /**
   * #2178 : mis à la corbeille à cette date. Comme Fichiers v1.2.0, ce qu'il contient l'est aussi,
   * avec `deleted_at` nul. L'élément sort des listes ; son propriétaire le voit encore par `retrieve`,
   * mais ni son contenu, ni sa liste, ni un dépôt ne lui sont ouverts (403) ; pour toute autre
   * personne, il n'existe plus (404).
   */
  deletedAt?: string;
  /**
   * Un fichier dont la route sert plus que ce que ses métadonnées annoncent : `size` vaut
   * `declaredSize`, et la route envoie `streamedBytes` octets (un en-tête PDF, puis du remplissage),
   * morceau par morceau, en comptant ce que le client a tiré (`streams`).
   */
  declaredSize?: number;
  streamedBytes?: number;
};

/** Ce que le client a tiré d'un contenu servi en flux, sur ce que la route pouvait servir. */
export type StreamRecord = { pulled: number; total: number };

export type DriveRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  owner: string | null;
  authorization: string | null;
  contentType: string | null;
  body: string | null;
};

export type StorageRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Uint8Array;
};

const API = "/external_api/v1.0";
/** Un type tel qu'un en-tête HTTP le porte : la route d'un fichier ne sert que de l'ASCII visible. */
const headerSafe = (value: string) => value.replace(/[^\x20-\x7e]/g, "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BUCKET = "/drive-media-storage";

export function startFakeLaSuiteDrive(input: {
  items: FakeItem[];
  pageSize?: number;
}) {
  const items = new Map(input.items.map((item) => [item.id, { ...item }]));
  const requests: DriveRequest[] = [];
  const forbiddenRequests: DriveRequest[] = [];
  const storageRequests: StorageRequest[] = [];
  const elsewhereRequests: StorageRequest[] = [];
  /** Les objets du stockage, par clé (`item/<id>/<nom>`). */
  const objects = new Map<string, Uint8Array>();
  /** Les tailles réservées, par élément. */
  const reserved = new Map<string, number>();
  const accessTokens = new Map<string, string>();
  const refreshTokens = new Map<string, string>();
  const tokenRequests: URLSearchParams[] = [];
  let minted = 0;
  let cutUploadAnswer = false;
  /**
   * #1246. Le corps de la confirmation de dépôt, une fois le dépôt fait côté service : celui de
   * Fichiers (`undefined`), ou un autre, pour une réponse qui se contredit ou se tait.
   */
  let uploadAnswer: ((summary: Record<string, unknown>) => unknown) | undefined;
  let searchOpen = true;
  /** Un indexeur branché chez Fichiers (`SEARCH_INDEXER_*`, `FEATURES_INDEXED_SEARCH` vrai). */
  let indexedSearch = false;
  let contentByToken = true;
  /** Quand une adresse est posée, la policy rendue y mène, au lieu du stockage configuré. */
  let policyOrigin: string | null = null;
  /** Quand une adresse est posée, l'`url` d'un fichier y mène, au lieu de la route de Fichiers. */
  let contentOrigin: string | null = null;
  let redirectEverythingTo: string | null = null;
  /** Quand une adresse est posée, le stockage répond à un envoi par une redirection qui y mène. */
  let storageRedirectTo: string | null = null;
  /** #1253. Quand un statut est posé, le stockage refuse chaque envoi avec ce statut, sans rien garder. */
  let storageRefusal: number | null = null;
  /** Quand une adresse est posée, la route d'un fichier répond par une redirection qui y mène. */
  let mediaRedirectTo: string | null = null;
  /**
   * #372 : quand une réponse est posée, chaque requête de l'API externe d'une personne connue reçoit
   * ce statut et ce corps, au lieu de sa réponse.
   */
  let refusedWith: {
    status: number;
    body: unknown;
    /** #1731 : l'en-tête `Retry-After` de la réponse, s'il est posé. */
    retryAfter?: string;
  } | null = null;
  const streams = new Map<string, StreamRecord>();

  const issueAccessToken = (owner: string) => {
    minted += 1;
    const token = `access-${owner}-${minted}`;
    accessTokens.set(token, owner);
    return token;
  };
  const issueRefreshToken = (owner: string) => {
    minted += 1;
    const token = `refresh-${owner}-${minted}`;
    refreshTokens.set(token, owner);
    return token;
  };

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const error = (status: number, code: string, detail: string) =>
    json(status, {
      type: "client_error",
      errors: [{ code, detail, attr: null }],
    });
  const denied = () =>
    error(
      403,
      "permission_denied",
      "You do not have permission to perform this action.",
    );

  const record = (request: Request, url: URL, body: string | null) => {
    const authorization = request.headers.get("authorization");
    const token = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : null;
    return {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      owner: token ? (accessTokens.get(token) ?? null) : null,
      authorization,
      contentType: request.headers.get("content-type"),
      body,
    } satisfies DriveRequest;
  };

  const lineage = (item: FakeItem) => {
    const chain: FakeItem[] = [];
    for (
      let current: FakeItem | undefined = item;
      current;
      current = current.parentId ? items.get(current.parentId) : undefined
    )
      chain.push(current);
    return chain;
  };
  const canRead = (item: FakeItem, owner: string) =>
    lineage(item).some((ancestor) => ancestor.readers.includes(owner));
  const canEdit = (item: FakeItem, owner: string) =>
    lineage(item).some((ancestor) => ancestor.editors.includes(owner));
  const trashed = (item: FakeItem) =>
    lineage(item).some((ancestor) => ancestor.deletedAt !== undefined);
  const owns = (item: FakeItem, owner: string) =>
    lineage(item).some((ancestor) => ancestor.readers[0] === owner);
  const listed = (item: FakeItem) =>
    (item.uploadState ?? "ready") !== "pending" && !trashed(item);
  const fileKey = (item: FakeItem) => `item/${item.id}/${item.title}`;

  let storageOrigin = "";
  let driveOrigin = "";
  /**
   * #1253. Fichiers v1.2.0 (`create_child`, `manage_unique_title`) : dans un dossier, un titre déjà
   * porté par un élément non supprimé, même en attente et absent des listes, prend le suffixe `_NN`
   * suivant (`releve_01.txt`). Au premier niveau, le titre reste tel quel.
   */
  const uniqueTitle = (parentId: string | undefined, title: string) => {
    if (!parentId) return title;
    const siblings = [...items.values()]
      .filter((item) => item.parentId === parentId && !item.deletedAt)
      .map((item) => item.title);
    if (!siblings.includes(title)) return title;
    const dot = title.lastIndexOf(".");
    const base = dot > 0 ? title.slice(0, dot) : title;
    const ext = dot > 0 ? title.slice(dot) : "";
    const litteral = (text: string) =>
      text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const numbered = new RegExp(`^${litteral(base)}_(\\d+)${litteral(ext)}$`);
    const highest = Math.max(
      0,
      ...siblings.map((sibling) => Number(numbered.exec(sibling)?.[1] ?? 0)),
    );
    return `${base}_${String(highest + 1).padStart(2, "0")}${ext}`;
  };

  const summary = (item: FakeItem) => {
    const reach =
      lineage(item).find((ancestor) => ancestor.linkReach)?.linkReach ??
      "restricted";
    const bytes =
      item.content === undefined
        ? undefined
        : typeof item.content === "string"
          ? new TextEncoder().encode(item.content).byteLength
          : item.content.byteLength;
    return {
      id: item.id,
      title: item.title,
      type: item.type,
      updated_at: item.updatedAt ?? "2026-12-01T09:00:00Z",
      created_at: "2026-12-01T09:00:00Z",
      numchild: [...items.values()].filter(
        (child) => child.parentId === item.id && listed(child),
      ).length,
      upload_state: item.type === "file" ? (item.uploadState ?? "ready") : null,
      mimetype: item.type === "file" ? (item.mimetype ?? "text/plain") : null,
      size: item.type === "file" ? (item.declaredSize ?? bytes ?? null) : null,
      url:
        item.type === "file"
          ? `${contentOrigin ?? driveOrigin}/media/${encodeURI(fileKey(item))}`
          : null,
      link_reach: item.linkReach ?? "restricted",
      computed_link_reach: reach,
      nb_accesses: new Set(
        lineage(item).flatMap((ancestor) => ancestor.readers),
      ).size,
    };
  };
  // #1081 : pagination de Drive par numéro, mais l'adresse proposée part
  // exprès « ailleurs ». Le connecteur doit reconstruire sa propre requête.
  const page = (url: URL, list: FakeItem[]) => {
    const size = input.pageSize ?? 20;
    const number = Number(url.searchParams.get("page") ?? 1);
    const start = (number - 1) * size;
    const link = (n: number) =>
      `${elsewhereOrigin}/piege?page=${n}&token=secret-de-suite`;
    return json(200, {
      count: list.length,
      next: start + size < list.length ? link(number + 1) : null,
      previous: start > 0 ? link(number - 1) : null,
      results: list.slice(start, start + size).map(summary),
    });
  };

  const driveServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const body =
        request.method === "GET"
          ? null
          : await request.text().catch(() => null);
      const sent = record(request, url, body);
      requests.push(sent);
      const owner = sent.owner;

      if (redirectEverythingTo) {
        return new Response(null, {
          status: 302,
          headers: { location: `${redirectEverythingTo}${url.pathname}` },
        });
      }

      // La route d'un fichier, comme le proxy de Fichiers la sert.
      if (request.method === "GET" && url.pathname.startsWith("/media/")) {
        const key = decodeURI(url.pathname.slice("/media/".length));
        const id = key.split("/")[1] ?? "";
        const item = items.get(id);
        if (
          !item ||
          !owner ||
          !contentByToken ||
          !canRead(item, owner) ||
          trashed(item)
        )
          return error(403, "permission_denied", "Forbidden");
        if (mediaRedirectTo)
          return new Response(null, {
            status: 302,
            headers: { location: `${mediaRedirectTo}${url.pathname}` },
          });
        if (item.streamedBytes !== undefined) {
          const record: StreamRecord = { pulled: 0, total: item.streamedBytes };
          streams.set(id, record);
          const chunk = new Uint8Array(64 * 1024).fill(0x20);
          chunk.set(new TextEncoder().encode("%PDF-1.4\n"));
          return new Response(
            new ReadableStream({
              pull(controller) {
                const left = record.total - record.pulled;
                if (left <= 0) return controller.close();
                const part =
                  left < chunk.byteLength ? chunk.slice(0, left) : chunk;
                record.pulled += part.byteLength;
                controller.enqueue(part);
              },
            }),
            { status: 200, headers: { "content-type": "application/pdf" } },
          );
        }
        const content = item.content ?? "";
        // Une copie : `Response` veut un tableau sur un `ArrayBuffer`, pas sur un tampon partagé.
        return new Response(
          typeof content === "string" ? content : new Uint8Array(content),
          {
            status: 200,
            headers: {
              "content-type": headerSafe(item.mimetype ?? "text/plain"),
            },
          },
        );
      }

      if (!url.pathname.startsWith(`${API}/`)) {
        return error(404, "not_found", "Not found.");
      }
      if (!owner) {
        return error(
          401,
          "authentication_failed",
          "Login failed: No user found for the given access token.",
        );
      }
      if (refusedWith) {
        const refus = json(refusedWith.status, refusedWith.body);
        if (refusedWith.retryAfter !== undefined)
          refus.headers.set("retry-after", refusedWith.retryAfter);
        return refus;
      }
      const segments = url.pathname
        .slice(API.length)
        .split("/")
        .filter(Boolean);

      // GET /users/me/
      if (request.method === "GET" && segments.join("/") === "users/me") {
        return json(200, {
          id: `user-${owner}`,
          email: `${owner}@ministere.test`,
        });
      }

      // GET /items/ : le premier niveau visible ; ?title= filtre.
      if (request.method === "GET" && segments.join("/") === "items") {
        const title = url.searchParams.get("title")?.toLowerCase() ?? "";
        return page(
          url,
          [...items.values()]
            .filter(
              (item) =>
                item.readers.includes(owner) &&
                !(
                  item.parentId &&
                  canRead(items.get(item.parentId) as FakeItem, owner)
                ),
            )
            .filter(listed)
            .filter((item) => item.title.toLowerCase().includes(title))
            .sort((a, b) =>
              (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
            ),
        );
      }

      // GET /items/search/ : toute l'arborescence, si l'action est ouverte.
      if (request.method === "GET" && segments.join("/") === "items/search") {
        if (!searchOpen) return denied();
        /*
         * Avec un indexeur, Fichiers v1.2.0 cherche par `_indexed_search`, décoré par
         * `refresh_oidc_access_token` de django-lasuite (0.1.0 à 1.2.1) : il veut le jeton OIDC
         * gardé dans la session du navigateur. Un appel par jeton n'a pas de session : le
         * décorateur répond 401, par une `JsonResponse` (pas au format de drf-standardized-errors),
         * avec une adresse de reconnexion silencieuse, avant que l'indexeur soit interrogé. Le
         * jeton, lui, a été accepté. Corps observé sur la pile d'essai de la PR 353.
         */
        if (indexedSearch) {
          const refreshUrl = `${idpOrigin}/realms/lasuite/protocol/openid-connect/auth?response_type=code&client_id=drive&prompt=none&state=etat-de-test`;
          return new Response(
            JSON.stringify({
              error: "the authentication session has expired",
              refresh_url: refreshUrl,
            }),
            {
              status: 401,
              headers: {
                "content-type": "application/json",
                refresh_url: refreshUrl,
              },
            },
          );
        }
        const title = url.searchParams.get("title")?.toLowerCase() ?? "";
        return page(
          url,
          [...items.values()]
            .filter((item) => canRead(item, owner))
            .filter(listed)
            .filter((item) => item.title.toLowerCase().includes(title)),
        );
      }

      // POST /items/ et POST /items/{id}/children/ : réserver un fichier.
      const atTop = segments.length === 1 && segments[0] === "items";
      const under =
        segments.length === 3 &&
        segments[0] === "items" &&
        UUID.test(segments[1] ?? "") &&
        segments[2] === "children";
      if (request.method === "POST" && (atTop || under)) {
        let parent: FakeItem | undefined;
        if (under) {
          parent = items.get(segments[1] ?? "");
          if (!parent)
            return error(404, "not_found", "No Item matches the given query.");
          if (trashed(parent) && !owns(parent, owner))
            return error(404, "not_found", "No Item matches the given query.");
          if (
            !canRead(parent, owner) ||
            !canEdit(parent, owner) ||
            trashed(parent)
          )
            return denied();
          if (parent.type !== "folder")
            return error(
              400,
              "item_create_child_type_folder_only",
              "Only folders can have children.",
            );
        }
        const asked = JSON.parse(body ?? "null") as {
          type?: unknown;
          filename?: unknown;
          size?: unknown;
        } | null;
        if (asked?.type !== "file")
          return error(400, "invalid", "The connector only reserves files.");
        if (typeof asked.filename !== "string" || asked.filename === "")
          return json(400, {
            type: "validation_error",
            errors: [
              {
                code: "required",
                detail: "This field is required for files.",
                attr: "filename",
              },
            ],
          });
        if (typeof asked.size !== "number")
          return json(400, {
            type: "validation_error",
            errors: [
              {
                code: "required",
                detail: "This field is required for uploads.",
                attr: "size",
              },
            ],
          });
        minted += 1;
        // Des lettres dans l'identifiant, pour qu'une casse différente se voie (#1246).
        const id = `00000000-0000-4000-a000-${String(minted).padStart(12, "0")}`;
        const item: FakeItem = {
          id,
          title: uniqueTitle(parent?.id, asked.filename),
          type: "file",
          readers: [owner],
          editors: [owner],
          ...(parent ? { parentId: parent.id } : {}),
          uploadState: "pending",
          mimetype: "application/octet-stream",
          updatedAt: "2026-12-06T10:00:00Z",
        };
        items.set(id, item);
        reserved.set(id, asked.size);
        const key = encodeURI(fileKey(item));
        const policy = `${policyOrigin ?? storageOrigin}${BUCKET}/${key}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=test%2F20261206%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261206T100000Z&X-Amz-Expires=60&X-Amz-SignedHeaders=content-length%3Bhost%3Bx-amz-acl&X-Amz-Signature=${"0".repeat(64)}`;
        return json(201, { ...summary(item), policy });
      }

      // POST /items/{id}/upload-ended/
      if (
        request.method === "POST" &&
        segments.length === 3 &&
        segments[0] === "items" &&
        segments[2] === "upload-ended"
      ) {
        const item = items.get(segments[1] ?? "");
        if (!item)
          return error(404, "not_found", "No Item matches the given query.");
        if (!canEdit(item, owner)) return denied();
        if (item.uploadState !== "pending")
          return error(
            400,
            "item_upload_state_not_pending",
            "This action is only available for items in PENDING state.",
          );
        const object = objects.get(fileKey(item));
        if (!object) return error(400, "missing", "The file was not uploaded.");
        if (object.byteLength !== reserved.get(item.id))
          return error(
            400,
            "file_size_mismatch",
            "The uploaded file size does not match the reserved size.",
          );
        item.content = object;
        item.uploadState = "ready";
        item.mimetype = item.title.endsWith(".md")
          ? "text/markdown"
          : item.title.endsWith(".csv")
            ? "text/csv"
            : "text/plain";
        // #1244. Le dépôt est confirmé côté service, mais la réponse est coupée.
        if (cutUploadAnswer) return new Response('{"id":');
        if (uploadAnswer) return json(200, uploadAnswer(summary(item)));
        return json(200, summary(item));
      }

      // GET /items/{id}/ et GET /items/{id}/children/
      if (
        request.method === "GET" &&
        segments[0] === "items" &&
        UUID.test(segments[1] ?? "") &&
        (segments.length === 2 ||
          (segments.length === 3 && segments[2] === "children"))
      ) {
        const item = items.get(segments[1] ?? "");
        if (!item)
          return error(404, "not_found", "No Item matches the given query.");
        if (trashed(item) && !owns(item, owner))
          return error(404, "not_found", "No Item matches the given query.");
        if (!canRead(item, owner)) return denied();
        if (segments.length === 2) {
          return json(200, {
            ...summary(item),
            path: lineage(item)
              .reverse()
              .map(({ id }) => id)
              .join("."),
            is_restricted: false,
            deleted_at: item.deletedAt ?? null,
            abilities: {
              retrieve: true,
              children_create:
                item.type === "folder" &&
                canEdit(item, owner) &&
                !trashed(item),
              // #1381 : `can_update` de Drive 1.2.0, pour un éditeur ou le propriétaire.
              update: canEdit(item, owner) && !trashed(item),
              // #2178 : `can_get` et `can_restore` de Drive 1.2.0.
              media_auth: !trashed(item),
              restore: owns(item, owner),
            },
          });
        }
        if (trashed(item)) return denied();
        return page(
          url,
          [...items.values()].filter(
            (child) => child.parentId === item.id && listed(child),
          ),
        );
      }

      forbiddenRequests.push(sent);
      return error(
        405,
        "method_not_allowed",
        `Method "${request.method}" not allowed.`,
      );
    },
  });

  const storageLike = (sink: StorageRequest[], store: boolean) =>
    Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url);
        const bytes = new Uint8Array(await request.arrayBuffer());
        sink.push({
          method: request.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          headers: Object.fromEntries(request.headers),
          body: bytes,
        });
        if (!store) return new Response("nobody here", { status: 200 });
        if (storageRedirectTo)
          return new Response(null, {
            status: 307,
            headers: { location: `${storageRedirectTo}${url.pathname}` },
          });
        if (storageRefusal !== null)
          return new Response(
            storageRefusal === 507
              ? "<Error><Code>XMinioStorageFull</Code><Message>Storage backend has reached its minimum free drive threshold.</Message></Error>"
              : "<Error><Code>InternalError</Code></Error>",
            { status: storageRefusal },
          );
        if (request.method !== "PUT" || !url.pathname.startsWith(`${BUCKET}/`))
          return new Response("<Error><Code>MethodNotAllowed</Code></Error>", {
            status: 405,
          });
        if (request.headers.get("x-amz-acl") !== "private")
          return new Response(
            "<Error><Code>SignatureDoesNotMatch</Code></Error>",
            { status: 403 },
          );
        const key = decodeURI(url.pathname.slice(BUCKET.length + 1));
        const id = key.split("/")[1] ?? "";
        if (Number(request.headers.get("content-length")) !== reserved.get(id))
          return new Response(
            "<Error><Code>SignatureDoesNotMatch</Code></Error>",
            { status: 403 },
          );
        objects.set(key, bytes);
        return new Response(null, { status: 200 });
      },
    });
  const idp = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const form = new URLSearchParams(await request.text());
      tokenRequests.push(form);
      if (form.get("grant_type") !== "refresh_token")
        return json(400, { error: "unsupported_grant_type" });
      const presented = form.get("refresh_token") ?? "";
      const owner = refreshTokens.get(presented);
      if (!owner) return json(400, { error: "invalid_grant" });
      // Rotation : le jeton présenté ne servira plus.
      refreshTokens.delete(presented);
      return json(200, {
        token_type: "Bearer",
        expires_in: 300,
        access_token: issueAccessToken(owner),
        refresh_token: issueRefreshToken(owner),
        scope: "openid offline_access",
      });
    },
  });
  const storage = storageLike(storageRequests, true);
  const elsewhere = storageLike(elsewhereRequests, false);

  driveOrigin = `http://127.0.0.1:${driveServer.port}`;
  storageOrigin = `http://127.0.0.1:${storage.port}`;
  const elsewhereOrigin = `http://127.0.0.1:${elsewhere.port}`;
  const idpOrigin = `http://127.0.0.1:${idp.port}`;
  const allowedHosts = [
    `127.0.0.1:${driveServer.port}`,
    `127.0.0.1:${storage.port}`,
    `127.0.0.1:${elsewhere.port}`,
    `127.0.0.1:${idp.port}`,
  ].join(",");

  return {
    driveOrigin,
    driveApiUrl: `${driveOrigin}${API}`,
    storageOrigin,
    elsewhereOrigin,
    bucketPath: BUCKET,
    allowedHosts,
    /** La configuration qui désigne ce faux, dépôt ouvert sur le seau du faux stockage. */
    environment(): Record<string, string> {
      return {
        LASUITE_DRIVE_URL: driveOrigin,
        LASUITE_OIDC_AUTHORIZATION_URL: `${idpOrigin}/realms/lasuite/protocol/openid-connect/auth`,
        LASUITE_OIDC_TOKEN_URL: `${idpOrigin}/realms/lasuite/protocol/openid-connect/token`,
        LASUITE_DRIVE_STORAGE_URL: `${storageOrigin}${BUCKET}`,
        MCP_ALLOWED_HOSTS: allowedHosts,
      };
    },
    items,
    objects,
    requests,
    forbiddenRequests,
    storageRequests,
    elsewhereRequests,
    tokenRequests,
    issueAccessToken,
    issueRefreshToken,
    /**
     * #1418 : la session hors ligne de cette personne a expiré chez le fournisseur d'identité. Ses
     * jetons de rafraîchissement, quels qu'ils soient après rotation, répondent `invalid_grant`.
     */
    expireRefreshTokensOf(owner: string) {
      for (const [token, of] of refreshTokens)
        if (of === owner) refreshTokens.delete(token);
    },
    cutUploadAnswer(cut: boolean) {
      cutUploadAnswer = cut;
    },
    answerUploadWith(
      answer: ((summary: Record<string, unknown>) => unknown) | undefined,
    ) {
      uploadAnswer = answer;
    },
    setSearchOpen(open: boolean) {
      searchOpen = open;
    },
    setIndexedSearch(indexed: boolean) {
      indexedSearch = indexed;
    },
    refuseWith(
      answer: { status: number; body: unknown; retryAfter?: string } | null,
    ) {
      refusedWith = answer;
    },
    setContentByToken(open: boolean) {
      contentByToken = open;
    },
    policyOn(origin: string | null) {
      policyOrigin = origin;
    },
    contentOn(origin: string | null) {
      contentOrigin = origin;
    },
    redirectEverythingTo(origin: string | null) {
      redirectEverythingTo = origin;
    },
    storageRedirectsTo(origin: string | null) {
      storageRedirectTo = origin;
    },
    storageRefusesWith(status: number | null) {
      storageRefusal = status;
    },
    mediaRedirectsTo(origin: string | null) {
      mediaRedirectTo = origin;
    },
    streams,
    stop() {
      driveServer.stop(true);
      storage.stop(true);
      elsewhere.stop(true);
      idp.stop(true);
    },
  };
}
