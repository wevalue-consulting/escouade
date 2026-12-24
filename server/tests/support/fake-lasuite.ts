// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un faux La Suite pour les tests du connecteur Docs : l'API externe de Docs (un serveur de
 * ressources OIDC, `/external_api/v1.0`) et le point de jetons du fournisseur d'identité, chacun sur
 * son port local.
 *
 * Ce faux suit Docs v6.1.1 sur ce que le connecteur utilise, et seulement là :
 * - un jeton d'accès désigne une personne ; inconnu, il reçoit un 401, comme le fait Docs quand
 *   l'introspection le refuse ;
 * - une personne ne voit que les documents auxquels elle a accès ; un document qu'elle ne peut pas
 *   ouvrir répond 403, un document inconnu 404 ;
 * - une liste est paginée (`{count, next, previous, results}`) et ne montre que les documents de
 *   premier niveau ; `?title=` filtre sur le titre, sans tenir compte de la casse ; Escouade
 *   (#1413) : `?is_creator_me=true` ne garde que ceux que la personne a créés, et `page_size` (20 par
 *   défaut, `maxPageSize` au plus) et `page` découpent la liste en pages, avec `next`. Sans l'un ni
 *   l'autre, toute la liste tient dans une page, comme avant ;
 * - créer avec un fichier : l'extension doit être `.md` ou `.docx`, et le titre du document est le
 *   nom du fichier, extension comprise ; sans fichier, le titre envoyé ;
 * - sous un parent, il faut pouvoir modifier le parent, et l'enfant hérite de ses accès ;
 * - Escouade (#637) : renommer (`PATCH /documents/{id}/`, l'action `partial_update`, que
 *   l'exploitant ajoute à `EXTERNAL_API`) demande de pouvoir modifier le document ; le faux n'en
 *   écrit que `title`, le seul champ que le connecteur envoie. Ouverte par défaut, comme dans la configuration que le guide décrit ; fermée
 *   (`setPartialUpdateOpen(false)`), elle répond 403, comme Docs quand l'action manque à
 *   `EXTERNAL_API` (`ResourceServerClientPermission`).
 *
 * Tout ce qui arrive est enregistré, y compris ce qui est refusé, pour vérifier ce qui n'a PAS été
 * appelé. Les chemins que le connecteur n'utilise jamais (partage, suppression, déplacement, toute
 * autre modification qu'un renommage) répondent 405 et sont gardés à part.
 */

export type FakeDocument = {
  id: string;
  title: string;
  /**
   * Le Markdown du document. Escouade (#1314) : null comme Docs le rend pour un document qui n'a pas
   * encore de contenu (créé sans, ou en préparation).
   */
  content: string | null;
  /** Les personnes qui peuvent l'ouvrir. La première en est propriétaire. */
  readers: string[];
  /** Les personnes qui peuvent le modifier, et donc y créer un sous-document. */
  editors: string[];
  parentId?: string;
  createdAt?: string;
  updatedAt?: string;
  /**
   * Qui l'ouvre par son lien, comme le rend Docs dans `computed_link_reach` : `restricted` par
   * défaut. Un enfant hérite de celui de son parent quand le sien n'est pas donné.
   */
  linkReach?: "restricted" | "authenticated" | "public";
  /**
   * Escouade (#1707) : mis à la corbeille de Docs à cette date. Comme Docs v6.1.1, un document dont
   * un ancêtre est à la corbeille l'est aussi (`ancestors_deleted_at`). Il sort des listes ; son
   * propriétaire (celui du document ou d'un ancêtre) le voit encore par `retrieve`, avec
   * `deleted_at`, mais ne le lit pas (`formatted_content` et `children_list` : 403) ; pour toute
   * autre personne, il n'existe plus (404).
   */
  deletedAt?: string;
};

export type DocsRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  /** La personne du jeton, ou null quand il est inconnu ou absent. */
  owner: string | null;
  authorization: string | null;
  contentType: string | null;
};

export type CreatedDocument = {
  owner: string;
  id: string;
  title: string;
  content: string;
  parentId: string | null;
  /** `multipart` : un fichier converti ; `json` : un titre seul. */
  via: "multipart" | "json";
  fileName: string | null;
};

