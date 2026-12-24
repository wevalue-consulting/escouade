// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { type ClientOptions, client } from "@/lib/client";
import { t } from "@/lib/i18n";

const scopeSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("common") }),
    z.object({ kind: z.literal("service"), name: z.string() }),
  ])
  .nullable();
const declarationsSchema = z.object({
  services: z.array(z.string()),
  sources: z.array(
    z.object({
      toolName: z.string().nullable(),
      // Le nom d'une collection Albert (#687), relu par le serveur ; absent, l'écran dit son numéro.
      title: z.string().nullable().optional(),
      scope: scopeSchema,
    }),
  ),
});
type Declarations = z.infer<typeof declarationsSchema>;
type Source = Declarations["sources"][number];
type Scope = Source["scope"];

async function readDeclarations(
  serverId: string,
  options: ClientOptions & { fallback: string },
): Promise<Declarations> {
  const response = await client(endpoint(serverId), options);
  const parsed = declarationsSchema.safeParse(
    await response.json().catch(() => null),
  );
  if (!parsed.success) throw new Error(options.fallback);
  return parsed.data;
}

const keyFor = (id: string) => ["plugins", "source-services", id] as const;
const endpoint = (id: string) =>
  `/api/plugins/servers/${encodeURIComponent(id)}/source-services`;
const choice = (scope: Scope) =>
  scope?.kind === "service" ? `service:${scope.name}` : (scope?.kind ?? "none");

type Change = (name: string | null, changed: boolean) => void;

/** Un accès s'accorde avec le service enregistré. Un choix encore à enregistrer reste visible. */
export function useSourceServiceChanges() {
  const [pending, setPending] = useState<ReadonlySet<string | null>>(new Set());
  const changed: Change = useCallback((name, dirty) => {
    setPending((before) => {
      if (before.has(name) === dirty) return before;
      const after = new Set(before);
      if (dirty) after.add(name);
      else after.delete(name);
      return after;
    });
  }, []);
  return { pending, changed };
}

