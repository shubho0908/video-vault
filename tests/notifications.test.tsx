// @vitest-environment jsdom
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions", () => ({
  createFolderAction: vi.fn(),
  deletePlaylistAction: vi.fn(),
  placeEntryAction: vi.fn(),
  renameFolderAction: vi.fn(),
}));

import { Notifications } from "@/components/finder/notifications";
import { notify } from "@/components/finder/notify";

let root: Root;
let host: HTMLDivElement;
// React derives onPointerEnter/Leave from over/out events.
const pointer = (type: string) => Object.assign(new MouseEvent(type, { bubbles: true, relatedTarget: type === "pointerover" ? document.body : null }), { pointerType: "mouse" });
const banners = () => [...document.querySelectorAll<HTMLElement>(".fx-nb")];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  notify.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(Notifications, { placement: "corner" })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  notify.clear();
  vi.useRealTimers();
});

describe("notification store", () => {
  it("collapses identical back-to-back notifications and caps the stack", () => {
    notify.error("Same", "body");
    notify.error("Same", "body");
    expect(notify.get()).toHaveLength(1);
    for (let i = 0; i < 6; i++) notify.info(`n${i}`);
    expect(notify.get().map(n => n.title)).toEqual(["n2", "n3", "n4", "n5"]);
  });
});

describe("macOS-style banners", () => {
  it("shows newest first with the right semantics", () => {
    act(() => void notify.success("Folder Created", "“Docs” was added to your library."));
    act(() => void notify.error("Couldn’t Create Entry", "A topic is required."));
    const [first, second] = banners();
    expect(first.getAttribute("role")).toBe("alert");
    expect(first.textContent).toContain("Couldn’t Create Entry");
    expect(second.getAttribute("role")).toBe("status");
    expect(second.textContent).toContain("was added to your library");
  });

  it("auto-dismisses success after 5s but keeps errors longer", () => {
    act(() => void notify.success("Done"));
    act(() => void notify.error("Failed"));
    act(() => void vi.advanceTimersByTime(5100));
    expect(banners().map(b => b.textContent)).toEqual([expect.stringContaining("Failed")]);
    act(() => void vi.advanceTimersByTime(3200));
    expect(banners()).toHaveLength(0);
  });

  it("pauses while hovered and resumes afterwards", () => {
    act(() => void notify.success("Hold me"));
    const el = () => banners()[0];
    act(() => void vi.advanceTimersByTime(4000));
    act(() => void el().dispatchEvent(pointer("pointerover")));
    act(() => void vi.advanceTimersByTime(20000));
    expect(banners()).toHaveLength(1);
    act(() => void el().dispatchEvent(pointer("pointerout")));
    act(() => void vi.advanceTimersByTime(1600));
    expect(banners()).toHaveLength(0);
  });

  it("dismisses from the close button and by clicking the banner", () => {
    act(() => void notify.info("One"));
    act(() => void notify.info("Two"));
    act(() => void document.querySelector<HTMLButtonElement>(".fx-nb-x")!.click());
    act(() => void vi.advanceTimersByTime(10));
    expect(banners()).toHaveLength(1);
    act(() => void banners()[0].click());
    act(() => void vi.advanceTimersByTime(10));
    expect(banners()).toHaveLength(0);
  });
});
