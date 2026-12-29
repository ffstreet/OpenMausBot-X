// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ServerFederation } from "./ServerFederation";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/state/store", () => ({ api }));
vi.mock("@/state/store-select", () => ({ useStoreSelector: () => [{ id: "room", name: "Launch", memberIds: ["local"] }] }));

it("imports an offered bot and adds its qualified address to a room", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const peer = { key: "1234abcd", name: "Mac", automatic: false, online: true, shares: [], imports: [] as string[], offers: [{ id: "atlas", name: "Atlas", access: "limited" }] };
  api.mockImplementation(async (path, init) => {
    if (!init?.method) return { id: "local", name: "Linux", local: [], peers: [{ ...peer }] };
    const data = JSON.parse(init.body);
    if (path === "/api/bot-link/federation" && data.imported && data.peer === peer.key) peer.imports = [data.bot];
    return {};
  });
  try {
    await act(async () => root.render(createElement(ServerFederation)));
    const switches = container.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    expect(switches[0]?.getAttribute("aria-checked")).toBe("true");
    expect(switches[1]?.getAttribute("aria-checked")).toBe("false");
    await act(async () => switches[1]!.click());
    expect(api).toHaveBeenCalledWith("/api/bot-link/federation", { method: "PUT", body: JSON.stringify({ peer: peer.key, automatic: true }) });
    expect(container.textContent).toContain("Atlas");
    await act(async () => Array.from(container.querySelectorAll("button")).find(button => button.textContent === "Add bot")!.click());
    const room = container.querySelector("select")!;
    await act(async () => { room.value = "room"; room.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(api).toHaveBeenCalledWith("/api/groups/room", { method: "PATCH", body: JSON.stringify({ memberIds: ["local", "link-1234abcd-atlas"] }) });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the settings entry visible after a refusal and recovers on Refresh", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  api.mockRejectedValueOnce(new Error("403")).mockResolvedValueOnce({ id: "verified-id", name: "Mac", peers: [], local: [] });
  try {
    await act(async () => root.render(createElement(ServerFederation)));
    expect(container.textContent).toContain("Link your servers");
    expect(container.textContent).toContain("sole owner");
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("verified-id");
    expect(container.textContent).not.toContain("sole owner");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
