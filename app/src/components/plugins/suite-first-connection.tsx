// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * Escouade (#1211, #1415) : les applications de La Suite numérique dont le compte n'existe qu'après
 * une première visite dans leur interface. Avant, la connexion échoue : les écrans de connexion
 * disent d'ouvrir l'application une fois avec son compte de travail, avec un lien vers l'instance.
 */
export type SuiteApp = "lasuite-docs" | "lasuite-drive";

/** L'application de La Suite que nomme cette clé, ou null pour toute autre application. */
export function suiteFirstVisit(key: string | undefined): SuiteApp | null {
  return key === "lasuite-docs" || key === "lasuite-drive" ? key : null;
}

/** L'origine de l'instance de cette application, telle que le serveur l'a rendue. */
export function suiteOrigin(
  app: SuiteApp,
  from: { docsOrigin?: string; driveOrigin?: string },
): string | undefined {
  return app === "lasuite-docs" ? from.docsOrigin : from.driveOrigin;
}

export function firstSuiteConnectionHint(app: SuiteApp) {
  return app === "lasuite-docs"
    ? t(
        `Si vous n'avez jamais utilisé Docs, ouvrez-le avec votre compte de travail, puis revenez dans ${PRODUCT} et cliquez sur « Connecter ».`,
        `If you haven't used Docs before, open it with your work account, then return to ${PRODUCT} and select “Connect”.`,
      )
    : t(
        `Si vous n'avez jamais utilisé Fichiers, ouvrez-le avec votre compte de travail, puis revenez dans ${PRODUCT} et cliquez sur « Connecter ».`,
        `If you haven't used Drive before, open it with your work account, then return to ${PRODUCT} and select “Connect”.`,
      );
}

/**
 * Le lien vers l'instance, dans un nouvel onglet. Partout le même nom pour la même application, et
 * un nom distinct pour Docs et pour Fichiers (Modern Web Guidance, accessibilité : un nom par
 * destination). Rien sans origine : le lien n'invente pas d'adresse.
 */
export function OpenSuiteLink({
  app,
  origin,
}: {
  app: SuiteApp;
  origin?: string;
}) {
  if (!origin) return null;
  return (
    <a
      className="whitespace-nowrap text-sm text-link underline underline-offset-4"
      href={origin}
      rel="noopener noreferrer"
      target="_blank"
    >
      {app === "lasuite-docs"
        ? t("Ouvrir Docs", "Open Docs")
        : t("Ouvrir Fichiers", "Open Drive")}
      <span className="sr-only">{t(" (nouvel onglet)", " (new tab)")}</span>
    </a>
  );
}

export function SuiteFirstConnection({
  app,
  origin,
}: {
  app: SuiteApp;
  origin?: string;
}) {
  return (
    <p className="text-sm text-muted-foreground">
      {firstSuiteConnectionHint(app)}{" "}
      <OpenSuiteLink app={app} origin={origin} />
    </p>
  );
}
