import "./lib/icones";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { watchGristApprovals } from "./lib/approvals";
import { watchSession } from "./lib/auth/session-watch";
import { queryClient } from "./query-client";
import { router } from "./router";
import "@copilotkit/react-core/v2/styles.css";
import "./styles.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("OpenBot could not find the application root element.");
}

const root = createRoot(rootElement);
watchGristApprovals(queryClient);
watchSession(queryClient, () => {
  // La navigation peut attendre le réseau. Retirer tout de suite la vue
  // de l'ancien compte, y compris les brouillons et les volets ouverts.
  try {
    root.unmount();
  } finally {
    window.location.replace("/sign");
  }
});
root.render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>
  </StrictMode>,
);
