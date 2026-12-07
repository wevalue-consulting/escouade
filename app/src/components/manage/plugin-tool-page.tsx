import { IconBolt, IconPlugOff, IconTool } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  SourceServices,
  useSourceServiceChanges,
} from "@/components/plugins/source-services";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { grantRoster } from "@/lib/agents/grant-roster";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { t } from "@/lib/i18n";
import { useManagePaths } from "@/lib/manage-paths";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/**
 * One tool, and which Bots hold it.
 *
 * Its own screen because a grant is a per-Bot decision and there is no upper bound on Bots. The
 * connector page used to draw a chip for every Bot inside every tool row: at three Bots and eight
 * tools that is twenty-four controls stacked in a list, wrapping onto second and third lines, where
 * the thing being decided — does THIS Bot get THIS tool — was the least legible part of it. Here each
 * Bot is one row with one switch, which is the same decision with nothing competing for it.
 *
 * Its routes use `$key_`, which opts them out of nesting under the connector page, so that page stays
 * a page rather than becoming a layout with an outlet.
 */
export function PluginToolPage({
  pluginKey: key,
  toolName,
}: {
  pluginKey: string;
  toolName: string;
}) {
  // Routines is every Bot's, in every edition: there is no switch to take it from one.
  const alwaysOn = key === ALWAYS_ON_APP;
  const sourceChanges = useSourceServiceChanges();
  const paths = useManagePaths();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  /*
   * Whether a call from this Bot could be authenticated at all.
   *
   * Its own issued credential, or the deployment's shared one. Separate from the grant: the switch
   * decides whether the tool is offered to the model, this decides whether the call it makes gets
   * past the front door. A Bot with the grant and neither credential produced "May call this tool"
   * beside a tool that refused every call, with no audit row, because the call never arrived.
   */
  const sharedCallback = plugins.data?.botsMayCallBack === true;
  const canCallBack = (bot: { id: string }) =>
    sharedCallback ||
    [...(agents ?? []), ...(hiddenAgents ?? [])].find(
      (one) => one.id === bot.id,
    )?.hasCallbackToken === true;
  const [error, setError] = useState<string | null>(null);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });

  const server = plugins.data?.servers.find((row) => row.id === key);
  const tool = server?.tools.find((row) => row.name === toolName);

  const back = {
    label: server?.title ?? t("Application", "Plugin"),
    linkProps: paths.plugin(key),
  };

  /* Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open. */
  if (plugins.isPending) {
    return <PageShell title={t("Outil", "Tool")}>{null}</PageShell>;
  }

  /*
   * A plugin list that could not be read is said as that, not as a connector that is not enabled:
   * `isPending` goes false on a failed fetch too, and the sentence below is a claim about this
   * deployment that a request that never came back is no evidence for. The per-Bot grant screen
   * keeps the same guard.
   */
  if (!plugins.data) {
    return (
      <PageShell backButton={back} title={toolName}>
        <p className="mt-12 text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger les applications. Rechargez la page.",
            "Couldn't load plugins. Reload the page.",
          )}
        </p>
      </PageShell>
    );
  }

  if (!tool) {
    return (
      <PageShell
        backButton={back}
        description={t(
          "Cette application n'a pas d'outil de ce nom.",
          "This connector has no tool with that name.",
        )}
        title={toolName}
      >
        {/*
         * Says which of the two it is. A tool disappears from this list when the vendor stops
         * offering it, and that reads very differently from a mistyped address.
         */}
        <PageEmpty
          icon={server ? IconTool : IconPlugOff}
          title={
            server
              ? t("Outil introuvable", "Tool not found")
              : t("Cette application est désactivée", "This connector is off")
          }
        >
          {server
            ? t(
                "Il a peut-être été retiré depuis la dernière mise à jour de la liste des outils.",
                "It may have been removed since the tool list was last refreshed.",
              )
            : t(
                "Activez-le pour voir ses outils.",
                "Turn it on to see its tools.",
              )}
        </PageEmpty>
      </PageShell>
    );
  }

  /*
   * Everybody on the roster, and anybody hidden from it who holds this tool: see `grantRoster`.
   * Named from the roster rows themselves, because the id-to-name lookup other admin screens use is
   * built from the visible roster alone.
   */
  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: tool.grantedTo,
  }).map((agent) => ({
    id: agent.id,
    name: agent.name,
    hidden: agent.hidden,
  }));

  return (
    <PageShell
      backButton={back}
      description={
        tool.description ||
        t("Cet outil n'a pas de description.", "This tool has no description.")
      }
      title={toolName}
    >
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <SourceServices
        changed={sourceChanges.changed}
        serverId={key}
        toolNames={[toolName]}
      />
      <PageSection
        description={
          tool.effect === "write"
            ? t(
                "Cet outil modifie quelque chose chez l'éditeur. Les règles d'action sur les écritures s'y appliquent.",
                "This tool changes something at the vendor. Boundaries about writes apply to it.",
              )
            : t(
                "Cet outil ne fait que lire. Les règles d'action sur les écritures ne s'y appliquent pas.",
                "This tool only reads. Boundaries about writes don't apply to it.",
              )
        }
        title={t("Ce qu'il fait", "What it does")}
      >
        <PageRows>
          {/*
           * Read-only, and the layout skill's third row kind is right here: there is one of it, it is
           * the fact the section exists to state, and nothing about it is switchable. The effect
           * comes from the vendor's own classification, not from the tool's name.
           */}
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{t("Effet", "Effect")}</ItemTitle>
              <ItemDescription>
                {t(
                  "Défini par l'application, pas par le nom de l'outil. Tout effet inconnu compte comme une écriture.",
                  "Set by the connector, not the tool's name. Anything unknown counts as a write.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <span
                className={
                  tool.effect === "write"
                    ? "text-warning text-xs"
                    : "text-muted-foreground text-xs"
                }
              >
                {tool.effect === "write"
                  ? t("modifie", "changes things")
                  : t("lit", "reads")}
              </span>
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <PageSection
        description={t(
          "Un collègue IA ne peut appeler cet outil que si son interrupteur est activé. La désactivation s'applique dès l'appel suivant.",
          "A Bot can call this tool only while its switch is on. Turning it off applies from the next call.",
        )}
        title={t("Collègues IA", "Bots")}
      >
        {bots.length === 0 ? (
          <PageEmpty
            icon={IconBolt}
            title={t("Aucun collègue IA pour l'instant", "No Bots yet")}
          >
            {t(
              "Créez-en un pour lui donner cet outil.",
              "Create one to give it this tool.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const held = tool.grantedTo.includes(bot.id);
              return (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription>
                        {bot.hidden
                          ? t(
                              "Masqué de votre liste. ",
                              "Hidden from your roster. ",
                            )
                          : ""}
                        {held
                          ? canCallBack(bot)
                            ? t(
                                `Peut appeler cet outil. Chaque appel reste vérifié par les règles d'action et consigné dans ${paths.auditLabel}.`,
                                `Can call this tool. Every call is still checked against boundaries and logged in ${paths.auditLabel}.`,
                              )
                            : t(
                                "Autorisé, mais ce collègue IA n'a pas de jeton de rappel : chaque appel est refusé. Émettez-en un sur sa page, ou définissez AGENT_TOOL_TOKEN.",
                                "Allowed, but this Bot has no callback token. Every call is refused. Issue one on its page, or set AGENT_TOOL_TOKEN.",
                              )
                          : t(
                              "Ne peut pas appeler cet outil. Le collègue IA ne le voit jamais.",
                              "Can't call this tool. The Bot never sees it.",
                            )}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Binary and immediate, which is what a Switch is for: it takes effect when
                       * switched and there is no save. Disabled only while its own write is in
                       * flight, so switching one Bot does not freeze the rest of the list.
                       */}
                      {alwaysOn ? (
                        // Refused one Bot at a time by the server: Routines is every Bot's.
                        <span className="text-muted-foreground text-xs">
                          {t("Toujours activé", "Always on")}
                        </span>
                      ) : (
                        <Switch
                          aria-label={t(
                            `Autoriser ${bot.name} à appeler ${toolName}`,
                            `Let ${bot.name} call ${toolName}`,
                          )}
                          checked={held}
                          disabled={
                            (!held && sourceChanges.pending.has(toolName)) ||
                            (setGrant.isPending &&
                              setGrant.variables?.agentId === bot.id)
                          }
                          onCheckedChange={(next) => {
                            setError(null);
                            setGrant.mutate({
                              agentId: bot.id,
                              granted: next,
                              kind: "mcp",
                              ref: tool.ref,
                            });
                          }}
                        />
                      )}
                    </ItemActions>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </PageShell>
  );
}
