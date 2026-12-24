// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Un faux Microsoft pour les tests du connecteur Microsoft 365 : Graph, le point de jetons d'Entra
 * et l'hôte de téléchargement de SharePoint, chacun sur son port local.
 *
 * Chaque boîte appartient à une personne. Un jeton d'accès n'ouvre que la boîte de la personne à
 * qui il a été délivré ; un jeton inconnu reçoit un 401, comme chez Graph. Le point de jetons fait
 * tourner les jetons de rafraîchissement : l'ancien est refusé dès qu'il a servi, ce qui prouve que
 * le déploiement garde le nouveau.
 *
 * Tout ce qui arrive est enregistré, pour vérifier ce qui n'a PAS été appelé : aucun envoi, aucun
 * jeton chez l'hôte de téléchargement.
 */

export type FakeMessage = {
  id: string;
  subject: string;
  from: string;
  to: string[];
  /** Escouade (#2167) : les adresses de réponse. Sans elles, l'expéditeur, comme Graph. */
  replyTo?: string[];
  /** Escouade (#328) : des adresses en copie. */
  cc?: string[];
  /**
   * Escouade (#328) : le nom affiché de chaque adresse (expéditeur, destinataires, copie). Sans
   * nom, Graph rend l'adresse comme nom, et le faux Graph aussi.
   */
  names?: Record<string, string>;
  body: string;
  /**
   * Escouade (#328) : `html` pour un corps écrit en HTML. Le faux Graph le rend en texte quand la
   * requête le demande (`Prefer: outlook.body-content-type="text"`), comme Graph, et tel quel sinon.
   */
  bodyType?: "html";
  /** Escouade (#328) : l'aperçu que Graph donne. Par défaut, le début du texte du corps. */
  preview?: string;
  receivedDateTime: string;
  folderId: string;
  attachments?: { name: string; contentType: string; size: number }[];
  /** Escouade (#346) : un message que Graph rend sans `webLink`. */
  noWebLink?: boolean;
};

export type FakeEvent = {
  id: string;
  subject: string;
  start: string;
  end: string;
  showAs?: string;
  attendees?: string[];
  /** Escouade (#328) : le nom affiché de chaque adresse (organisateur, participants). */
  names?: Record<string, string>;
  location?: string;
  organizer?: string;
  /** Le texte de l'invitation, rendu seulement quand `$select` le demande, comme Graph. */
  body?: string;
  /** Escouade (#346) : un événement que Graph rend sans `webLink`. */
  noWebLink?: boolean;
  /** #1614 : une journée entière. */
  isAllDay?: boolean;
  isCancelled?: boolean;
};

/**
 * Le texte qu'un HTML donne, à la façon de Graph (`Prefer: outlook.body-content-type="text"`) : les
 * balises partent, un paragraphe ou un saut de ligne en fait une, et les entités sont décodées.
 * C'est cette conversion qui fait d'une entité (`&#xE0049;`) un caractère : nettoyer le HTML brut ne
 * suffirait pas (#328).
 */
export function fakeHtmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/p>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
    .replace(/&nbsp;/g, "\u00A0")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();
}

export type FakeFile = {
  driveId: string;
  itemId: string;
  name: string;
  mimeType: string | null;
  content: string | Uint8Array;
  /** La taille que Graph annonce. Par défaut celle du contenu ; un test peut la faire mentir. */
  size?: number;
  /**
   * Un téléchargement qui ne finit jamais : 1 Mo toutes les 20 ms, qui commence comme un PDF. Ce
   * qui l'arrête, c'est le lecteur qui cesse de lire, jamais le serveur.
   */
  endless?: boolean;
  /** Un téléchargement coupé en route : l'en-tête d'un PDF, puis la connexion tombe. */
  broken?: boolean;
  /**
   * Escouade (#346, point 6) : le `webUrl` que Graph rend, quand un test le choisit. Par défaut
   * `https://sharepoint.example.test/<itemId>`.
   */
  webUrl?: string;
};

function brokenDownload(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode("%PDF-1.7\n"));
      await Bun.sleep(20);
      controller.error(new Error("connexion coupée exprès par le faux Graph"));
    },
  });
}

const byteLength = (content: string | Uint8Array) =>
  typeof content === "string"
    ? new TextEncoder().encode(content).byteLength
    : content.byteLength;

