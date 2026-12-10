// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { CleDeFonctionNonRetenue } from "../../src/fonctions-non-retenues";

/**
 * Escouade (#206) : les variables de chaque fonction d'OpenBot non retenue, telles qu'un ancien
 * `.env` les écrivait, pour les tests de la porte (`sovereign-defaults.test.ts`) et le serveur complet
 * (`egress-non-retenu.integration.test.ts`).
 *
 * Les valeurs suffisent à construire chaque client si la porte les laissait passer : une clé, une
 * adresse vers le vrai service quand le client en a une, l'interrupteur à `on`. Toutes sont factices,
 * et le mot « factice » se cherche dans les avertissements, qui ne doivent jamais les citer.
 * `sovereign-defaults.test.ts` vérifie que chaque règle de la table de la porte a ici au moins une
 * variable.
 */
export const VARIABLES_PAR_FONCTION: Readonly<
  Record<CleDeFonctionNonRetenue, Readonly<Record<string, string>>>
> = {
  composio: {
    COMPOSIO_API_KEY: "cle-composio-factice",
    COMPOSIO_BASE_URL: "https://backend.composio.dev",
    COMPOSIO_SHOPIFY_CLIENT_ID: "client-shopify-factice",
    COMPOSIO_SHOPIFY_CLIENT_SECRET: "secret-shopify-factice",
    OPENBOT_BROKER_PROVIDER: "composio",
  },
  arcade: {
    ARCADE_API_KEY: "cle-arcade-factice",
    ARCADE_BASE_URL: "https://api.arcade.dev",
  },
  opentag: {
    OPENTAG_SHARED_SECRET:
      "secret-opentag-factice-de-plus-de-trente-deux-signes",
    OPENTAG_URL: "https://opentag.example.com",
    OPENTAG_BOT_ICON_URL_TEMPLATE: "https://avatars.example.com/{seed}.png",
    SLACK_CLIENT_ID: "client-slack-factice",
    SLACK_CLIENT_SECRET: "secret-slack-factice",
    SLACK_BOT_TOKEN: "jeton-slack-factice",
    SLACK_TEAM_ID: "equipe-slack-factice",
    SLACK_SIGNING_SECRET: "signature-slack-factice",
  },
  twilio: {
    TWILIO_ACCOUNT_SID: "compte-twilio-factice",
    TWILIO_AUTH_TOKEN: "jeton-twilio-factice",
    TWILIO_VERIFY_SERVICE_SID: "verification-twilio-factice",
    TWILIO_FROM_NUMBER: "+33600000000",
    DELIVERY_PUBLIC_URL: "https://rappels.example.com",
  },
  "inbound-email": {
    OPENBOT_INBOUND_EMAIL_DOMAIN: "courriel.example.com",
    OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS:
      "arn:aws:sns:eu-west-3:000000000000:escouade-factice",
  },
  voice: {
    VOICE_PROVIDER: "xai-realtime",
    VOICE_MODEL: "modele-voix-factice",
    VOICE_API_KEY: "cle-voix-factice",
    VOICE_NAME: "voix-factice",
  },
  "web-bot-auth": {
    WEB_BOT_AUTH: "on",
    WEB_BOT_AUTH_KEY: "cle-jwk-factice",
  },
  "personal-edition": { OPENBOT_EDITION: "personal" },
};

/** Les variables du bureau et du mobile, toujours retirées. */
export const VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES: Readonly<
  Record<string, string>
> = {
  OPENBOT_DESKTOP_HOST_TOKEN: "jeton-du-bureau-factice",
  CLAUDE_CODE_OAUTH_TOKEN: "jeton-d-abonnement-factice",
  CHATGPT_AUTH_FILE: "/run/openbot/auth-factice.json",
  OPENBOT_MODEL_OAUTH_FILE: "/run/openbot/oauth-factice.json",
  EXPO_PROJECT_ID: "0b6c3a0e-2a5e-4a4c-9d5a-2f3b8f0c1d2e",
  EXPO_ACCESS_TOKEN: "jeton-expo-factice",
  OPENBOT_EXPO_PUSH: "true",
};

/** Toutes les variables de toutes les fonctions non retenues, sans celles du bureau et du mobile. */
export function toutesLesVariablesNonRetenues(): Record<string, string> {
  return Object.assign({}, ...Object.values(VARIABLES_PAR_FONCTION));
}
