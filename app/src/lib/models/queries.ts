import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * The models a person may pick for a built-in Bot's run. See server/src/model-catalogue.ts.
 *
 * Read from whatever serves OpenBot's model: the provider, or a gateway or router in front of it.
 * The ids are what a run sends; the labels are what the picker shows. The server has already
 * narrowed the list to the admin's allowlist, so the browser offers exactly what it is given.
 */
export type ModelOption = {
  id: string;
  label: string;
  /** Who makes it, as a brand id for its mark. Absent for a gateway alias that names no vendor. */
  vendor?: string;
  /**
   * The thinking efforts this model accepts, weakest first, from `none`, `minimal`, `low`, `medium`,
   * `high`, `xhigh` and `max`. Absent or empty for a model that takes no effort, which then shows
   * no thinking control.
   */
  efforts?: string[];
  /** The effort the model uses when none is sent, when its provider says. Absent when unknown. */
  defaultEffort?: string;
};

/**
 * Who actually serves the models: a provider's own API, an OpenAI-compatible endpoint in front of
 * one, or a ChatGPT or Claude plan. What the Providers page names.
 */
export type ModelSource =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "gateway"
  | "chatgpt"
  | "claude";

/**
 * Who decides which models people may pick. `all`: one person on their own machine, offered every
 * model the credential lists. `allowed`: a team, where an admin allows models in Admin, Providers.
 */
export type ModelExposure = "all" | "allowed";

export type ModelCatalogue = {
  /** The allowlist's `provider/model` prefix. Not who serves the models; that is `source`. */
  provider: "openai" | "anthropic";
  source: ModelSource;
  exposure: ModelExposure;
  /** What a run uses when nobody picked anything. Always one of `models`. */
  default: string;
  /** Newest first. */
  models: ModelOption[];
  /** Whether there is anything to pick. False hides the picker. */
  choosable: boolean;
};

/**
 * Every model the provider or gateway lists, before the admin's allowlist narrows it. What an admin
 * picks the allowlist from. `listed` is false when the listing could not be read.
 */
export type AvailableModels = {
  provider: "openai" | "anthropic";
  source: ModelSource;
  exposure: ModelExposure;
  default: string;
  /** Newest first. Always holds the default. */
  models: ModelOption[];
  listed: boolean;
};

/**
 * Escouade (#589) : où un modèle est servi, lu par le serveur de l'adresse écrite dans la
 * configuration, sans aucun appel (`server/src/lieu-des-modeles.ts`). `instance` : une adresse locale
 * ou privée, servie sur ce déploiement. Un lieu inconnu ne compte jamais comme l'Union européenne.
 */
export type Lieu = "ue" | "instance" | "hors-ue" | "inconnu";

export type LieuDeService = {
  lieu: Lieu;
  /** L'hôte de l'adresse ; null quand aucune adresse ne le dit. */
  hote: string | null;
  /** D'où vient le lieu : la table du produit, la déclaration de l'exploitant, ou l'adresse locale. */
  origine: "produit" | "exploitant" | "adresse-locale" | null;
  /** Le fournisseur que le produit reconnaît à cet hôte. */
  fournisseur?: string;
  /** Le verdict du serveur : faux seulement quand ce déploiement exige l'Union européenne. */
  admis: boolean;
};

/** Ce qui part à une adresse de modèle : la ligne de l'écran qui la montre. */
export type UsageDuModele =
  | "conversations"
  | "autre"
  | "conteneurs"
  | "dictee"
  | "ocr"
  | "voix"
  | "relais";

export type LieuDUnUsage = LieuDeService & {
  usage: UsageDuModele;
  /** La variable de configuration qui porte l'adresse. */
  variable: string;
};

/** Admin only: where each model is served, and whether this deployment requires the European Union. */
export type LieuxDesModeles = {
  /** `MODELES_EN_UE=exige`. */
  exigeUe: boolean;
  /** Each model address the configuration writes. */
  usages: LieuDUnUsage[];
  /** Where a model of the allowlist is served, by its `provider/` prefix. */
  parFournisseur: { openai: LieuDeService; anthropic: LieuDeService };
  /** Where a model with no known provider is served: a remote Bot's, say. */
  inconnu: LieuDeService;
};

/**
 * One person's pick for one conversation, as the server holds it. A null model is the default
 * model; a null effort is the model's own default, so none is sent.
 */
export type ConversationModel = {
  model: string | null;
  effort: string | null;
};

export const modelKeys = {
  all: ["models"] as const,
  catalogue: ["models", "catalogue"] as const,
  available: ["models", "available"] as const,
  lieux: ["models", "lieux"] as const,
  conversation: (channelId: string) =>
    ["models", "conversation", channelId] as const,
};

export function modelCatalogueQueryOptions() {
  return queryOptions({
    queryKey: modelKeys.catalogue,
    queryFn: async (): Promise<ModelCatalogue> =>
      (
        await client("/api/models", {
          fallback: t(
            "Les modèles n'ont pas pu être chargés",
            "Couldn't load models",
          ),
        })
      ).json(),
    // The server keeps the provider's listing for ten minutes; asking more often learns nothing.
    staleTime: 5 * 60_000,
  });
}

/** Admin only: the whole listing, for choosing the model allowlist. */
export function availableModelsQueryOptions() {
  return queryOptions({
    queryKey: modelKeys.available,
    queryFn: async (): Promise<AvailableModels> =>
      (
        await client("/api/models/available", {
          fallback: t(
            "Les modèles n'ont pas pu être chargés",
            "Couldn't load the models",
          ),
        })
      ).json(),
    staleTime: 5 * 60_000,
  });
}

/**
 * Escouade (#589) : administrateur seul : où chaque modèle est servi. La configuration ne change
 * qu'au redémarrage du serveur : rien à relire pendant la vie de la page.
 */
export function lieuxDesModelesQueryOptions() {
  return queryOptions({
    queryKey: modelKeys.lieux,
    queryFn: async (): Promise<LieuxDesModeles> =>
      (
        await client("/api/models/lieux", {
          fallback: t(
            "Le lieu de service des modèles n'a pas pu être chargé",
            "Couldn't load where the models are served",
          ),
        })
      ).json(),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * Where a model of the allowlist is served, by its `provider/` prefix as the server reads it
 * (`lieuDUneEntree`, `server/src/lieu-des-modeles.ts`): the address of `openai` or `anthropic`,
 * otherwise unknown, as for a remote Bot's model named without a provider.
 */
export function lieuDUneEntree(
  name: string,
  lieux: Pick<LieuxDesModeles, "parFournisseur" | "inconnu">,
): LieuDeService {
  const prefix = name.includes("/") ? name.slice(0, name.indexOf("/")) : "";
  return prefix === "openai" || prefix === "anthropic"
    ? lieux.parFournisseur[prefix]
    : lieux.inconnu;
}

/**
 * The model and effort the signed-in person picked for one conversation, each null for the
 * default. Null too while an admin has picking off, or when the saved pick is no longer offered:
 * the server answers with what a run there would use.
 */
export function conversationModelQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: modelKeys.conversation(channelId),
    queryFn: async (): Promise<ConversationModel> =>
      (
        await client(`/api/channels/${encodeURIComponent(channelId)}/model`, {
          fallback: t(
            "Le modèle de cette conversation n'a pas pu être chargé",
            "Couldn't load this conversation's model",
          ),
        })
      ).json(),
  });
}
