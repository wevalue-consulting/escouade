// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * #1051 : un serveur CalDAV simulé, dans le processus, sur 127.0.0.1, pour la CI.
 *
 * Ses réponses reprennent celles enregistrées sur Radicale 3.9 (`fixtures/caldav/radicale-reponses`)
 * : espace de noms par défaut `DAV:` et préfixe `C:`. Le style `sabre` les écrit comme SabreDAV
 * (Calendars de la Suite territoriale) : préfixes `d:` et `cal:`, principal sous `/dav/principals/`,
 * et `/.well-known/caldav` qui redirige vers `/dav/`. Le style `ox` redirige vers une autre origine,
 * pour vérifier qu'aucun accès n'y part.
 *
 * Ce qu'il ne fait pas : filtrer par période (il rend tous les objets d'un agenda, le connecteur
 * filtre lui-même), envoyer des invitations.
 *
 * #1330 : un agenda en disponibilités seules refuse (403) ses événements, par `calendar-query` comme
 * par `GET`, et répond au `free-busy-query` par l'objet `VFREEBUSY` que le test lui donne. Un agenda
 * sans aucun droit refuse les deux.
 */

export const OBJETS_FICTIFS = join(
  import.meta.dir,
  "../fixtures/caldav/objets",
);

export function objetFictif(nom: string): string {
  return readFileSync(join(OBJETS_FICTIFS, `${nom}.ics`), "utf8").replace(
    /\r?\n/g,
    "\r\n",
  );
}

export type AgendaDeTest = {
  id: string;
  nom: string;
  ecriture: boolean;
  /** Seulement `read-free-busy` : ses événements ne se lisent pas. */
  disponibilitesSeules?: boolean;
  /** Aucun droit : ni ses événements, ni ses disponibilités. */
  sansDroit?: boolean;
  /**
   * La réponse au `free-busy-query` : un objet `VFREEBUSY` (200, `text/calendar`), ou un autre
   * statut. Par défaut, un `VFREEBUSY` sans période.
   */
  disponibilites?: { statut?: number; corps?: string };
  /** Son adresse rendue sans « / » final, comme certains serveurs le font. */
  sansBarre?: boolean;
  /** Le nom de la ressource (`x.ics`) et son contenu. */
  objets: Map<string, string>;
};

export type ServeurCalDavDeTest = {
  url: string;
  agendas: Map<string, AgendaDeTest>;
  requetes: {
    methode: string;
    chemin: string;
    autorisation: string | null;
    corps: string;
  }[];
  secret: { valeur: string };
  arreter: () => void;
};

const NS = {
  radicale: {
    ouvrir:
      '<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">',
    fermer: "</multistatus>",
    d: "",
    c: "C:",
  },
  sabre: {
    ouvrir:
      '<d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">',
    fermer: "</d:multistatus>",
    d: "d:",
    c: "cal:",
  },
} as const;

