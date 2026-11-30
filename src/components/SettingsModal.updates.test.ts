import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { UpdaterState } from "@/lib/updater";

const fixture = vi.hoisted(() => ({ state: null as UpdaterState | null }));
vi.mock("@/lib/updater", () => ({ useUpdaterState: () => fixture.state }));
import { UpdatesRow } from "./AppSettingsRows";
import { UpdateChannelRows } from "./UpdateChannelsRows";

afterEach(() => vi.unstubAllGlobals());
function render(state: UpdaterState | null) {
  fixture.state = state;
  vi.stubGlobal("window", { ogb: { updater: { check: vi.fn(), install: vi.fn(), onState: vi.fn() } } });
  return renderToStaticMarkup(createElement(UpdatesRow));
}

it("says nothing about updates on a page the desktop app doesn't answer, such as another server's", () => {
  expect(render(null)).toBe("");
});

it("shows this app's update where the desktop app answers, with no Download step", () => {
  expect(render({ status: "idle" })).toContain("Check for updates");
  const downloading = render({ status: "downloading", version: "0.2.0", percent: 40 });
  expect(downloading).toContain("Downloading 40%");
  expect(downloading).toContain("disabled");
  const ready = render({ status: "downloaded", version: "0.2.0" });
  expect(ready).toContain("MausBot 0.2.0 is ready. Restart the app to apply it.");
  expect(ready).toContain("Restart and install");
  expect(render({ status: "downloaded", version: "0.2.0", installMode: "handoff" })).toContain("MausBot 0.2.0 is ready. Install it in a terminal.");
});

it("renders both fork and official update channels side by side", () => {
  const html = renderToStaticMarkup(createElement(UpdateChannelRows, {
    channels: [
      { id: "fork", repo: "ffstreet/OpenMausBot-x", track: "release", latest: "0.1.187-x2", available: true, releaseUrl: "https://github.com/ffstreet/OpenMausBot-x/releases/tag/v0.1.187-x2" },
      { id: "official", repo: "milind-soni/OpenMausBot", track: "newest", latest: "0.1.187", available: false, releaseUrl: "https://github.com/milind-soni/OpenMausBot/releases/tag/v0.1.187" },
    ],
  }));
  expect(html).toContain("My release channel");
  expect(html).toContain("ffstreet/OpenMausBot-x · Version 0.1.187-x2 available");
  expect(html).toContain("Official channel");
  expect(html).toContain("milind-soni/OpenMausBot · Up to date (v0.1.187)");
});
