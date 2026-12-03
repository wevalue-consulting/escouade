import { z } from "zod";
import { t } from "@/lib/i18n";

export const credentialFormSchema = z.object({
  kind: z.enum(["model", "connector"]),
  provider: z
    .string()
    .trim()
    .min(1, t("Le fournisseur est obligatoire.", "Provider is required.")),
  keyId: z
    .string()
    .trim()
    .min(1, t("L'identifiant de clé est obligatoire.", "Key ID is required.")),
  plaintext: z
    .string()
    .min(1, t("Le secret est obligatoire.", "Secret is required.")),
});

export type CredentialFormValues = z.infer<typeof credentialFormSchema>;
