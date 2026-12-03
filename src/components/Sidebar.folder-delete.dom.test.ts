// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { initialState, type Action, type Bot } from "@/state/store";
import { BotThreadList, botRowProps } from "./Sidebar";

const dispatch = vi.hoisted(() => vi.fn<(action: Action) => void>());
vi.mock("@/state/store-select", async (original) => ({
  ...await original<typeof import("@/state/store-select")>(),
  useStoreDispatch: () => dispatch,
}));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({}) }));
vi.mock("@/lib/interface-mode", async (original) => ({
  ...await original<typeof import("@/lib/interface-mode")>(),
  useAdvancedMode: () => true,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("confirms a delete from the folder menu and lets the user retry after a save error", async () => {
  const bot: Bot = {
    id: "maus", threadId: "current", name: "Maus", title: "", description: "", notifications: true,
    color: "green", unread: false, messages: [], modelSelection: { instanceId: "fake", model: "test" },
    projects: [{ id: "mail", name: "Email" }],
    tasks: [{ threadId: "current", title: "Inbox", projectId: "mail", createdAt: 1 }],
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string, scope: ParentNode = document) => {
    const match = [...scope.querySelectorAll("button")].find((element) =>
      element.getAttribute("aria-label") === label || element.textContent === label);
    expect(match, label).toBeDefined();
    return match!;
  };
  const click = async (element: HTMLButtonElement) => act(async () => { element.click(); });
  const openDelete = async () => {
    await click(button("Actions for Email folder"));
    await click(button("Delete folder…", document.querySelector('[role="menu"]')!));
    return document.querySelector('[role="dialog"]')!;
  };

  try {
    await act(async () => {
      root.render(createElement(BotThreadList, { ...botRowProps(initialState, dispatch, bot, { density: "comfortable", query: "", onMenu: vi.fn() }), selected: true }));
    });
    const cancelled = await openDelete();
    const cancel = button("Cancel", cancelled);
    expect(document.activeElement).toBe(cancel);
    await click(cancel);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();

    const dialog = await openDelete();
    const confirm = button("Delete folder, keep threads", dialog);
    await click(confirm);
    expect(confirm.disabled).toBe(true);
    const action = dispatch.mock.lastCall?.[0];
    expect(action).toMatchObject({ type: "deleteProject", botId: bot.id, projectId: "mail" });
    if (action?.type !== "deleteProject") throw new Error("Expected a folder deletion");
    await act(async () => { action.onError?.("Couldn't save the folder deletion."); });
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Couldn't save the folder deletion.");
    expect(confirm.disabled).toBe(false);
    await click(confirm);
    const retry = dispatch.mock.lastCall?.[0];
    if (retry?.type !== "deleteProject") throw new Error("Expected a retry");
    expect(dispatch).toHaveBeenCalledTimes(2);
    await act(async () => { retry.onDeleted?.(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