function SourceField({
  serverId,
  source,
  services,
  changed,
}: {
  serverId: string;
  source: Source;
  services: string[];
  changed?: Change;
}) {
  const id = useId();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const saved = choice(source.scope);
  const value = draft ?? saved;
  const mutation = useMutation({
    mutationFn: async (scope: Scope) => {
      const fallback = t(
        "Impossible d'enregistrer le service de la source.",
        "Couldn't save the service for this source.",
      );
      const updated = await readDeclarations(serverId, {
        method: "PUT",
        body: { toolName: source.toolName, scope },
        fallback,
      });
      const confirmed = updated.sources.find(
        (one) => one.toolName === source.toolName,
      );
      if (!confirmed || choice(confirmed.scope) !== choice(scope))
        throw new Error(fallback);
      return updated;
    },
    onSuccess: (updated) => {
      // Deux collections peuvent être enregistrées en même temps. Chaque réponse confirme sa ligne.
      cache.setQueryData<Declarations>(keyFor(serverId), (previous) =>
        previous
          ? {
              services: updated.services,
              sources: previous.sources.map((row) =>
                row.toolName === source.toolName
                  ? (updated.sources.find(
                      (one) => one.toolName === row.toolName,
                    ) ?? row)
                  : row,
              ),
            }
          : updated,
      );
      setDraft(null);
    },
  });
  const dirty = value !== saved || mutation.isPending;
  useEffect(() => {
    changed?.(source.toolName, dirty);
    return () => changed?.(source.toolName, false);
  }, [source.toolName, dirty, changed]);
  // Un service retiré de la déclaration reste nommé : la source n'est pas « jamais classée » (#687).
  // La phrase reste jusqu'à l'enregistrement d'un autre choix : d'ici là, la lecture est refusée.
  const departed =
    source.scope?.kind === "service" && !services.includes(source.scope.name)
      ? source.scope.name
      : null;
  const collectionId = source.toolName?.replace(/^search_collection_/, "");
  const label =
    source.toolName === null
      ? t("Service de l'application", "Application service")
      : source.title
        ? t(
            `Service de la collection Albert « ${source.title} » (n° ${collectionId})`,
            `Service for Albert collection "${source.title}" (no. ${collectionId})`,
          )
        : t(
            `Service de la collection Albert ${collectionId}`,
            `Service for Albert collection ${collectionId}`,
          );
  const save = () => {
    const name = services.find((one) => `service:${one}` === value);
    if (name !== undefined) mutation.mutate({ kind: "service", name });
    else if (value === "common") mutation.mutate({ kind: "common" });
    else if (value === "none") mutation.mutate(null);
  };
  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-medium text-sm">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <select
          id={id}
          aria-describedby={
            departed !== null ? `${id}-retire ${id}-aide` : `${id}-aide`
          }
          className="rounded-md border bg-background px-2 py-1 text-sm pointer-coarse:text-base"
          disabled={mutation.isPending}
          value={value}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            mutation.reset();
          }}
        >
          <option value="none">{t("Sans service", "No service")}</option>
          <option value="common">
            {t("Commune à tous les services", "Shared by all services")}
          </option>
          {departed && (
            <option value={`service:${departed}`} disabled>
              {t(
                `${departed} (service retiré)`,
                `${departed} (removed service)`,
              )}
            </option>
          )}
          {services.map((name) => (
            <option key={name} value={`service:${name}`}>
              {name}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={value === saved || mutation.isPending}
          onClick={save}
        >
          {mutation.isPending
            ? t("Enregistrement…", "Saving…")
            : t("Enregistrer le service", "Save service")}
        </Button>
      </div>
      {departed !== null && (
        <p id={`${id}-retire`} className="text-sm">
          {t(
            `Le service « ${departed} » n'est plus déclaré : la lecture reste refusée. Choisissez un service actuel, ou « Commune à tous les services ».`,
            `The service "${departed}" is no longer declared: reads stay blocked. Pick a current service, or "Shared by all services".`,
          )}
        </p>
      )}
      <p id={`${id}-aide`} className="text-muted-foreground text-sm">
        {t(
          "Sans service, la lecture est refusée. Une source commune est accessible à tous les services. Ce choix vaut pour tous les collègues IA qui ont accès à la source.",
          "No service blocks reads. A shared source is available to every service. This setting applies to all Bots with access to the source.",
        )}
      </p>
      {value !== saved && !mutation.isPending && (
        <p className="text-sm" role="status">
          {t(
            "Le changement de service n'est pas enregistré.",
            "The service change has not been saved.",
          )}
        </p>
      )}
      {mutation.isError && (
        <p role="alert" className="text-destructive text-sm">
          {mutation.error.message}
        </p>
      )}
    </div>
  );
}

/** L'API d'administration détermine quelles sources sont à clé d'instance. */
export function SourceServices({
  serverId,
  toolNames,
  changed,
}: {
  serverId: string;
  toolNames?: readonly (string | null)[];
  changed?: Change;
}) {
  // Dans les écrans de droits, seules les collections Albert ont une déclaration par outil.
  const possible =
    !toolNames ||
    toolNames.some(
      (name) => name === null || name.startsWith("search_collection_"),
    );
  const declarations = useQuery({
    queryKey: keyFor(serverId),
    enabled: possible,
    queryFn: ({ signal }) =>
      readDeclarations(serverId, {
        signal,
        fallback: t(
          "Impossible de charger les services de la source.",
          "Couldn't load the services for this source.",
        ),
      }),
  });
  if (!possible) return null;
  if (declarations.isError)
    return (
      <p role="alert" className="text-destructive text-sm">
        {t(
          "Impossible de charger les services de la source.",
          "Couldn't load the services for this source.",
        )}{" "}
        <Button
          size="sm"
          variant="outline"
          onClick={() => void declarations.refetch()}
        >
          {t("Réessayer", "Retry")}
        </Button>
      </p>
    );
  if (!declarations.data?.services.length) return null;
  const sources = declarations.data.sources.filter(
    (source) => !toolNames || toolNames.includes(source.toolName),
  );
  return sources.map((source) => (
    <SourceField
      key={JSON.stringify([serverId, source.toolName])}
      serverId={serverId}
      changed={changed}
      services={declarations.data.services}
      source={source}
    />
  ));
}
