import { IconDeviceMobile, IconDevices, IconSend } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  deliveryQueryOptions,
  type Reachability,
  removePushDeviceMutationOptions,
} from "@/lib/delivery";
import { intlLocale, t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

const PLATFORM: Record<"ios" | "android", string> = {
  ios: "iOS",
  android: "Android",
};

type Delivery = Reachability["deliveries"][number];

/** Each channel as the switches under "Where updates go" name it. */
const CHANNEL: Record<Delivery["transport"], string> = {
  push: t("Notification", "Push"),
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/**
 * What a delivery was about, as the kind of update it was routed under in "Where updates go", so a
 * row can be matched to the switch that let it through: a Bot's reply goes out as Progress, an
 * approval as a Decision, and a check-in ping as Something needs you.
 */
const KIND: Record<Delivery["kind"], string> = {
  reply: t("Avancement", "Progress"),
  approval: t("Décision", "Decision"),
  question: t("Question", "Question"),
  attention: t("Quelque chose vous attend", "Something needs you"),
};

/**
 * Where a delivery got to. `accepted` is the provider taking it without saying yet that it arrived,
 * and `unknown` is a send that may or may not have gone; the error under the row says which.
 */
const STATE: Record<Delivery["state"], string> = {
  queued: t("En attente d'envoi", "Waiting to send"),
  running: t("Envoi en cours", "Sending"),
  accepted: t("Envoi en cours", "Sending"),
  sent: t("Envoyé", "Sent"),
  delivered: t("Remis", "Delivered"),
  failed: t("Échec", "Failed"),
  unknown: t("Non confirmé", "Not confirmed"),
  opted_out: t("Non envoyé", "Not sent"),
};

/** The phones that receive push notifications for every one of the person's Bots. */
export function NativeDevices() {
  const reach = useQuery(deliveryQueryOptions());
  const remove = useMutation(removePushDeviceMutationOptions(queryClient));
  const error = reach.error ?? remove.error;
  /*
   * Escouade : l'application mobile n'existe plus (#21) et les notifications sur téléphone sont
   * fermées tant que l'exploitant ne les autorise pas (OPENBOT_EXPO_PUSH). Sans elles, la section
   * n'invitait qu'à installer une application introuvable. Elle reste pour un appareil déjà inscrit,
   * qu'on peut ainsi retirer, et tant que la réponse n'est pas là : pendant le chargement, et en cas
   * d'erreur, pour la montrer.
   */
  if (reach.data && !reach.data.available.push && !reach.data.devices.length)
    return null;
  return (
    <PageSection
      description={t(
        "Connectez-vous à l'application Escouade sur votre téléphone et activez les notifications pour l'ajouter ici.",
        "Sign in to the OpenBot app on your phone and turn on notifications to add it here.",
      )}
      title={t("Vos appareils", "Your devices")}
    >
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      {reach.isPending || !reach.data ? null : reach.data.devices.length ===
        0 ? (
        <PageEmpty
          icon={IconDevices}
          title={t("Aucun appareil pour l'instant", "No devices yet")}
        >
          {t(
            "Les téléphones et ordinateurs sur lesquels vous vous connectez apparaissent ici.",
            "Phones and computers you sign in on show up here.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {reach.data.devices.map((device, index) => (
            <Fragment key={device.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconDeviceMobile />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{PLATFORM[device.platform]}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(device.id)}
                    size="sm"
                    variant="outline"
                  >
                    {t("Retirer", "Remove")}
                  </Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** What was sent to the person outside the web app, most recent first, with any failure. */
export function RecentDeliveries() {
  const reach = useQuery(deliveryQueryOptions());
  /*
   * Escouade : sans aucun canal configuré (ni Slack, ni Teams, ni SMS, ni téléphone), rien ne peut
   * partir, et « Où vont les nouvelles » n'apparaît pas non plus (#182). La section ne revient
   * qu'avec un canal, ou pour montrer un envoi passé. Sans réponse (chargement, erreur), elle
   * reste, pour montrer l'erreur.
   */
  const anyChannel = Object.values(reach.data?.available ?? {}).some(Boolean);
  if (reach.data && !anyChannel && !reach.data.deliveries.length) return null;
  return (
    <PageSection title={t("Envois récents", "Recent deliveries")}>
      {reach.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {reach.error.message}
        </p>
      ) : null}
      {reach.isPending || !reach.data ? null : reach.data.deliveries.length ===
        0 ? (
        <PageEmpty
          icon={IconSend}
          title={t("Aucun envoi pour l'instant", "No deliveries yet")}
        >
          {t(
            "Les notifications envoyées à vos appareils apparaissent ici.",
            "Notifications sent to your devices show up here.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {reach.data.deliveries.map((delivery, index) => (
            <Fragment key={delivery.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconSend />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{KIND[delivery.kind]}</ItemTitle>
                  <ItemDescription>
                    {CHANNEL[delivery.transport]} · {STATE[delivery.state]} ·{" "}
                    {new Date(delivery.createdAt).toLocaleString(intlLocale())}
                  </ItemDescription>
                  {delivery.error ? (
                    <ItemDescription className="line-clamp-none text-destructive">
                      {delivery.error}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
