import {
  IconBrain,
  IconChartBar,
  IconChevronRight,
  IconCloud,
  IconCube,
  IconKey,
  IconLock,
  IconSearch,
  IconShieldLock,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  type ModelUsageSummary,
  modelUsageQueryOptions,
} from "@/lib/enterprise/queries";
import { intlLocale, plural, t } from "@/lib/i18n";
import { nomDuModele, usageDuModele } from "@/lib/i18n/modeles-verifies";
import { markFor } from "@/lib/marks";
import { effortLabel } from "@/lib/models/effort";
import {
  availableModelsQueryOptions,
  lieuDUneEntree,
  lieuxDesModelesQueryOptions,
  type ModelOption,
  type ModelSource,
} from "@/lib/models/queries";
import { ControlsSection } from "./controls-section";
import { lieuLabel } from "./lieu-des-modeles-section";

/** Who serves the models, by the name an admin knows it by. */
const SOURCE_NAMES: Record<ModelSource, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  gateway: t("Point d'accès compatible OpenAI", "OpenAI-compatible endpoint"),
  chatgpt: t("Abonnement ChatGPT", "ChatGPT plan"),
  claude: t("Abonnement Claude", "Claude plan"),
};

/**
 * The mark that stands beside a source, from `shared/marks`. A Claude plan is Claude's own; a
 * ChatGPT plan is OpenAI's, whose mark ChatGPT itself uses. An endpoint is nobody's, so that row
 * gets a plain icon. Nothing is drawn to stand in for a missing mark.
 */
const SOURCE_VENDORS: Partial<Record<ModelSource, string>> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  xai: "xai",
  chatgpt: "openai",
  claude: "claude",
};

/**
 * Admin, Providers: what serves the models built-in Bots run on. One today, read from the
 * deployment's configuration; a row each once a deployment can hold more than one.
 */
