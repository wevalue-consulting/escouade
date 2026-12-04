import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { OnboardingFrame } from "@/components/onboarding/onboarding-frame";

/**
 * In OpenBot Desktop on macOS the window can be dragged by onboarding's top strip.
 *
 * The Mac window's title bar is an overlay, so the page has to say where a press moves the window.
 * The desktop runs `OVERLAY_TITLE_BAR_PAGE` (desktop/src-tauri/src/main.rs) in OpenBot's page on
 * macOS only, and it marks those places `data-tauri-drag-region`. Onboarding has no sidebar, so
 * until its header was marked nothing on the page moved the window.
 *
 * The mark is bare, as the sidebar's is. Tauri's drag script (tauri 2.12, window/scripts/drag.js)
 * drags on a bare mark only when the press lands on the marked element itself, and never on a
 * button without a mark of its own. So the header's own strip drags, and Back and the steps inside
 * it stay buttons.
 *
 * Escouade dropped OpenBot Desktop, and with it the shell script this file used to read from
 * `main.rs` and run on the real frame. What is left to hold is the page's side: without that
 * script, as in every browser, nothing on onboarding is marked to drag.
 */

const DRAG = "data-tauri-drag-region";

beforeAll(() => GlobalRegistrator.register({ width: 1000, height: 800 }));
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.desktopTitlebar;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

function frame(index: number) {
  return (
    <OnboardingFrame
      demo={<p>The step's picture.</p>}
      index={index}
      intro={<h1>Connect your apps</h1>}
      onBack={() => {}}
      onPick={() => {}}
      primary={{ label: "Continue", onClick: () => {} }}
      reached={index}
      titles={["Welcome", "Connect your apps", "What should we call you?"]}
    />
  );
}

test("without the desktop's macOS script, as on Windows or in a browser, nothing drags", () => {
  const view = render(frame(1));
  expect(view.container.querySelectorAll(`[${DRAG}]`)).toHaveLength(0);
});
