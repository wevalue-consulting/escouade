// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Frame, JSHandle, Locator, Request } from "playwright";
import type { SecretProblem } from "../../shared/computer-control";
import { markElementSecret, SECRET_ATTRIBUTE } from "./secret-masking";

/**
 * Escouade (#1872) : ce que l'ordinateur répond quand la saisie d'un secret échoue. Une phrase fixe par
 * cas, jamais le message du navigateur : la suite se décide sur `problem`, pas sur ces mots.
 */
export const SECRET_NOT_ENTERED: Record<SecretProblem, string> = {
  "field-gone": "Nothing was entered: the field is no longer on the page.",
  "field-refused":
    "Nothing was entered: the field is on the page but did not take the value.",
  unknown: "The browser did not confirm that the value was entered.",
};

/** Combien de temps on laisse au navigateur pour répondre à une question sur la page. */
const REPONSE_MS = 1_000;

/** Ce que l'on laisse à la page pour refaire, couper ou vider le champ avant de le relire. */
const CALME_MS = 300;

type Champ = Pick<
  Locator,
  | "click"
  | "count"
  | "elementHandle"
  | "evaluate"
  | "evaluateHandle"
  | "fill"
  | "page"
>;

/** Le champ est-il encore sur la page ? Un navigateur fermé ou une page figée ne le disent pas. */
async function ceQuiAEchoue(field: Champ): Promise<SecretProblem> {
  const restants = await Promise.race([
    field.count().catch(() => undefined),
    Bun.sleep(2 * REPONSE_MS).then(() => undefined),
  ]);
  if (restants === undefined) return "unknown";
  return restants === 0 ? "field-gone" : "field-refused";
}

type Question = "gardee" | "coupee" | "vide";

/**
 * Escouade (#1876, #1877) : posé dans la page juste avant la saisie, il répond ensuite par oui ou par non.
 * La valeur y est comparée sur place : ni elle, ni rien qui en vienne ne revient ici.
 *
 * Il tient l'élément lui-même : si la page change, la question échoue aussitôt au lieu d'attendre le champ.
 * Fonction sérialisée dans la page : elle n'utilise rien de ce module.
 */
