import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
} from "@tabler/icons-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { BrandName } from "@/components/edition/brand-name";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { appConfig } from "@/lib/generated/application-config";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * The frame every onboarding step sits in: one DOM, laid out two ways by CSS.
 *
 * FROM `lg` UP, TWO PANES, words and real controls on the left and the picture on the right, as on
 * the rest of the app. On the left, one line with the product's name and where somebody is
 * ("Step 1 of 3", left out when there is only one step), then the step's heading and sentence, and
 * Back and Continue at the bottom right of the pane, where they sit at the same place on every step
 * however long its words are. On the right, filling the rest of the screen, the step's picture.
 *
 * THE STEP COMES FIRST, AND THE LIST IS ON DEMAND. The whole list of steps used to sit above the
 * heading, nine rows that pushed every step's words 300 to 640 px down a laptop's screen. Where
 * somebody is takes one line now, and pressing it opens the list over the page, where a step
 * already reached can be picked and the ones ahead cannot. Opening it moves nothing, so the step's
 * words and its buttons sit at the same height on every step and fit a 1280 by 700 window.
 *
 * BELOW `lg`, ONE COLUMN, for a phone: a round back chevron at the top left, the steps as dashes
 * across the top, the heading and its picture, and the buttons pinned to the bottom, full width,
 * with a fade above them where the step scrolls under.
 *
 * The frame owns where things are, never what a step says. Back, the list and the buttons sit in
 * the same place on every step, so moving through onboarding never moves the control somebody is
 * about to press. Back is drawn twice, once for each layout, and only one is ever displayed: each
 * sits where its layout's reading order puts it, so the keyboard meets it where the eye does.
 */
