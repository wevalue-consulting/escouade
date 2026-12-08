// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { ALWAYS_ASKS_SHORT } from "@/components/approvals/ask-first-copy";
import { AskFirstSwitch } from "@/components/onboarding/ask-first-switch";
import { IntroReel } from "@/components/onboarding/demos/intro-reel";
import { appConfig } from "@/lib/generated/application-config";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

const PRODUCT = appConfig.brand.productName;

/**
 * The welcome step: one animation of what OpenBot does, and beside it the one choice worth making
 * before the first task, whether a Bot asks before it changes anything.
 *
 * What always asks is said above the switch, so nobody reads turning it off as turning those off
 * too. The switch only adds routine changes on top (reported on 0.3.3).
 *
 * A few lines a new person takes in at a glance: what asks, the one choice, and where to change it
 * later. The detail (allowing an action always, passwords, a Bot's own workspace) lives in
 * Settings → Approvals, said in full there.
 *
 * The animation is a picture and the switch is real, so they never share a pane: the switch sits
 * with the words, and the picture stays a picture.
 *
 * Escouade (#84) : sortie de `routes/_authed/onboarding.tsx`, pour que la vérification
 * d'accessibilité (`onboarding-window-buttons.test.tsx`) dessine la vraie étape.
 */
export function welcomeStep(computer: boolean): OnboardingStep {
  return {
    id: "welcome",
    title: t(`Bienvenue dans ${PRODUCT}`, `Welcome to ${PRODUCT}`),
    intro: () => (
      <StepIntro
        after={
          <section
            aria-labelledby="onboarding-permissions"
            className="flex flex-col gap-3 text-left"
          >
            <div className="flex flex-col gap-1">
              <h2
                className="text-lg font-semibold text-pretty"
                id="onboarding-permissions"
              >
                {t(
                  "Choisir quand les collègues IA demandent",
                  "Choose when Bots ask",
                )}
              </h2>
              <p className="text-pretty text-muted-foreground">
                {ALWAYS_ASKS_SHORT}
              </p>
            </div>
            <AskFirstSwitch />
            <p className="text-sm text-pretty text-muted-foreground">
              {t(
                "Vous pouvez changer ce choix à tout moment dans les Paramètres.",
                "You can change this anytime in Settings.",
              )}
            </p>
          </section>
        }
      >
        {/* Escouade (#84, spec 03 §1) : ce qu'est un collègue IA, en une phrase. */}
        <p>
          {t(
            "Un collègue IA travaille pour vous : il lit, cherche et rédige dans les applications auxquelles il a accès, et vous rend compte.",
            "A Bot works for you: it reads, searches and drafts in the apps it can use, and reports back.",
          )}
        </p>
        <p>
          {t(
            "Confiez du travail aux collègues IA avec des mots simples. Ils vous préviennent quand c'est fait.",
            "Give work to Bots in plain words. They tell you when it's done.",
          )}
        </p>
      </StepIntro>
    ),
    demo: () => <IntroReel computer={computer} />,
    /*
     * Escouade (#530) : sur un téléphone, les deux phrases et le choix de la vigilance remplissent
     * l'écran, et la scène ne s'y voyait qu'à moitié, coupée par les boutons du bas. Elle ne s'affiche
     * qu'à partir de `lg`, dans le volet de droite, où elle est entière.
     */
    demoFromLg: true,
  };
}