function temoinDeSaisie(element: Element, attribute: string) {
  const document = element.ownerDocument;
  const secretDorigine = element.matches("input[type=password]");

  /** Les champs où l'on tape, dans l'ordre de la page, jusque dans les composants ouverts. */
  const champs = (racine: Document | ShadowRoot | Element = document) =>
    [
      ...("matches" in racine ? [racine] : []),
      ...racine.querySelectorAll("*"),
    ].flatMap((noeud): Element[] => [
      ...(noeud.matches(
        "input:not([type=hidden], [type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=file], [type=image], [type=range], [type=color]), textarea, [contenteditable]:not([contenteditable=false])",
      )
        ? [noeud]
        : []),
      ...(noeud.shadowRoot ? champs(noeud.shadowRoot) : []),
    ]);
  const valeur = (champ: Element): string => {
    const { value } = champ as HTMLInputElement;
    return typeof value === "string" ? value : (champ.textContent ?? "");
  };
  /** Ce qui dit qu'un champ refait par la page est le même. Sans `id` : des pages le tirent au hasard. */
  const identite = (champ: Element): string =>
    JSON.stringify([
      champ.tagName,
      ...["type", "name", "autocomplete", "aria-label", "placeholder"].map(
        (nom) => champ.getAttribute(nom),
      ),
      [...((champ as HTMLInputElement).labels ?? [])].map((label) =>
        label.textContent?.trim(),
      ),
    ]);
  const avant = new Set(champs());
  const identiteAvant = identite(element);

  const sansEspaces = (texte: string) => texte.replace(/\s/g, "");
  /** Les lettres et les chiffres : ce qui reste d'une valeur que la page a remise en forme. */
  const utile = (texte: string) =>
    texte
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]/gu, "")
      .toLowerCase();
  /** Une page peut retirer une ponctuation ou une monnaie qui finit la valeur : « 12,50 € ». */
  const sansFin = (texte: string) =>
    secretDorigine ? texte : texte.replace(/[\s.,;€$%]+$/, "");
  const debutSeulement = (garde: string, tape: string) =>
    garde !== "" && garde.length < tape.length && tape.startsWith(garde);

  /** Il manque la fin. Regardé d'abord avec la ponctuation : un mot de passe peut finir par « ! ». */
  const coupe = (garde: string, tape: string) =>
    debutSeulement(sansEspaces(garde), sansEspaces(sansFin(tape))) ||
    debutSeulement(utile(garde), utile(tape));
  /** La valeur tapée, telle quelle ou remise en forme : espaces, tirets, majuscules, indicatif. */
  const ressemble = (garde: string, tape: string): boolean => {
    if (garde === tape) return true;
    if (coupe(garde, tape)) return false;
    if (sansEspaces(garde) === sansEspaces(tape)) return true;
    const [g, t] = [utile(garde), utile(tape)];
    if (t === "" || g === "") return false;
    if (g === t) return true;
    if (t.length < 4) return false;
    if (g.startsWith(t) || g.endsWith(t)) return true;
    // « 06 12… » devient « +33 6 12… », et l'inverse : un téléphone seulement, et un seul zéro.
    const telephone = (texte: string) => /^\d{8,15}$/.test(texte);
    if (!telephone(t) || !telephone(g)) return false;
    if (/^0[1-9]/.test(t))
      return g.length <= t.length + 2 && g.endsWith(t.slice(1));
    return /^\s*(\+|00)\d/.test(tape) && t.endsWith(g.replace(/^0/, ""));
  };
  /** De même pour dire qu'un champ l'a gardée : un mot de passe n'est jamais remis en forme. */
  const porte = (garde: string, tape: string) =>
    garde === tape || (!secretDorigine && ressemble(garde, tape));

  /** Une page peut répartir un code sur plusieurs cases : celles qui, bout à bout, en redonnent le début. */
  const cases = (liste: Element[], tape: string) => {
    const t = utile(tape);
    const suite: Element[] = [];
    let lu = "";
    for (const champ of liste) {
      const morceau = utile(valeur(champ));
      if (morceau === "" || lu === t || !t.startsWith(lu + morceau)) break;
      lu += morceau;
      suite.push(champ);
    }
    return { suite, entier: suite.length > 1 && lu === t };
  };

  const marquer = (champ: Element) => {
    champ.setAttribute(attribute, "true");
    (champ as HTMLElement).style?.setProperty(
      "-webkit-text-security",
      "disc",
      "important",
    );
  };
  const visible = () => {
    const boite = element.getBoundingClientRect();
    return (
      boite.width > 0 &&
      boite.height > 0 &&
      getComputedStyle(element).visibility !== "hidden"
    );
  };
  /** Rien, ou seulement le gabarit d'un masque de saisie (« __/__ »). */
  const vide = () => /^[\s_./()+:-]*$/.test(valeur(element));

  /** Un champ neuf qui porte la valeur, ou son début : il se masque, quel que soit son nom. */
  const enPorteUnBout = (champ: Element, tape: string) =>
    !avant.has(champ) &&
    (ressemble(valeur(champ), tape) || coupe(valeur(champ), tape));
  /** La page peut poser le champ neuf plus tard, après une réponse de son serveur. */
  let veille: MutationObserver | undefined;
  const veiller = (tape: string) => {
    if (veille) return;
    veille = new MutationObserver((changements) => {
      for (const { addedNodes } of changements)
        for (const noeud of addedNodes)
          if (noeud.nodeType === 1)
            for (const champ of champs(noeud as Element))
              if (enPorteUnBout(champ, tape)) marquer(champ);
    });
    for (const racine of new Set([document, element.getRootNode()]))
      veille.observe(racine, { childList: true, subtree: true });
    setTimeout(() => veille?.disconnect(), 10_000);
  };

  /** Le champ, ou celui que la page a mis à sa place, a gardé la valeur. Le marque au passage. */
  const gardee = (tape: string): boolean => {
    veiller(tape);
    const tous = champs();
    const nouveaux = tous.filter((champ) => !avant.has(champ));
    const place = tous.indexOf(element);
    const departs = element.isConnected
      ? place < 0
        ? []
        : [place]
      : nouveaux.map((champ) => tous.indexOf(champ));
    const reparties = departs.map((depart) => cases(tous.slice(depart), tape));
    const refaits = nouveaux.filter(
      (champ) => identite(champ) === identiteAvant,
    );
    for (const champ of [
      ...(element.isConnected ? [element] : []),
      ...tous.filter(
        (champ) => ressemble(valeur(champ), tape) || enPorteUnBout(champ, tape),
      ),
      ...reparties.flatMap(({ suite }) => (suite.length > 1 ? suite : [])),
      ...refaits,
    ])
      marquer(champ);
    if (reparties.some(({ entier }) => entier)) return true;
    if (element.isConnected)
      // Un champ vidé et caché : la page est passée à l'étape suivante.
      return porte(valeur(element), tape) || (vide() && !visible());
    // Le champ est parti. Revenu sans la valeur, ou avec un bout, rien ne dit que la page l'a prise ;
    // sinon elle a avancé.
    return (
      nouveaux.some((champ) => porte(valeur(champ), tape)) ||
      (refaits.length === 0 &&
        !nouveaux.some((champ) => enPorteUnBout(champ, tape)))
    );
  };

  return (question: Question, tape: string): boolean => {
    if (question === "gardee") return gardee(tape);
    if (!element.isConnected) return false;
    return question === "vide" ? vide() : coupe(valeur(element), tape);
  };
}

