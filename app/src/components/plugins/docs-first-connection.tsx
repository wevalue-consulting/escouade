// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

export function firstDocsConnectionHint() {
  return t(
    `Si vous n'avez jamais utilisé Docs, ouvrez-le avec votre compte de travail, puis revenez dans ${PRODUCT} et cliquez sur « Connecter ».`,
    `If you haven't used Docs before, open it with your work account, then return to ${PRODUCT} and select “Connect”.`,
  );
}

export function OpenDocsLink({ origin }: { origin?: string }) {
  if (!origin) return null;
  return (
    <a
      className="whitespace-nowrap text-sm text-link underline underline-offset-4"
      href={origin}
      rel="noopener noreferrer"
      target="_blank"
    >
      {t("Ouvrir Docs", "Open Docs")}
      <span className="sr-only">{t(" (nouvel onglet)", " (new tab)")}</span>
    </a>
  );
}

export function DocsFirstConnection({ origin }: { origin?: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      {firstDocsConnectionHint()} <OpenDocsLink origin={origin} />
    </p>
  );
}
