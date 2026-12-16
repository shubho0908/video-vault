// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/link", () => ({ default: "a" }));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("@/app/actions", () => ({
  createFolderAction: vi.fn(),
  deletePlaylistAction: vi.fn(),
  placeEntryAction: vi.fn(),
  renameFolderAction: vi.fn(),
}));
vi.mock("@/components/finder/wall-layer", () => ({ WallLayer: () => null }));

import { MacDesktop } from "@/components/finder/mac-desktop";
import { Dock, useWindowManager } from "@/components/finder/windows";
import type { useLibrary } from "@/components/finder/library";

let root: Root;
let container: HTMLDivElement;
let frames: Map<number, FrameRequestCallback>;
let frameId: number;
const renameFolder = vi.fn();
const place = vi.fn();
const data = {
  entries: [
    { id: "entry", title: "Video", topic: "React", youtubeId: "dQw4w9WgXcQ" },
  ],
  folders: [{ id: "folder", name: "One" }],
  memberships: [],
};

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  frames = new Map();
  frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.set(++frameId, cb);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  Element.prototype.animate = vi.fn(() => ({
    finished: Promise.resolve(),
  })) as unknown as typeof Element.prototype.animate;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function button(label: string) {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`
  )!;
}
function key(target: HTMLElement, key: string, ctrlKey = false) {
  const event = new KeyboardEvent("keydown", {
    key,
    ctrlKey,
    bubbles: true,
    cancelable: true,
  });
  act(() => target.dispatchEvent(event));
  return event;
}
function mountDesktop() {
  const lib = {
    data,
    entriesIn: () => data.entries,
    renameFolder,
    createFolder: vi.fn(),
    deleteFolder: vi.fn(),
    place,
    folderParam: (loc: string) => (loc === "all" || loc === "unfiled" ? null : loc),
    pendingFolder: () => false,
    folderServerId: vi.fn(),
    error: null,
    clearError: vi.fn(),
  } as unknown as ReturnType<typeof useLibrary>;
  act(() => root.render(createElement(MacDesktop, { lib, userName: "Owner" })));
  act(() => button("Finder").click());
}

it.each(["icons", "list"])(
  "opens focused entries with the keyboard in %s view",
  view => {
    mountDesktop();
    if (view === "list") act(() => button("as List").click());
    const items = container.querySelectorAll<HTMLElement>(
      view === "list" ? ".fx-list tbody tr" : ".fx-grid [role=option]"
    );
    const entry = items[1];
    act(() => entry.focus());
    expect(entry.getAttribute("aria-selected")).toBe("true");
    key(entry, "ArrowDown", true);
    key(entry, "Enter");
    expect(push.mock.calls).toEqual([["/entries/entry"], ["/entries/entry"]]);
    expect(
      container
        .querySelector('a[href="/entries/new"]')!
        .getAttribute("aria-label")
    ).toBe("New Entry");
  }
);

it("leaves toolbar Enter and Space actions intact after selecting an entry", () => {
  mountDesktop();
  const entry = container.querySelectorAll<HTMLElement>(
    ".fx-grid [role=option]"
  )[1];
  act(() => entry.focus());
  const toolbar = button("as List");
  act(() => toolbar.focus());
  expect(key(toolbar, "Enter").defaultPrevented).toBe(false);
  expect(key(toolbar, " ").defaultPrevented).toBe(false);
  expect(push).not.toHaveBeenCalled();
  act(() => toolbar.click());
  expect(container.querySelector(".fx-list")).not.toBeNull();
});

it("renames a folder from its focused list row", () => {
  mountDesktop();
  act(() => button("as List").click());
  const folder = container.querySelector<HTMLElement>(".fx-list tbody tr")!;
  act(() => folder.focus());
  key(folder, "Enter");
  const input = container.querySelector<HTMLInputElement>(
    '[aria-label="Rename folder"]'
  )!;
  expect(document.activeElement).toBe(input);
  input.value = "Renamed";
  key(input, "Enter");
  expect(renameFolder).toHaveBeenCalledWith("folder", "Renamed");
});

it("stops Dock frames when settled and resumes on pointer movement", () => {
  function Probe() {
    return createElement(Dock, { wm: useWindowManager() });
  }
  act(() => root.render(createElement(Probe)));
  const dock = container.querySelector<HTMLElement>(".fx-dock")!;
  const pointer = (type: string, clientX: number) =>
    act(() =>
      dock.dispatchEvent(new MouseEvent(type, { clientX, bubbles: true }))
    );
  const settle = () => {
    for (let i = 1; i <= 120 && frames.size; i++)
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach(cb => cb(i * 16));
      });
    expect(frames.size).toBe(0);
  };
  pointer("pointerover", 40);
  expect(frames.size).toBe(1);
  settle();
  pointer("pointermove", 120);
  expect(frames.size).toBe(1);
  settle();
  pointer("pointerout", 120);
  settle();
  expect(container.querySelector<HTMLElement>("[data-di]")!.style.width).toBe(
    "54px"
  );
});

it("creates new entries in the folder being viewed and at the root otherwise", () => {
  mountDesktop();
  const link = () => container.querySelector<HTMLAnchorElement>('a[aria-label="New Entry"]')!;
  expect(link().getAttribute("href")).toBe("/entries/new");
  key(document.body, "n", true);
  expect(push).toHaveBeenLastCalledWith("/entries/new");

  const folder = [...container.querySelectorAll<HTMLElement>(".fx-item")].find(el => el.textContent === "One" && el.querySelector(".ic svg"))!;
  act(() => void folder.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(link().getAttribute("href")).toBe("/entries/new?folder=folder");
  key(document.body, "n", true);
  expect(push).toHaveBeenLastCalledWith("/entries/new?folder=folder");
});

const DRAG = "application/x-vault-entry";
function dropOn(target: Element, { id = "entry", types = [DRAG], altKey = false } = {}) {
  const make = (type: string) => {
    const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown; altKey: boolean };
    e.dataTransfer = { types, getData: (t: string) => (t === DRAG ? id : ""), dropEffect: "none" };
    e.altKey = altKey;
    return e;
  };
  act(() => {
    for (const type of ["dragenter", "dragover"]) target.dispatchEvent(make(type));
  });
  const over = target.getAttribute("data-drop");
  act(() => void target.dispatchEvent(make("drop")));
  return { over, after: target.getAttribute("data-drop") };
}

it("accepts an entry dropped on a desktop folder icon, a sidebar folder and a list-view folder row", () => {
  mountDesktop();
  const icon = [...container.querySelectorAll(".fx-deskicons .fx-item")].find(el => el.textContent === "One")!;
  expect(dropOn(icon)).toEqual({ over: "true", after: null });
  expect(place).toHaveBeenLastCalledWith("entry", null, "folder");

  const side = [...container.querySelectorAll(".fx-side-row")].find(el => el.textContent === "One")!;
  dropOn(side);
  expect(place).toHaveBeenCalledTimes(2);

  act(() => button("as List").click());
  const row = [...container.querySelectorAll(".fx-list tbody tr")].find(el => el.textContent?.startsWith("One"))!;
  dropOn(row, { altKey: true });
  expect(place).toHaveBeenCalledTimes(3);
});

it("ignores drags that are not vault entries (e.g. files from the OS) and never highlights for them", () => {
  mountDesktop();
  const icon = [...container.querySelectorAll(".fx-deskicons .fx-item")].find(el => el.textContent === "One")!;
  expect(dropOn(icon, { types: ["Files"] })).toEqual({ over: null, after: null });
  expect(place).not.toHaveBeenCalled();
});

it("does not send a request when dropping an entry on the folder it is already in", () => {
  data.memberships = [{ playlistId: "folder", entryId: "entry" }] as never;
  try {
    mountDesktop();
    const icon = [...container.querySelectorAll(".fx-deskicons .fx-item")].find(el => el.textContent === "One")!;
    dropOn(icon);
    expect(place).not.toHaveBeenCalled();
  } finally {
    data.memberships = [];
  }
});
