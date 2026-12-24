// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import "./english-locale.fixture-setup";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ColleagueRow } from "@/components/app-sidebar/colleague-row";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { useDraftGuard } from "@/components/channels/composer/use-draft-guard";
import { PageRows } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { StepIntro } from "@/components/onboarding/onboarding-frame";
import {
  type OnboardingStep,
  OnboardingWizard,
} from "@/components/onboarding/onboarding-wizard";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sidebar,
  SidebarContent,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Toaster, toast } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { listenBeforeRouter } from "@/lib/draft-navigation";
import { followScreenChanges } from "@/lib/screen-focus";
import { screenPassage } from "@/lib/screen-passage";

/**
 * Escouade (#536) : le cadre de l'application, sa barre latérale et trois écrans, pour que
 * `mouvement-signature-navigateur.test.tsx` y passe d'un écran à l'autre, y envoie un message et y
 * reçoive une réponse dans Chromium. Le routeur reçoit l'option de l'application (`screenPassage`).
 *
 * Écrans : une liste (`/`), une conversation (`/conversation`), une autre liste (`/reglages`), et,
 * hors du cadre, un accueil en trois étapes (`/accueil`). Chaque liste a un filtre, un paramètre de
 * l'adresse, dans son en-tête.
 *
 * Escouade (#832) : le routeur suit aussi les changements d'écran comme celui de l'application
 * (`followScreenChanges`), pour que le test y suive le focus d'un écran à l'autre. Au bas de la barre, la
 * vraie ligne d'un collègue IA, avec son menu ; et, à l'adresse où il mène, un écran qui dessine son `h1`
 * lui-même, sans `PageShell`, comme l'accueil (#976). Le vrai profil, lui, a `PageShell`.
 */
declare global {
  interface Window {
    /** La personne envoie un message. */
    envoyer: (text: string) => void;
    /** Le collègue IA répond, d'un coup ou en cours (`busy`). */
    repondre: (text: string, busy: boolean) => void;
    /** Un paramètre de l'adresse, sans changer d'écran. */
    parametre: (value: string) => Promise<void>;
    /** Les données relues, sans changer d'écran. */
    relire: () => Promise<void>;
    /** La liste à l'écran change d'ordre : React déplace ses lignes, sans les remonter. */
    reordonner: () => void;
    /** Une navigation du routeur, sans geste de la souris. */
    aller: (to: string) => Promise<void>;
    /** Un avis, dans la pile du coin de l'écran. */
    avis: (title: string) => void;
  }
}

const HISTOIRE: Message[] = [
  { id: "u0", role: "user", content: "A question about the numbers" },
  {
    id: "a0",
    role: "assistant",
    content:
      "## Summary\n\nThree things stand out:\n\n- Signups rose\n- Churn held flat\n\n```sql\nselect 1;\n```",
  },
];

function Conversation() {
  const [messages, setMessages] = useState<Message[]>(HISTOIRE);
  const [busy, setBusy] = useState(false);
  window.envoyer = (text) => {
    setMessages((before) => [
      ...before,
      { id: `u${before.length + 1}`, role: "user", content: text },
    ]);
    setBusy(true);
  };
  window.repondre = (text, stillGoing) => {
    setMessages((before) => {
      const last = before.at(-1);
      const id = last?.role === "assistant" ? last.id : `a${before.length + 1}`;
      return [
        ...before.filter((message) => message.id !== id),
        { id, role: "assistant", content: text },
      ];
    });
    setBusy(stillGoing);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatTranscript busy={busy} messages={messages} restoring={false} />
      <div className="flex justify-end p-4">
        <Button
          onClick={() => window.envoyer("And the reminder letter?")}
          type="button"
        >
          Send
        </Button>
      </div>
    </div>
  );
}

/** Les douze lignes d'une liste, numérotées de 1 à 12. */
const LIGNES = Array.from({ length: 12 }, (_, at) => at + 1);

function Liste({ title, prefix }: { title: string; prefix: string }) {
  const [order, setOrder] = useState(LIGNES);
  window.reordonner = () => setOrder((before) => [...before].reverse());
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <PageShell
        action={
          <Button
            onClick={() => void window.parametre("week")}
            size="sm"
            type="button"
            variant="outline"
          >
            This week
          </Button>
        }
        description="A list of rows."
        title={title}
      >
        <PageRows>
          {order.map((number, at) => (
            <StaggerItem index={at} key={`${prefix}${number}`}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{`${title} ${number}`}</ItemTitle>
                  <ItemDescription>What this row is about.</ItemDescription>
                </ItemContent>
              </Item>
            </StaggerItem>
          ))}
        </PageRows>
      </PageShell>
    </div>
  );
}