function endlessDownload(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1024 * 1024);
  chunk.set(new TextEncoder().encode("%PDF-1.7\n"));
  return new ReadableStream({
    async pull(controller) {
      await Bun.sleep(20);
      controller.enqueue(chunk);
    },
  });
}

export type FakeMailbox = {
  messages: FakeMessage[];
  events: FakeEvent[];
  files: FakeFile[];
};

export type GraphRequest = {
  method: string;
  path: string;
  query: Record<string, string>;
  owner: string | null;
  token: string | null;
  prefer: string | null;
  body: unknown;
};

/** Les chemins Graph qui envoient quelque chose. Aucun test ne doit en voir passer. */
export const SENDING_PATHS =
  /\/(send|sendMail|reply|replyAll|forward|accept|decline|tentativelyAccept|cancel)$/i;

export function startFakeMicrosoft(input: {
  mailboxes: Record<string, FakeMailbox>;
  /** Lien rendu à la création, sans jamais le suivre. */
  eventWebLink?: (id: string) => string;
  /** La disponibilité de collègues, par adresse : leurs créneaux occupés, en UTC. */
  freeBusy?: Record<string, { start: string; end: string }[]>;
  /**
   * Escouade (#346, point 5) : le `scheduleId` que Graph renvoie pour une adresse demandée, quand
   * un test veut un écho qui n'est pas l'adresse. Par défaut, l'adresse demandée.
   */
  scheduleEcho?: Record<string, string>;
  /** Escouade (#346, point 4) : la phrase d'un 404 de Graph, quand un test la choisit. */
  notFoundMessage?: string;
}) {
  const requests: GraphRequest[] = [];
  const downloads: { path: string; authorization: string | null }[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const drafts: { owner: string; body: unknown; id: string }[] = [];
  /** L'hôte où le faux Graph renvoie un téléchargement : le sien, sauf quand un test en choisit un autre. */
  let downloadRedirectHost = "127.0.0.1";
  const createdEvents: { owner: string; body: unknown; id: string }[] = [];

  /** Jetons d'accès vivants : jeton → personne. */
  const accessTokens = new Map<string, string>();
  /** Jetons de rafraîchissement vivants : jeton → personne. */
  const refreshTokens = new Map<string, string>();
  let minted = 0;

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

  /**
   * Escouade (#519, point 2) : quand posée, chaque réponse réussie faite d'un objet JSON en a
   * exactement ce nombre de caractères, par un champ de remplissage que Graph n'écrit pas.
   */
  let padSuccessTo: number | null = null;
  type CalendarError = { status: number; message: string } | (() => Response);
  let calendarError: CalendarError | undefined;
  const json = (
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    let text = JSON.stringify(body);
    if (
      padSuccessTo !== null &&
      status < 300 &&
      body !== null &&
      typeof body === "object" &&
      !Array.isArray(body)
    ) {
      const vide = JSON.stringify({ ...body, "@escouade.padding": "" });
      text = JSON.stringify({
        ...body,
        "@escouade.padding": "x".repeat(
          Math.max(0, padSuccessTo - vide.length),
        ),
      });
    }
    return new Response(text, {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  };
  /**
   * La phrase d'un 404, que `answerNotFoundWith` change en cours de test (#472), et son code (#519).
   * Un code `undefined` n'est pas écrit : `JSON.stringify` omet la clé.
   */
  let notFoundMessage = input.notFoundMessage;
  let notFoundCode: unknown = "ErrorItemNotFound";
  const notFound = () =>
    json(404, {
      error: {
        code: notFoundCode,
        message:
          notFoundMessage ?? "The specified object was not found in the store.",
      },
    });

  const download = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const url = new URL(request.url);
      downloads.push({
        path: url.pathname,
        authorization: request.headers.get("authorization"),
      });
      const [, , driveId, itemId] = url.pathname.split("/");
      for (const mailbox of Object.values(input.mailboxes)) {
        const file = mailbox.files.find(
          (f) => f.driveId === driveId && f.itemId === itemId,
        );
        if (file?.endless) return new Response(endlessDownload());
        if (file?.broken) return new Response(brokenDownload());
        if (file) {
          const body =
            typeof file.content === "string"
              ? file.content
              : new Uint8Array(file.content);
          return new Response(body, { status: 200 });
        }
      }
      return new Response("gone", { status: 404 });
    },
  });

  const recipient = (address: string, names?: Record<string, string>) => ({
    emailAddress: { address, name: names?.[address] ?? address },
  });
  /** Le texte du corps, tel que Graph le tire d'un HTML. */
  const bodyText = (message: FakeMessage) =>
    message.bodyType === "html" ? fakeHtmlToText(message.body) : message.body;
  /** Le corps, en texte si la requête le demande, en HTML sinon, comme Graph. */
  const asBody = (message: FakeMessage, prefer: string | null) =>
    message.bodyType === "html" && prefer !== 'outlook.body-content-type="text"'
      ? { contentType: "html", content: message.body }
      : { contentType: "text", content: bodyText(message) };
  const asMessage = (
    message: FakeMessage,
    full: boolean,
    prefer: string | null = null,
  ) => ({
    id: message.id,
    subject: message.subject,
    from: recipient(message.from, message.names),
    receivedDateTime: message.receivedDateTime,
    hasAttachments: (message.attachments ?? []).length > 0,
    bodyPreview: message.preview ?? bodyText(message).slice(0, 40),
    ...(message.noWebLink
      ? {}
      : { webLink: `https://outlook.example.test/mail/${message.id}` }),
    parentFolderId: message.folderId,
    ...(full
      ? {
          toRecipients: message.to.map((to) => recipient(to, message.names)),
          replyTo: (message.replyTo ?? [message.from]).map((adresse) =>
            recipient(adresse, message.names),
          ),
          ccRecipients: (message.cc ?? []).map((cc) =>
            recipient(cc, message.names),
          ),
          body: asBody(message, prefer),
        }
      : {}),
  });
  const asEvent = (event: FakeEvent, select: string[] | null) => ({
    id: event.id,
    subject: event.subject,
    start: { dateTime: event.start, timeZone: "UTC" },
    end: { dateTime: event.end, timeZone: "UTC" },
    showAs: event.showAs ?? "busy",
    isCancelled: event.isCancelled ?? false,
    ...(event.isAllDay ? { isAllDay: true } : {}),
    attendees: (event.attendees ?? []).map((address) =>
      recipient(address, event.names),
    ),
    ...(event.location ? { location: { displayName: event.location } } : {}),
    ...(event.organizer
      ? { organizer: recipient(event.organizer, event.names) }
      : {}),
    ...(event.body !== undefined && (select === null || select.includes("body"))
      ? { body: { contentType: "text", content: event.body } }
      : {}),
    ...(event.noWebLink
      ? {}
      : { webLink: `https://outlook.example.test/calendar/${event.id}` }),
  });
  const at = (value: string) =>
    new Date(/Z$/.test(value) ? value : `${value}Z`).getTime();
  /**
   * Escouade (#1567) : une page de messages, comme Graph : `$top` et `$skip`, et `@odata.nextLink`
   * quand la liste continue. L'adresse rendue mène à un chemin que le connecteur n'écrit jamais
   * (`/me/pagesuivante`) : la suivre se verrait dans `requests`.
   */
  const messagePage = (url: URL, all: FakeMessage[]) => {
    const top = Number(url.searchParams.get("$top") ?? all.length);
    const skip = Number(url.searchParams.get("$skip") ?? 0);
    const value = all.slice(skip, skip + top).map((m) => asMessage(m, false));
    return {
      value,
      ...(skip + top < all.length
        ? {
            "@odata.nextLink": `${url.origin}/v1.0/me/pagesuivante?$skiptoken=piege`,
          }
        : {}),
    };
  };

  const graph = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\/v1\.0/, "");
      const header = request.headers.get("authorization");
      const token = header?.match(/^Bearer (.+)$/)?.[1] ?? null;
      const owner = token ? (accessTokens.get(token) ?? null) : null;
      const raw = request.method === "POST" ? await request.text() : "";
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({
        method: request.method,
        path,
        query: Object.fromEntries(url.searchParams),
        owner,
        token,
        prefer: request.headers.get("prefer"),
        body,
      });

      if (!owner) {
        return json(401, {
          error: {
            code: "InvalidAuthenticationToken",
            message: "Access token is empty or invalid.",
          },
        });
      }
      const mailbox = input.mailboxes[owner];
      if (!mailbox) return notFound();

      if (
        request.method === "GET" &&
        path === "/me/mailFolders/inbox/messages"
      ) {
        return json(200, messagePage(url, mailbox.messages));
      }
      if (request.method === "GET" && path === "/me/messages") {
        const phrase = (url.searchParams.get("$search") ?? "")
          .replace(/^"|"$/g, "")
          .toLowerCase();
        return json(
          200,
          messagePage(
            url,
            mailbox.messages.filter((m) =>
              `${m.subject} ${m.body} ${m.from}`.toLowerCase().includes(phrase),
            ),
          ),
        );
      }
      let match = path.match(/^\/me\/messages\/([^/]+)$/);
      if (request.method === "GET" && match) {
        const message = mailbox.messages.find(
          (m) => m.id === decodeURIComponent(match?.[1] ?? ""),
        );
        return message
          ? json(200, asMessage(message, true, request.headers.get("prefer")))
          : notFound();
      }
      match = path.match(/^\/me\/messages\/([^/]+)\/attachments$/);
      if (request.method === "GET" && match) {
        const message = mailbox.messages.find(
          (m) => m.id === decodeURIComponent(match?.[1] ?? ""),
        );
        return message
          ? json(200, { value: message.attachments ?? [] })
          : notFound();
      }
      if (request.method === "POST" && path === "/me/messages") {
        const id = `draft-${owner}-${drafts.length + 1}`;
        drafts.push({ owner, body, id });
        const sent = body as { toRecipients?: unknown };
        return json(201, {
          id,
          webLink: `https://outlook.example.test/mail/${id}`,
          toRecipients: sent.toRecipients ?? [],
        });
      }
      match = path.match(/^\/me\/messages\/([^/]+)\/createReply$/);
      if (request.method === "POST" && match) {
        const original = mailbox.messages.find(
          (m) => m.id === decodeURIComponent(match?.[1] ?? ""),
        );
        if (!original) return notFound();
        const id = `draft-${owner}-${drafts.length + 1}`;
        drafts.push({ owner, body, id });
        return json(201, {
          id,
          webLink: `https://outlook.example.test/mail/${id}`,
          toRecipients: [recipient(original.from)],
        });
      }
      if (request.method === "GET" && path === "/me/calendarView") {
        if (typeof calendarError === "function") return calendarError();
        if (calendarError)
          return json(calendarError.status, {
            error: { message: calendarError.message },
          });
        const from = at(url.searchParams.get("startDateTime") ?? "");
        const to = at(url.searchParams.get("endDateTime") ?? "");
        const select = url.searchParams.get("$select")?.split(",") ?? null;
        return json(200, {
          value: mailbox.events
            .filter((event) => at(event.start) < to && at(event.end) > from)
            .map((event) => asEvent(event, select)),
        });
      }
      if (request.method === "POST" && path === "/me/calendar/getSchedule") {
        const asked = body as { schedules: string[] };
        return json(200, {
          value: asked.schedules.map((address) => {
            const busy = input.freeBusy?.[address];
            if (!busy) {
              return {
                scheduleId: input.scheduleEcho?.[address] ?? address,
                error: {
                  message: "Not found",
                  responseCode: "ErrorMailRecipientNotFound",
                },
              };
            }
            return {
              scheduleId: address,
              scheduleItems: busy.map((item) => ({
                status: "busy",
                start: {
                  dateTime: item.start.replace(/Z$/, ""),
                  timeZone: "UTC",
                },
                end: { dateTime: item.end.replace(/Z$/, ""), timeZone: "UTC" },
              })),
            };
          }),
        });
      }
      if (request.method === "POST" && path === "/me/events") {
        const id = `event-${owner}-${createdEvents.length + 1}`;
        createdEvents.push({ owner, body, id });
        return json(201, {
          id,
          webLink:
            input.eventWebLink?.(id) ??
            `https://outlook.example.test/calendar/${id}`,
        });
      }
      if (request.method === "POST" && path === "/search/query") {
        const asked = body as {
          requests: {
            query: { queryString: string };
            from?: number;
            size?: number;
          }[];
        };
        const phrase = asked.requests[0]?.query.queryString.toLowerCase() ?? "";
        const found = mailbox.files
          .filter((f) =>
            `${f.name} ${typeof f.content === "string" ? f.content : ""}`
              .toLowerCase()
              .includes(phrase),
          )
          .map((f) => ({
            resource: {
              id: f.itemId,
              name: f.name,
              webUrl: f.webUrl ?? `https://sharepoint.example.test/${f.itemId}`,
              lastModifiedDateTime: "2026-11-30T10:00:00Z",
              file: f.mimeType ? { mimeType: f.mimeType } : undefined,
              parentReference: { driveId: f.driveId },
            },
          }));
        // Escouade (#1567) : une page, comme Graph : `from` et `size`, `moreResultsAvailable` et
        // `total`.
        const from = asked.requests[0]?.from ?? 0;
        const size = asked.requests[0]?.size ?? found.length;
        const hits = found.slice(from, from + size);
        return json(200, {
          value: [
            {
              hitsContainers: [
                {
                  hits,
                  total: found.length,
                  moreResultsAvailable: from + size < found.length,
                },
              ],
            },
          ],
        });
      }
      match = path.match(/^\/drives\/([^/]+)\/items\/([^/]+)(\/content)?$/);
      if (request.method === "GET" && match) {
        const file = mailbox.files.find(
          (f) =>
            f.driveId === decodeURIComponent(match?.[1] ?? "") &&
            f.itemId === decodeURIComponent(match?.[2] ?? ""),
        );
        if (!file) return notFound();
        if (match[3]) {
          return new Response(null, {
            status: 302,
            headers: {
              location: `http://${downloadRedirectHost}:${download.port}/download/${file.driveId}/${file.itemId}`,
            },
          });
        }
        return json(200, {
          id: file.itemId,
          name: file.name,
          webUrl:
            file.webUrl ?? `https://sharepoint.example.test/${file.itemId}`,
          size: file.size ?? byteLength(file.content),
          ...(file.mimeType
            ? { file: { mimeType: file.mimeType } }
            : { folder: {} }),
        });
      }
      return json(404, {
        error: {
          code: "notFound",
          message: `No route ${request.method} ${path}`,
        },
      });
    },
  });

  const entra = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const form = new URLSearchParams(await request.text());
      tokenRequests.push(form);
      if (form.get("grant_type") !== "refresh_token") {
        return json(400, { error: "unsupported_grant_type" });
      }
      const presented = form.get("refresh_token") ?? "";
      const owner = refreshTokens.get(presented);
      if (!owner)
        return json(400, { error: "invalid_grant", error_codes: [70000] });
      // Rotation : le jeton présenté ne servira plus.
      refreshTokens.delete(presented);
      return json(200, {
        token_type: "Bearer",
        expires_in: 3600,
        access_token: issueAccessToken(owner),
        refresh_token: issueRefreshToken(owner),
      });
    },
  });

  return {
    graphUrl: `http://127.0.0.1:${graph.port}/v1.0`,
    tokenUrl: `http://127.0.0.1:${entra.port}/token`,
    downloadHost: `127.0.0.1:${download.port}`,
    requests,
    downloads,
    tokenRequests,
    drafts,
    createdEvents,
    issueAccessToken,
    issueRefreshToken,
    /**
     * Renvoie les téléchargements vers un autre nom d'hôte, qui mène au même serveur de
     * téléchargement : `localhost` au lieu de `127.0.0.1`. Ce que le serveur refuse se voit alors à
     * `downloads`, qui ne grandit pas.
     */
    redirectDownloadsTo(hostname: string) {
      downloadRedirectHost = hostname;
    },
    /**
     * Escouade (#472) : la phrase des 404 qui suivent ; `undefined` remet celle de Graph. Escouade
     * (#519) : et leur code, `ErrorItemNotFound` par défaut, comme Graph.
     */
    answerNotFoundWith(
      message: string | undefined,
      code: unknown = "ErrorItemNotFound",
    ) {
      notFoundMessage = message;
      notFoundCode = code;
    },
    answerCalendarWith(error?: CalendarError) {
      calendarError = error;
    },
    /** Escouade (#519, point 2) : la taille des réponses réussies qui suivent ; null l'enlève. */
    padSuccessfulAnswersTo(chars: number | null) {
      padSuccessTo = chars;
    },
    /** Les requêtes qui auraient envoyé quelque chose, s'il y en a eu. */
    sendingRequests: () => requests.filter((r) => SENDING_PATHS.test(r.path)),
    stop() {
      graph.stop(true);
      entra.stop(true);
      download.stop(true);
    },
  };
}