export function ProviderSection() {
  const available = useQuery(availableModelsQueryOptions());
  return (
    <ControlsSection
      description={t(
        "Les collègues IA intégrés et le harnais choisi à l'installation utilisent les modèles de ce fournisseur.",
        "Built-in Bots and the framework picked at setup run on models from this provider.",
      )}
      title={t("Connecté", "Connected")}
    >
      {() => {
        if (available.isPending) return null;
        if (available.error)
          return (
            <p className="mt-4 text-destructive text-sm" role="alert">
              {t(
                "Impossible de charger le fournisseur. Rechargez la page.",
                "Couldn't load the provider. Reload the page.",
              )}
            </p>
          );
        const { source } = available.data;
        const name = SOURCE_NAMES[source] ?? source;
        const vendor = SOURCE_VENDORS[source];
        return (
          <PageRows>
            <Item size="sm">
              {vendor && markFor(vendor) ? (
                <ItemMedia>
                  <HarnessMark id={vendor} name={name} />
                </ItemMedia>
              ) : (
                <ItemMedia variant="icon">
                  <IconCloud />
                </ItemMedia>
              )}
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>
                  {available.data.listed
                    ? t(
                        `Par défaut ${available.data.default} · ${available.data.models.length} modèles listés`,
                        `Default ${available.data.default} · ${available.data.models.length} models listed`,
                      )
                    : t(
                        `Par défaut ${available.data.default} · impossible de lire ses modèles`,
                        `Default ${available.data.default} · couldn't read its models`,
                      )}
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}

/**
 * Admin, Providers: what people pick from in a conversation. Everything the credential lists for
 * one person on their own machine; in a team, the models allowed below, and until there are any,
 * the default only. No switch: what is allowed says it.
 */
export function ModelChoiceSection() {
  const available = useQuery(availableModelsQueryOptions());
  return (
    <ControlsSection
      description={(overview) => {
        const data = available.data;
        if (!data)
          return t(
            "Les modèles que les personnes peuvent choisir dans chaque conversation.",
            "Which models people can pick in each conversation.",
          );
        /*
         * Escouade (#1422) : le niveau de réflexion n'est dit que si l'un des modèles proposés en
         * offre un. Sur l'instance pilote, aucun des trois n'en a : la phrase en promettait un. La
         * liste du fournisseur précède la liste d'autorisation : en équipe, seuls comptent les
         * modèles autorisés, et le modèle par défaut, toujours proposé.
         */
        const autorises = overview.settings.modelAllowlist.models;
        const reflexion = data.models.some(
          (model) =>
            (model.efforts?.length ?? 0) > 0 &&
            (data.exposure === "all" ||
              model.id === data.default ||
              autorises.includes(`${data.provider}/${model.id}`)),
        );
        return data.exposure === "all"
          ? reflexion
            ? t(
                `Les personnes peuvent choisir, dans chaque conversation, tout modèle listé par votre fournisseur, et son niveau de réflexion. Les collègues IA utilisent ${data.default} jusqu'à ce que quelqu'un en choisisse un autre.`,
                `People can pick any model your provider lists, and its thinking level, in each conversation. Bots run on ${data.default} until somebody picks another.`,
              )
            : t(
                `Les personnes peuvent choisir, dans chaque conversation, tout modèle listé par votre fournisseur. Les collègues IA utilisent ${data.default} jusqu'à ce que quelqu'un en choisisse un autre.`,
                `People can pick any model your provider lists in each conversation. Bots run on ${data.default} until somebody picks another.`,
              )
          : reflexion
            ? t(
                `Les personnes choisissent, dans chaque conversation, parmi les modèles que vous autorisez ci-dessous, et leur niveau de réflexion. Tant que vous n'en autorisez aucun, chaque conversation utilise ${data.default}.`,
                `People pick among the models you allow below, and their thinking level, in each conversation. Until you allow one, every conversation runs on ${data.default}.`,
              )
            : t(
                `Les personnes choisissent, dans chaque conversation, parmi les modèles que vous autorisez ci-dessous. Tant que vous n'en autorisez aucun, chaque conversation utilise ${data.default}.`,
                `People pick among the models you allow below in each conversation. Until you allow one, every conversation runs on ${data.default}.`,
              );
      }}
      title={t("Dans les conversations", "In conversations")}
    >
      {({ data }) => {
        const listing = available.data;
        if (!listing) return null;
        const allowed = data.settings.modelAllowlist.models.filter((name) =>
          listing.models.some(
            (model) => `${listing.provider}/${model.id}` === name,
          ),
        ).length;
        return (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBrain />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {listing.exposure === "all"
                    ? t("Tous les modèles listés", "Every listed model")
                    : allowed === 0
                      ? t(
                          "Aucun modèle autorisé pour l'instant",
                          "No models allowed yet",
                        )
                      : t(
                          `${allowed} ${plural(allowed, "modèle autorisé", "modèles autorisés")}`,
                          `${allowed} ${allowed === 1 ? "model" : "models"} allowed`,
                        )}
                </ItemTitle>
                <ItemDescription>
                  {listing.exposure === "all"
                    ? t(
                        `${listing.models.length} modèles, tenus à jour depuis votre fournisseur.`,
                        `${listing.models.length} models, kept current from your provider.`,
                      )
                    : allowed === 0
                      ? t(
                          "Les personnes ne voient pas de sélecteur de modèle. Autorisez des modèles ci-dessous pour les leur proposer.",
                          "People don't see a model picker. Allow models below to offer them.",
                        )
                      : t(
                          "Les personnes les voient dans le sélecteur de modèle de la zone de saisie, avec le modèle par défaut.",
                          "People see them in the composer's model picker, with the default.",
                        )}
                </ItemDescription>
              </ItemContent>
            </Item>
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}

/** What the allowed-models row says: the models themselves, the first few by name. */
export function allowedSummary(models: readonly string[]): string {
  if (models.length === 0) return t("Aucun listé", "None listed");
  if (models.length <= 3) return models.join(", ");
  return t(
    `${models.slice(0, 3).join(", ")} et ${models.length - 3} de plus`,
    `${models.slice(0, 3).join(", ")} and ${models.length - 3} more`,
  );
}

/**
 * Escouade (#1422) : l'identifiant exact d'un modèle de la liste, sans le préfixe du point d'accès
 * (`openai/zai-glm-5-4` → `zai-glm-5-4`), pour lire son nom propre dans le registre des essais.
 */
function idDansLaListe(name: string): string {
  return name.replace(/^(openai|anthropic)\//, "");
}

/**
 * Escouade (#1422) : ce que veut dire le préfixe d'un nom de la liste. Devant un modèle servi par
 * Mistral, `openai/` se lisait comme un service d'OpenAI.
 */
function prefixeDuPointDAcces(): string {
  return t(
    "Le préfixe d'un nom (openai/, anthropic/) dit le type de point d'accès du fournisseur, pas l'entreprise qui fait tourner le modèle. L'utilisation compte le nom tel qu'il est écrit ici.",
    "A name's prefix (openai/, anthropic/) says which kind of endpoint the provider exposes, not which company runs the model. Usage counts the name as written here.",
  );
}

/** Admin, Providers: the allowlist every Bot's model is checked against. */
export function ModelAllowlistSection() {
  const [open, setOpen] = useState(false);
  /*
   * Escouade (#54) : la porte (`governRun`, `server/src/admin/gate.ts`) refuse avant le tour un
   * collègue IA intégré, dont le modèle est connu. Un collègue IA distant part quand même : son modèle
   * n'est lu dans son flux qu'à la fin, pour un tour du navigateur. L'écran ne promet pas plus.
   */
  return (
    <ControlsSection
      description={t(
        "Les modèles que les personnes peuvent choisir dans chaque conversation. Avec « Modèles autorisés uniquement » activé, un collègue IA intégré sur tout autre modèle est refusé avant de s'exécuter. Un collègue IA distant choisit son modèle et s'exécute quand même. Pour un tour lancé depuis le navigateur, son modèle n'est relevé qu'après sa réponse : s'il n'est pas listé ou reste inconnu, le tour est alors compté hors liste et inscrit au registre.",
        "The models people may pick in each conversation. With Only allowed models on, a built-in Bot on any other model is refused before it runs. A remote Bot picks its own model and runs anyway. For a run started from the browser, its model is only read after it answers: if it isn't listed or isn't named, the run is then counted off the list and written to the audit log.",
      )}
      title={t("Modèles autorisés", "Allowed models")}
    >
      {({ data, setSetting, saving }) => {
        const { modelAllowlist } = data.settings;
        // Escouade (#29) : posée par MODEL_ALLOWLIST, la liste se lit ici mais se change dans la configuration.
        const fixed = data.fixedSettings?.includes("modelAllowlist") ?? false;
        return (
          <>
            <PageRows>
              {fixed ? (
                <>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconLock />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        {t(
                          "Fixée par la configuration",
                          "Set by the configuration",
                        )}
                      </ItemTitle>
                      <ItemDescription>
                        {t(
                          "La configuration du déploiement (MODEL_ALLOWLIST) fait foi : cette liste ne se modifie pas ici.",
                          "The deployment's configuration (MODEL_ALLOWLIST) decides: this list can't be changed here.",
                        )}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                  <Separator />
                </>
              ) : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconShieldLock />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t("Modèles autorisés uniquement", "Only allowed models")}
                  </ItemTitle>
                  <ItemDescription>
                    {modelAllowlist.enabled
                      ? t(
                          "Les collègues IA ne peuvent utiliser que les modèles listés ci-dessous.",
                          "Bots can only run on the models listed below.",
                        )
                      : t(
                          "Désactivé. Aucune exécution n'est refusée pour son modèle, ni comptée hors liste.",
                          "Off. No run is refused for its model, or counted off the list.",
                        )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={t(
                      "Modèles autorisés uniquement",
                      "Only allowed models",
                    )}
                    checked={modelAllowlist.enabled}
                    disabled={saving || fixed}
                    onCheckedChange={(enabled) =>
                      setSetting("modelAllowlist", {
                        ...modelAllowlist,
                        enabled,
                      })
                    }
                  />
                </ItemActions>
              </Item>
              <Separator />
              {fixed ? (
                /*
                 * Escouade (#54) : la boîte de dialogue ne s'ouvre pas sur une liste fixée. La ligne
                 * n'est donc plus un bouton : elle donne la liste entière, en lecture seule.
                 */
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {t("Modèles autorisés", "Allowed models")}
                    </ItemTitle>
                    {modelAllowlist.models.length > 0 ? (
                      /*
                       * Escouade (#1422) : chaque modèle comme dans la boîte de dialogue et le
                       * sélecteur : son nom propre, son identifiant exact, sa ligne d'usage.
                       * Les puces restent : Safari retire la sémantique d'une liste sans elles.
                       */
                      <>
                        <ul
                          aria-label={t("Modèles autorisés", "Allowed models")}
                          className="list-disc ps-4 text-xs text-muted-foreground"
                        >
                          {modelAllowlist.models.map((name) => {
                            const id = idDansLaListe(name);
                            const nom = nomDuModele({ id, label: name });
                            return (
                              <li key={name}>
                                {nom === name ? (
                                  <span className="block break-all font-mono text-foreground">
                                    {name}
                                  </span>
                                ) : (
                                  <>
                                    <span className="block text-foreground">
                                      {nom}
                                    </span>
                                    <span className="block break-all font-mono">
                                      {name}
                                    </span>
                                  </>
                                )}
                                <span className="block">
                                  {usageDuModele(id)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                        <p className="text-muted-foreground text-xs">
                          {prefixeDuPointDAcces()}
                        </p>
                      </>
                    ) : (
                      <ItemDescription>{allowedSummary([])}</ItemDescription>
                    )}
                  </ItemContent>
                </Item>
              ) : (
                <Item
                  render={
                    <button onClick={() => setOpen(true)} type="button" />
                  }
                  size="sm"
                >
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {t("Modèles autorisés", "Allowed models")}
                    </ItemTitle>
                    <ItemDescription>
                      {allowedSummary(modelAllowlist.models)}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                </Item>
              )}
            </PageRows>
            {/* A fresh draft on each open, from the latest saved allowlist. */}
            {open && !fixed ? (
              <AllowedModelsDialog
                builtInModel={data.builtInModel}
                initial={modelAllowlist.models}
                onClose={() => setOpen(false)}
                onSave={(models) =>
                  setSetting("modelAllowlist", { ...modelAllowlist, models })
                }
                open
              />
            ) : null}
          </>
        );
      }}
    </ControlsSection>
  );
}

/**
 * `provider/model`, the spelling the allowlist and the usage view share. Escouade (#308) : or a
 * remote Bot's model with no provider, exactly as its answer gives it (`gpt-4o`). The server compares
 * it as written: it is never offered, and no provider is guessed for it. Like `MODEL_ALLOWLIST`
 * (`server/src/config.ts`), it neither starts nor ends with `/`, and holds no space.
 *
 * Escouade (#352) : written once, for the `pattern` of the "Another model" field and for the check on
 * adding. A browser compiles `pattern` as `^(?:…)$` with the `v` flag, which wants `/` escaped inside
 * a class: the check is compiled the same way. Spaces around the name are let through, and trimmed
 * when it is added, as before.
 *
 * The name is also no longer than the server takes (`MODEL`, `server/src/admin/routes.ts`: 200 once
 * trimmed), or saving the whole list fails. The lookahead says so to the browser, as the guide has
 * every rule in `pattern`. It counts characters, as `v` does, and the server UTF-16 units: a name
 * past the boundary only with characters outside the BMP is caught by `isModelName`, which counts as
 * the server does. Escouade (#365) : the field counts it so too, through its custom validity.
 */
export const MODEL_NAME_MAX_LENGTH = 200;
export const MODEL_NAME_PATTERN = String.raw`\s*(?=\S{1,${MODEL_NAME_MAX_LENGTH}}\s*$)[^\s\/]+(?:\/\S*[^\s\/])?\s*`;
const MODEL_NAME = new RegExp(`^(?:${MODEL_NAME_PATTERN})$`, "v");
const isModelName = (value: string) =>
  MODEL_NAME.test(value) && value.trim().length <= MODEL_NAME_MAX_LENGTH;

/**
 * Pick the allowed models from what the provider or gateway lists, newest first, with the
 * deployment's own model marked. A model the listing does not have (a remote Bot's own, say) is
 * added by its full name, or by the exact name a remote Bot's answer gives, and listed with the rest.
 */
export function AllowedModelsDialog({
  open,
  initial,
  builtInModel,
  onSave,
  onClose,
}: {
  open: boolean;
  /** As stored: `provider/model`. */
  initial: readonly string[];
  /** The deployment's model, as `provider/model`. */
  builtInModel: string | null;
  onSave: (models: string[]) => void;
  onClose: () => void;
}) {
  const available = useQuery({
    ...availableModelsQueryOptions(),
    enabled: open,
  });
  /*
   * Escouade (#589) : où chaque modèle est servi, et, sur un déploiement qui exige l'Union
   * européenne, ceux qu'il refuse. Le verdict est celui du serveur (`admis`), qui refuse aussi
   * l'enregistrement : un modèle refusé ne se coche pas, mais une entrée déjà enregistrée se décoche.
   */
  const lieux = useQuery({ ...lieuxDesModelesQueryOptions(), enabled: open });
  const lieuDe = (name: string) =>
    lieux.data ? lieuDUneEntree(name, lieux.data) : undefined;
  const refused = (name: string) => lieuDe(name)?.admis === false;
  const rowIds = useId();
  const [selected, setSelected] = useState<string[]>([...initial]);
  const [search, setSearch] = useState("");
  const [other, setOther] = useState("");

  /*
   * Escouade (#1063) : chaque ligne porte l'identifiant du modèle chez le fournisseur, pour lire son
   * nom propre et sa ligne d'usage dans le registre des essais.
   */
  type Row = { name: string; id: string; label: string; model?: ModelOption };
  const listed: Row[] = (available.data?.models ?? []).map((model) => ({
    name: `${available.data?.provider}/${model.id}`,
    id: model.id,
    label: nomDuModele(model),
    model,
  }));
  const listedNames = new Set(listed.map((model) => model.name));
  // The default as the list says it today: the operator's model, or the middle of the line.
  const defaultName = available.data
    ? `${available.data.provider}/${available.data.default}`
    : builtInModel;
  // Saved models the listing no longer (or never) had, so they can still be seen and removed.
  const extra: Row[] = selected
    .filter((name) => !listedNames.has(name))
    .map((name) => {
      // `openai/zai-glm-5-4` : le modèle suit le préfixe du fournisseur de la liste.
      const id = idDansLaListe(name);
      return { name, id, label: nomDuModele({ id, label: name }) };
    });
  const needle = search.trim().toLowerCase();
  const rows = [...extra, ...listed].filter(
    (model) =>
      !needle ||
      model.label.toLowerCase().includes(needle) ||
      model.name.toLowerCase().includes(needle),
  );
  const toggle = (name: string, on: boolean) =>
    setSelected((current) =>
      on
        ? [...current.filter((entry) => entry !== name), name]
        : current.filter((entry) => entry !== name),
    );
  const otherName = other.trim();
  const otherValid = isModelName(other);
  /*
   * Escouade (#589) : un nom bien écrit, mais d'un modèle que ce déploiement refuse, n'est pas
   * ajouté. Le refus est dit sous le champ dès l'essai d'ajout, et part dès que le nom change.
   */
  const otherRefusedId = useId();
  const [otherRefused, setOtherRefused] = useState(false);
  /*
   * Escouade (#352) : Modern Web Guidance, `validate-input-after-interaction`. The browser checks the
   * name (`pattern`); the error shows only once the person is done with it (the field left after a
   * change, or an add tried) and goes as soon as the name is right, which is when `:user-invalid`
   * matches. `aria-invalid`, the link to the message and its announcement follow that same state, as
   * the guide's script keeps them: it is kept here because `:user-invalid` cannot be read from React.
   */
  const otherHintId = useId();
  const otherErrorId = useId();
  const [otherDone, setOtherDone] = useState(false);
  const otherInvalid = otherDone && other !== "" && !otherValid;
  const otherTooLong = otherName.length > MODEL_NAME_MAX_LENGTH;
  const otherTooLongError = t(
    "Erreur : ce nom est trop long. Un nom de modèle compte 200 caractères au plus.",
    "Error: this name is too long. A model name has 200 characters at most.",
  );
  /*
   * Escouade (#365) : a name that fits `pattern` (characters) but not the server (UTF-16 units: an
   * emoji counts two) is made invalid to the browser too, so the field matches `:invalid` and
   * `:user-invalid` like any other wrong name, and an add tried is refused by the browser. Lifted as
   * soon as the name fits. Set on each value, not only on `invalid` as the `forms` guide's example
   * does: `:user-invalid` must match once the field is left, not only after an add tried.
   */
  const otherRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    otherRef.current?.setCustomValidity(otherTooLong ? otherTooLongError : "");
  }, [otherTooLong, otherTooLongError]);
  const otherError = otherTooLong
    ? otherTooLongError
    : t(
        "Erreur : ce nom ne désigne aucun modèle. Écrivez fournisseur/modèle (openai/gpt-4o), ou le nom exact que donne un collègue IA distant (gpt-4o), sans espace, et sans / au début ni à la fin.",
        "Error: this doesn't name a model. Write provider/model (openai/gpt-4o), or the exact name a remote Bot gives (gpt-4o), with no spaces, and no / at the start or end.",
      );
  // One polite announcement, a moment after the field is left, so it doesn't talk over the next one.
  const [otherAnnounced, setOtherAnnounced] = useState("");
  const announceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(announceTimer.current), []);
  useEffect(() => {
    if (otherInvalid) return;
    clearTimeout(announceTimer.current);
    setOtherAnnounced("");
  }, [otherInvalid]);
  const otherLeft = (value: string) => {
    if (value === "") return;
    setOtherDone(true);
    clearTimeout(announceTimer.current);
    if (isModelName(value) || otherAnnounced) return;
    announceTimer.current = setTimeout(
      () =>
        setOtherAnnounced(t("Autre modèle : ", "Another model: ") + otherError),
      500,
    );
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Modèles autorisés", "Allowed models")}</DialogTitle>
          <DialogDescription>{prefixeDuPointDAcces()}</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
          <Input
            aria-label={t("Rechercher des modèles", "Search models")}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("Rechercher des modèles", "Search models")}
            value={search}
          />
          {available.isPending ? null : available.error ? (
            <p className="text-destructive text-sm" role="alert">
              {available.error.message}
            </p>
          ) : !available.data.listed ? (
            <p className="text-muted-foreground text-sm">
              {t(
                "Impossible de lire les modèles du fournisseur : seul celui configuré est listé. Ajoutez les autres par leur nom complet.",
                "Couldn't read the provider's models, so only the configured one is listed. Add others by their full name.",
              )}
            </p>
          ) : null}
          {lieux.data?.exigeUe ? (
            <p className="text-muted-foreground text-sm">
              {t(
                "Ce déploiement exige l'Union européenne (MODELES_EN_UE=exige) : un modèle servi ailleurs, ou dont le lieu de service n'est pas connu, ne peut pas être autorisé.",
                "This deployment requires the European Union (MODELES_EN_UE=exige): a model served elsewhere, or whose location isn't known, can't be allowed.",
              )}
            </p>
          ) : null}
          {rows.length === 0 ? (
            <PageEmpty
              icon={IconSearch}
              title={t("Aucun résultat", "No matches")}
            />
          ) : (
            <div className="flex flex-col gap-px">
              {rows.map((model, index) => {
                const lieu = lieuDe(model.name);
                const refuse = refused(model.name);
                const checked = selected.includes(model.name);
                const descriptionId = `${rowIds}-${index}`;
                return (
                  <Item key={model.name} size="sm" variant="muted">
                    {/* The same mark the composer's picker draws, or its plain model icon. */}
                    <ItemMedia>
                      {model.model?.vendor && markFor(model.model.vendor) ? (
                        <HarnessMark
                          className="size-4"
                          id={model.model.vendor}
                          name={model.label}
                        />
                      ) : (
                        <IconCube
                          aria-hidden
                          className="size-4 text-muted-foreground"
                        />
                      )}
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{model.label}</ItemTitle>
                      {/* Refusé, la raison se lit en entier : elle n'est pas coupée à deux lignes. */}
                      <ItemDescription
                        className={
                          refuse ? "line-clamp-none text-xs" : "text-xs"
                        }
                        id={descriptionId}
                      >
                        <span className="font-mono">{model.name}</span>
                        {model.name === defaultName
                          ? t(" · par défaut", " · default")
                          : ""}
                        {model.model?.efforts?.length
                          ? t(
                              ` · Réflexion : ${model.model.efforts.map(effortLabel).join(", ")}`,
                              ` · Thinking: ${model.model.efforts.map(effortLabel).join(", ")}`,
                            )
                          : ""}
                        {lieu ? ` · ${lieuLabel(lieu.lieu)}` : ""}
                        {refuse
                          ? t(
                              " · Refusé : ce déploiement exige l'Union européenne",
                              " · Refused: this deployment requires the European Union",
                            )
                          : ""}
                      </ItemDescription>
                      {/*
                       * Escouade (#1063) : ce que les essais disent du modèle, sous son nom complet,
                       * sur une ligne à elle : la description au-dessus garde l'identifiant exact,
                       * le lieu et le refus visibles, même sur un écran étroit.
                       */}
                      <p
                        className="text-muted-foreground text-xs"
                        id={`${descriptionId}-usage`}
                      >
                        {usageDuModele(model.id)}
                      </p>
                    </ItemContent>
                    <ItemActions>
                      <Checkbox
                        aria-describedby={`${descriptionId} ${descriptionId}-usage`}
                        aria-label={t(
                          `Autoriser ${model.label}`,
                          `Allow ${model.label}`,
                        )}
                        checked={checked}
                        // Escouade (#589) : refusé, il ne se coche pas ; déjà coché, il se décoche.
                        disabled={refuse && !checked}
                        onCheckedChange={(next) =>
                          toggle(model.name, next === true)
                        }
                      />
                    </ItemActions>
                  </Item>
                );
              })}
            </div>
          )}
          <form
            className="flex flex-col gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              // The browser refuses a name off `pattern`, or too long, before this; checked again all
              // the same, and counted as the server counts.
              if (!otherValid) {
                setOtherDone(true);
                return;
              }
              if (refused(otherName)) {
                setOtherRefused(true);
                return;
              }
              toggle(otherName, true);
              setOther("");
              setOtherDone(false);
            }}
          >
            {/* Above the field, so an autofill list or a keyboard never covers it. */}
            <p className="text-muted-foreground text-xs" id={otherHintId}>
              {t(
                "Un modèle que la liste n'a pas : fournisseur/modèle, ou le nom exact donné par un collègue IA distant.",
                "A model the list doesn't have: provider/model, or the exact name a remote Bot gives.",
              )}
            </p>
            <div className="flex items-center gap-2">
              <Input
                aria-describedby={[
                  otherHintId,
                  ...(otherInvalid ? [otherErrorId] : []),
                  ...(otherRefused ? [otherRefusedId] : []),
                ].join(" ")}
                aria-invalid={otherInvalid || otherRefused}
                aria-label={t("Autre modèle", "Another model")}
                className="font-mono text-xs user-invalid:border-destructive user-invalid:ring-3 user-invalid:ring-destructive/20"
                onBlur={(event) => otherLeft(event.currentTarget.value)}
                onChange={(event) => {
                  setOther(event.target.value);
                  setOtherRefused(false);
                }}
                // An add tried with a name off `pattern`, or too long: the browser's own check, which
                // counts as done.
                onInvalid={() => setOtherDone(true)}
                pattern={MODEL_NAME_PATTERN}
                ref={otherRef}
                value={other}
              />
              <Button
                disabled={otherName === ""}
                size="sm"
                type="submit"
                variant="outline"
              >
                {t("Ajouter", "Add")}
              </Button>
            </div>
            {otherInvalid ? (
              <p className="text-destructive text-xs" id={otherErrorId}>
                {otherError}
              </p>
            ) : null}
            {otherRefused ? (
              <p
                className="text-destructive text-xs"
                id={otherRefusedId}
                role="alert"
              >
                {t(
                  "Erreur : ce déploiement n'admet que des modèles servis dans l'Union européenne. Ce modèle n'y est pas servi, ou son lieu de service n'est pas connu : il n'a pas été ajouté.",
                  "Error: this deployment only admits models served in the European Union. This model isn't served there, or where it's served isn't known: it wasn't added.",
                )}
              </p>
            ) : null}
            <p aria-live="polite" className="sr-only">
              {otherAnnounced}
            </p>
          </form>
          {defaultName && !selected.includes(defaultName) ? (
            <p className="text-muted-foreground text-xs">
              {t(
                `${defaultName} est le modèle par défaut et reste proposé. Avec « Modèles autorisés uniquement » activé, un collègue IA intégré qui l'utilise est refusé tant que vous ne l'autorisez pas.`,
                `${defaultName} is the default and stays offered. With Only allowed models on, a built-in Bot on it is refused unless you allow it.`,
              )}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            onClick={() => {
              onSave(selected);
              onClose();
            }}
            size="sm"
            type="button"
          >
            {t("Enregistrer", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Escouade (#1422) : d'où vient le modèle d'une ligne d'utilisation, en mots, jamais la valeur brute.
 * `configured` : celui d'un collègue IA intégré, connu avant l'exécution (le choix de la personne dans
 * la conversation, sinon le modèle par défaut) ; `observed` : celui que la réponse d'un collègue IA
 * distant a donné ; `unknown` : aucun.
 */
function sourceDeLUsage(source: ModelUsageSummary["source"]): string {
  switch (source) {
    case "configured":
      return t("modèle réglé avant l'exécution", "model set before the run");
    case "observed":
      return t("modèle lu dans la réponse", "model read from the reply");
    default:
      return t("modèle inconnu", "unknown model");
  }
}

/**
 * Admin, Providers: which models Bots ran on in the last 30 days. Only a team has an allowlist, so
 * only a team is told that refused runs are counted.
 *
 * Escouade (#352) : un tour sans navigateur est compté dès que le serveur l'admet (#308), et chaque
 * tentative relancée par une file compte. Le libellé le dit, comme le guide des administrateurs.
 */
export function ModelUsageSection({ team }: { team: boolean }) {
  const usage = useQuery(modelUsageQueryOptions(30));
  return (
    <ControlsSection
      description={
        team
          ? t(
              "Exécutions sur chaque modèle ces 30 derniers jours. Chaque tentative compte, y compris celles admises qui n'ont pas atteint le modèle et celles refusées par la liste d'autorisation.",
              "Runs on each model in the last 30 days. Every attempt counts, including runs admitted that never reached the model and runs the allowlist refused.",
            )
          : t(
              "Exécutions sur chaque modèle ces 30 derniers jours. Chaque tentative compte, y compris celles admises qui n'ont pas atteint le modèle.",
              "Runs on each model in the last 30 days. Every attempt counts, including runs admitted that never reached the model.",
            )
      }
      title={t("Utilisation", "Usage")}
    >
      {() =>
        usage.isPending ? null : usage.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger l'utilisation des modèles. Rechargez la page.",
              "Couldn't load model usage. Reload the page.",
            )}
          </p>
        ) : usage.data.summary.length === 0 ? (
          <PageEmpty
            icon={IconChartBar}
            title={t("Aucune exécution récente", "No recent runs")}
          >
            {t(
              "Les exécutions apparaîtront ici dès qu'un collègue IA sera lancé.",
              "Runs will appear here once a Bot is started.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {usage.data.summary.map((row, index) => (
              <div key={`${row.model}-${row.source}`}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconChartBar />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {nomDuModele({
                        id: idDansLaListe(row.model),
                        label: row.model,
                      })}
                    </ItemTitle>
                    <ItemDescription>
                      {nomDuModele({
                        id: idDansLaListe(row.model),
                        label: row.model,
                      }) === row.model ? null : (
                        <>
                          <span className="font-mono">{row.model}</span>
                          {" · "}
                        </>
                      )}
                      {t(
                        `${row.runs} ${plural(row.runs, "exécution", "exécutions")} par ${row.people} ${plural(row.people, "personne", "personnes")}`,
                        `${row.runs} runs by ${row.people} ${row.people === 1 ? "person" : "people"}`,
                      )}
                      {row.refused > 0
                        ? t(
                            ` · ${row.refused} hors liste d'autorisation`,
                            ` · ${row.refused} off the allowlist`,
                          )
                        : ""}
                      {` · ${sourceDeLUsage(row.source)}`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <span className="text-muted-foreground text-sm">
                      {new Date(row.lastUsedAt).toLocaleDateString(
                        intlLocale(),
                      )}
                    </span>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        )
      }
    </ControlsSection>
  );
}
