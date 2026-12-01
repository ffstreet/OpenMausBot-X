// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PERSON_STOPPED_TURN_NAME } from "../../shared/client-cancel";
import { setLocale } from "@/lib/i18n";
import type { Action, Message } from "@/state/store";
import { ComposerTurnControls } from "./ComposerTurnControls";

const dispatch = vi.hoisted(() => vi.fn<(action: Action) => void>());
vi.mock("@/state/store-select", () => ({ useStoreDispatch: () => dispatch }));

it("replaces Stop with Continue and keeps a pending continuation from being sent twice", async () => {
  await setLocale("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onStop = vi.fn();
  const stopped: Message = {
    id: "stopped", at: 1, role: "bot", kind: "activity", canContinue: true, turnId: "first",
    tool: { name: PERSON_STOPPED_TURN_NAME, ok: true },
  };
  const show = (busy: boolean, messages: Message[]) => flushSync(() => root.render(createElement(ComposerTurnControls, {
    threadId: "chat", messages, showStop: busy, showContinue: !busy, onStop, compact: true,
    inSlot: busy, slot: { className: "" },
  })));
  try {
    show(true, []);
    host.querySelector<HTMLButtonElement>("[data-composer-stop]")?.click();
    expect(onStop).toHaveBeenCalledOnce();
    expect(host.querySelector("[data-composer-continue]")).toBeNull();

    show(false, [stopped]);
    const button = host.querySelector<HTMLButtonElement>("[data-composer-continue]")!;
    expect(button.textContent).toBe("Continue");
    expect(button.getAttribute("aria-label")).toBe("Continue this turn");
    flushSync(() => { button.click(); button.click(); });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);
    const action = dispatch.mock.calls[0]![0];
    if (action.type !== "continueStoppedTurn") throw new Error("expected Continue");
    expect(action).toMatchObject({ threadId: "chat", messageId: stopped.id });
    flushSync(() => action.onSettled(true));
    expect(button.disabled).toBe(true);

    show(true, [{ ...stopped, canContinue: false }]);
    expect(host.querySelector("[data-composer-continue]")).toBeNull();
    expect(host.querySelector("[data-composer-stop]")).toBeTruthy();
  } finally {
    root.unmount();
    host.remove();
  }
});
