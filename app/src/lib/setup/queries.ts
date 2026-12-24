import type { GuideRef } from "@openbot/shared/guide";
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * The setup checklist, as the server decided it for the person asking. See
 * server/src/setup/checklist.ts.
 *
 * Every sentence and every fix comes from the server, already shaped for its reader: an admin is
 * told which page to open or which variable to set, and a member is told only that it works or that
 * their admin sets it up. The browser draws what it is given and never decides who may see a fix.
 * Nothing on it is a secret's value: a key is reported as there or not there.
 */
export type SetupRowId = "model" | "computer" | "apps" | "chat";

export type SetupFix =
  | {
      kind: "env";
      names: string[];
      /**
       * The page and section of the documentation that say how. Named, never linked (#185). Absent in
       * the personal edition, which has no admin and no page in the guide.
       */
      guide?: GuideRef;
      page?: { label: string; path: string };
    }
  | { kind: "page"; label: string; path: string; guide?: GuideRef };

/**
 * `ready` works, as far as the server can tell. `needs_setup` does not, and the row says why.
 * `not_checked` is set up, but nobody has asked whether it works, such as a model key added since
 * the server last asked the provider.
 */
export type SetupStatus = "ready" | "needs_setup" | "not_checked";

export type SetupRow = {
  id: SetupRowId;
  /** Every row is the deployment's, which an admin sets up. */
  scope: "deployment";
  title: string;
  /** True only where the product cannot answer without it. */
  required: boolean;
  status: SetupStatus;
  /** `status === "ready"`. */
  ready: boolean;
  /** What it gives you when ready, or what happens without it. */
  detail: string;
  /**
   * Escouade (#192, spec 11) : la phrase de `detail` par son code et ses valeurs, que
   * `setupDetail` (`@/lib/i18n/setup-words`) écrit dans la langue de l'interface. Absent : la phrase
   * du serveur telle quelle.
   */
  detailCode?: SetupDetailCode;
  detailParams?: Record<string, string>;
  fix: SetupFix | null;
};

/** Escouade (#192) : les phrases d'une ligne, par leur code (`server/src/setup/checklist.ts`). */
export type SetupDetailCode =
  | "setup.model.ready"
  | "setup.model.no_key"
  | "setup.model.refused_key"
  | "setup.model.refused_model"
  | "setup.model.not_checked"
  | "setup.model.cannot_check"
  | "setup.computer.ready"
  | "setup.computer.missing"
  | "setup.computer.not_checked"
  | "setup.member.missing"
  | "setup.member.not_checked";

export type SetupChecklist = {
  /** Who the server answered as: an admin (or somebody running OpenBot alone) or a member. */
  audience: "admin" | "member";
  rows: SetupRow[];
};

export const setupKeys = {
  all: ["setup"] as const,
  checklist: () => ["setup", "checklist"] as const,
};

export function setupChecklistQueryOptions() {
  return queryOptions({
    queryKey: setupKeys.checklist(),
    queryFn: (): Promise<SetupChecklist> =>
      client("/api/setup", "checklist", {
        fallback: t(
          "Impossible de vérifier votre configuration.",
          "Couldn't check your setup.",
        ),
      }),
  });
}

/**
 * Who may open Settings → Setup: an admin, or the one person running OpenBot on their own machine.
 * The same readers the server answers as `audience: "admin"`, decided from what the browser already
 * holds, so the page and its sidebar entry never wait on the checklist itself.
 */
export function mayOpenSetup(
  user: { role?: string } | null | undefined,
  capabilities: { localEvaluation: boolean } | undefined,
): boolean {
  return user?.role === "admin" || capabilities?.localEvaluation === true;
}
