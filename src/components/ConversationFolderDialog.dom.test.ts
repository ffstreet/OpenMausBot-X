import { act, createElement } from "react";
import { Window } from "happy-dom";
import { expect, it, vi } from "vitest";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@/state/store", () => ({ api }));

import { ConversationFolderDialog } from "./ConversationFolderDialog";

it("shows the current folder, keeps a rejected change editable, and closes on save", async () => {
  const dom = new Window();
  vi.stubGlobal("window", dom);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("HTMLElement", dom.HTMLElement);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn();
  const endpoint = "/api/groups/room/tasks/thread";
  api.mockRejectedValueOnce(new Error("Folder unavailable")).mockResolvedValueOnce({});

  try {
    await act(async () => root.render(createElement(ConversationFolderDialog, { endpoint, current: "/old", pending: "/new", onClose })));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const input = dialog.querySelector("input")!;
    const form = dialog.querySelector("form")!;
    expect(dialog.textContent).toContain("/old");
    expect(input.value).toBe("/new");
    expect(document.activeElement).toBe(input);

    const save = () => act(async () => { form.dispatchEvent(new dom.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
    await save();
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Folder unavailable");
    expect(onClose).not.toHaveBeenCalled();

    await save();
    expect(api).toHaveBeenLastCalledWith(endpoint, { method: "PATCH", body: '{"cwd":"/new"}' });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await dom.happyDOM.close();
    vi.unstubAllGlobals();
  }
});