export function demarrerCalDavDeTest(options: {
  style?: "radicale" | "sabre" | "ox";
  identifiant?: string;
  secret?: string;
  adresses?: string[];
  agendas?: AgendaDeTest[];
}): ServeurCalDavDeTest {
  const style = options.style ?? "radicale";
  const ns = NS[style === "ox" ? "sabre" : style];
  const { d, c } = ns;
  const identifiant = options.identifiant ?? "alice";
  const secret = { valeur: options.secret ?? "essai-alice" };
  const racine = style === "radicale" ? "" : "/dav";
  const principal =
    style === "radicale"
      ? `/${identifiant}/`
      : `/dav/principals/${identifiant}/`;
  const dossier =
    style === "radicale"
      ? `/${identifiant}/`
      : `/dav/calendars/${identifiant}/`;
  const agendas = new Map(
    (options.agendas ?? []).map((a) => [a.id, a] as const),
  );
  const requetes: ServeurCalDavDeTest["requetes"] = [];

  const reponse = (href: string, props: string, absents = "") =>
    `<${d}response><${d}href>${href}</${d}href><${d}propstat><${d}prop>${props}</${d}prop><${d}status>HTTP/1.1 200 OK</${d}status></${d}propstat>${
      absents
        ? `<${d}propstat><${d}prop>${absents}</${d}prop><${d}status>HTTP/1.1 404 Not Found</${d}status></${d}propstat>`
        : ""
    }</${d}response>`;
  const multi = (corps: string) =>
    new Response(
      `<?xml version='1.0' encoding='utf-8'?>\n${ns.ouvrir}${corps}${ns.fermer}`,
      {
        status: 207,
        headers: { "Content-Type": "application/xml; charset=utf-8" },
      },
    );
  const privileges = (a: AgendaDeTest) =>
    a.sansDroit
      ? `<${d}current-user-privilege-set></${d}current-user-privilege-set>`
      : a.disponibilitesSeules
        ? `<${d}current-user-privilege-set><${d}privilege><${c}read-free-busy /></${d}privilege></${d}current-user-privilege-set>`
        : `<${d}current-user-privilege-set><${d}privilege><${d}read /></${d}privilege><${d}privilege><${c}read-free-busy /></${d}privilege>${
            a.ecriture
              ? `<${d}privilege><${d}all /></${d}privilege><${d}privilege><${d}write /></${d}privilege><${d}privilege><${d}write-content /></${d}privilege>`
              : ""
          }</${d}current-user-privilege-set>`;
  const echapper = (t: string) =>
    t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const serveur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(requete) {
      const url = new URL(requete.url);
      const chemin = decodeURIComponent(url.pathname);
      const autorisation = requete.headers.get("authorization");
      const corps = await requete.text();
      requetes.push({ methode: requete.method, chemin, autorisation, corps });
      const attendu = `Basic ${Buffer.from(`${identifiant}:${secret.valeur}`).toString("base64")}`;
      if (chemin === "/.well-known/caldav") {
        const cible =
          style === "ox" ? "https://autre.example/dav/" : `${racine}/`;
        return new Response(null, {
          status: 301,
          headers: { Location: cible },
        });
      }
      if (autorisation !== attendu)
        return new Response("Access to the requested resource forbidden.", {
          status: 401,
          headers: { "WWW-Authenticate": 'Basic realm="Essai"' },
        });
      if (requete.method === "PROPFIND") {
        if (chemin === "/" || chemin === `${racine}/`)
          return style === "radicale" || chemin === `${racine}/`
            ? multi(
                reponse(
                  chemin,
                  `<${d}current-user-principal><${d}href>${principal}</${d}href></${d}current-user-principal>`,
                ),
              )
            : new Response("Not Found", { status: 404 });
        if (chemin === principal && requete.headers.get("depth") === "0")
          return multi(
            reponse(
              principal,
              `<${c}calendar-home-set><${d}href>${dossier}</${d}href></${c}calendar-home-set><${c}calendar-user-address-set>${(
                options.adresses ?? []
              )
                .map((a) => `<${d}href>mailto:${a}</${d}href>`)
                .join(
                  "",
                )}<${d}href>${principal}</${d}href></${c}calendar-user-address-set>`,
            ),
          );
        if (chemin === dossier && corps.includes("resourcetype")) {
          const lignes = [
            reponse(
              dossier,
              `<${d}resourcetype><${d}collection /></${d}resourcetype>`,
              `<${d}displayname />`,
            ),
            ...[...agendas.values()].map((a) =>
              reponse(
                `${dossier}${encodeURIComponent(a.id)}${a.sansBarre ? "" : "/"}`,
                `<${d}resourcetype><${c}calendar /><${d}collection /></${d}resourcetype><${d}displayname>${echapper(a.nom)}</${d}displayname><${c}supported-calendar-component-set><${c}comp name="VEVENT" /></${c}supported-calendar-component-set>${privileges(a)}`,
              ),
            ),
          ];
          return multi(lignes.join(""));
        }
        return new Response("Not Found", { status: 404 });
      }
      const morceaux = chemin.slice(dossier.length).split("/");
      const agenda = agendas.get(morceaux[0] ?? "");
      if (!chemin.startsWith(dossier) || !agenda)
        return new Response("Not Found", { status: 404 });
      const ressource = morceaux[1] ?? "";
      const interdit = () =>
        new Response("Access to the requested resource forbidden.", {
          status: 403,
        });
      if (requete.method === "REPORT" && corps.includes("free-busy-query")) {
        if (agenda.sansDroit) return interdit();
        const reponseFb = agenda.disponibilites ?? {};
        return new Response(
          reponseFb.corps ??
            "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Essai//FR\r\nBEGIN:VFREEBUSY\r\nDTSTAMP:20261201T080000Z\r\nEND:VFREEBUSY\r\nEND:VCALENDAR\r\n",
          {
            status: reponseFb.statut ?? 200,
            headers: { "Content-Type": "text/calendar; charset=utf-8" },
          },
        );
      }
      if (agenda.disponibilitesSeules || agenda.sansDroit) return interdit();
      if (requete.method === "REPORT") {
        const uid = corps.match(/<c:text-match[^>]*>([^<]*)</)?.[1];
        const lignes = [...agenda.objets]
          .filter(([, ics]) => !uid || ics.includes(`UID:${uid}`))
          .map(([nom, ics]) =>
            reponse(
              `${dossier}${encodeURIComponent(agenda.id)}/${nom}`,
              `<${d}getetag>"${nom}-1"</${d}getetag><${c}calendar-data>${echapper(ics)}</${c}calendar-data>`,
            ),
          );
        return multi(lignes.join(""));
      }
      if (requete.method === "GET") {
        const ics = agenda.objets.get(ressource);
        return ics
          ? new Response(ics, {
              headers: {
                "Content-Type": "text/calendar",
                ETag: `"${ressource}-1"`,
              },
            })
          : new Response("Not Found", { status: 404 });
      }
      if (requete.method === "PUT") {
        if (!agenda.ecriture)
          return new Response("Access to the requested resource forbidden.", {
            status: 403,
          });
        if (
          requete.headers.get("if-none-match") === "*" &&
          agenda.objets.has(ressource)
        )
          return new Response("Precondition failed", { status: 412 });
        agenda.objets.set(ressource, corps);
        return new Response(null, {
          status: 201,
          headers: { ETag: `"${ressource}-1"` },
        });
      }
      return new Response("Method not allowed", { status: 405 });
    },
  });
  return {
    url: `http://127.0.0.1:${serveur.port}/`,
    agendas,
    requetes,
    secret,
    arreter: () => serveur.stop(true),
  };
}

/** Les deux agendas fictifs de l'essai, avec leurs objets. */
export function agendasFictifs(): AgendaDeTest[] {
  return [
    {
      id: "travail",
      nom: "Travail",
      ecriture: true,
      objets: new Map(
        ["serie-hebdo", "serie-printemps", "annule", "journee"].map((n) => [
          `${n}.ics`,
          objetFictif(n),
        ]),
      ),
    },
    {
      id: "service",
      nom: "Service",
      ecriture: false,
      objets: new Map(
        ["prive-tiers", "comite"].map((n) => [`${n}.ics`, objetFictif(n)]),
      ),
    },
  ];
}
