import { IconCheck } from "@tabler/icons-react";
import { type RegisterableHotkey, useHotkeys } from "@tanstack/react-hotkeys";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Badge, type Tone } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { isComposing } from "@/lib/composing";
import { useTouchesSeulesCoupees } from "@/lib/hotkeys/touches-seules";
import { t } from "@/lib/i18n";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { DecisionsCovered, useNewestDecision } from "./newest-decision";

/** One answer a person can give. */
export type DecisionOption = {
  value: string;
  label: string;
  /** What picking it does, in a line. */
  description?: string;
};

/** The answer, once given: drawn as one line where the choices were. */
export type DecisionAnswer = {
  /** The badge: "Approved", "Declined", "Answered". */
  label: string;
  /** The line under it, when it says more than the badge: the option picked, in its own words. */
  choice?: string;
  /** Words the person typed with it, if any. */
  note?: string;
  tone: Tone;
};

const TOUCHES_SANS_EFFET = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
  "NumLock",
]);

/** Le focus qu'un script rend à la carte juste après un geste (une bulle fermée) suit ce geste. */
const SUITE_D_UN_GESTE_MS = 500;

/** Une frappe qui déplace le focus : la personne sait qu'il bouge. */
function deplaceLeFocus(event: globalThis.KeyboardEvent): boolean {
  if (event.key === "Tab" || event.key === "Escape") return true;
  if (event.key.startsWith("Arrow")) return true;
  return (
    (event.key === "Enter" || event.key === " ") &&
    document.activeElement?.closest('button, a, [role="button"]') != null
  );
}

/** The value the "something else" row submits. */
export const OTHER = "__other__";

const COLLAPSE_SECONDS = 0.22;

/**
 * Escouade (#2191) : le calme qu'attend une carte, validation ou question, avant d'écouter les
 * touches tapées hors d'elle, en millisecondes. La seconde que laissent les navigateurs avant leurs propres demandes.
 */
export const CALME_AVANT_TOUCHES_MS = 1000;

/**
 * A card that waits on a person's answer: a Bot's question, a Bot asking for approval, or OpenBot
 * asking before a Bot uses an app.
 *
 * Laid out as T3 Code lays out its questions: the answers are rows, each with what it does under
 * it, the first picked only for questions, and one button at the bottom right that sends the picked one
 * and is named for it, so it always says what pressing it will do. Where the Bot can take words
 * instead of a choice, the last row is a field for them.
 *
 * THE KEYBOARD. 1 to 9 pick a row and Enter sends it. An approval's focused details or radio
 * take precedence over the newest waiting card (`useNewestDecision`). Never take a key while the
 * person is typing somewhere (TanStack's single-key hotkeys skip inputs and contenteditable, so
 * the message box keeps every digit). The rows are native radios, so Up and Down move between them.
 * Escouade (#2191) : la personne peut couper les touches seules dans les réglages ; elles n'agissent
 * alors que si le focus est dans la carte. Une carte attend aussi une seconde de calme.
 *
 * ANSWERING FOLDS THE CARD. The rows and the button close up and the answer takes their place as one
 * line, so a conversation that asked ten things does not stay ten cards tall. Shown already folded
 * when the card is drawn answered (`initial={false}`), and without movement for anybody who asked
 * for less of it.
 */
