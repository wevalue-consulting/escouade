// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1706) : un brouillon ou une invitation dont la réponse de Graph s'est perdue.
 *
 * `create_draft` et `create_event` écrivent chez Graph. Quand la requête est partie mais que sa
 * réponse n'arrive pas (connexion coupée, délai) ou arrive en 5xx, Graph a peut-être écrit : le
 * brouillon est peut-être enregistré, l'événement peut-être créé, et Outlook envoie l'invitation dès
 * la création. Avant, le collègue IA lisait « could not be reached » ou « refused this request », et
 * recommençait : un second brouillon, ou une seconde invitation reçue par les invités.
 *
 * Le faux Graph lit la requête entière, la garde, puis coupe la connexion sans répondre, ou répond
 * l'erreur que Microsoft documente (`{ error: { code, message } }`).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import {
  BROUILLON_PEUT_ETRE_ENREGISTRE,
  callTool,
  EVENEMENT_PEUT_ETRE_CREE,
} from "../src/plugins/microsoft-graph";
import { reportedFailureForTheTrail } from "../src/plugins/plugin-store/model";

/** Les lignes de requête reçues en entier, corps compris, avant la coupure. */
const recues: string[] = [];

/** Un serveur qui lit chaque requête jusqu'au bout de son corps, puis coupe sans répondre. */
const coupeur = createServer((socket: Socket) => {
  let lu = Buffer.alloc(0);
  socket.on("data", (morceau: Buffer) => {
    lu = Buffer.concat([lu, morceau]);
    const texte = lu.toString("latin1");
    const fin = texte.indexOf("\r\n\r\n");
    if (fin < 0) return;
    const longueur = Number(/content-length: *(\d+)/i.exec(texte)?.[1] ?? 0);
    if (lu.length - fin - 4 < longueur) return;
    recues.push(texte.slice(0, texte.indexOf("\r\n")));
    socket.destroy();
  });
});
await new Promise<void>((pret) => coupeur.listen(0, "127.0.0.1", pret));
const coupe = {
  url: `http://127.0.0.1:${(coupeur.address() as { port: number }).port}`,
  token: "jeton",
};

/** Le statut et le code d'erreur que le faux Graph rend, choisis par chaque test. */
let reponse = { status: 504, code: "UnknownError" };
const enErreur = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: () =>
    Response.json(
      { error: { code: reponse.code, message: "" } },
      { status: reponse.status },
    ),
});
const erreur = { url: enErreur.url.origin, token: "jeton" };

afterAll(() => {
  coupeur.close();
  enErreur.stop(true);
});

const BROUILLON = {
  to: ["directrice@example.test"],
  subject: "Compte rendu du comité",
  body: "Bonjour,\nvoici le compte rendu.",
};
const REPONSE = { body: "Bien reçu.", replyToMessageId: "AAMkAlice-1=" };
const INVITATION = {
  subject: "Échéance du rapport",
  start: "2027-01-07T09:00:00Z",
  end: "2027-01-07T10:00:00Z",
  attendees: ["directrice@example.test"],
};

const ECRITURES = [
  ["create_draft", BROUILLON, BROUILLON_PEUT_ETRE_ENREGISTRE],
  ["create_draft", REPONSE, BROUILLON_PEUT_ETRE_ENREGISTRE],
  ["create_event", INVITATION, EVENEMENT_PEUT_ETRE_CREE],
] as const;

describe("#1706. Une écriture partie chez Graph et restée sans réponse", () => {
  test("une connexion coupée après la requête : le brouillon, la réponse et l'invitation sont peut-être faits, et le résultat le dit", async () => {
    for (const [outil, args, suite] of ECRITURES) {
      const avant = recues.length;
      const resultat = await callTool(coupe, outil, { ...args });
      // La requête est arrivée entière chez Graph : l'écriture a pu avoir lieu.
      expect(recues.length).toBe(avant + 1);
      expect(resultat.isError).toBe(true);
      expect(resultat.text).toStartWith(
        "Microsoft 365 could not be reached, or the connection was lost",
      );
      expect(resultat.text).toEndWith(` ${suite}`);
    }
  });

  test("une erreur 5xx de Graph : de même", async () => {
    for (const status of [500, 502, 503, 504]) {
      reponse = { status, code: "UnknownError" };
      for (const [outil, args, suite] of ECRITURES) {
        const resultat = await callTool(erreur, outil, { ...args });
        expect(resultat.isError).toBe(true);
        expect(resultat.text).toBe(
          `Microsoft 365 refused this request (${status}, UnknownError). ${suite}`,
        );
      }
    }
  });

  test("revue de la PR 1708 : avec une phrase de Graph de 600 caractères, la ligne du registre garde « peut-être fait »", async () => {
    const longue = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json(
          { error: { code: "UnknownError", message: "Panne. ".repeat(86) } },
          { status: 503 },
        ),
    });
    try {
      for (const [outil, args, suite] of ECRITURES) {
        const resultat = await callTool(
          { url: longue.url.origin, token: "jeton" },
          outil,
          { ...args },
        );
        expect(resultat.text).toBe(
          `Microsoft 365 refused this request (503, UnknownError). ${suite}`,
        );
        // La ligne `mcp.call_failed` que garde le registre, bornée à 400 caractères.
        const ligne = reportedFailureForTheTrail(
          resultat.text,
          "microsoft-graph",
        );
        expect(ligne).toBe(resultat.text);
        expect(ligne).toContain("may have been");
      }
    } finally {
      longue.stop(true);
    }
  });

  test("revue de la PR 1708 : la phrase d'une coupure finit par un point avant la suite", async () => {
    for (const [outil, args, suite] of ECRITURES) {
      const resultat = await callTool(coupe, outil, { ...args });
      expect(resultat.text).toBe(
        `Microsoft 365 could not be reached, or the connection was lost before its answer. ${suite}`,
      );
      expect(reportedFailureForTheTrail(resultat.text, "microsoft-graph")).toBe(
        resultat.text,
      );
    }
  });

  test("un refus 4xx, 429 compris, ne dit rien de plus : rien n'est écrit", async () => {
    for (const [status, code] of [
      [429, "TooManyRequests"],
      [403, "ErrorAccessDenied"],
      [401, "InvalidAuthenticationToken"],
    ] as const) {
      reponse = { status, code };
      for (const [outil, args] of ECRITURES) {
        const resultat = await callTool(erreur, outil, { ...args });
        expect(resultat.isError).toBe(true);
        // #1726 : un 429 dit en plus combien attendre ; sans `Retry-After`, environ une minute.
        expect(resultat.text).toBe(
          status === 429
            ? `Microsoft 365 refused this request (${status}, ${code}). Wait about a minute before trying again; nothing was retried.`
            : `Microsoft 365 refused this request (${status}, ${code}).`,
        );
        expect(resultat.text).not.toContain("may have been");
      }
    }
  });

  test("une lecture coupée ou en 5xx reste une lecture : rien n'a pu être écrit", async () => {
    const coupee = await callTool(coupe, "list_recent_mail", {});
    expect(coupee.isError).toBe(true);
    expect(coupee.text).not.toContain("may have been");
    reponse = { status: 504, code: "UnknownError" };
    const en504 = await callTool(erreur, "read_mail", {
      messageId: "AAMkAlice-1=",
    });
    expect(en504.text).toBe(
      "Microsoft 365 refused this request (504, UnknownError).",
    );
  });
});
