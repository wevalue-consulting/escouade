import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { SKINS } from "@/skins/registry";
import { settleReactWork } from "./settle-react-work";

/*
 * Bots appear as their orb where the active skin asks for it (`botLook: "orb"`). OpenBot's own look
 * does; a skin that has not opted in keeps the faces it was designed with.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAs(look: BotLook, avatar: ReactNode) {
  const queryClient = new QueryClient();
  // A duplicated Bot: a new id, the source's seed.
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge-copy", avatarSeed: "knowledge" },
  ] as never);
  return render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value={look}>{avatar}</BotLookProvider>
    </QueryClientProvider>,
  );
}

const avatars = {
  "a Bot's avatar": () => (
    <AbstractAvatar name="Knowledge" seed="knowledge" size={32} />
  ),
  "a conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge"]} size={32} />
  ),
  "a group conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge", "risk-analyst"]} size={32} />
  ),
};

describe.each(Object.entries(avatars))("%s", (_, Avatar) => {
  test.each(["orb", "face"] as const)(
    "est la tête du collègue IA quel que soit l'habillage (%s)",
    (look) => {
      const view = renderAs(look, <Avatar />);
      expect(view.container.querySelector("svg.colleague-face")).not.toBeNull();
    },
  );
});

test("OpenBot's own look opts in to orbs and the skins do not", () => {
  expect(SKINS.openbot.botLook).toBe("orb");
  for (const id of ["openduet", "opendots", "openmuse"] as const) {
    expect(SKINS[id].botLook ?? "face").toBe("face");
  }
});

test("un groupe montre deux têtes", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      participantIds={["knowledge", "risk-analyst", "release-notes"]}
      size={32}
    />,
  );
  expect(view.container.querySelectorAll("svg.colleague-face")).toHaveLength(2);
});

test("la tête d'une conversation vient de la graine du collègue IA, comme son avatar", () => {
  const color = (view: ReturnType<typeof render>) =>
    view.container
      .querySelector("svg.colleague-face")
      ?.getAttribute("data-look");
  const own = color(
    renderAs("orb", <AbstractAvatar name="Copy" seed="knowledge" size={32} />),
  );
  cleanup();
  const inSidebar = color(
    renderAs(
      "orb",
      <ChannelAvatar participantIds={["knowledge-copy"]} size={32} />,
    ),
  );
  expect(own).toBeTruthy();
  expect(inSidebar).toBe(own);
});

test("a busy conversation keeps its working badge as an orb", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar participantIds={["knowledge"]} size={32} typing />,
  );
  expect(view.getByText("Working…")).toBeTruthy();
});
