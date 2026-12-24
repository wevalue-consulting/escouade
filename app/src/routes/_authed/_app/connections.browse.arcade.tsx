import { createFileRoute } from "@tanstack/react-router";
import { BrokerDirectoryPage } from "@/components/manage/broker-directory-page";
import { personalOnly } from "@/lib/edition-guard";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/_app/connections/browse/arcade")(
  {
    staticData: { titre: { ecran: () => t("Applications", "Apps") } },
    beforeLoad: personalOnly("/connections"),
    component: () => <BrokerDirectoryPage provider="arcade" />,
  },
);