export function OnboardingFrame({
  titles,
  index,
  reached,
  onBack,
  onPick,
  primary,
  skip,
  notice,
  intro,
  demo,
  demoFirst = false,
  demoFromLg = false,
}: {
  /** Every step's name, in order. */
  titles: string[];
  /** Zero-based. */
  index: number;
  /** The furthest step reached: every step up to it can be picked from the list. */
  reached: number;
  onBack: () => void;
  onPick: (index: number) => void;
  /** The way forward. */
  primary: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    /** Drawn green with a check: what the button asked for has happened. */
    done?: boolean;
    /** Waiting on an answer, such as the browser's prompt: a spinner beside the label. */
    pending?: boolean;
    /** Submits this form instead of calling `onClick`. */
    form?: string;
  };
  /**
   * Escouade (#84, spec 03) : « Passer », sur chaque étape. Rien n'est bloquant : passer une étape
   * va à la suivante sans faire ce qu'elle propose, et rien n'est écrit pour elle.
   */
  skip?: { label: string; onClick: () => void; disabled?: boolean };
  /** Said just above the buttons, such as a save that failed. */
  notice?: ReactNode;
  /** The heading, its sentence, and anything that belongs with them. */
  intro: ReactNode;
  /** The picture, or the step's own rows. */
  demo?: ReactNode;
  /** Below `lg`, the picture above the heading. */
  demoFirst?: boolean;
  /**
   * Escouade (#530) : below `lg`, no picture. For a step whose words and controls already fill a
   * phone's screen, where the picture would only show cut off by the buttons.
   */
  demoFromLg?: boolean;
}) {
  const total = titles.length;
  const shape =
    "h-[52px] w-full rounded-full px-5 text-sm font-semibold lg:h-10 lg:w-auto lg:min-w-32 lg:rounded-lg";
  return (
    <div
      className="grid min-h-svh w-full min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_auto_1fr_auto] bg-background text-foreground lg:h-svh lg:grid-cols-[minmax(28rem,40rem)_minmax(0,1fr)] lg:grid-rows-[auto_auto_1fr_auto]"
      data-onboarding-frame=""
    >
      {/*
       * In OpenBot Desktop on macOS the window's buttons sit over the page's top-left corner, where
       * the one-column layout puts Back (a 1000px window is one column). The desktop marks the page
       * (`data-desktop-titlebar`, macOS only), and draws them about 21–37px down, so the header then
       * starts 48px down, below them, in one column and in two.
       */}
      <header className="sticky top-0 z-10 col-start-1 row-start-1 bg-background lg:col-start-1 pt-[env(safe-area-inset-top)] max-lg:in-data-[desktop-titlebar=overlay]:pt-12 lg:in-data-[desktop-titlebar=overlay]:pt-12 lg:static lg:bg-transparent lg:px-10 lg:pt-10">
        {/*
         * The phone's chrome. Back is not drawn on the first step, rather than drawn disabled: there
         * is nowhere behind it, and a control that does nothing is one more thing a screen reader
         * stops on.
         */}
        <div className="relative flex h-[68px] items-center justify-center px-[76px] lg:hidden">
          {index > 0 ? (
            <button
              aria-label={t("Retour", "Back")}
              className="bg-background/80 backdrop-blur absolute left-4 grid size-11 place-items-center rounded-full text-foreground ring-1 ring-border shadow-lg outline-none transition-transform focus-visible:ring-3 focus-visible:ring-ring active:scale-95 motion-reduce:transition-none"
              data-onboarding-back="phone"
              onClick={onBack}
              type="button"
            >
              <IconChevronLeft className="size-5" stroke={2.2} />
            </button>
          ) : null}
          {total > 1 ? <StepDashes index={index} total={total} /> : null}
        </div>
        <div className="hidden lg:flex lg:items-center lg:justify-between lg:gap-4">
          <div className="text-sm flex items-center gap-2 font-semibold">
            <EscouadeLogo size={24} />
            <BrandName>{appConfig.brand.productName}</BrandName>
          </div>
          {titles.length > 1 ? (
            <StepMenu
              index={index}
              onPick={onPick}
              reached={reached}
              titles={titles}
            />
          ) : null}
        </div>
      </header>

      <div
        className={cn(
          "col-start-1 min-w-0 px-4 lg:col-start-1 lg:row-start-2 lg:px-10 lg:pt-24",
          // Escouade (#2157) : au clavier, un réglage qui prend le focus se montre au-dessus des boutons
          // et de leur fondu, au lieu de rester caché dessous.
          "**:scroll-mb-44",
          demoFirst ? "row-start-3" : "row-start-2 pt-1.5",
        )}
        data-onboarding-intro=""
      >
        {intro}
      </div>

      {/*
       * On a desktop the picture fills its column by stretching, at most a screen tall, rather than
       * being set to the screen's height: a set height spanning every row would hand its height to
       * the empty last row before the step list got its own. No margin there either, which would
       * stop it short of the bottom.
       */}
      {demo ? (
        <div
          className={cn(
            "col-start-1 flex min-w-0 flex-col px-4 lg:sticky lg:top-0 lg:col-start-2 lg:row-span-4 lg:row-start-1 lg:my-0 lg:max-h-svh lg:overflow-y-auto lg:border-l lg:border-border lg:bg-muted/40 lg:px-10 lg:py-10 lg:[@media(max-height:40rem)]:pt-4",
            // Escouade (#2157) : la colonne défile seule. Ce fondu dit qu'elle continue ; au bout, il ne
            // couvre que sa marge, de la même couleur que lui : il ne s'y voit pas.
            "lg:after:pointer-events-none lg:after:sticky lg:after:-bottom-10 lg:after:-mx-10 lg:after:-mb-8 lg:after:h-8 lg:after:shrink-0 lg:after:bg-linear-to-t lg:after:from-[color-mix(in_srgb,var(--muted)_40%,var(--background))] lg:after:to-transparent lg:after:content-['']",
            // Même règle que pour le texte ; sur un ordinateur, seul le fondu passe devant.
            "**:scroll-mb-44 lg:**:scroll-mb-8",
            demoFirst ? "row-start-2 mb-6" : "row-start-3 mt-8",
            demoFromLg && "max-lg:hidden",
          )}
          data-onboarding-demo=""
        >
          <div className="mx-auto w-full max-w-xl lg:my-auto">{demo}</div>
        </div>
      ) : null}

      {/*
       * On a phone, a step taller than the screen scrolls under the buttons rather than being cut
       * at them: the fade above says there is more. On a desktop they sit at the bottom of the
       * pane, under the row that takes up the space between them and the sentence. Escouade (#2157) : dans
       * une fenêtre basse ou zoomée, elles y restent aussi, au lieu de passer sous le bord.
       */}
      <footer className="sticky bottom-0 col-start-1 row-start-5 bg-background px-4 pt-3 pb-[max(env(safe-area-inset-bottom),20px)] before:pointer-events-none before:absolute before:inset-x-0 before:-top-8 before:h-8 before:bg-linear-to-t before:from-background before:to-transparent lg:col-start-1 lg:row-start-4 lg:px-10 lg:pt-8 lg:pb-10">
        <div className="mx-auto flex w-full max-w-md flex-col gap-3 lg:mx-0 lg:max-w-none">
          {notice}
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-end lg:gap-3">
            {index > 0 ? (
              <button
                className={cn(
                  buttonVariants({ variant: "ghost", size: "lg" }),
                  "text-sm hidden font-semibold lg:order-first lg:inline-flex",
                )}
                data-onboarding-back="desktop"
                onClick={onBack}
                type="button"
              >
                <IconChevronLeft className="size-4" />
                {t("Retour", "Back")}
              </button>
            ) : null}
            {skip ? (
              // Entre Retour et le bouton principal sur un ordinateur ; au-dessus du bouton principal
              // sur un téléphone. L'ordre du clavier est celui de l'écran.
              <button
                className={cn(
                  buttonVariants({ variant: "ghost", size: "lg" }),
                  shape,
                  "motion-reduce:transition-none",
                )}
                data-onboarding-skip=""
                disabled={skip.disabled}
                onClick={skip.onClick}
                type="button"
              >
                {skip.label}
              </button>
            ) : null}
            <button
              aria-busy={primary.pending ? true : undefined}
              className={cn(
                buttonVariants({ size: "lg" }),
                shape,
                // Last on a desktop, so the way forward is the rightmost button; first on a phone.
                "motion-reduce:transition-none lg:order-last",
                primary.done &&
                  "bg-success-surface text-success hover:bg-success-surface",
              )}
              data-done={primary.done ? "" : undefined}
              data-onboarding-primary=""
              data-pending={primary.pending ? "" : undefined}
              disabled={primary.disabled}
              form={primary.form}
              /*
               * Escouade (#1814) : UN BOUTON QUI ENVOIE UN FORMULAIRE N'EST JAMAIS CELUI DE L'ÉTAPE
               * D'AVANT. React dessine l'étape suivante avant que le navigateur ait fini de traiter
               * le clic. Gardé d'une étape à l'autre, le bouton pressé devenait `submit` entre les
               * deux, et ce même clic envoyait le formulaire du nom, vide, dès son arrivée. La clé
               * en fait un autre élément : celui qu'on a pressé reste un simple bouton.
               */
              key={primary.form ?? "sans-formulaire"}
              /*
               * Un double clic n'agit qu'une fois (`detail` compte les clics d'une même série, 0 au
               * clavier) : le second tombe sur le bouton de l'étape qui vient d'arriver, au même
               * endroit, et enverrait son formulaire ou terminerait l'accueil.
               */
              onClick={(event) => {
                if (event.detail > 1) {
                  event.preventDefault();
                  return;
                }
                if (!primary.form) primary.onClick();
              }}
              type={primary.form ? "submit" : "button"}
            >
              {primary.done ? <IconCheck className="size-4.5" /> : null}
              {primary.pending ? (
                <span
                  aria-hidden
                  className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
                />
              ) : null}
              {primary.label}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

/**
 * Where somebody is, on a desktop: "Step 1 of 3", which opens the list of steps over the page.
 *
 * In the list each step has a mark, done ones ticked and the one on screen filled. A step already
 * reached is a button back to it, and picking one closes the list; one ahead is only its name.
 *
 * SAID, NOT ONLY DRAWN. The marks are pictures and hidden, so what they show is said in words a
 * screen reader reads with the name: "Welcome to OpenBot, done", and "What should we call you?, not
 * yet available" for a step ahead. The step on screen is `aria-current="step"`.
 */
function StepMenu({
  titles,
  index,
  reached,
  onPick,
}: {
  titles: string[];
  index: number;
  reached: number;
  onPick: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "text-xs -me-2 gap-1 font-medium text-muted-foreground",
        )}
        data-onboarding-steps=""
      >
        {t(
          `Étape ${index + 1} sur ${titles.length}`,
          `Step ${index + 1} of ${titles.length}`,
        )}
        <IconChevronDown aria-hidden className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-88 gap-1 p-1.5">
        <PopoverTitle className="text-xs px-2 pt-1 text-muted-foreground">
          {t("Étapes", "Steps")}
        </PopoverTitle>
        <nav aria-label={t("Étapes de la prise en main", "Onboarding steps")}>
          <ol className="flex flex-col">
            {titles.map((title, at) => {
              const current = at === index;
              const done = at < index;
              const pickable = !current && at <= reached;
              const body = (
                <>
                  <span
                    aria-hidden
                    className={cn(
                      "text-xs grid size-6 shrink-0 place-items-center rounded-full font-semibold tabular-nums",
                      current
                        ? "bg-primary text-primary-foreground"
                        : done
                          ? "bg-foreground/8 text-foreground"
                          : "text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]",
                    )}
                  >
                    {done ? (
                      <IconCheck className="size-3.5" stroke={2.6} />
                    ) : (
                      at + 1
                    )}
                  </span>
                  <span className="min-w-0 truncate">
                    <BrandName>{title}</BrandName>
                  </span>
                  {done ? (
                    <span className="sr-only">{t(", terminée", ", done")}</span>
                  ) : !current && !pickable ? (
                    <span className="sr-only">
                      {t(", pas encore disponible", ", not yet available")}
                    </span>
                  ) : null}
                </>
              );
              const row =
                "text-sm flex min-h-8 w-full items-center gap-3 rounded-lg px-2 py-1 text-left";
              return (
                <li key={title}>
                  {pickable ? (
                    <button
                      className={cn(
                        row,
                        "text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring",
                      )}
                      data-onboarding-pick={at}
                      onClick={() => {
                        setOpen(false);
                        onPick(at);
                      }}
                      type="button"
                    >
                      {body}
                    </button>
                  ) : (
                    <div
                      aria-current={current ? "step" : undefined}
                      className={cn(
                        row,
                        current
                          ? "bg-muted font-medium text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {body}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Where somebody is, as short dashes with the current one filled, on a phone.
 *
 * A progress bar to assistive technology, read as "Step 3 of 7": the dashes are a picture of that
 * sentence, so they are hidden and the sentence is what is announced.
 */
export function StepDashes({ index, total }: { index: number; total: number }) {
  return (
    <div
      aria-label={t("Progression de la prise en main", "Onboarding progress")}
      aria-valuemax={total}
      aria-valuemin={1}
      aria-valuenow={index + 1}
      aria-valuetext={t(
        `Étape ${index + 1} sur ${total}`,
        `Step ${index + 1} of ${total}`,
      )}
      className="flex w-full min-w-0 max-w-[228px] items-center gap-[6px]"
      role="progressbar"
    >
      {Array.from({ length: total }, (_, at) => (
        <span
          aria-hidden
          className={cn(
            "h-1 min-w-0 flex-1 rounded-full transition-colors duration-300 motion-reduce:transition-none",
            at === index ? "bg-foreground" : "bg-muted-foreground/35",
          )}
          data-current={at === index ? "" : undefined}
          // biome-ignore lint/suspicious/noArrayIndexKey: the dashes are positions, fixed in order.
          key={at}
        />
      ))}
    </div>
  );
}

/**
 * The name of the step being drawn, which is also its name in the list of steps. The wizard
 * provides it, so a step's heading and its place in the list can't say two different things.
 */
export const StepTitle = createContext<string | undefined>(undefined);

/**
 * A step's heading and sentence, the way every step draws them: flush left. `children` is the
 * sentence; `after` is a control that belongs with it. The heading is the step's own title from the
 * list unless `title` says otherwise.
 *
 * Escouade (#530) : UN SEUL ALIGNEMENT. Sur un téléphone, le titre et sa phrase étaient centrés, et ce
 * qui les suit (le choix de la vigilance, le champ du nom, la liste des collègues IA) aligné à
 * gauche : deux axes sur un même écran. Tout est aligné à gauche, comme sur un ordinateur.
 */
export function StepIntro({
  title: given,
  children,
  after,
}: {
  title?: ReactNode;
  children?: ReactNode;
  after?: ReactNode;
}) {
  const named = useContext(StepTitle);
  const title = given ?? named;
  return (
    <div
      className="mx-auto flex w-full max-w-md flex-col items-start text-left lg:mx-0"
      data-step-intro=""
    >
      <h1 className="text-3xl font-semibold tracking-tight text-pretty [overflow-wrap:anywhere] focus:outline-none">
        {typeof title === "string" ? <BrandName>{title}</BrandName> : title}
      </h1>
      {children ? (
        <div className="text-base mt-3 flex max-w-md flex-col gap-2 text-pretty text-muted-foreground">
          {children}
        </div>
      ) : null}
      {after ? <div className="mt-6 w-full">{after}</div> : null}
    </div>
  );
}
