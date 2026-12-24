// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#978, relevé par la revue de la PR 968) : une touche telle que l'ordinateur des
 * collègues IA la presse, lue en un seul endroit.
 *
 * L'ordinateur passe la touche du collègue IA telle quelle à Playwright (`Keyboard.press`,
 * playwright-core 1.62.1, `agent-computer/src/index.ts`). Playwright la coupe sur « + »
 * ({@link keyParts}), tient chaque partie sauf la dernière, puis presse la dernière. Il tient comme
 * touche de modification (`kModifiers`) toute partie dont la touche est Alt, Control, Meta ou Shift
 * dans son clavier (`USKeyboardLayout` et ses `aliases`) : le nom simple, le nom de chaque côté
 * (`AltLeft`, `AltRight`, `ControlLeft`, `ControlRight`, `MetaLeft`, `MetaRight`, `ShiftLeft`,
 * `ShiftRight`), et `ControlOrMeta`, Meta sous macOS et Control ailleurs, donc Control sur
 * l'ordinateur. Chrome reçoit `ControlLeft+Enter` comme Ctrl+Entrée. La porte des validations ne
 * lisait que le nom simple : `ControlLeft+Enter` dans la zone « Message » ou `ShiftLeft+Enter` sur
 * un bouton « Supprimer » passaient sans carte.
 *
 * {@link readKey} ramène chaque touche tenue à sa touche simple ({@link HELD_NAMES}), quelle que
 * soit la casse, avant tout jugement. Tout ce qui lit une touche passe par ici : la porte des
 * validations (`server/src/approvals/policy.ts`), l'intention et le nom d'une touche que voient les
 * règles d'action et le registre (`intentOf`, `server/src/computer/gateway.ts`, et
 * {@link canonicalKey}, #998) et la liste déroulante ouverte de l'ordinateur
 * (`agent-computer/src/dropdown-list.ts`). La pression de chaque touche sur l'ordinateur
 * (`agent-computer/src/pression-touche.ts`) coupe la touche par {@link keyParts} aussi (#1019).
 *
 * Au doute, la carte : une partie tenue qui n'est pas une touche de modification (un nom inconnu,
 * `AltGraph`, `CapsLock`, `Tab`, une lettre, Entrée elle-même) rend la combinaison illisible
 * ({@link KeyPress.unreadable}). Playwright presse une telle partie comme une touche ordinaire, sans
 * la tenir : `Tab+Enter` déplace le focus puis presse l'élément suivant, `Enter+a` presse l'élément
 * au focus avant de taper « a », `AltGraph+Enter` presse Entrée sans touche tenue. La porte juge
 * une combinaison illisible au plus strict : l'élément qui en reçoit les touches après la première
 * n'est pas connu, et le réglage le plus strict de l'administrateur s'applique, toutes catégories
 * comprises, une carte fermée à chaque fois ou la touche laissée à la personne
 * (`unreadableKeySetting`, `policy.ts`, #1006).
 */

/** Les quatre touches que Playwright tient (`kModifiers`), sous leur nom simple, en minuscules. */
export type HeldKey = "alt" | "control" | "meta" | "shift";

/**
 * Chaque nom de touche de modification, en minuscules, et sa touche simple.
 *
 * Les noms que Playwright 1.62.1 tient : Alt, Control, Meta et Shift, avec chacun ses deux côtés, et
 * `ControlOrMeta`. Il les lit à la casse près, et refuse `control` ou `SHIFT` (« Unknown key ») :
 * rien n'est alors pressé. La porte les lit sans la casse, comme le nom exact, au plus strict.
 *
 * Puis les alias que le collègue IA peut écrire pour ces touches : `Ctrl`, `Cmd`, `Command` et
 * `Option`. Playwright les refuse aussi ; la porte les lit comme la touche qu'ils nomment. Tout autre
 * nom tenu rend la combinaison illisible ({@link readKey}).
 *
 * La porte juge Ctrl et Cmd de même : `ControlOrMeta` vaut Control sans rien changer à son jugement.
 */
const HELD_NAMES: ReadonlyMap<string, HeldKey> = new Map([
  ["alt", "alt"],
  ["altleft", "alt"],
  ["altright", "alt"],
  ["control", "control"],
  ["controlleft", "control"],
  ["controlright", "control"],
  ["meta", "meta"],
  ["metaleft", "meta"],
  ["metaright", "meta"],
  ["shift", "shift"],
  ["shiftleft", "shift"],
  ["shiftright", "shift"],
  ["controlormeta", "control"],
  ["ctrl", "control"],
  ["cmd", "meta"],
  ["command", "meta"],
  ["option", "alt"],
]);

/** Escouade (#998) : ces noms, en minuscules, pour le filtre du registre qui les relit en SQL. */
export const HELD_KEY_NAMES: readonly string[] = [...HELD_NAMES.keys()];

/**
 * Entrée, sous les noms exacts que Playwright presse comme elle : son nom, celui du pavé numérique,
 * et les caractères `\n` et `\r` (des alias de la touche `Enter` dans playwright-core 1.62.1).
 */
export const ENTER_NAMES: ReadonlySet<string> = new Set([
  "Enter",
  "NumpadEnter",
  "\n",
  "\r",
]);

/** Espace, sous les noms exacts que Playwright presse comme elle : son nom, et le caractère. */
export const SPACE_NAMES: ReadonlySet<string> = new Set(["Space", " "]);

/** Une touche telle que la porte la juge : ses touches tenues, sa touche principale. */
export type KeyPress = {
  /** Les touches tenues, chacune ramenée à sa touche simple. */
  held: ReadonlySet<HeldKey>;
  /**
   * La touche principale, sans ses espaces et en minuscules. `\n`, `\r` et l'espace, que `trim()`
   * viderait, restent tels quels.
   */
  main: string;
  /**
   * Une touche tenue n'est pas une touche de modification : la porte ne sait pas lire la
   * combinaison, et la juge au plus strict.
   */
  unreadable: boolean;
};

/**
 * Une touche, ses touches tenues ramenées à leur touche simple. Chaque partie se lit sans ses
 * espaces et en minuscules, sauf un `\n`, un `\r` ou un espace, qui ne sont que des blancs : `trim()`
 * les viderait.
 */
export function readKey(key: string): KeyPress {
  const parts = keyParts(key).map((part) => part.trim().toLowerCase() || part);
  const held = new Set<HeldKey>();
  let unreadable = false;
  for (const part of parts.slice(0, -1)) {
    const simple = HELD_NAMES.get(part);
    if (simple === undefined) unreadable = true;
    else held.add(simple);
  }
  return { held, main: parts.at(-1) ?? "", unreadable };
}

/** Les touches tenues, dans l'ordre et sous le nom où {@link canonicalKey} les écrit. */
const HELD_LABELS: readonly (readonly [HeldKey, string])[] = [
  ["control", "Control"],
  ["meta", "Meta"],
  ["alt", "Alt"],
  ["shift", "Shift"],
];

const lowered = (names: ReadonlySet<string>): ReadonlySet<string> =>
  new Set([...names].map((name) => name.toLowerCase()));
const ENTER_LOWER = lowered(ENTER_NAMES);
const SPACE_LOWER = lowered(SPACE_NAMES);

/** Escouade (#998) : la touche principale, telle que {@link readKey} la rend, active-t-elle ce qui a le focus ? */
export function activates(main: string): boolean {
  return ENTER_LOWER.has(main) || SPACE_LOWER.has(main);
}

/** Le nom d'une partie de touche : celui d'une touche tenue, d'Entrée ou d'Espace, ou le sien. */
function partName(part: string): string {
  const read = part.trim().toLowerCase() || part;
  const held = HELD_NAMES.get(read);
  if (held) return HELD_LABELS.find(([key]) => key === held)?.[1] ?? part;
  if (ENTER_LOWER.has(read)) return "Enter";
  if (SPACE_LOWER.has(read)) return "Space";
  return part.trim() || part;
}

/**
 * Escouade (#998) : le nom d'une touche tel que la porte la lit, pour les règles d'action et le
 * registre. `ControlLeft+Enter`, `ctrl+Enter` et `Control+\n` y sont tous `Control+Enter`.
 *
 * Les touches tenues d'abord, chacune une fois, dans l'ordre Control, Meta, Alt, Shift ; puis la
 * touche principale, `Enter` et `Space` pour tous leurs noms, telle quelle sinon. Une combinaison
 * illisible garde ses parties dans leur ordre : elles sont pressées l'une après l'autre. Le nom d'un
 * nom est lui-même : une ligne du registre se relit comme elle a été écrite.
 */
export function canonicalKey(key: string): string {
  const press = readKey(key);
  const parts = keyParts(key);
  if (press.unreadable) return parts.map(partName).join("+");
  return [
    ...HELD_LABELS.filter(([name]) => press.held.has(name)).map(
      ([, label]) => label,
    ),
    partName(parts.at(-1) ?? ""),
  ].join("+");
}

/**
 * Une touche telle que Playwright la coupe (`Keyboard.press`) : les touches tenues, puis la touche
 * principale. Il coupe sur « + », sauf un « + » que rien ne précède depuis la dernière coupe :
 * « Shift++ » est le signe plus tenu avec Maj, et « Control+\n » Entrée tenue avec Ctrl.
 *
 * Escouade (#828) : écrite dans `approvals/policy.ts`, déplacée ici par #978.
 */
export function keyParts(key: string): string[] {
  const parts: string[] = [];
  let building = "";
  for (const char of key) {
    if (char === "+" && building) {
      parts.push(building);
      building = "";
    } else building += char;
  }
  parts.push(building);
  return parts;
}
