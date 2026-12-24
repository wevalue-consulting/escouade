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
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { grantRoster } from "@/lib/agents/grant-roster";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { intlLocale, t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { useManagePaths } from "@/lib/manage-paths";
import {
  setPluginGrantMutationOptions,
  setReadConfirmationMutationOptions,
} from "@/lib/plugins/mutations";
import {
  type ConfirmationDeLecture,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";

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
   * Whether a call from this Bot could reach the tool at all.
   *
   * Separate from the grant: the switch decides whether the tool is offered to the model, this
   * decides whether the call it makes gets past the front door. A Bot with the grant and no way in
   * produced "May call this tool" beside a tool that refused every call, with no audit row, because
   * the call never arrived.
   *
   * Escouade (#1487) : trois portes, que le serveur décide. Un collègue IA qui tourne dans le serveur
   * même (`outilsDansLeServeur`, le moteur natif) appelle ses outils sur place, sans rappel : il
   * n'a besoin d'aucun jeton. Un collègue IA à une adresse rappelle le serveur, avec son propre jeton
   * ou celui du déploiement (`botsMayCallBack`, `AGENT_TOOL_TOKEN`). La page ne connaissait que les
   * deux derniers, et disait « chaque appel est refusé » d'un collègue IA d'ici dont les appels
   * passaient.
   */
  const sharedCallback = plugins.data?.botsMayCallBack === true;
  const canCallBack = (bot: { id: string }) => {
    const profile = [...(agents ?? []), ...(hiddenAgents ?? [])].find(
      (one) => one.id === bot.id,
    );
    return (
      profile?.outilsDansLeServeur === true ||
      sharedCallback ||
      profile?.hasCallbackToken === true
    );
  };
  const [error, setError] = useState<string | null>(null);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });
  // Escouade (#887) : confirmer en lecture un outil d'une application ajoutée par adresse.
  const setReadConfirmation = useMutation({
    ...setReadConfirmationMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
    // Un retrait fait même registre en panne le dit, comme les autres gestes d'arrêt.
    onSuccess: (answer) => {
      if (answer?.nonInscrite)
        setError(
          t(
            "La confirmation est retirée : l'outil redevient une écriture. Le registre d'audit n'a pas pu l'inscrire.",
            "The confirmation is withdrawn: the tool is a write again. The audit log couldn't record it.",
          ),
        );
    },
  });

  const server = plugins.data?.servers.find((row) => row.id === key);
  const tool = server?.tools.find((row) => row.name === toolName);
  const confirmation = tool?.confirmationDeLecture;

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
    name: nomCollegue(agent),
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
                {confirmation?.etat === "confirmee"
                  ? t(
                      "Confirmé en lecture par un administrateur, sur la déclaration du serveur (ligne suivante).",
                      "Confirmed as a read by an admin, on the server's own declaration (next row).",
                    )
                  : t(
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
          {confirmation ? (
            <>
              <Separator />
              <ReadConfirmationRow
                busy={setReadConfirmation.isPending}
                confirmation={confirmation}
                onConfirm={() => {
                  setError(null);
                  setReadConfirmation.mutate({
                    serverId: key,
                    toolName,
                    empreinte: confirmation.empreinte,
                  });
                }}
                onWithdraw={() => {
                  setError(null);
                  setReadConfirmation.mutate({
                    serverId: key,
                    toolName,
                    empreinte: null,
                  });
                }}
                toolName={toolName}
              />
            </>
          ) : null}
        </PageRows>
        {confirmation ? (
          /*
           * Escouade (#887) : ce que l'administrateur relit avant de confirmer, en plus de la
           * description : les arguments que l'outil accepte, tels que le serveur les a donnés.
           * Une divulgation native (`<details>`, Modern Web Guidance « html », § 5).
           */
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              {t("Schéma des arguments", "Argument schema")}
            </summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
              {JSON.stringify(tool.inputSchema, null, 2)}
            </pre>
          </details>
        ) : null}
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

/**
 * Escouade (#887) : la confirmation, par un administrateur, qu'un outil d'une application ajoutée
 * par adresse ne fait que lire.
 *
 * Le serveur le déclare en lecture seule (`readOnlyHint`), mais Escouade ne le croit pas sur parole :
 * il faut qu'une personne relise l'outil et le confirme. Confirmé, il s'appelle sans carte de
 * validation. La confirmation vaut pour l'outil tel qu'il est montré ici : si le serveur le change
 * (description, schéma, lecture seule retirée, destructeur déclaré) ou change d'adresse, elle est
 * défaite, et la ligne revient à « Confirmer ».
 */
function ReadConfirmationRow({
  confirmation,
  toolName,
  busy,
  onConfirm,
  onWithdraw,
}: {
  confirmation: ConfirmationDeLecture;
  toolName: string;
  busy: boolean;
  onConfirm: () => void;
  onWithdraw: () => void;
}) {
  if (confirmation.etat === "confirmee") {
    const when = confirmation.le
      ? new Date(confirmation.le).toLocaleString(intlLocale(), {
          dateStyle: "long",
          timeStyle: "short",
        })
      : "";
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>
            {t("Confirmé en lecture", "Confirmed as a read")}
          </ItemTitle>
          <ItemDescription>
            {confirmation.par
              ? t(
                  `Confirmé par ${confirmation.par}${when ? `, le ${when}` : ""}. `,
                  `Confirmed by ${confirmation.par}${when ? ` on ${when}` : ""}. `,
                )
              : ""}
            {t(
              "Il s'appelle sans carte de validation. Si le serveur change cet outil ou son adresse, la confirmation est défaite.",
              "It's called without an approval card. If the server changes this tool or its address, the confirmation is undone.",
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={t(
              `Retirer la confirmation de lecture de ${toolName}`,
              `Withdraw the read confirmation for ${toolName}`,
            )}
            disabled={busy}
            onClick={onWithdraw}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("Retirer", "Withdraw")}
          </Button>
        </ItemActions>
      </Item>
    );
  }
  if (confirmation.etat === "possible") {
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>
            {t("Confirmer qu'il ne fait que lire", "Confirm it only reads")}
          </ItemTitle>
          <ItemDescription>
            {t(
              `Le serveur le déclare en lecture seule, mais ${PRODUCT} ne croit pas sur parole une application ajoutée par adresse : l'outil compte comme une action, qui ouvre une carte de validation. Relisez sa description et le schéma de ses arguments. Une fois confirmé, il s'appelle sans carte, et la confirmation est inscrite au registre.`,
              `The server says it's read-only, but ${PRODUCT} doesn't take an app added by address at its word: the tool counts as an action, which opens an approval card. Review its description and argument schema. Once confirmed, it's called without a card, and the confirmation is written to the audit log.`,
            )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Button
            aria-label={t(
              `Confirmer que ${toolName} ne fait que lire`,
              `Confirm that ${toolName} only reads`,
            )}
            disabled={busy}
            onClick={onConfirm}
            size="sm"
            type="button"
          >
            {t("Confirmer", "Confirm")}
          </Button>
        </ItemActions>
      </Item>
    );
  }
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>
          {t("Lecture non confirmable", "Can't be confirmed as a read")}
        </ItemTitle>
        <ItemDescription>
          {confirmation.etat === "destructive"
            ? t(
                "Le serveur déclare que cet outil détruit ou modifie quelque chose : il reste une action, qui ouvre une carte de validation.",
                "The server says this tool destroys or changes something: it stays an action, which opens an approval card.",
              )
            : t(
                "Le serveur ne déclare pas cet outil en lecture seule : il reste une action, qui ouvre une carte de validation.",
                "The server doesn't say this tool is read-only: it stays an action, which opens an approval card.",
              )}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}