export function DecisionCard({
  title,
  caption,
  children,
  afterDetails,
  options,
  other,
  answer,
  onSubmit,
  pickFirst = true,
  submitting = false,
  error,
  describedBy,
  createdAt,
}: {
  /** Date de la demande de validation, indépendante de son arrivée dans le fil. */
  createdAt?: string;
  title: string;
  /** One line under the title: why this is being asked. */
  caption?: ReactNode;
  /** What the person needs to decide, between the header and the answers. */
  children?: ReactNode;
  /** Le lecteur et son dialogue gardent Entrée et les chiffres hors des raccourcis de validation. */
  afterDetails?: ReactNode;
  options: DecisionOption[];
  /** Offer a last row for words instead of a choice. */
  other?: { placeholder: string };
  /** Set once answered. */
  answer?: DecisionAnswer;
  onSubmit: (value: string, text: string) => void;
  /** Questions start on the first answer. Approvals always require an explicit choice. */
  pickFirst?: boolean;
  /** An answer is on its way: everything holds still. */
  submitting?: boolean;
  error?: string | null;
  /**
   * Escouade (#84, spec 03 §4) : l'id de ce qui explique les choix (la bulle de la première carte),
   * lu par un lecteur d'écran avec le groupe des choix.
   */
  describedBy?: string;
}) {
  const id = useId();
  const reduceMotion = useReducedMotion();
  const [picked, setPicked] = useState(
    pickFirst ? (options[0]?.value ?? OTHER) : undefined,
  );
  const [text, setText] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const choices = useRef<HTMLFieldSetElement>(null);
  const card = useRef<HTMLElement>(null);
  const waiting = !answer;
  const denyIndex = options.findIndex((option) => option.value === "deny");
  const denyKey =
    !pickFirst && denyIndex >= 0 ? String(denyIndex + 1) : undefined;
  // Pendant l'envoi, garder sa place sans transmettre ses raccourcis à
  // une autre carte dont le même chiffre peut autoriser une action.
  const newest = useNewestDecision(id, waiting, {
    approval: !pickFirst,
    denyKey,
    createdAt,
  });
  const keyed = waiting && !submitting && newest?.id === id;
  // Escouade (#2191) : raccourcis d'une seule touche coupés, un chiffre ou Entrée
  // n'agit que si le focus est dans la carte (RGAA 12.10).
  const touchesCoupees = useTouchesSeulesCoupees();
  // La première réponse d'une question peut être cochée par défaut. Depuis
  // le document, Entrée ne confirme que le chiffre tapé sur cette carte,
  // sans changement de focus ni de propriétaire des raccourcis entre-temps.
  // Un changement de largeur peut rendre le focus à une radio cochée.
  // Seul un choix fait depuis ce focus permet de répondre avec Entrée.
  const localChoice = useRef<string | undefined>(undefined);
  // #1112 : le volet peut rendre le focus au champ après un choix sur
  // une autre carte. Retrouver son texte ne suffit pas pour l'envoyer.
  const editing = useRef(false);
  const covered = useContext(DecisionsCovered);
  const wasCovered = useRef(covered);
  useLayoutEffect(() => {
    // Le volet peut aussi rendre le focus au bouton de confirmation.
    // Demander un nouveau choix, y compris pour une simple question.
    // Le texte libre reste dans le champ.
    if (covered && !wasCovered.current) {
      editing.current = false;
      localChoice.current = undefined;
      setPicked(undefined);
    }
    wasCovered.current = covered;
  }, [covered]);
  const shortcutChoice = useRef<string | undefined>(undefined);
  /*
   * Escouade (#2191) : une carte arrive pendant que la personne tape pour autre chose. Hors d'elle,
   * une seule suite répond : une seconde sans frappe, un numéro, puis Entrée. Toute autre touche après
   * le numéro le décoche, un second chiffre compris (« 11 », une année). Quand la personne est allée
   * d'elle-même sur la carte, rien n'attend.
   */
  const calme = useRef(false);
  const derniereFrappe = useRef(0);
  // Un numéro pris dans la page attend Entrée.
  const enAttente = useRef(false);
  // Le focus est sur la carte sans que la personne y soit allée : un numéro tapé dans la page l'y a mis,
  // ou un volet qui s'est ouvert tout seul. Ses touches restent alors celles de la page, même si une
  // carte plus récente prend les raccourcis.
  const amenee = useRef(false);
  // Amené par un numéro tapé dans la page, et non par un volet ou un lecteur d'écran.
  const parNumero = useRef(false);
  // Le dernier geste qui déplace le focus : Tab, flèche, Échap, un bouton actionné, la souris.
  const dernierGeste = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    amenee.current = card.current?.contains(document.activeElement) ?? false;
  }, []);
  useEffect(() => {
    // À chaque changement de main, la seconde repart, et le numéro en attente ne part plus.
    if (keyed) derniereFrappe.current = Date.now();
    calme.current = false;
    if (enAttente.current) {
      enAttente.current = false;
      shortcutChoice.current = undefined;
      localChoice.current = undefined;
    }
  }, [keyed]);
  const ecoute = waiting && !submitting;
  useEffect(() => {
    if (!ecoute) return;
    const surLaCarte = (cible: EventTarget | null) =>
      cible instanceof Node && (card.current?.contains(cible) ?? false);
    const frappe = (event: globalThis.KeyboardEvent) => {
      // Maj seule précède un chiffre en AZERTY : ce n'est pas une frappe.
      if (TOUCHES_SANS_EFFET.has(event.key)) return;
      const maintenant = Date.now();
      // La valeur absolue : une horloge reculée ne bloque pas les touches.
      calme.current =
        Math.abs(maintenant - derniereFrappe.current) >= CALME_AVANT_TOUCHES_MS;
      derniereFrappe.current = maintenant;
      if (deplaceLeFocus(event)) dernierGeste.current = event.timeStamp;
      if (event.key === "Enter") return;
      // Le numéro tenu un peu longtemps se répète : c'est encore lui.
      if (event.repeat && enAttente.current && /^[0-9]$/.test(event.key))
        return;
      if (
        (event.key === "Tab" || event.key.startsWith("Arrow")) &&
        card.current?.contains(document.activeElement)
      ) {
        // La personne se déplace dans la carte : la suite est à elle.
        enAttente.current = false;
        amenee.current = false;
        return;
      }
      // Espace sur le bouton de cette carte envoie la réponse, comme Entrée.
      const surLeBouton =
        event.key === " " &&
        event.target instanceof HTMLButtonElement &&
        surLaCarte(event.target);
      if (enAttente.current && !surLeBouton) {
        enAttente.current = false;
        shortcutChoice.current = undefined;
        localChoice.current = undefined;
        setPicked(undefined);
      }
      // L'espace d'une phrase cocherait la réponse qui a reçu le focus. Après un numéro, il ne coche
      // jamais. Sinon il coche après une pause : un lecteur d'écran pose le focus sans aucune touche.
      if (
        event.key === " " &&
        amenee.current &&
        event.target instanceof HTMLInputElement &&
        event.target.type === "radio"
      ) {
        if (parNumero.current || !calme.current) event.preventDefault();
        else enAttente.current = true;
      }
    };
    const pointeur = (event: PointerEvent) => {
      dernierGeste.current = event.timeStamp;
      if (surLaCarte(event.target)) amenee.current = false;
    };
    // Au retour d'un autre onglet, le navigateur rend le focus au même élément : rien n'a changé.
    let avantDePartir: Element | null = null;
    // Sans capture : seul le départ de la fenêtre arrive ici, celui d'un champ ne remonte pas.
    const depart = () => {
      avantDePartir = document.activeElement;
    };
    const arrivee = (event: FocusEvent) => {
      const retour =
        event.relatedTarget === null && event.target === avantDePartir;
      avantDePartir = null;
      if (retour) return;
      if (!surLaCarte(event.target)) amenee.current = false;
      else if (!surLaCarte(event.relatedTarget)) {
        parNumero.current = false;
        amenee.current =
          event.timeStamp - dernierGeste.current > SUITE_D_UN_GESTE_MS;
      }
    };
    window.addEventListener("keydown", frappe, true);
    window.addEventListener("pointerdown", pointeur, true);
    window.addEventListener("focusin", arrivee, true);
    window.addEventListener("blur", depart);
    return () => {
      window.removeEventListener("keydown", frappe, true);
      window.removeEventListener("pointerdown", pointeur, true);
      window.removeEventListener("focusin", arrivee, true);
      window.removeEventListener("blur", depart);
    };
  }, [ecoute]);
  useEffect(() => {
    shortcutChoice.current = undefined;
    if (!pickFirst && (keyed || !newest))
      setPicked((choice) =>
        choice === OTHER &&
        (field.current === document.activeElement ||
          card.current?.querySelector("[data-decision-submit]") ===
            document.activeElement)
          ? OTHER
          : undefined,
      );
    if (!keyed) return;
    // Le focus peut partir sur une carte plus ancienne puis retomber sur
    // le document si elle disparaît, sans que la plus récente ait changé.
    const clearOtherChoice = (event: FocusEvent) => {
      shortcutChoice.current = undefined;
      if (
        !pickFirst &&
        event.target instanceof Element &&
        event.target.closest('[data-slot="decision-card"]') &&
        !card.current?.contains(event.target)
      )
        setPicked(undefined);
    };
    document.addEventListener("focusin", clearOtherChoice);
    return () => document.removeEventListener("focusin", clearOtherChoice);
  }, [pickFirst, keyed, newest]);

  const values = [...options.map((option) => option.value)];
  if (other) values.push(OTHER);
  const pickedOption = options.find((option) => option.value === picked);
  const canSend =
    !submitting &&
    picked !== undefined &&
    (picked !== OTHER || text.trim().length > 0);
  const send = () => {
    if (!canSend) return;
    localChoice.current = undefined;
    shortcutChoice.current = undefined;
    // Les contrôles vont se désactiver. Garder le focus dans la validation
    // pour que Tab retrouve le premier choix si la décision échoue.
    if (!pickFirst && card.current?.contains(document.activeElement))
      choices.current?.focus({ preventScroll: true });
    onSubmit(picked, picked === OTHER ? text.trim() : "");
    // Même en cas d'erreur immédiate, une nouvelle tentative exige un choix.
    if (!pickFirst) setPicked(undefined);
  };
  const pick = (value: string) => {
    setPicked(value);
    if (value === OTHER) {
      field.current?.focus();
      editing.current = true;
    }
  };

  const focusChoice = (index: number) => {
    card.current
      ?.querySelectorAll<HTMLInputElement>('input[type="radio"]')
      [index]?.focus();
  };
  const cancelChoice = () => {
    setPicked(undefined);
    // Le bouton va se désactiver. Garder le clavier sur cette carte sans
    // cocher de réponse pour que la personne puisse refaire son choix.
    if (
      document.activeElement instanceof HTMLButtonElement &&
      card.current?.contains(document.activeElement)
    ) {
      focusChoice(denyIndex >= 0 ? denyIndex : 0);
    }
  };
  const pickByNumber = (digit: string, fromDocument = false) => {
    const index = Number(digit) - 1;
    const value = values[index];
    shortcutChoice.current = fromDocument ? value : undefined;
    if (value === undefined) {
      cancelChoice();
      return;
    }
    pick(value);
    if (value !== OTHER && document.activeElement !== document.body) {
      focusChoice(index);
      localChoice.current = value;
    }
  };

  /** Escouade (#2191) : un numéro tapé dans la page, qu'Entrée seule peut envoyer. */
  const pickFromPage = (digit: string, fromDocument = false) => {
    pickByNumber(digit, fromDocument);
    const value = values[Number(digit) - 1];
    // Une réponse libre se tape à la suite, dans son champ : ses touches sont celles d'un texte.
    enAttente.current = value !== undefined && value !== OTHER;
    amenee.current =
      value !== OTHER &&
      (card.current?.contains(document.activeElement) ?? false);
    parNumero.current = amenee.current;
  };

  // Les détails et les radios d'une validation gardent leurs propres touches,
  // même si une autre demande arrive. Ne jamais laisser un chiffre invalide
  // atteindre le raccourci global d'une carte qui aurait plus de choix.
  const optionKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || isComposing(event))
      return;
    if (event.key !== "Enter" && !/^[0-9]$/.test(event.key)) return;
    // Un lien dans le résumé garde son comportement natif.
    if (event.target instanceof Element && event.target.closest("a")) return;
    const button = event.currentTarget instanceof HTMLButtonElement;
    if (event.repeat) {
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    if (button && event.key === "Enter") return;
    // Depuis un ancien bouton, seul un refus identique sur les deux cartes
    // peut passer au raccourci de la plus récente. Toute autorisation serait
    // ambiguë, même si les deux cartes proposent « Autoriser une fois ».
    if (
      button &&
      !keyed &&
      // Escouade (#2191) : raccourcis coupés, la plus récente n'écoute pas d'ici. La touche reste à cette carte.
      !touchesCoupees &&
      event.key === denyKey &&
      event.key === newest?.denyKey
    ) {
      setPicked(undefined);
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    if (submitting || !waiting) return;
    if (button && !keyed) {
      cancelChoice();
      return;
    }
    // Escouade (#2191) : amené ici sans que la personne y soit allée, le focus n'exempte de rien.
    if (amenee.current && event.key !== "Enter") {
      if (calme.current && !touchesCoupees) pickFromPage(event.key);
      return;
    }
    if (event.key === "Enter") {
      if (
        event.currentTarget instanceof HTMLInputElement &&
        localChoice.current === picked &&
        event.currentTarget.checked
      )
        send();
      return;
    }
    pickByNumber(event.key);
  };

  // Même un chiffre hors plage doit annuler une validation en cours.
  const digits = "0123456789";
  useHotkeys(
    [
      ...Array.from(digits).flatMap((digit) => {
        // Maj produit les chiffres en AZERTY. Le code physique Digit2
        // peut aussi donner « é » ou « @ » : seul le chiffre choisit.
        return [digit, `Shift+${digit}`].map((hotkey) => ({
          hotkey: hotkey as RegisterableHotkey,
          callback: (event: globalThis.KeyboardEvent) => {
            if (
              event.key !== digit ||
              event.repeat ||
              event.isComposing ||
              event.keyCode === 229
            )
              return;
            // Le chiffre global n’appartient qu’au fond du fil ou au volet
            // qui porte cette carte. Un lien ou une bulle garde son clavier.
            // optionKey ne laisse passer du bouton que le refus commun.
            const focus = document.activeElement;
            const surface = focus?.matches('[data-slot="sheet-close"]')
              ? focus.closest('[data-slot="sheet-content"]')
              : focus;
            if (
              focus &&
              focus !== document.body &&
              !(
                surface?.matches(
                  '[data-slot="sheet-content"],[data-slot="message-scroller-viewport"]',
                ) && surface.contains(card.current)
              ) &&
              !(focus.hasAttribute("data-decision-submit") && digit === denyKey)
            )
              return;
            if (
              !card.current?.contains(focus) &&
              (touchesCoupees ||
                // Le refus commun, tapé depuis le bouton d'une autre carte, est un geste voulu.
                (!calme.current &&
                  !focus?.hasAttribute("data-decision-submit")))
            )
              return;
            event.preventDefault();
            if (
              card.current?.contains(focus) ||
              focus?.hasAttribute("data-decision-submit")
            ) {
              pickByNumber(digit);
              // Du bouton d'une autre carte, le geste était voulu : la suite reste à la personne.
              amenee.current = false;
            } else pickFromPage(digit, focus === document.body);
          },
          options: { preventDefault: false },
        }));
      }),
      {
        hotkey: "Enter" as RegisterableHotkey,
        callback: (event) => {
          if (
            event.repeat ||
            event.isComposing ||
            event.keyCode === 229 ||
            document.activeElement !== document.body ||
            touchesCoupees ||
            shortcutChoice.current === undefined ||
            shortcutChoice.current !== picked
          )
            return;
          event.preventDefault();
          send();
        },
        options: { preventDefault: false },
      },
    ],
    { enabled: keyed, conflictBehavior: "allow" },
  );

  const fold = {
    duration: reduceMotion ? 0 : COLLAPSE_SECONDS,
    ease: EASE_OUT,
  };

  return (
    <figure
      ref={card}
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-card dark:border-transparent"
      data-slot="decision-card"
    >
      <figcaption className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 pt-3 pb-2">
        <div className="min-w-0 flex-1 basis-56 break-words">
          <p className="font-medium text-sm">{title}</p>
          {caption ? (
            <p className="mt-0.5 text-muted-foreground text-xs">{caption}</p>
          ) : null}
        </div>
        {/* Swapped in place, so the badge's change of word is the only thing that moves. */}
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            animate={{ opacity: 1, scale: 1 }}
            // The title's line height, centred, so the badge sits level with the title.
            className="flex h-5 shrink-0 items-center"
            exit={{ opacity: 0, scale: 0.9 }}
            initial={{ opacity: 0, scale: 0.9 }}
            key={answer ? "answered" : "waiting"}
            transition={fold}
          >
            {answer ? (
              <Badge tone={answer.tone}>{answer.label}</Badge>
            ) : (
              <Badge tone="caution">
                {t("En attente de votre réponse", "Waiting on you")}
              </Badge>
            )}
          </motion.span>
        </AnimatePresence>
      </figcaption>

      <AnimatePresence initial={false}>
        {waiting ? (
          <motion.div
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            initial={{ height: 0, opacity: 0 }}
            key="choices"
            style={{ overflow: "hidden" }}
            transition={fold}
          >
            {children ? (
              <div
                className="px-4 pb-3"
                onKeyDownCapture={pickFirst ? undefined : optionKey}
              >
                {children}
              </div>
            ) : null}
            {afterDetails}
            {/*
             * Native radios, one group per card, styled as rows: the browser gives them the radio
             * group's keys (Tab to the picked row, Up and Down to move) and screen readers name
             * them as choices.
             */}
            {/* A fieldset is as wide as its longest word unless told otherwise, which clipped a long link. */}
            <fieldset
              ref={choices}
              tabIndex={pickFirst ? undefined : -1}
              onKeyDown={(event) => {
                if (event.target === event.currentTarget) optionKey(event);
              }}
              aria-describedby={describedBy}
              aria-label={title}
              className="min-w-0 border-border border-t"
            >
              {options.map((option, index) => (
                <label
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-3 border-border border-b px-4 py-2.5 transition-colors duration-150 has-[:focus-visible]:bg-foreground/5",
                    picked === option.value
                      ? "bg-primary/[0.06]"
                      : "hover:bg-foreground/[0.03]",
                  )}
                  key={option.value}
                >
                  <input
                    // Named for the answer, with what it does read after it.
                    aria-describedby={
                      option.description ? `${id}-${index}` : undefined
                    }
                    aria-label={option.label}
                    checked={picked === option.value}
                    className="peer sr-only"
                    disabled={submitting}
                    name={id}
                    onBlur={() => {
                      localChoice.current = undefined;
                    }}
                    onChange={() => {
                      localChoice.current = option.value;
                      pick(option.value);
                    }}
                    onKeyDown={optionKey}
                    type="radio"
                    value={option.value}
                  />
                  <Dot on={picked === option.value} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-sm">
                      {option.label}
                    </span>
                    {option.description ? (
                      <span
                        className="mt-0.5 block break-words text-muted-foreground text-xs"
                        id={`${id}-${index}`}
                      >
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                  <Key index={index} />
                </label>
              ))}
              {other ? (
                <div
                  className={cn(
                    "flex w-full items-center gap-3 border-border border-b px-4 py-2.5 transition-colors duration-150",
                    picked === OTHER && "bg-primary/[0.06]",
                  )}
                >
                  <input
                    aria-label={other.placeholder}
                    checked={picked === OTHER}
                    className="peer sr-only"
                    disabled={submitting}
                    name={id}
                    onChange={() => pick(OTHER)}
                    onKeyDown={optionKey}
                    type="radio"
                    value={OTHER}
                  />
                  <Dot on={picked === OTHER} />
                  <input
                    aria-label={t("Votre réponse", "Your answer")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                    disabled={submitting}
                    onChange={(event) => {
                      editing.current = true;
                      setPicked(OTHER);
                      setText(event.target.value);
                    }}
                    onClick={() => {
                      editing.current = true;
                      setPicked(OTHER);
                    }}
                    onBlur={() => {
                      editing.current = false;
                    }}
                    onFocus={() => setPicked(OTHER)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !isComposing(event)) {
                        event.preventDefault();
                        if (!event.repeat && editing.current) send();
                      }
                    }}
                    placeholder={other.placeholder}
                    ref={field}
                    value={text}
                  />
                  <Key index={values.length - 1} />
                </div>
              ) : null}
            </fieldset>
            {error ? (
              <p className="px-4 pt-2 text-destructive text-sm" role="alert">
                {error}
              </p>
            ) : null}
            <div className="flex justify-end px-4 py-2.5">
              <Button
                aria-live="polite"
                className="h-auto min-h-9 max-w-full whitespace-normal"
                data-decision-submit=""
                disabled={!canSend}
                onClick={send}
                onKeyDown={optionKey}
              >
                {submitting
                  ? pickFirst
                    ? t("Enregistrement de la réponse…", "Saving answer…")
                    : t("Enregistrement de la décision…", "Saving decision…")
                  : picked === undefined
                    ? t("Choisir une réponse", "Choose an answer")
                    : (pickedOption?.label ?? t("Envoyer", "Send"))}
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {answer ? (
          <motion.div
            animate={{ height: "auto", opacity: 1 }}
            initial={{ height: 0, opacity: 0 }}
            key="answer"
            style={{ overflow: "hidden" }}
            transition={{ ...fold, delay: reduceMotion ? 0 : 0.06 }}
          >
            <p className="flex min-w-0 items-center gap-2 border-border border-t px-4 py-2.5 text-sm">
              <IconCheck aria-hidden className="size-4 shrink-0 text-success" />
              <span className="font-medium">
                {answer.choice ?? answer.label}
              </span>
              {answer.note ? (
                <span className="min-w-0 truncate text-muted-foreground">
                  “{answer.note}”
                </span>
              ) : null}
            </p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </figure>
  );
}

/** The radio's dot: a ring, filled in on the picked row. */
function Dot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 size-3.5 shrink-0 rounded-full border transition-[border-width,border-color] duration-150",
        on ? "border-[4.5px] border-primary" : "border-foreground/25",
      )}
    />
  );
}

/** The digit that picks a row. Hidden from screen readers: the row is already a radio. */
function Key({ index }: { index: number }) {
  if (index > 8) return null;
  return (
    <kbd
      aria-hidden
      className="ml-auto shrink-0 px-1 font-mono text-muted-foreground text-xs leading-5"
    >
      {index + 1}
    </kbd>
  );
}
