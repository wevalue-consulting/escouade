// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { Parser } from "htmlparser2";

/**
 * Le XML de WebDAV et de CalDAV (#1051), lu avec ses espaces de noms.
 *
 * `htmlparser2` lit le XML mais garde les préfixes tels qu'écrits : OX, SabreDAV et Radicale
 * n'écrivent pas les mêmes (`D:`, `d:`, un espace par défaut). Chaque élément est donc rendu par son
 * espace de noms et son nom local, résolus ici avec les déclarations `xmlns` en portée. Un préfixe
 * inconnu donne un espace vide : l'élément n'est reconnu par aucune recherche.
 *
 * Aucune entité externe n'est lue (htmlparser2 n'en charge aucune), et la taille est bornée par
 * l'appelant.
 */

export const DAV = "DAV:";
export const CALDAV = "urn:ietf:params:xml:ns:caldav";
export const CALSERVER = "http://calendarserver.org/ns/";

export type XmlElement = {
  ns: string;
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
};

const PROFONDEUR_MAX = 64;

/** L'arbre d'un document XML, ou null s'il est vide ou mal formé. */
export function parseXml(body: string): XmlElement | null {
  const racine: XmlElement = {
    ns: "",
    name: "#document",
    attrs: {},
    children: [],
    text: "",
  };
  const pile: { element: XmlElement; espaces: Map<string, string> }[] = [
    { element: racine, espaces: new Map([["xml", "xml"]]) },
  ];
  let casse = false;
  const parser = new Parser(
    {
      onopentag(nomEcrit, attributs) {
        if (pile.length > PROFONDEUR_MAX) {
          casse = true;
          return;
        }
        const parent = pile[pile.length - 1];
        if (!parent) return;
        const espaces = new Map(parent.espaces);
        for (const [nom, valeur] of Object.entries(attributs)) {
          if (nom === "xmlns") espaces.set("", valeur);
          else if (nom.startsWith("xmlns:")) espaces.set(nom.slice(6), valeur);
        }
        const deux = nomEcrit.indexOf(":");
        const prefixe = deux >= 0 ? nomEcrit.slice(0, deux) : "";
        const local = deux >= 0 ? nomEcrit.slice(deux + 1) : nomEcrit;
        const element: XmlElement = {
          ns: espaces.get(prefixe) ?? "",
          name: local,
          attrs: attributs,
          children: [],
          text: "",
        };
        parent.element.children.push(element);
        pile.push({ element, espaces });
      },
      ontext(texte) {
        const courant = pile[pile.length - 1];
        if (courant && pile.length > 1) courant.element.text += texte;
      },
      onclosetag() {
        if (pile.length > 1) pile.pop();
      },
    },
    { xmlMode: true, decodeEntities: true, recognizeCDATA: true },
  );
  try {
    parser.write(body);
    parser.end();
  } catch {
    return null;
  }
  if (casse) return null;
  return racine.children[0] ?? null;
}

export function child(
  element: XmlElement | undefined,
  ns: string,
  name: string,
): XmlElement | undefined {
  return element?.children.find((c) => c.ns === ns && c.name === name);
}

export function children(
  element: XmlElement | undefined,
  ns: string,
  name: string,
): XmlElement[] {
  return element?.children.filter((c) => c.ns === ns && c.name === name) ?? [];
}

/** Le texte d'un élément, sans les blancs autour. */
export function textOf(element: XmlElement | undefined): string {
  return element?.text.trim() ?? "";
}

/** Une propriété lue avec le statut de son `propstat`. */
export type DavProp = { status: number; element: XmlElement };

export type DavResponse = {
  /** Tel qu'écrit par le serveur : à résoudre contre l'adresse de la requête. */
  href: string;
  /** Le statut d'une réponse sans `propstat` (une ressource absente, par exemple). */
  status?: number;
  props: Map<string, DavProp>;
};

const LIGNE_DE_STATUT = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/;

function statut(element: XmlElement | undefined): number | undefined {
  const lu = textOf(element).match(LIGNE_DE_STATUT);
  return lu ? Number(lu[1]) : undefined;
}

export const cle = (ns: string, name: string) => `${ns}|${name}`;

/** Les réponses d'un `multistatus`, ou null si le corps n'en est pas un. */
export function multistatus(body: string): DavResponse[] | null {
  const racine = parseXml(body);
  if (!racine || racine.ns !== DAV || racine.name !== "multistatus")
    return null;
  const reponses: DavResponse[] = [];
  for (const reponse of children(racine, DAV, "response")) {
    const href = textOf(child(reponse, DAV, "href"));
    if (!href) continue;
    const props = new Map<string, DavProp>();
    for (const propstat of children(reponse, DAV, "propstat")) {
      const code = statut(child(propstat, DAV, "status")) ?? 0;
      for (const prop of child(propstat, DAV, "prop")?.children ?? []) {
        props.set(cle(prop.ns, prop.name), { status: code, element: prop });
      }
    }
    const code = statut(child(reponse, DAV, "status"));
    reponses.push({ href, ...(code ? { status: code } : {}), props });
  }
  return reponses;
}

/** Une propriété trouvée (statut 2xx), ou undefined. */
export function found(
  reponse: DavResponse,
  ns: string,
  name: string,
): XmlElement | undefined {
  const prop = reponse.props.get(cle(ns, name));
  return prop && prop.status >= 200 && prop.status < 300
    ? prop.element
    : undefined;
}

/** Le premier `href` sous une propriété (`current-user-principal`, `calendar-home-set`). */
export function hrefIn(element: XmlElement | undefined): string | undefined {
  const href = textOf(child(element, DAV, "href"));
  return href || undefined;
}

export function hrefsIn(element: XmlElement | undefined): string[] {
  return children(element, DAV, "href")
    .map(textOf)
    .filter((href) => href !== "");
}

/** Échapper un texte pour l'écrire dans un élément ou un attribut XML. */
export function xmlEscape(texte: string): string {
  return texte
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
