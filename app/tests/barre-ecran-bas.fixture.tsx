// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./english-locale.fixture-setup";
import { createRoot } from "react-dom/client";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarProvider,
} from "@/components/ui/sidebar";

/**
 * Escouade (#2054) : la barre de gauche, avec un haut, une liste de vingt lignes et un menu du bas aux
 * hauteurs de l'application, pour `update-banner-layout.test.tsx`.
 */
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <SidebarProvider>
      <Sidebar variant="inset">
        <SidebarHeader>
          <div style={{ height: 32 }} />
        </SidebarHeader>
        <SidebarContent>
          {Array.from({ length: 20 }, (_, rang) => `Conversation ${rang}`).map(
            (nom) => (
              <div key={nom} style={{ height: 53, flexShrink: 0 }}>
                {nom}
              </div>
            ),
          )}
        </SidebarContent>
        <SidebarFooter>
          <div style={{ height: 196 }}>Menu</div>
        </SidebarFooter>
      </Sidebar>
      <SidebarToggle />
    </SidebarProvider>,
  );
