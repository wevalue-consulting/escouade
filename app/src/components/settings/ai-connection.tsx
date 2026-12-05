import { IconChevronRight, IconSparkles } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { describeAiConnection } from "@/lib/desktop/ai-connection";
import { changeAiConnectionMutationOptions } from "@/lib/desktop/mutations";
import {
  type DesktopAiConnection,
  desktopAiConnectionQueryOptions,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * Settings → General's AI model: which AI provider OpenBot Desktop uses and how it signs in, with
 * Change, which opens the desktop app's own AI screen. Never the key itself.
 *
 * Only inside OpenBot Desktop, which holds the connection. A self-hosted OpenBot reads its model
 * from its own configuration and has nothing here to change, so the section isn't drawn there. An
 * older desktop app that can't say draws nothing either.
 */
export function AiModelSection() {
  const connection = useQuery(desktopAiConnectionQueryOptions());
  if (desktopShell() === null || !connection.data) return null;
  return (
    <PageSection
      description={t(
        `Choisissez le fournisseur d'IA de vos collègues IA et la façon dont ${PRODUCT} s'y connecte.`,
        `Choose the AI provider your Bots use and how ${PRODUCT} signs in to it.`,
      )}
      title={t("Modèle d'IA", "AI model")}
    >
      <PageRows>
        <AiConnectionRow connection={connection.data} />
      </PageRows>
    </PageSection>
  );
}

function AiConnectionRow({ connection }: { connection: DesktopAiConnection }) {
  const [open, setOpen] = useState(false);
  const change = useMutation(changeAiConnectionMutationOptions());
  const described = describeAiConnection(connection);
  // On success the desktop app is stopping OpenBot, and this page goes with it.
  const stopping = change.isPending || change.isSuccess;
  return (
    <>
      <Item
        render={<button onClick={() => setOpen(true)} type="button" />}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconSparkles />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            {described?.provider ?? t("Pas encore choisi", "Not chosen yet")}
          </ItemTitle>
          <ItemDescription>
            {described?.summary ??
              t(
                "Choisissez l'IA de vos collègues IA.",
                "Choose the AI your Bots use.",
              )}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Connexion à l'IA", "AI connection")}</DialogTitle>
            <DialogDescription>
              {described
                ? t(
                    `Vos collègues IA utilisent ${described.provider}. Votre clé ou votre identifiant reste sur cet ordinateur.`,
                    `Your Bots use ${described.provider}. Your key or sign-in stays on this computer.`,
                  )
                : t(
                    "Vos collègues IA n'ont pas encore de fournisseur d'IA.",
                    "Your Bots don't have an AI provider yet.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 flex flex-col gap-3 text-sm">
            {described && (
              <ItemGroup className="gap-1">
                {described.details.map((detail) => (
                  <Item
                    key={detail.label}
                    role="listitem"
                    size="xs"
                    variant="muted"
                  >
                    <ItemContent>
                      <ItemTitle className="font-normal text-muted-foreground">
                        {detail.label}
                      </ItemTitle>
                    </ItemContent>
                    <ItemActions className="min-w-0">
                      <span className="truncate font-medium">
                        {detail.value}
                      </span>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            )}
            <p className="text-muted-foreground">
              {t(
                "Pour la modifier, Escouade s'arrête et la fenêtre de configuration s'ouvre. Escouade redémarre avec la connexion que vous y choisissez.",
                "To change it, OpenBot stops and the setup window opens. OpenBot starts again with the connection you choose there.",
              )}
            </p>
            {change.error ? (
              <p className="text-destructive" role="alert">
                {t(
                  "Impossible d'ouvrir la fenêtre de configuration. Réessayez.",
                  "Couldn't open the setup window. Try again.",
                )}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setOpen(false)} size="sm" variant="ghost">
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={stopping}
              onClick={() => change.mutate()}
              size="sm"
            >
              {stopping
                ? t("Arrêt d'Escouade…", "Stopping OpenBot…")
                : t("Modifier la connexion à l'IA", "Change AI connection")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
