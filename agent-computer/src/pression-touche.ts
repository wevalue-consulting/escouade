// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Keyboard, Locator } from "playwright";

/**
 * Escouade (#997) : une seule façon de presser une touche sur l'ordinateur des collègues IA, et rien
 * ne reste enfoncé après un échec.
 *
 * Playwright (`Keyboard.press`, playwright-core 1.62.1) coupe la touche sur « + »
 * ({@link partiesDeTouche}), enfonce chaque partie l'une après l'autre (`down`), puis les relâche
 * dans l'ordre inverse (`up`). Quand une partie échoue en route, il ne relâche rien : `Control+Foo`
 * enfonce Control, échoue sur `Foo` (« Unknown key »), et Control reste tenue dans le clavier de la
 * page (`_pressedModifiers`), qui la pose sur chaque touche suivante. L'Entrée suivante du collègue
 * IA partait alors en Ctrl+Entrée, alors que la porte des validations l'avait jugée comme une Entrée
 * seule : un envoi par le raccourci de la page passait sans carte. Une pression sur un élément
 * (`Locator.press`) passe par le même clavier, celui de la page, et une pression de la personne qui a
 * pris la main aussi : Control laissée par elle partait avec la touche suivante du collègue IA.
 *
 * Toutes les pressions de l'ordinateur passent par {@link presserTouche}, qui pose deux gardes :
 * - avant la pression, chaque partie doit être un nom que Playwright connaît
 *   ({@link NOMS_DE_TOUCHE}). Sinon la pression est refusée ({@link ToucheInconnueError}) et rien
 *   n'est enfoncé : la page ne voit aucune touche ;
 * - après une pression qui échoue quand même (page fermée, délai écoulé, Arrêter), chaque touche de
 *   modification que la pression a pu enfoncer est relâchée, dans l'ordre inverse, puis l'erreur
 *   d'origine est rendue.
 *
 * Seules les touches de modification sont relâchées ({@link TOUCHES_DE_MODIFICATION}) : ce sont les
 * seules que Playwright pose sur les touches suivantes. Une autre partie restée enfoncée ne change que
 * le drapeau de répétition (`repeat`) de sa prochaine pression. La relâcher enverrait un `keyup` à
 * l'élément qui a le focus, alors que la pression a pu échouer avant de l'enfoncer, ou après tout
 * relâcher, pendant qu'elle attendait la page qu'elle avait lancée : une page qui agit au `keyup`
 * d'Entrée agirait sans que la porte en ait jugé. Le `keyup` d'une touche de modification seule
 * n'active rien.
 *
 * Revue de la PR 1007 : chaque relâchement est borné ({@link RELACHEMENT_MS}). `keyboard.up` attend
 * que la page ait reçu le `keyup`, et une page occupée (une boucle de script) le fait attendre aussi
 * longtemps qu'elle l'est : la route, Arrêter et la prise en main attendaient avec lui. Playwright
 * retire la touche de ses touches tenues avant d'envoyer le `keyup` : passé la borne, elle n'est plus
 * posée sur les touches suivantes, et le `keyup` arrive à la page quand elle se libère.
 */

/**
 * Combien de temps chaque relâchement attend la page, après une pression qui échoue. Passé ce délai,
 * le suivant part, et l'erreur d'origine est rendue.
 */
export const RELACHEMENT_MS = 1_000;

/**
 * Les touches de modification, sous chacun des noms que Playwright tient comme elles
 * (`kModifiers`) : Alt, Control, Meta et Shift, leurs deux côtés, et `ControlOrMeta`, Meta sous macOS
 * et Control ailleurs.
 */
export const TOUCHES_DE_MODIFICATION: ReadonlySet<string> = new Set([
  "Alt",
  "AltLeft",
  "AltRight",
  "Control",
  "ControlLeft",
  "ControlRight",
  "ControlOrMeta",
  "Meta",
  "MetaLeft",
  "MetaRight",
  "Shift",
  "ShiftLeft",
  "ShiftRight",
]);

/**
 * Chaque nom de touche que Playwright presse, à la casse près, relevé dans playwright-core 1.62.1
 * (`usKeyboardLayout`, `aliases`, `resolveSmartModifierString`). Tout autre nom, `control` en
 * minuscules, `Ctrl`, `Cmd` ou la chaîne vide, il le refuse (« Unknown key »). À relire à chaque
 * montée de Playwright : `tests/pression-touche.test.ts` le rappelle, et le job « navigateur réel »
 * presse chaque nom dans Chromium.
 *
 * - les caractères imprimables, de l'espace au tilde, que le clavier américain tape avec ou sans
 *   Maj, et les retours à la ligne `\n` et `\r`, qui sont Entrée ;
 * - les codes des touches (`KeyA`, `Digit1`, `Numpad0`, `F1`, `ArrowDown`…) ;
 * - les touches de modification ({@link TOUCHES_DE_MODIFICATION}).
 */