/** Escouade (#637) : un renommage que le faux a appliqué (`PATCH /documents/{id}/`). */
export type RenamedDocument = {
  owner: string;
  id: string;
  title: string;
  /** Le corps reçu tel quel, pour vérifier qu'il ne porte que `title`. */
  body: unknown;
};

const API = "/external_api/v1.0";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** #1151 : le rôle d'une personne sur un document du faux, comme le rend Docs (`user_role`). */
function roleOf(document: FakeDocument, person: string) {
  if (document.readers[0] === person) return "owner";
  if (document.editors.includes(person)) return "editor";
  if (document.readers.includes(person)) return "reader";
  return null;
}

export function startFakeLaSuite(input: {
  documents: FakeDocument[];
  /** Docs sans `CONVERSION_UPLOAD_ENABLED` : un fichier envoyé est refusé. */
  conversionUploadEnabled?: boolean;
  /**
   * #1151 : l'adresse du compte Docs de chaque personne, que rendent `GET users/me/` et la liste des
   * accès. Une personne absente n'a pas d'adresse connue : `users/me` répond 404, comme avant.
   */
  emails?: Record<string, string>;
  /** #1413 : le plus grand `page_size` accepté, 200 comme dans Docs v6.1.1. */
  maxPageSize?: number;
}) {
  const emails = input.emails ?? {};
  /**
   * #1151 : `document_access` avec l'action `list` dans `EXTERNAL_API`. Fermée par défaut, comme dans
   * Docs v6.1.1 : la route n'est pas enregistrée et répond 404.
   */
  let documentAccessOpen = false;
  const documents = new Map(
    input.documents.map((document) => [document.id, { ...document }]),
  );
  const requests: DocsRequest[] = [];
  const forbiddenRequests: DocsRequest[] = [];
  const created: CreatedDocument[] = [];
  const renamed: RenamedDocument[] = [];
  /** #637 : `partial_update` dans les actions de `EXTERNAL_API`. */
  let partialUpdateOpen = true;
  /**
   * #1707 : `formatted_content` dans les actions de `EXTERNAL_API`. Absente des actions par défaut de
   * Docs v6.1.1 : l'exploitant l'ajoute (guide). Fermée, la lecture est refusée (403) avant de
   * chercher le document (`ResourceServerClientPermission.has_permission`).
   */
  let formattedContentOpen = true;
  /** #637 : quand vrai, un renommage est appliqué mais reçoit une réponse qui n'est pas du JSON. */
  let renameAnswerUnreadable = false;
  /** Revue de la PR 644 : quand un statut est posé, chaque renommage est refusé par lui. */
  let renameFailure: number | null = null;
  /** #1417 : tant qu'elle est posée, chaque renommage attend avant d'être traité. */
  let renameHold: Promise<void> | null = null;
  /**
   * Revue de la PR 644 : quand un identifiant est posé, la réponse à une création le donne à la
   * place de celui du document créé (un Docs qui rendrait, par exemple, l'identifiant du parent).
   */
  let creationAnswerId: string | null = null;
  /** #1046 : quand un statut est posé, chaque création répond par lui, sans rien créer. */
  let creationFailure: number | null = null;
  const tokenRequests: URLSearchParams[] = [];
  /** #75 : ce que le point de révocation a reçu (RFC 7009), refusé compris. */
  const revocationRequests: URLSearchParams[] = [];
  /** #75 : quand un statut est posé, le point de révocation répond par lui, sans rien révoquer. */
  let failRevocationWith: number | null = null;
  /**
   * #1046 : quand un statut est posé, le point de jetons répond par lui à chaque renouvellement,
   * sans rien renouveler ni rien retirer, comme un fournisseur d'identité en panne ou surchargé.
   */
  let failTokenWith: number | null = null;
  let conversionUploadEnabled = input.conversionUploadEnabled ?? true;
  /** Quand une adresse est posée, chaque requête à Docs y est renvoyée (302). */
  let redirectEverythingTo: string | null = null;
  /** Quand une réponse est posée, chaque requête à Docs la reçoit : un JSON de `size` caractères. */
  let answerEverythingWith: { status: number; size: number } | null = null;
  /**
   * #1731 : quand une limite est posée, chaque requête d'une personne connue reçoit un 429, comme le
   * `Throttled` de Django REST Framework : son corps, et `Retry-After` quand la valeur n'est pas
   * `null` (DRF y met des secondes ; le test peut y mettre une date HTTP ou une valeur illisible).
   */
  let throttledWith: { retryAfter: string | null } | null = null;

  const accessTokens = new Map<string, string>();
  const refreshTokens = new Map<string, string>();
  let minted = 0;
  const issueAccessToken = (owner: string) => {
    minted += 1;
    const token = `access-${owner}-${minted}`;
    accessTokens.set(token, owner);
    return token;
  };
  /**
   * #464 : la session SSO de chaque jeton, quand le test en pose une. Keycloak retire, avec le jeton
   * hors ligne qu'on révoque, la session de ce client : les autres jetons de la même session tombent
   * avec (vérifié sur Keycloak 26.1.3 avec un même client).
   */
  const sessions = new Map<string, string>();
  const issueRefreshToken = (owner: string, session?: string) => {
    minted += 1;
    const token = `refresh-${owner}-${minted}`;
    refreshTokens.set(token, owner);
    if (session !== undefined) sessions.set(token, session);
    return token;
  };

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  /** #1413 : 1 au premier niveau, comme `depth` dans les listes de Docs. */
  const depthOf = (document: FakeDocument): number => {
    const parent = document.parentId
      ? documents.get(document.parentId)
      : undefined;
    return parent ? depthOf(parent) + 1 : 1;
  };
  /** #1413 : quand un statut est posé, chaque liste (racine ou enfants) répond par lui. */
  let listFailure: number | null = null;
  const summary = (document: FakeDocument) => ({
    id: document.id,
    title: document.title,
    depth: depthOf(document),
    numchild: [...documents.values()].filter(
      (child) => child.parentId === document.id,
    ).length,
    created_at: document.createdAt ?? "2026-12-01T09:00:00Z",
    updated_at: document.updatedAt ?? "2026-12-01T09:00:00Z",
  });
  /**
   * #1430 : l'ordre de la liste de la racine, comme l'`OrderingFilter` de Docs v6.1.1 : `ordering`
   * parmi `created_at`, `updated_at` et `title`, `-` devant pour l'ordre inverse. Absent ou inconnu,
   * le plus récemment modifié d'abord. La liste des enfants l'ignore, comme Docs : elle reste dans
   * l'ordre où les enfants ont été ajoutés, celui de leur `path`.
   */
  const ordered = (items: FakeDocument[], url?: URL) => {
    const asked = url?.searchParams.get("ordering") ?? "";
    const field = asked.replace(/^-/, "");
    const known = ["created_at", "updated_at", "title"].includes(field);
    const key = (document: FakeDocument) =>
      field === "created_at"
        ? (document.createdAt ?? "2026-12-01T09:00:00Z")
        : field === "title"
          ? document.title
          : (document.updatedAt ?? "2026-12-01T09:00:00Z");
    if (!known) return items;
    const descending = asked.startsWith("-");
    return [...items].sort(
      (a, b) => (descending ? -1 : 1) * key(a).localeCompare(key(b)),
    );
  };
  const page = (items: FakeDocument[], url?: URL) => {
    if (listFailure !== null)
      return json(listFailure, { detail: "Service unavailable." });
    const asked = url?.searchParams;
    if (!asked || (!asked.has("page_size") && !asked.has("page")))
      return json(200, {
        count: items.length,
        next: null,
        previous: null,
        results: items.map(summary),
      });
    const size = Math.min(
      Number(asked.get("page_size") ?? 20) || 20,
      input.maxPageSize ?? 200,
    );
    const number = Number(asked.get("page") ?? 1) || 1;
    // #1539 : comme la pagination de Django REST Framework, une page au-delà de la fin répond 404.
    if (number > 1 && (number - 1) * size >= items.length)
      return json(404, { detail: "Invalid page." });
    const shown = items.slice((number - 1) * size, number * size);
    const following = new URL(url.toString());
    following.searchParams.set("page", String(number + 1));
    return json(200, {
      count: items.length,
      next: number * size < items.length ? following.toString() : null,
      previous: null,
      results: shown.map(summary),
    });
  };

  const docs = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const authorization = request.headers.get("authorization");
      const token = authorization?.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : null;
      const owner = token ? (accessTokens.get(token) ?? null) : null;
      const record: DocsRequest = {
        method: request.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        owner,
        authorization,
        contentType: request.headers.get("content-type"),
      };
      requests.push(record);

      if (redirectEverythingTo) {
        return new Response(null, {
          status: 302,
          headers: { location: `${redirectEverythingTo}${url.pathname}` },
        });
      }
      if (answerEverythingWith) {
        // Un JSON valide, pour que seule sa taille le fasse refuser.
        const wrapping = '{"detail":""}'.length;
        return new Response(
          JSON.stringify({
            detail: "x".repeat(
              Math.max(0, answerEverythingWith.size - wrapping),
            ),
          }),
          {
            status: answerEverythingWith.status,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (!url.pathname.startsWith(`${API}/`)) {
        return json(404, { detail: "Not found." });
      }
      if (!owner) {
        return json(401, {
          detail: "Authentication credentials were not provided.",
        });
      }

      if (throttledWith) {
        return new Response(
          JSON.stringify({
            detail: "Request was throttled. Expected available in 30 seconds.",
          }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              ...(throttledWith.retryAfter === null
                ? {}
                : { "retry-after": throttledWith.retryAfter }),
            },
          },
        );
      }
      const rest = url.pathname.slice(API.length);
      const segments = rest.split("/").filter(Boolean);
      const canRead = (document: FakeDocument) =>
        document.readers.includes(owner);
      const canEdit = (document: FakeDocument) =>
        document.editors.includes(owner);
      /** #1707 : le document et ses ancêtres, du document à la racine. */
      const lineageOf = (document: FakeDocument) => {
        const lineage: FakeDocument[] = [];
        for (
          let current: FakeDocument | undefined = document;
          current;
          current = current.parentId
            ? documents.get(current.parentId)
            : undefined
        )
          lineage.push(current);
        return lineage;
      };
      /** #1707 : `ancestors_deleted_at`, la date du plus proche à la corbeille, ou null. */
      const deletedAtOf = (document: FakeDocument) =>
        lineageOf(document).find((ancestor) => ancestor.deletedAt)?.deletedAt ??
        null;
      /** #1707 : propriétaire du document ou d'un ancêtre (`OWNER in user_roles`). */
      const ownsTree = (document: FakeDocument) =>
        lineageOf(document).some((ancestor) => ancestor.readers[0] === owner);

      // GET /documents/
      if (
        request.method === "GET" &&
        segments.length === 1 &&
        segments[0] === "documents"
      ) {
        const title = url.searchParams.get("title")?.toLowerCase() ?? "";
        const mine = url.searchParams.get("is_creator_me") === "true";
        // #1413 : comme Docs, le plus haut document lisible de chaque arbre, qui peut être une
        // sous-page dont la personne ne lit pas le parent (`depth` le dit).
        const visible = [...documents.values()]
          .filter((document) => {
            if (!canRead(document) || deletedAtOf(document)) return false;
            const parent = document.parentId
              ? documents.get(document.parentId)
              : undefined;
            return !parent || !canRead(parent);
          })
          .filter((document) => !mine || document.readers[0] === owner)
          .filter((document) => document.title.toLowerCase().includes(title))
          .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
        return page(ordered(visible, url), url);
      }

      // POST /documents/ et POST /documents/{id}/children/
      const createsAtTop = segments.length === 1 && segments[0] === "documents";
      const createsUnder =
        segments.length === 3 &&
        segments[0] === "documents" &&
        segments[2] === "children";
      if (request.method === "POST" && (createsAtTop || createsUnder)) {
        if (creationFailure !== null)
          return json(creationFailure, { detail: "Création refusée." });
        let parent: FakeDocument | undefined;
        if (createsUnder) {
          parent = documents.get(segments[1] ?? "");
          if (!parent)
            return json(404, {
              detail: "No Document matches the given query.",
            });
          if (!canEdit(parent)) {
            return json(403, {
              detail: "You do not have permission to perform this action.",
            });
          }
        }
        let title = "";
        let content = "";
        let via: CreatedDocument["via"] = "json";
        let fileName: string | null = null;
        if (record.contentType?.startsWith("multipart/form-data")) {
          via = "multipart";
          const form = await request.formData();
          const file = form.get("file");
          if (!(file instanceof File)) {
            return json(400, { file: ["No file was submitted."] });
          }
          if (!conversionUploadEnabled) {
            return json(400, { file: ["file upload is not allowed"] });
          }
          fileName = file.name;
          const extension = file.name.includes(".")
            ? file.name.slice(file.name.lastIndexOf(".")).toLowerCase()
            : "";
          if (extension !== ".md" && extension !== ".docx") {
            return json(400, {
              file: [
                `File extension ${extension} is not allowed. Allowed extensions are: ['.docx', '.md'].`,
              ],
            });
          }
          title = file.name;
          content = await file.text();
        } else {
          const body = (await request.json().catch(() => null)) as {
            title?: unknown;
          } | null;
          if (typeof body?.title !== "string" || body.title === "") {
            return json(400, { title: ["This field is required."] });
          }
          title = body.title;
        }
        minted += 1;
        const id = `00000000-0000-4000-8000-${String(minted).padStart(12, "0")}`;
        const document: FakeDocument = {
          id,
          title,
          content,
          readers: parent ? [...new Set([owner, ...parent.readers])] : [owner],
          editors: parent ? [...new Set([owner, ...parent.editors])] : [owner],
          ...(parent ? { parentId: parent.id } : {}),
          createdAt: "2026-12-04T10:00:00Z",
          updatedAt: "2026-12-04T10:00:00Z",
        };
        documents.set(id, document);
        created.push({
          owner,
          id,
          title,
          content,
          parentId: parent?.id ?? null,
          via,
          fileName,
        });
        return json(201, {
          ...summary(document),
          id: creationAnswerId ?? id,
          title,
        });
      }

      // #1151 : GET /users/me/ (l'action `get_me`, ouverte par défaut) : l'adresse du compte.
      if (
        request.method === "GET" &&
        segments.length === 2 &&
        segments[0] === "users" &&
        segments[1] === "me"
      ) {
        const email = emails[owner];
        return email
          ? json(200, { id: owner, email, full_name: owner })
          : json(404, { detail: "Not found." });
      }

      /*
       * #1151 : GET /documents/{id}/accesses/, l'action `list` de `document_access`, comme
       * `DocumentAccessViewSet.list` de Docs v6.1.1 : les accès du document et de ses ancêtres. Sans
       * rôle, une liste vide. Une lectrice ne voit que les accès privilégiés, une rédactrice que les
       * rôles qui commentent, et aucune des deux ne voit les adresses (`UserLightSerializer`). Ici,
       * le premier lecteur est propriétaire, les rédacteurs `editor`, les autres `reader`.
       */
      if (
        request.method === "GET" &&
        segments.length === 3 &&
        segments[0] === "documents" &&
        UUID.test(segments[1] ?? "") &&
        segments[2] === "accesses"
      ) {
        if (!documentAccessOpen) return json(404, { detail: "Not found." });
        const document = documents.get(segments[1] ?? "");
        if (!document) {
          return json(404, { detail: "No Document matches the given query." });
        }
        const role = roleOf(document, owner);
        if (!role) return json(200, []);
        const privileged = role === "owner";
        const lignes: unknown[] = [];
        for (
          let current: FakeDocument | undefined = document;
          current;
          current = current.parentId
            ? documents.get(current.parentId)
            : undefined
        ) {
          for (const person of current.readers) {
            const personRole = roleOf(current, person);
            if (
              !privileged &&
              (role === "reader"
                ? personRole !== "owner"
                : personRole === "reader")
            )
              continue;
            lignes.push({
              id: `${current.id}-${person}`,
              user: privileged
                ? {
                    id: person,
                    email: emails[person] ?? null,
                    full_name: person,
                  }
                : { id: person, full_name: person },
              team: "",
              role: personRole,
            });
          }
        }
        return json(200, lignes);
      }

      /*
       * GET /documents/{id}/ (l'action `retrieve`, ouverte par défaut dans `EXTERNAL_API`) : les
       * champs du `DocumentSerializer` de Docs v6.1.1 que le connecteur lit. `nb_accesses_ancestors`
       * compte, comme Docs, les accès du document et de ses ancêtres ; ici, ses lecteurs et ceux de
       * ses ancêtres, un par personne.
       */
      if (
        request.method === "GET" &&
        segments.length === 2 &&
        segments[0] === "documents" &&
        UUID.test(segments[1] ?? "")
      ) {
        const document = documents.get(segments[1] ?? "");
        // #1707 : à la corbeille, il n'existe plus que pour son propriétaire (`DocumentPermission`).
        if (!document || (deletedAtOf(document) && !ownsTree(document))) {
          return json(404, { detail: "No Document matches the given query." });
        }
        if (!canRead(document)) {
          return json(403, {
            detail: "You do not have permission to perform this action.",
          });
        }
        const lineage = lineageOf(document);
        const reach =
          lineage.find((ancestor) => ancestor.linkReach)?.linkReach ??
          "restricted";
        return json(200, {
          ...summary(document),
          // #1707 : comme le `DocumentSerializer`, la date de corbeille du document ou d'un ancêtre.
          deleted_at: deletedAtOf(document),
          user_role: roleOf(document, owner),
          link_reach: document.linkReach ?? "restricted",
          computed_link_reach: reach,
          nb_accesses_direct: document.readers.length,
          nb_accesses_ancestors: new Set(
            lineage.flatMap((ancestor) => ancestor.readers),
          ).size,
          abilities: {
            retrieve: true,
            // #2183 : rien ne se crée sous un document à la corbeille (`can_create_children`).
            children_create: canEdit(document) && !deletedAtOf(document),
            // Seul le document supprimé lui-même se restaure, par son propriétaire.
            restore: ownsTree(document) && document.deletedAt !== undefined,
          },
        });
      }

      /*
       * Escouade (#637) : PATCH /documents/{id}/, l'action `partial_update` de Docs v6.1.1
       * (`UpdateModelMixin` du `DocumentViewSet`). Fermée dans `EXTERNAL_API`, elle est refusée
       * avant de lire le document (`ResourceServerClientPermission.has_permission`) ; ouverte, il
       * faut pouvoir modifier le document (l'aptitude `partial_update`, `can_update`). Le faux
       * n'écrit que `title`, le seul champ que le connecteur envoie ; le `DocumentSerializer` de
       * Docs laisse aussi écrire `excerpt`, que le faux ne simule pas. Le reste y est en lecture seule.
       */
      if (
        request.method === "PATCH" &&
        segments.length === 2 &&
        segments[0] === "documents" &&
        UUID.test(segments[1] ?? "")
      ) {
        // #1417 : une coupure entre la création et le renommage.
        if (renameHold) await renameHold;
        if (!partialUpdateOpen) {
          return json(403, {
            detail: "You do not have permission to perform this action.",
          });
        }
        if (renameFailure !== null) {
          return json(renameFailure, {
            detail:
              {
                404: "No Document matches the given query.",
                429: "Request was throttled. Expected available in 5 seconds.",
              }[renameFailure] ?? "Bad gateway.",
          });
        }
        const document = documents.get(segments[1] ?? "");
        if (!document) {
          return json(404, { detail: "No Document matches the given query." });
        }
        if (!canEdit(document)) {
          return json(403, {
            detail: "You do not have permission to perform this action.",
          });
        }
        const body = (await request.json().catch(() => null)) as {
          title?: unknown;
        } | null;
        if (typeof body?.title === "string") {
          if (body.title.length > 255) {
            return json(400, {
              title: ["Ensure this field has no more than 255 characters."],
            });
          }
          document.title = body.title;
        }
        renamed.push({
          owner,
          id: document.id,
          title: document.title,
          body,
        });
        if (renameAnswerUnreadable) {
          return new Response("<html>Bad gateway</html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        return json(200, {
          ...summary(document),
          link_reach: document.linkReach ?? "restricted",
        });
      }

      // GET /documents/{id}/formatted-content/ et GET /documents/{id}/children/
      if (
        request.method === "GET" &&
        segments.length === 3 &&
        segments[0] === "documents" &&
        UUID.test(segments[1] ?? "")
      ) {
        // #1707 : une action absente de `EXTERNAL_API` est refusée avant de chercher le document.
        if (segments[2] === "formatted-content" && !formattedContentOpen) {
          return json(403, {
            detail: "You do not have permission to perform this action.",
          });
        }
        const document = documents.get(segments[1] ?? "");
        if (!document || (deletedAtOf(document) && !ownsTree(document))) {
          return json(404, { detail: "No Document matches the given query." });
        }
        // #1707 : à la corbeille, son propriétaire ne le lit pas (`can_get` faux).
        if (!canRead(document) || deletedAtOf(document)) {
          return json(403, {
            detail: "You do not have permission to perform this action.",
          });
        }
        if (segments[2] === "formatted-content") {
          if (url.searchParams.get("content_format") !== "markdown") {
            return json(400, { content_format: ["Unsupported format."] });
          }
          return json(200, {
            id: document.id,
            title: document.title,
            content: document.content,
            created_at: document.createdAt ?? "2026-12-01T09:00:00Z",
            updated_at: document.updatedAt ?? "2026-12-01T09:00:00Z",
          });
        }
        if (segments[2] === "children") {
          return page(
            [...documents.values()].filter(
              (child) =>
                child.parentId === document.id &&
                canRead(child) &&
                !child.deletedAt,
            ),
            url,
          );
        }
      }

      // Tout le reste : ce que le connecteur ne doit jamais demander.
      forbiddenRequests.push(record);
      return json(405, { detail: `Method "${request.method}" not allowed.` });
    },
  });

  const idp = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const form = new URLSearchParams(await request.text());
      /*
       * #75 : le point de révocation de Keycloak (RFC 7009). Le client s'authentifie comme au point
       * de jetons ; un jeton inconnu répond 200 aussi (RFC 7009, 2.2), et un jeton révoqué ne
       * renouvelle plus rien.
       */
      if (new URL(request.url).pathname.endsWith("/revoke")) {
        revocationRequests.push(form);
        if (failRevocationWith !== null)
          return json(failRevocationWith, { error: "temporarily_unavailable" });
        if (request.method !== "POST" || !form.get("client_id"))
          return json(401, { error: "invalid_client" });
        const revoked = form.get("token") ?? "";
        const session = sessions.get(revoked);
        refreshTokens.delete(revoked);
        if (session !== undefined)
          for (const [token, of] of sessions)
            if (of === session) refreshTokens.delete(token);
        return new Response(null, { status: 200 });
      }
      tokenRequests.push(form);
      if (failTokenWith !== null)
        return json(failTokenWith, { error: "temporarily_unavailable" });
      if (form.get("grant_type") !== "refresh_token") {
        return json(400, { error: "unsupported_grant_type" });
      }
      const presented = form.get("refresh_token") ?? "";
      const owner = refreshTokens.get(presented);
      if (!owner) return json(400, { error: "invalid_grant" });
      // Rotation : le jeton présenté ne servira plus. Le suivant reste dans la même session.
      refreshTokens.delete(presented);
      return json(200, {
        token_type: "Bearer",
        expires_in: 300,
        access_token: issueAccessToken(owner),
        refresh_token: issueRefreshToken(owner, sessions.get(presented)),
        scope: "openid offline_access",
      });
    },
  });

  const docsOrigin = `http://127.0.0.1:${docs.port}`;
  const idpOrigin = `http://127.0.0.1:${idp.port}`;
  return {
    docsOrigin,
    docsApiUrl: `${docsOrigin}${API}`,
    authorizationUrl: `${idpOrigin}/realms/lasuite/protocol/openid-connect/auth`,
    tokenUrl: `${idpOrigin}/realms/lasuite/protocol/openid-connect/token`,
    /** #75 : le point de révocation, sur l'hôte du point de jetons. */
    revocationUrl: `${idpOrigin}/realms/lasuite/protocol/openid-connect/revoke`,
    /** `MCP_ALLOWED_HOSTS` qui admet les deux faux en http. */
    allowedHosts: `127.0.0.1:${docs.port},127.0.0.1:${idp.port}`,
    /** La configuration La Suite qui désigne ce faux. */
    environment(): Record<string, string> {
      return {
        LASUITE_DOCS_URL: docsOrigin,
        LASUITE_OIDC_AUTHORIZATION_URL: `${idpOrigin}/realms/lasuite/protocol/openid-connect/auth`,
        LASUITE_OIDC_TOKEN_URL: `${idpOrigin}/realms/lasuite/protocol/openid-connect/token`,
        MCP_ALLOWED_HOSTS: `127.0.0.1:${docs.port},127.0.0.1:${idp.port}`,
      };
    },
    documents,
    requests,
    forbiddenRequests,
    created,
    /** #637 : les renommages appliqués, dans l'ordre. */
    renamed,
    tokenRequests,
    revocationRequests,
    /** #75 : vrai tant que ce jeton de rafraîchissement renouvelle encore. */
    refreshTokenLive(token: string) {
      return refreshTokens.has(token);
    },
    /**
     * #1418 : la session hors ligne de cette personne a expiré chez le fournisseur d'identité. Ses
     * jetons de rafraîchissement, quels qu'ils soient après rotation, répondent `invalid_grant`.
     */
    expireRefreshTokensOf(owner: string) {
      for (const [token, of] of refreshTokens)
        if (of === owner) refreshTokens.delete(token);
    },
    failRevocationWith(status: number | null) {
      failRevocationWith = status;
    },
    /** #1046 : le point de jetons répond par ce statut, ou de nouveau normalement avec null. */
    failTokenWith(status: number | null) {
      failTokenWith = status;
    },
    issueAccessToken,
    issueRefreshToken,
    setConversionUploadEnabled(enabled: boolean) {
      conversionUploadEnabled = enabled;
    },
    /** #1151 : `document_access` (action `list`) ouverte ou non dans `EXTERNAL_API`. */
    setDocumentAccessOpen(open: boolean) {
      documentAccessOpen = open;
    },
    /** #637 : `partial_update` présente ou non dans les actions de `EXTERNAL_API`. */
    /** #1413 : chaque liste répond par ce statut, ou normalement avec null. */
    setListFailure(status: number | null) {
      listFailure = status;
    },
    /** #1707 : `formatted_content` présente ou non dans les actions de `EXTERNAL_API`. */
    setFormattedContentOpen(open: boolean) {
      formattedContentOpen = open;
    },
    setPartialUpdateOpen(open: boolean) {
      partialUpdateOpen = open;
    },
    /** #637 : le renommage passe, mais sa réponse ne se lit pas (autre chose que du JSON). */
    setRenameAnswerUnreadable(unreadable: boolean) {
      renameAnswerUnreadable = unreadable;
    },
    /**
     * #1417 : retient chaque renommage (`PATCH /documents/{id}/`) jusqu'à l'appel de la fonction
     * rendue, pour couper une création entre son POST et son PATCH.
     */
    holdRenames(): () => void {
      let release: () => void = () => undefined;
      renameHold = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        renameHold = null;
        release();
      };
    },
    /** Revue de la PR 644 : chaque renommage refusé par ce statut, ou aucun (`null`). */
    setRenameFailure(status: number | null) {
      renameFailure = status;
    },
    /** Revue de la PR 644 : l'identifiant que rend une création, ou le vrai (`null`). */
    setCreationAnswerId(id: string | null) {
      creationAnswerId = id;
    },
    /** #1046 : le statut que rend chaque création, sans rien créer, ou `null`. */
    failCreationWith(status: number | null) {
      creationFailure = status;
    },
    redirectEverythingTo(origin: string | null) {
      redirectEverythingTo = origin;
    },
    answerEverythingWith(answer: { status: number; size: number } | null) {
      answerEverythingWith = answer;
    },
    /** #1731 : chaque requête reçoit un 429 avec cet en-tête `Retry-After`, ou `null` pour l'arrêter. */
    throttleEverything(answer: { retryAfter: string | null } | null) {
      throttledWith = answer;
    },
    stop() {
      docs.stop(true);
      idp.stop(true);
    },
  };
}