function Cadre() {
  return (
    <SidebarShell className="h-svh overflow-hidden" name="app" width="300px">
      <Sidebar>
        <SidebarContent>
          <SidebarMenu>
            {(
              [
                ["/", "Bots"],
                ["/conversation", "Conversation"],
                ["/reglages", "Settings"],
              ] as const
            ).map(([to, label]) => (
              <SidebarMenuItem key={to}>
                <SidebarMenuButton
                  render={
                    <Link
                      activeOptions={{ exact: true }}
                      // Les chemins de ce banc, pas ceux de l'application que connaissent ses types.
                      to={to as "/"}
                    />
                  }
                >
                  {label}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
          {/* Un menu qui s'ouvre au-dessus de la page : le passage ne doit pas le cacher. */}
          <Popover>
            <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
              Filters
            </PopoverTrigger>
            <PopoverContent side="right">
              <PopoverTitle>Shown rows</PopoverTitle>
              <PopoverDescription>
                Only the rows that changed this week.
              </PopoverDescription>
            </PopoverContent>
          </Popover>
          <ColleagueRow
            emphasis="thread"
            open={false}
            row={{
              agentId: "nora",
              name: "Nora",
              active: true,
              assigned: false,
              pinned: false,
              currentChannelId: null,
              title: null,
              lastMessageAt: null,
              unread: [],
              waiting: false,
              working: false,
            }}
          />
        </SidebarContent>
      </Sidebar>
      <SidebarInset className="min-h-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  );
}

const ETAPES: OnboardingStep[] = [
  {
    id: "un",
    title: "Welcome to the team",
    intro: () => (
      <StepIntro>
        Your colleagues read, sort and draft for you, and ask before they act.
      </StepIntro>
    ),
    demo: () => <p>The first step's picture.</p>,
  },
  {
    id: "deux",
    title: "What should we call you?",
    intro: () => (
      <StepIntro>
        Your colleagues use this name when they write to you.
      </StepIntro>
    ),
    demo: () => <p>The second step's picture.</p>,
  },
  {
    id: "trois",
    title: "Meet your colleagues",
    intro: () => <StepIntro>Three of them are ready to start.</StepIntro>,
    demo: () => <p>The third step's picture.</p>,
  },
];

function Brouillon() {
  const [text, setText] = useState("");
  useDraftGuard(text.length > 0);
  return (
    <input
      aria-label="Draft"
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

const root = createRootRoute({ component: Outlet });
const cadre = createRoute({
  getParentRoute: () => root,
  id: "cadre",
  component: Cadre,
});
const routeTree = root.addChildren([
  createRoute({
    getParentRoute: () => root,
    path: "/brouillon",
    component: Brouillon,
  }),
  cadre.addChildren([
    createRoute({
      getParentRoute: () => cadre,
      path: "/",
      component: () => <Liste prefix="b" title="Bots" />,
    }),
    createRoute({
      getParentRoute: () => cadre,
      path: "/conversation",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => cadre,
      path: "/reglages",
      component: () => <Liste prefix="s" title="Settings" />,
    }),
    createRoute({
      getParentRoute: () => cadre,
      path: "/bots/$agentId",
      component: () => (
        <div>
          <h1 className="font-semibold text-2xl">Nora's profile</h1>
          <Button type="button">Write to Nora</Button>
        </div>
      ),
    }),
  ]),
  // L'accueil : ses étapes changent dans la page, sans changer d'écran.
  createRoute({
    getParentRoute: () => root,
    path: "/accueil",
    component: () => <OnboardingWizard steps={ETAPES} />,
  }),
]);

listenBeforeRouter();
const router = createRouter({
  routeTree,
  defaultViewTransition: screenPassage(),
});
followScreenChanges(router);
window.parametre = (value) =>
  router.navigate({ to: ".", search: { filtre: value } } as never);
window.relire = () => router.invalidate();
window.aller = (to) => router.navigate({ to } as never);
window.avis = (title) => {
  toast.add({ title, timeout: 0 });
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const element = document.getElementById("root");
if (element) {
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router} />
          <Toaster />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