/** La page du champ, ou l'une de celles qui la contiennent. */
function contient(cadre: Frame, dedans: Frame): boolean {
  for (let f: Frame | null = dedans; f; f = f.parentFrame())
    if (f === cadre) return true;
  return false;
}

/** La réponse du navigateur, ou rien s'il ne la donne pas à temps. Son erreur reste une erreur. */
const bientot = <T>(reponse: Promise<T>): Promise<T | undefined> =>
  Promise.race([reponse, Bun.sleep(REPONSE_MS).then(() => undefined)]);

/**
 * Tape le secret d'une personne dans le champ que le collègue IA a désigné. Rend ce qui a échoué, ou
 * rien si le champ l'a reçu. Aucune erreur du navigateur n'en sort.
 *
 * Le champ est marqué avant la saisie : l'instantané, les captures et l'écran en direct ne le montrent
 * jamais, même quand la saisie s'arrête en route. Et marqué encore après, car une page peut le refaire
 * en le recevant.
 *
 * Escouade (#1876) : la page peut aussi couper la valeur ou l'effacer sans que le navigateur s'en plaigne.
 * Le champ est donc relu, dans la page.
 */
export async function enterSecret(
  field: Champ,
  text: string,
  timeout: number,
): Promise<SecretProblem | undefined> {
  let temoin: JSHandle<ReturnType<typeof temoinDeSaisie>>;
  /*
   * La page du champ part ailleurs. Dès que sa requête est partie, la valeur est prise : tant que le site
   * n'a pas répondu, la page ne répond plus à aucune question (#1877).
   */
  let parti = false;
  let partir = () => {};
  const partie = new Promise<"partie">((resolve) => {
    partir = () => {
      parti = true;
      resolve("partie");
    };
  });
  let cadre: Frame | null = null;
  const ecouter = (requete: Request) => {
    try {
      if (
        cadre &&
        requete.isNavigationRequest() &&
        contient(requete.frame(), cadre)
      )
        partir();
    } catch {
      // Une page neuve n'a pas encore de cadre : ce n'est pas celle du champ.
    }
  };
  const page = field.page();
  try {
    await field.click({ timeout });
    const saisi = await field.elementHandle({ timeout });
    cadre = await saisi.ownerFrame();
    await saisi.dispose();
    await field.evaluate(markElementSecret, SECRET_ATTRIBUTE, { timeout });
    temoin = await field.evaluateHandle(temoinDeSaisie, SECRET_ATTRIBUTE, {
      timeout,
    });
    page.on("request", ecouter);
    await field.fill(text, { timeout });
  } catch {
    page.off("request", ecouter);
    return ceQuiAEchoue(field);
  }
  /** Oui, ou non. Une page répond ce qu'elle veut : rien d'autre n'est lu. */
  const oui = async (question: Question): Promise<boolean> =>
    (await bientot(
      temoin.evaluate((repondre, [q, tape]) => repondre(q, tape), [
        question,
        text,
      ] as const),
    )) === true;
  const verifier = async (): Promise<SecretProblem | undefined> => {
    const dabord = await oui("gardee");
    await Bun.sleep(CALME_MS);
    if (await oui("gardee")) return undefined;
    if ((await oui("coupee")) && !parti) {
      // Un bout de la valeur passerait pour un champ rempli : rien n'est saisi, donc rien n'y reste.
      await field.fill("", { timeout: REPONSE_MS }).catch(() => undefined);
      return "field-refused";
    }
    // Reçue, puis effacée : la page s'en est peut-être servie.
    return !dabord && (await oui("vide")) ? "field-refused" : "unknown";
  };
  try {
    const vu = await Promise.race([verifier(), partie]);
    return vu === "partie" ? undefined : vu;
  } catch {
    // La page a changé en recevant la valeur (#1877), sauf si c'est le navigateur qui ne répond plus.
    const repond = await bientot(page.evaluate(() => true).catch(() => false));
    return repond ? undefined : "unknown";
  } finally {
    page.off("request", ecouter);
    void temoin.dispose().catch(() => undefined);
  }
}