export const NOMS_DE_TOUCHE: ReadonlySet<string> = new Set([
  ...Array.from({ length: 0x7e - 0x20 + 1 }, (_, rang) =>
    String.fromCharCode(0x20 + rang),
  ),
  "\n",
  "\r",
  ...Array.from({ length: 12 }, (_, rang) => `F${rang + 1}`),
  ...Array.from({ length: 10 }, (_, rang) => `Digit${rang}`),
  ...Array.from(
    { length: 26 },
    (_, rang) => `Key${String.fromCharCode(0x41 + rang)}`,
  ),
  ...Array.from({ length: 10 }, (_, rang) => `Numpad${rang}`),
  "Escape",
  "Backquote",
  "Minus",
  "Equal",
  "Backslash",
  "Backspace",
  "Tab",
  "BracketLeft",
  "BracketRight",
  "CapsLock",
  "Semicolon",
  "Quote",
  "Enter",
  "Comma",
  "Period",
  "Slash",
  "Space",
  "AltGraph",
  "ContextMenu",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "PageUp",
  "PageDown",
  "Insert",
  "Delete",
  "Home",
  "End",
  "ArrowLeft",
  "ArrowUp",
  "ArrowRight",
  "ArrowDown",
  "AudioVolumeMute",
  "AudioVolumeDown",
  "AudioVolumeUp",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "MediaPlayPause",
  "NumLock",
  "NumpadDivide",
  "NumpadMultiply",
  "NumpadSubtract",
  "NumpadAdd",
  "NumpadDecimal",
  "NumpadEnter",
  ...TOUCHES_DE_MODIFICATION,
]);

/**
 * Une touche telle que Playwright la coupe (`Keyboard.press`) : les touches tenues, puis la touche
 * principale. Il coupe sur « + », sauf un « + » que rien ne précède depuis la dernière coupe :
 * « Shift++ » est le signe plus tenu avec Maj, et « Control+ » finit par une partie vide, qu'il
 * refuse.
 */
export function partiesDeTouche(touche: string): string[] {
  const parties: string[] = [];
  let partie = "";
  for (const caractere of touche) {
    if (caractere === "+" && partie) {
      parties.push(partie);
      partie = "";
    } else partie += caractere;
  }
  parties.push(partie);
  return parties;
}

/**
 * Une touche que Playwright ne sait pas presser. Rien n'a été enfoncé. Le collègue IA la corrige,
 * comme une valeur de champ refusée : la route répond 400, pas 502. Le message est écrit pour lui.
 */
export class ToucheInconnueError extends Error {
  constructor(touche: string, partie: string) {
    super(
      `Unknown key: ${JSON.stringify(partie)}${
        partie === touche ? "" : ` in ${JSON.stringify(touche)}`
      }. Nothing was pressed. Name each key as Playwright does, case-sensitive, and join held keys with "+", such as Enter, Tab, ArrowDown, Control+a or Shift+Tab.`,
    );
    this.name = "ToucheInconnueError";
  }
}

/** Le clavier de la page : celui qui presse, et qui relâche après un échec. */
export type Clavier = Pick<Keyboard, "press" | "up">;

/** L'élément à presser, que Playwright met au focus juste avant d'appuyer. */
export type ElementAPresser = Pick<Locator, "press">;

/**
 * Presse `touche`, sur l'élément `sur` s'il est donné (Playwright le met au focus juste avant), sinon
 * là où est le focus. Le clavier est celui de la page de l'élément : Playwright presse l'élément par
 * lui.
 *
 * Refuse sans rien enfoncer une touche dont une partie n'est pas un nom de Playwright, et relâche
 * après un échec les touches de modification que la pression a pu enfoncer, dans l'ordre inverse,
 * avant de rendre l'erreur d'origine (voir le haut du fichier). Chaque relâchement attend la page
 * `relachementMs` au plus.
 */
export async function presserTouche(
  clavier: Clavier,
  touche: string,
  sur?: ElementAPresser,
  options?: Parameters<Locator["press"]>[1],
  relachementMs: number = RELACHEMENT_MS,
): Promise<void> {
  const parties = partiesDeTouche(touche);
  const inconnue = parties.find((partie) => !NOMS_DE_TOUCHE.has(partie));
  if (inconnue !== undefined) throw new ToucheInconnueError(touche, inconnue);
  try {
    if (sur) await sur.press(touche, options);
    else await clavier.press(touche);
  } catch (erreur) {
    await relacher(clavier, parties, relachementMs);
    throw erreur;
  }
}

/**
 * Relâche chaque touche de modification de `parties`, de la dernière à la première, comme Playwright
 * le fait après une pression réussie. Un relâchement qui échoue (la page fermée) ou qui attend une
 * page occupée au-delà de `relachementMs` ne masque pas l'erreur de la pression, et n'empêche pas
 * les suivants.
 */
async function relacher(
  clavier: Clavier,
  parties: string[],
  relachementMs: number,
): Promise<void> {
  for (const partie of [...parties].reverse()) {
    if (!TOUCHES_DE_MODIFICATION.has(partie)) continue;
    await borne(clavier.up(partie), relachementMs).catch(() => undefined);
  }
}

/** `travail`, ou rien passé `ms` : il continue alors sans qu'on l'attende. */
async function borne(travail: Promise<void>, ms: number): Promise<void> {
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      travail,
      new Promise<void>((resolve) => {
        minuterie = setTimeout(resolve, ms);
      }),
    ]);
  } finally {
    clearTimeout(minuterie);
  }
}
