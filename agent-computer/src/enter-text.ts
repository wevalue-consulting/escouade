import type { Locator } from "playwright";

/** What every Playwright call here is given: the action timeout, and Stop when there is one. */
type Acting = { timeout: number; signal?: AbortSignal };

/**
 * The text a Bot sent cannot go in this field: a list with no option by that name, or, Escouade (#1971), a date, a
 * time or a number written another way.
 *
 * The caller's to fix, like a stale ref, so the route answers 400 rather than 502. The message names
 * neither the text (a typed value is never echoed) nor the options (they are page content, and page
 * content reaches the model only inside the untrusted envelope a snapshot puts it in).
 */
export class FieldValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldValueError";
  }
}

/** Escouade (#1971) : ce qu'attend chaque champ qui n'accepte qu'une forme, exemple compris. */
const FORMATS: Record<string, string> = {
  date: "a date that exists, written year-month-day, such as 2027-01-12",
  time: "a time from 00:00 to 23:59, such as 14:30",
  "datetime-local":
    "a date and time that exist, written year-month-dayThour:minute, such as 2027-01-12T14:30",
  month: "a month written year-month, such as 2027-01",
  week: "a week written year-W and its number, such as 2027-W02",
  number:
    "a number in digits, with a point for decimals and no spaces or unit, such as 1200.50",
  color: "a colour written in lowercase hexadecimal, such as #1a2b3c",
};

/**
 * Escouade (#1971) : la valeur ne va pas dans ce champ. Le navigateur le dit dans un message qui cite la
 * valeur, et que le serveur lisait comme un élément disparu : le collègue IA reprenait un instantané, y
 * trouvait le même champ, et recommençait. La phrase dit la forme attendue, jamais la valeur.
 */
function wrongForField(error: unknown): FieldValueError | undefined {
  // Le journal qui suit cite la page et la valeur : seule la première ligne décide.
  const said =
    error instanceof Error ? (error.message.split("\n")[0] ?? "") : "";
  if (/Malformed value|Cannot type text into input\[type=number\]/.test(said))
    return new FieldValueError(
      "That field is on the page, but it does not take a value written that way.",
    );
  const kind = /Input of type "([a-z-]+)" cannot be filled/.exec(said)?.[1];
  if (kind === "file")
    return new FieldValueError(
      "That field takes a file, not text, and a file cannot be attached from here. Say so to the person.",
    );
  if (kind)
    return new FieldValueError(
      "That field takes no text. Click it instead, then take a snapshot to see its state.",
    );
  if (/Element is not an <input>/.test(said))
    return new FieldValueError(
      "That element takes no text. Take a snapshot and choose a text field.",
    );
  return undefined;
}

/**
 * La même valeur, écrite comme le champ l'attend : « 0.50 » pour un curseur, « 2027-01-12 14:30 » pour une
 * date et une heure, « #ABC » pour une couleur. Rien quand ce n'est pas qu'une affaire d'écriture.
 */
function rewritten(type: string, text: string): string | undefined {
  const said = text.trim();
  if (type === "range")
    return said && Number.isFinite(Number(said))
      ? String(Number(said))
      : undefined;
  if (type === "datetime-local")
    return said
      .replace(/^(\d{4}-\d\d-\d\d) (?=\d)/, "$1T")
      .replace(/(T\d\d:\d\d):00(\.0+)?$/, "$1");
  if (type === "color")
    return said
      .toLowerCase()
      .replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/, "#$1$1$2$2$3$3");
  return said;
}

/** Le genre du champ et les bornes d'un curseur, tels que la page les écrit. Exécuté dans la page. */
function fieldKind(element: Element) {
  return element instanceof HTMLInputElement
    ? {
        type: element.type,
        min: element.getAttribute("min"),
        max: element.getAttribute("max"),
        step: element.getAttribute("step"),
      }
    : undefined;
}

/** Une borne lue dans la page : un nombre, ou celui que le navigateur prend à défaut. */
function bound(written: unknown, otherwise: number): number {
  const read =
    typeof written === "string" && written.trim() ? Number(written) : NaN;
  return Number.isFinite(read) ? read : otherwise;
}

/**
 * Put `text` in a field the way a person would.
 *
 * A text box is filled: `fill` clears it first, which is what "put this value in this box" means.
 * A native `<select>` takes no typing at all, and `fill` waits on one until it times out, which the
 * server then reported as a ref that had gone stale. A person picks the option by what it says, so
 * this does too: the option whose label is the text, ignoring case and surrounding spaces, and
 * failing that the option whose value is. Picking it fires the same input and change events a
 * person's choice does, so the page reacts as it would to them.
 */
export async function enterText(
  field: Locator,
  text: string,
  acting: Acting,
): Promise<void> {
  const options = await field.evaluate(
    (element) =>
      element instanceof HTMLSelectElement
        ? Array.from(element.options, (option) => ({
            label: option.label,
            value: option.value,
            disabled: option.disabled,
          }))
        : null,
    undefined,
    { timeout: acting.timeout },
  );
  if (!options) {
    try {
      await field.fill(text, acting);
    } catch (error) {
      const wrong = wrongForField(error);
      if (!wrong) throw error;
      const kind = await field
        .evaluate(fieldKind, undefined, { timeout: acting.timeout })
        .catch(() => undefined);
      const type = typeof kind?.type === "string" ? kind.type : "";
      const again = rewritten(type, text);
      if (again !== undefined && again !== text)
        try {
          await field.fill(again, acting);
          return;
        } catch (second) {
          if (!wrongForField(second)) throw second;
        }
      if (kind && type === "range") {
        const step = bound(kind.step, 1);
        const steps =
          kind.step === "any" ? "" : `, in steps of ${step > 0 ? step : 1}`;
        throw new FieldValueError(
          `That field is a slider. It takes a number from ${bound(kind.min, 0)} to ${bound(kind.max, 100)}${steps}, in digits with a point for decimals. It may have moved. Send one of those numbers.`,
        );
      }
      const format = Object.hasOwn(FORMATS, type) ? FORMATS[type] : undefined;
      if (!format) throw wrong;
      // Le navigateur vide le champ quand il ne comprend pas la valeur.
      throw new FieldValueError(
        `That field is on the page, but it does not take a value written that way: it wants ${format}. It may be empty now. Send the value again in that form.`,
      );
    }
    return;
  }
  const wanted = text.trim().toLowerCase();
  const choosable = options.filter((option) => !option.disabled);
  const chosen =
    choosable.find((option) => option.label.trim().toLowerCase() === wanted) ??
    choosable.find((option) => option.value.trim().toLowerCase() === wanted);
  if (!chosen) {
    throw new FieldValueError(
      "That field is a list, and none of its options matches that text. Take a snapshot to see its options and send one of them exactly.",
    );
  }
  await field.selectOption({ value: chosen.value }, acting);
}
