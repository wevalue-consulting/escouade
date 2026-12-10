import { z } from "zod";
import { t } from "@/lib/i18n";
import type { AgentProfile } from "./queries";

/** Escouade (#98) : la longueur d'une couche de consignes, celle du serveur (`CONSIGNES_MAX`). */
const CONSIGNES_MAX = 20_000;

/**
 * Browser-side coworker form contract. Limits match the server parser so validation errors can be
 * shown next to fields before submit.
 */
export const agentFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, t("Le nom est obligatoire.", "Name is required."))
    .max(
      80,
      t(
        "Le nom doit faire 80 caractères au plus.",
        "Name must be 80 characters or fewer.",
      ),
    ),
  title: z
    .string()
    .trim()
    .max(
      120,
      t(
        "Le titre doit faire 120 caractères au plus.",
        "Title must be 120 characters or fewer.",
      ),
    ),
  roleDescription: z
    .string()
    .trim()
    .min(
      1,
      t(
        "Décrivez ce qu'il fait : ce champ est obligatoire.",
        "A description of what it does is required.",
      ),
    )
    .max(
      1000,
      t(
        "La description doit faire 1000 caractères au plus.",
        "What it does must be 1000 characters or fewer.",
      ),
    ),
  visibility: z.enum(["public", "private"]),
  /**
   * The AG-UI endpoint this coworker runs on. Empty means the Bot in the box.
   *
   * Only URL shape is checked here; deployment allow/deny rules are server-side.
   */
  endpoint: z
    .string()
    .trim()
    .refine(
      (value) => value === "" || /^https?:\/\/\S+$/.test(value),
      t(
        "Saisissez une adresse web commençant par http:// ou https://.",
        "Enter a web address starting with http:// or https://.",
      ),
    ),
  /**
   * A key the agent sits behind. WRITE-ONLY: it is never sent back from the server, so this field is
   * always empty when editing, and leaving it empty keeps whatever key is already set.
   */
  authValue: z.string(),
  /**
   * A computer of its own. Optional because only the New Bot sheet and the Setup row ask it: every
   * other form leaves it out, and the server reads absent as "leave it as it is".
   */
  isolated: z.boolean().optional(),
  /**
   * The starter Bot's instructions, which only its Setup page sends. Absent leaves them as they are.
   */
  instructions: z
    .string()
    .trim()
    .min(1, t("Les consignes sont obligatoires.", "Instructions are required."))
    .max(
      1000,
      t(
        "Les consignes doivent faire 1000 caractères au plus.",
        "Instructions must be 1000 characters or fewer.",
      ),
    )
    .optional(),
  /** La tête choisie (`tete-NN`). Absente, la tête ne change pas. */
  avatarSeed: z.string().optional(),
  /**
   * Escouade (#98) : les consignes de la fiche d'un collègue installé depuis le catalogue. Seule sa
   * page les envoie ; absentes, elles ne changent pas. Elles ne peuvent pas être vides.
   */
  ficheInstructions: z
    .string()
    .trim()
    .min(
      1,
      t(
        "Les consignes de la fiche sont obligatoires.",
        "The entry's instructions are required.",
      ),
    )
    .max(
      CONSIGNES_MAX,
      t(
        `Les consignes doivent faire ${CONSIGNES_MAX} caractères au plus.`,
        `Instructions must be ${CONSIGNES_MAX} characters or fewer.`,
      ),
    )
    .optional(),
  /** Escouade (#98) : les consignes que l'administration ajoute à celles de la fiche. Vides, retirées. */
  addedInstructions: z
    .string()
    .trim()
    .max(
      CONSIGNES_MAX,
      t(
        `Les consignes doivent faire ${CONSIGNES_MAX} caractères au plus.`,
        `Instructions must be ${CONSIGNES_MAX} characters or fewer.`,
      ),
    )
    .optional(),
});

export type AgentFormValues = z.infer<typeof agentFormSchema>;

export const emptyAgentForm: AgentFormValues = {
  name: "",
  title: "",
  roleDescription: "",
  visibility: "private",
  endpoint: "",
  authValue: "",
};

/** Convert form values to API input; omit an empty key so editing preserves the current credential. */
export function agentInputFrom(values: AgentFormValues) {
  return {
    name: values.name,
    title: values.title,
    roleDescription: values.roleDescription,
    visibility: values.visibility,
    endpoint: values.endpoint,
    ...(values.authValue.trim()
      ? { auth: { header: "Authorization", value: values.authValue.trim() } }
      : {}),
    ...(values.isolated === undefined ? {} : { isolated: values.isolated }),
    ...(values.instructions === undefined
      ? {}
      : { instructions: values.instructions }),
    ...(values.avatarSeed ? { avatarSeed: values.avatarSeed } : {}),
    ...(values.ficheInstructions === undefined
      ? {}
      : { ficheInstructions: values.ficheInstructions }),
    ...(values.addedInstructions === undefined
      ? {}
      : { addedInstructions: values.addedInstructions }),
  };
}

/**
 * The full update body for changing one or two fields of a Bot.
 *
 * The update endpoint takes the whole profile, so unchanged fields ride along as stored. Not a
 * built-in Bot's endpoint: that is the managed Bot's own address, which nobody typed, and the route
 * checks any endpoint it is sent as one somebody did — on a deployment whose Bot is on localhost it
 * refused every edit. Empty leaves the stored one where it is, and the empty key keeps the current
 * one.
 */
export function profileUpdateInput(
  profile: AgentProfile,
  patch: Partial<AgentFormValues>,
) {
  return agentInputFrom({
    name: profile.name,
    title: profile.title,
    roleDescription: profile.roleDescription,
    visibility: profile.visibility,
    endpoint: profile.builtIn ? "" : (profile.endpoint ?? ""),
    authValue: "",
    ...patch,
  });
}
