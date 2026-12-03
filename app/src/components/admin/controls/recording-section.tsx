import { IconChartBar, IconTerminal2 } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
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
import { actionRecordsQueryOptions } from "@/lib/enterprise/queries";
import { intlLocale, t } from "@/lib/i18n";
import { ControlsSection } from "./controls-section";

/** Admin, Audit: Action Recording, its recent commands, and the OpenTelemetry export. */
export function RecordingSection() {
  return (
    <ControlsSection
      description={t(
        "Définissez OTEL_EXPORTER_OTLP_ENDPOINT pour envoyer les événements du registre et les actions des collègues IA à votre collecteur OpenTelemetry ou à votre SIEM. Ils portent l'étiquette openbot.surface.",
        "Set OTEL_EXPORTER_OTLP_ENDPOINT to stream audit events and Bot actions to your OpenTelemetry collector or SIEM. They are tagged openbot.surface.",
      )}
      title={t("Enregistrement et export", "Recording and export")}
    >
      {({ data, setSetting, saving }) => (
        <>
          <PageRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconTerminal2 />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t("Enregistrement des actions", "Action Recording")}
                </ItemTitle>
                <ItemDescription>
                  {data.settings.actionRecording
                    ? t(
                        `Les commandes shell lancées par les collègues IA sont enregistrées sans les secrets et conservées ${data.actionRecordRetentionDays} jours.`,
                        `Shell commands Bots run are recorded with secrets removed, and kept ${data.actionRecordRetentionDays} days.`,
                      )
                    : t(
                        "Désactivé. Les commandes n'apparaissent que dans le registre.",
                        "Off. Commands show in Audit only.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch
                  aria-label={t(
                    "Enregistrement des actions",
                    "Action Recording",
                  )}
                  checked={data.settings.actionRecording}
                  disabled={saving}
                  onCheckedChange={(checked) =>
                    setSetting("actionRecording", checked)
                  }
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconChartBar />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t("Export OpenTelemetry", "OpenTelemetry export")}
                </ItemTitle>
                <ItemDescription>
                  {data.otel.configured
                    ? t("Export en OTLP/HTTP.", "Exporting over OTLP/HTTP.")
                    : t(
                        "Non configuré. Définissez OTEL_EXPORTER_OTLP_ENDPOINT sur le serveur.",
                        "Not set up. Set OTEL_EXPORTER_OTLP_ENDPOINT on the server.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <span className="text-muted-foreground text-sm">
                  {data.otel.configured
                    ? t("Activé", "On")
                    : t("Désactivé", "Off")}
                </span>
              </ItemActions>
            </Item>
          </PageRows>
          {data.settings.actionRecording ? <RecordedActions /> : null}
        </>
      )}
    </ControlsSection>
  );
}

function RecordedActions() {
  const actions = useQuery(actionRecordsQueryOptions());
  if (actions.isPending) return null;
  if (actions.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {t(
          "Impossible de charger les actions enregistrées. Rechargez la page.",
          "Couldn't load recorded actions. Reload the page.",
        )}
      </p>
    );
  if (actions.data.length === 0)
    return (
      <PageEmpty
        icon={IconTerminal2}
        title={t(
          "Aucune commande enregistrée pour l'instant",
          "No commands recorded yet",
        )}
      />
    );
  return (
    <PageRows>
      {actions.data.map((action, index) => (
        <div key={action.id}>
          {index > 0 ? <Separator /> : null}
          <Item size="sm">
            <ItemContent>
              <ItemTitle className="font-mono text-xs">
                {action.command}
              </ItemTitle>
              <ItemDescription>
                {action.surface === "local"
                  ? t("Machine du membre", "Member's machine")
                  : t(
                      `Collègue IA ${action.botId ?? "?"}`,
                      `Bot ${action.botId ?? "?"}`,
                    )}{" "}
                · {action.outcome} ·{" "}
                {new Date(action.createdAt).toLocaleString(intlLocale())}
              </ItemDescription>
            </ItemContent>
          </Item>
        </div>
      ))}
    </PageRows>
  );
}
