import { t } from "@/lib/i18n";
/*
 * The words for what always asks and for the t("Vigilance renforcée", "Extra vigilant") switch, shared by
 * onboarding's Welcome and Settings → Approvals so the two never say different things.
 *
 * Each sentence is what server/src/approvals/policy.ts does:
 * - Deleting, sending, sharing, posting and paying in an app or on a website ask with the switch
 *   off. Escouade (#177) : by default each asks every time, with Allow once and Deny only; the admin
 *   can open a kind so the person may also allow it for a conversation, or always.
 * - With personal rules turned off by the admin, no standing answer counts, so every card that asks
 *   offers only Allow once and Deny (Escouade, #169, #213). alwaysAsks() then says two answers.
 * - A password or other sign-in detail changed on a website is a hand-off: only the person has it.
 * - The switch asks before every change that isn't a read, a Bot's own workspace included, unless a
 *   rule allows it.
 * - A Bot's own workspace (`computer_write_file`, `computer_run_command`) is left out of the safety
 *   asks, so deleting a file there asks only when the switch, Auto-review or a rule says so.
 */

/**
 * What always asks, and the answers a card then offers. Called at render, so a test that switches
 * the language reads it in that language.
 *
 * Escouade (#213) : `personalRulesOff` quand l'administrateur a désactivé les règles personnelles. La
 * carte n'offre alors que « Autoriser une fois » et « Refuser » : la phrase ne propose plus « pour une
 * conversation » ni « toujours ».
 *
 * Escouade (#177) : sinon, les catégories demandent à chaque fois par défaut ; la phrase dit que
 * l'administrateur peut en rouvrir une, sans savoir lesquelles il a rouvertes.
 */
export function alwaysAsks(personalRulesOff: boolean): string {
  const asks = t(
    "Les collègues IA vous demandent de valider avant de supprimer, d'envoyer, de partager, de publier ou de payer dans vos applications ou sur des sites web.",
    "Bots ask for your approval before deleting, sending, sharing, posting, or paying in your apps or on websites.",
  );
  const answers = personalRulesOff
    ? t(
        "Vous pouvez autoriser chaque action une fois, ou la refuser.",
        "You can allow each one once, or deny it.",
      )
    : t(
        "Par défaut, ils demandent à chaque fois. Si votre administrateur l'a permis, vous pouvez aussi autoriser une action pour une conversation, ou toujours.",
        "By default, they ask every time. If your admin allows it, you can also allow one for a conversation, or always.",
      );
  return `${asks} ${answers}`;
}

/**
 * What asks with the switch off, said once on onboarding's Welcome, where the switch is offered: the
 * same rule as alwaysAsks() in fewer words. Not "always": an admin can open a kind, and then the
 * person can allow it for a conversation, or always. "In your apps or on websites" stays, because a
 * Bot deleting a file in its own workspace does not ask.
 */
export const ALWAYS_ASKS_SHORT = t(
  "Les collègues IA demandent avant de supprimer, d'envoyer, de partager, de publier ou de payer dans vos applications ou sur des sites web.",
  "Bots ask before they delete, send, share, post, or pay in your apps or on websites.",
);

export const HANDED_TO_YOU = t(
  "Les collègues IA vous laissent changer vous-même un mot de passe sur un site web.",
  "Bots leave changing a password on a website for you to do yourself.",
);

export const ASK_FIRST_TITLE = t("Vigilance renforcée", "Extra vigilant");

export const ASK_FIRST_DESCRIPTION = t(
  "Exiger votre validation pour chaque modification de vos applications, sites web et fichiers, y compris les retouches et mises à jour courantes.",
  "Require your approval for every change to your apps, websites, and files, including routine edits and updates.",
);
