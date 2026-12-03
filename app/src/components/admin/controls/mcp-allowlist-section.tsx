import { IconKey, IconPlug } from "@tabler/icons-react";
import { PageRows } from "@/components/layout/page-shell";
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
import { plural, t } from "@/lib/i18n";
import { ControlsSection } from "./controls-section";

/** Admin, Plugins: the allowlist of MCP servers Bots may call tools on. */
export function McpAllowlistSection() {
  return (
    <ControlsSection
      description={t(
        "Avec la liste d'autorisation activée, les collègues IA ne peuvent appeler des outils que sur les serveurs MCP approuvés ici. Les appels vers tout autre serveur sont refusés.",
        "With the allowlist on, Bots can only call tools on the MCP servers approved here. Calls to any other server are refused.",
      )}
      title={t("Serveurs MCP", "MCP servers")}
    >
      {({ data, setSetting, saving }) => {
        const { mcpAllowlist } = data.settings;
        return (
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconPlug />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t("Serveurs approuvés uniquement", "Only approved servers")}
                </ItemTitle>
                <ItemDescription>
                  {mcpAllowlist.enabled
                    ? t(
                        `${mcpAllowlist.servers.length} ${plural(mcpAllowlist.servers.length, "approuvé", "approuvés")}`,
                        `${mcpAllowlist.servers.length} approved`,
                      )
                    : t(
                        "Désactivé. Les collègues IA peuvent utiliser tout serveur enregistré auquel ils ont accès.",
                        "Off. Bots can use any registered server they have access to.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t(
                    "Serveurs MCP approuvés uniquement",
                    "Only approved MCP servers",
                  )}
                  checked={mcpAllowlist.enabled}
                  disabled={saving}
                  onCheckedChange={(enabled) =>
                    setSetting("mcpAllowlist", { ...mcpAllowlist, enabled })
                  }
                />
              </ItemActions>
            </Item>
            {data.mcpServers.map((server) => (
              <div key={server.id}>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{server.title}</ItemTitle>
                    <ItemDescription>{server.url}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-label={t(
                        `Approuver ${server.title}`,
                        `Approve ${server.title}`,
                      )}
                      checked={mcpAllowlist.servers.includes(server.id)}
                      disabled={saving}
                      onCheckedChange={(checked) =>
                        setSetting("mcpAllowlist", {
                          ...mcpAllowlist,
                          servers: checked
                            ? [...mcpAllowlist.servers, server.id]
                            : mcpAllowlist.servers.filter(
                                (id) => id !== server.id,
                              ),
                        })
                      }
                    />
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        );
      }}
    </ControlsSection>
  );
}
