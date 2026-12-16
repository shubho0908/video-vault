// @vitest-environment jsdom
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions", () => ({
  createFolderAction: vi.fn(),
  deletePlaylistAction: vi.fn(),
  placeEntryAction: vi.fn(),
  renameFolderAction: vi.fn(),
}));

import { bus } from "@/components/finder/lib-bus";
import { notify } from "@/components/finder/notify";
import { newEntryHref, useLibrary, type LibraryData } from "@/components/finder/library";

const initial: LibraryData = {
  entries: [
    { id: "a", title: "A", topic: "t", youtubeId: "ya" },
    { id: "b", title: "B", topic: "t", youtubeId: "yb" },
  ],
  folders: [
    { id: "f1", name: "One" },
    { id: "f2", name: "Two" },
  ],
  memberships: [{ playlistId: "f1", entryId: "a" }],
};

function mount(commands: Parameters<typeof useLibrary>[1]) {
  let lib!: ReturnType<typeof useLibrary>;
  const Probe = () => ((lib = useLibrary(initial, commands)), null);
  const root = createRoot(document.createElement("div"));
  act(() => root.render(createElement(Probe)));
  return () => lib;
}
const ok = async () => ({ ok: true });
afterEach(() => bus.get().added.forEach(e => bus.drop(e.id)));

describe("optimistic folder creation", () => {
  it("shows the folder immediately, confirms with a success notification", async () => {
    notify.clear();
    let resolve!: (v: { ok: boolean; id: string }) => void;
    const create = vi.fn(() => new Promise<{ ok: boolean; id: string }>(r => (resolve = r)));
    const get = mount({ create, rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    await act(async () => void get().createFolder("Algorithms"));
    expect(get().data.folders.map(f => f.name)).toContain("Algorithms");
    expect(notify.get()).toHaveLength(0);
    await act(async () => resolve({ ok: true, id: "real" }));
    expect(get().data.folders.map(f => f.name)).toContain("Algorithms");
    expect(notify.get().map(n => [n.kind, n.title])).toEqual([["success", "Folder Created"]]);
  });

  it("rolls the folder back and notifies when the server rejects it", async () => {
    notify.clear();
    const create = vi.fn(async () => ({ ok: false, id: undefined, error: "A playlist with that name already exists." }));
    const get = mount({ create, rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    await act(async () => void get().createFolder("Dup"));
    expect(get().data.folders.map(f => f.name)).toEqual(["One", "Two"]);
    expect(notify.get().map(n => [n.kind, n.title, n.body])).toEqual([["error", "Couldn’t Create Folder", "A playlist with that name already exists."]]);
  });

  it("drops follow-up actions on a folder that failed to create without a second banner", async () => {
    notify.clear();
    const create = vi.fn(async () => ({ ok: false, id: undefined, error: "nope" }));
    const rename = vi.fn();
    const place = vi.fn();
    const get = mount({ create, rename, remove: vi.fn(), place });
    let tmp = "";
    await act(async () => void (tmp = await get().createFolder("Dup")));
    await act(async () => get().renameFolder(tmp, "Renamed"));
    await act(async () => get().place("a", null, tmp));
    expect(rename).not.toHaveBeenCalled();
    expect(place).not.toHaveBeenCalled();
    expect(get().data.folders.map(f => f.name)).toEqual(["One", "Two"]);
    expect(get().entriesIn("unfiled").map(e => e.id)).toEqual(["b"]);
    expect(notify.get().map(n => n.title)).toEqual(["Couldn’t Create Folder"]);
  });

  it("names an untitled folder generically in the success banner", async () => {
    notify.clear();
    const get = mount({ create: vi.fn(async () => ({ ok: true, id: "r" })), rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    await act(async () => void get().createFolder("untitled folder"));
    expect(notify.get()[0].body).toBe("A new folder was added to your library.");
  });

  it("rolls back a failed move and reports it", async () => {
    notify.clear();
    const place = vi.fn(async () => ({ ok: false, error: "nope" }));
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place });
    await act(async () => get().place("b", null, "f1"));
    expect(get().data.memberships).toEqual(initial.memberships);
    expect(notify.get().map(n => n.title)).toEqual(["Couldn’t Move Video"]);
  });
});

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => (resolve = r));
  return { promise, resolve };
};
const cmds = (place: ReturnType<typeof vi.fn>) => ({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place: place as never });

describe("moving an entry that was just created, before the dashboard refresh lands", () => {
  it("moving it to another folder removes it from the folder it was created in", async () => {
    const gate = deferred<{ ok: boolean }>();
    const place = vi.fn(() => gate.promise);
    const get = mount(cmds(place));
    act(() => bus.add({ id: "new1", title: "N", topic: "t", youtubeId: "yn", folderId: "f1" }));
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a", "new1"]);
    await act(async () => get().place("new1", "f1", "f2"));
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["new1"]);
    await act(async () => gate.resolve({ ok: true }));
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["new1"]);
    expect(get().data.entries.filter(e => e.id === "new1")).toHaveLength(1);
    expect(place).toHaveBeenCalledWith({ entryId: "new1", fromIds: ["f1"], toId: "f2" });
    act(() => bus.drop("new1"));
  });

  it("Remove from Folder leaves it unfiled, during and after the request", async () => {
    const gate = deferred<{ ok: boolean }>();
    const get = mount(cmds(vi.fn(() => gate.promise)));
    act(() => bus.add({ id: "new2", title: "N", topic: "t", youtubeId: "yn", folderId: "f2" }));
    await act(async () => get().place("new2", "f2", null));
    expect(get().entriesIn("unfiled").map(e => e.id)).toEqual(["b", "new2"]);
    await act(async () => gate.resolve({ ok: true }));
    expect(get().entriesIn("unfiled").map(e => e.id)).toEqual(["b", "new2"]);
    expect(get().entriesIn("f2")).toEqual([]);
    act(() => bus.drop("new2"));
  });

  it("a failed move restores the original folder", async () => {
    notify.clear();
    const get = mount(cmds(vi.fn(async () => ({ ok: false, error: "rejected for new3" }))));
    act(() => bus.add({ id: "new3", title: "N", topic: "t", youtubeId: "yn", folderId: "f1" }));
    await act(async () => get().place("new3", "f1", "f2"));
    expect(get().entriesIn("f1").map(e => e.id)).toContain("new3");
    expect(get().entriesIn("f2")).toEqual([]);
    expect(notify.get().map(n => n.title)).toEqual(["Couldn’t Move Video"]);
    act(() => bus.drop("new3"));
  });

  it("an entry still being saved can be moved: the server call waits and uses the saved id", async () => {
    const save = deferred<string | null>();
    const place = vi.fn(ok);
    const get = mount(cmds(place));
    act(() => bus.add({ id: "tmp-e-x", title: "N", topic: "t", youtubeId: "yn", folderId: "f1" }, save.promise));
    await act(async () => get().place("tmp-e-x", "f1", "f2"));
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["tmp-e-x"]);
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
    expect(place).not.toHaveBeenCalled();
    await act(async () => (bus.settle("tmp-e-x", "real-9"), save.resolve("real-9")));
    expect(place).toHaveBeenCalledWith({ entryId: "real-9", fromIds: ["f1"], toId: "f2" });
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["real-9"]);
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
    expect(get().data.entries.filter(e => e.title === "N")).toHaveLength(1);
    act(() => bus.drop("real-9"));
  });

  it("if the save fails there is nothing to move: no server call and no extra banner", async () => {
    notify.clear();
    const save = deferred<string | null>();
    const place = vi.fn(ok);
    const get = mount(cmds(place));
    act(() => bus.add({ id: "tmp-e-y", title: "N", topic: "t", youtubeId: "yn", folderId: "f1" }, save.promise));
    await act(async () => get().place("tmp-e-y", "f1", "f2"));
    await act(async () => (bus.drop("tmp-e-y"), save.resolve(null)));
    expect(place).not.toHaveBeenCalled();
    expect(notify.get()).toHaveLength(0);
    expect(get().data.entries.map(e => e.id)).toEqual(["a", "b"]);
    expect(get().data.memberships).toEqual(initial.memberships);
  });

  it("sends moves to the server strictly in the order they were made", async () => {
    const gates = [deferred<{ ok: boolean }>(), deferred<{ ok: boolean }>()];
    const calls: string[] = [];
    const place = vi.fn((input: { toId: string | null; fromIds: string[] }) => {
      calls.push(String(input.toId));
      return gates[calls.length - 1].promise;
    });
    const get = mount(cmds(place));
    await act(async () => get().place("b", null, "f1"));
    await act(async () => get().place("b", "f1", "f2"));
    expect(calls).toEqual(["f1"]);
    await act(async () => gates[0].resolve({ ok: true }));
    expect(calls).toEqual(["f1", "f2"]);
    await act(async () => gates[1].resolve({ ok: true }));
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["b"]);
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
  });

  it("deleting the folder an entry was created in does not leave it ghost-filed", async () => {
    const get = mount({ ...cmds(vi.fn(ok)), remove: vi.fn(ok) });
    act(() => bus.add({ id: "new4", title: "N", topic: "t", youtubeId: "yn", folderId: "f2" }));
    await act(async () => get().deleteFolder("f2"));
    expect(get().entriesIn("unfiled").map(e => e.id)).toContain("new4");
    act(() => bus.drop("new4"));
  });
});

describe("new entry placement", () => {
  it("builds the creation link for a folder and for the root", () => {
    expect(newEntryHref(null)).toBe("/entries/new");
    expect(newEntryHref("f1")).toBe("/entries/new?folder=f1");
  });

  it("files a pending entry into its folder immediately", () => {
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    act(() => bus.add({ id: "tmp-e-1", title: "N", topic: "t", youtubeId: "yn", folderId: "f2" }));
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["tmp-e-1"]);
    expect(get().entriesIn("unfiled").map(e => e.id)).toEqual(["b"]);
    act(() => bus.drop("tmp-e-1"));
  });

  it("keeps a root entry unfiled", () => {
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    act(() => bus.add({ id: "tmp-e-2", title: "R", topic: "t", youtubeId: "yr" }));
    expect(get().entriesIn("unfiled").map(e => e.id)).toContain("tmp-e-2");
    act(() => bus.drop("tmp-e-2"));
  });

  it("resolves an optimistic folder to its server id, or none while unsaved", async () => {
    let resolve!: (v: { ok: boolean; id: string }) => void;
    const create = vi.fn(() => new Promise<{ ok: boolean; id: string }>(r => (resolve = r)));
    const get = mount({ create, rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    let tmp = "";
    await act(async () => void (tmp = await get().createFolder("New")));
    expect(get().folderParam(tmp)).toBeNull();
    expect(get().pendingFolder(tmp)).toBe(true);
    expect(get().folderParam("f1")).toBe("f1");
    expect(get().folderParam("all")).toBeNull();
    const server = get().folderServerId(tmp);
    await act(async () => resolve({ ok: true, id: "real-1" }));
    expect(await server).toBe("real-1");
    expect(get().folderParam(tmp)).toBe("real-1");
    act(() => bus.add({ id: "tmp-e-3", title: "X", topic: "t", youtubeId: "yx", folderId: "real-1" }));
    expect(get().entriesIn(tmp).map(e => e.id)).toEqual(["tmp-e-3"]);
    act(() => bus.drop("tmp-e-3"));
  });
});

describe("finder library", () => {
  it("moves an entry between folders and keeps unfiled in sync", async () => {
    const place = vi.fn(ok);
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place });
    await act(async () => get().place("a", "f1", "f2"));
    expect(place).toHaveBeenCalledWith({ entryId: "a", fromIds: ["f1"], toId: "f2" });
    expect(get().data.memberships).toEqual([{ playlistId: "f2", entryId: "a" }]);
    expect(get().entriesIn("unfiled").map(e => e.id)).toEqual(["b"]);
  });

  it("copy (no from) keeps the source membership", async () => {
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place: vi.fn(ok) });
    await act(async () => get().place("a", null, "f2"));
    expect(get().data.memberships).toHaveLength(2);
  });

  it("rolls back and surfaces the error when the server rejects", async () => {
    const place = vi.fn(async () => ({ ok: false, error: "nope" }));
    const get = mount({ create: vi.fn(), rename: vi.fn(), remove: vi.fn(), place });
    await act(async () => get().place("b", null, "f1"));
    expect(get().data.memberships).toEqual(initial.memberships);
    expect(get().error).toBe("nope");
  });

  it("rename changes only the name; deleting a folder drops its memberships", async () => {
    const rename = vi.fn(ok);
    const get = mount({ create: vi.fn(), rename, remove: vi.fn(ok), place: vi.fn() });
    await act(async () => get().renameFolder("f1", "Uno"));
    expect(rename).toHaveBeenCalledWith("f1", "Uno");
    expect(get().data.memberships).toEqual(initial.memberships);
    await act(async () => get().deleteFolder("f1"));
    expect(get().data.memberships).toEqual([]);
    expect(get().entriesIn("unfiled")).toHaveLength(2);
  });
  it("shows a new folder instantly and waits for the real id before renaming it", async () => {
    let resolve!: (v: { ok: boolean; id: string }) => void;
    const create = vi.fn(() => new Promise<{ ok: boolean; id: string }>(r => (resolve = r)));
    const rename = vi.fn(ok);
    const get = mount({ create, rename, remove: vi.fn(), place: vi.fn() });
    let id = "";
    await act(async () => { id = await get().createFolder("New"); });
    expect(get().data.folders.map(f => f.name)).toContain("New");
    await act(async () => get().renameFolder(id, "Renamed"));
    expect(rename).not.toHaveBeenCalled();
    expect(get().data.folders.find(f => f.id === id)?.name).toBe("Renamed");
    await act(async () => resolve({ ok: true, id: "real-1" }));
    expect(rename).toHaveBeenCalledWith("real-1", "Renamed");
    expect(get().data.folders.find(f => f.id === id)?.name).toBe("Renamed");
  });

  it("drops a folder whose create failed and fails dependent ops", async () => {
    const rename = vi.fn(ok);
    const get = mount({ create: vi.fn(async () => ({ ok: false, error: "no" })), rename, remove: vi.fn(), place: vi.fn() });
    let id = "";
    await act(async () => { id = await get().createFolder("Nope"); });
    expect(get().data.folders.map(f => f.id)).not.toContain(id);
    expect(get().error).toBe("no");
  });

  it("a failed op does not undo a different in-flight op", async () => {
    let failIt!: (v: { ok: boolean; error: string }) => void;
    const place = vi.fn(() => new Promise<{ ok: boolean; error: string }>(r => (failIt = r)));
    const rename = vi.fn(ok);
    const get = mount({ create: vi.fn(), rename, remove: vi.fn(), place: place as never });
    await act(async () => get().place("b", null, "f1"));
    await act(async () => get().renameFolder("f2", "Dos"));
    await act(async () => failIt({ ok: false, error: "x" }));
    expect(get().data.folders.find(f => f.id === "f2")?.name).toBe("Dos");
    expect(get().data.memberships).toEqual(initial.memberships);
  });
});

describe("moving between views (the Library is the root, All Videos is a flat collection)", () => {
  const twice: LibraryData = { ...initial, memberships: [{ playlistId: "f1", entryId: "a" }, { playlistId: "f2", entryId: "a" }] };
  const mountWith = (data: LibraryData, place: ReturnType<typeof vi.fn>) => {
    let lib!: ReturnType<typeof useLibrary>;
    const Probe = () => ((lib = useLibrary(data, cmds(place))), null);
    act(() => createRoot(document.createElement("div")).render(createElement(Probe)));
    return () => lib;
  };

  it("a filed video is not at the root, but is in its folder and in All Videos", () => {
    const get = mount(cmds(vi.fn(ok)));
    expect(get().entriesIn("root").map(e => e.id)).toEqual(["b"]);
    expect(get().entriesIn("all").map(e => e.id)).toEqual(["a", "b"]);
    expect(get().entriesIn("f1").map(e => e.id)).toEqual(["a"]);
  });

  it("dropping a root video into a folder removes it from the root at once", async () => {
    const gate = deferred<{ ok: boolean }>();
    const place = vi.fn(() => gate.promise);
    const get = mount(cmds(place));
    await act(async () => void get().move("b", "f2", "root"));
    expect(get().entriesIn("root")).toEqual([]);
    expect(get().entriesIn("f2").map(e => e.id)).toEqual(["b"]);
    await act(async () => gate.resolve({ ok: true }));
    expect(get().entriesIn("root")).toEqual([]);
    expect(place).toHaveBeenCalledWith({ entryId: "b", fromIds: [], toId: "f2" });
  });

  it("a filed video found through search at the root can be sent back to the root", async () => {
    const place = vi.fn(ok);
    const get = mount(cmds(place));
    await act(async () => void get().move("a", null, "root"));
    expect(place).toHaveBeenCalledWith({ entryId: "a", fromIds: ["f1"], toId: null });
    expect(get().entriesIn("root").map(e => e.id)).toEqual(["a", "b"]);
  });

  it("from a folder view a move leaves only that folder; copy keeps every folder", async () => {
    const place = vi.fn(ok);
    const get = mountWith(twice, place);
    await act(async () => void get().move("a", null, "f1"));
    expect(place).toHaveBeenLastCalledWith({ entryId: "a", fromIds: ["f1"], toId: null });
    expect(get().data.memberships).toEqual([{ playlistId: "f2", entryId: "a" }]);
    place.mockClear();
    const get2 = mountWith(initial, place);
    await act(async () => void get2().move("a", "f2", "f1", true));
    expect(place).toHaveBeenLastCalledWith({ entryId: "a", fromIds: [], toId: "f2" });
    expect(get2().data.memberships).toHaveLength(2);
  });

  it("from All Videos or search a move leaves EVERY folder in one atomic request", async () => {
    const place = vi.fn(ok);
    const get = mountWith(twice, place);
    await act(async () => void get().move("a", null, "all"));
    expect(place).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith({ entryId: "a", fromIds: ["f1", "f2"], toId: null });
    expect(get().entriesIn("root").map(e => e.id)).toEqual(["a", "b"]);
    place.mockClear();
    const get2 = mountWith({ ...twice, folders: [...twice.folders, { id: "f3", name: "Three" }] }, place);
    await act(async () => void get2().move("a", "f3", "all"));
    expect(place).toHaveBeenCalledWith({ entryId: "a", fromIds: ["f1", "f2"], toId: "f3" });
    expect(get2().data.memberships).toEqual([{ playlistId: "f3", entryId: "a" }]);
  });

  it("does nothing, and sends nothing, when the entry is already exactly there", async () => {
    const place = vi.fn(ok);
    const get = mount(cmds(place));
    expect(get().move("a", "f1", "f1")).toBe(false);
    expect(get().move("a", "f1", "root")).toBe(false);
    expect(get().move("b", null, "root")).toBe(false);
    expect(get().move("b", null, "f1")).toBe(false);
    expect(place).not.toHaveBeenCalled();
  });

  it("moving between two folders that both already hold it still removes the source", async () => {
    const place = vi.fn(ok);
    const get = mountWith(twice, place);
    await act(async () => void get().move("a", "f2", "f1"));
    expect(place).toHaveBeenCalledWith({ entryId: "a", fromIds: ["f1"], toId: "f2" });
    expect(get().data.memberships).toEqual([{ playlistId: "f2", entryId: "a" }]);
  });

  it("a failed multi-folder move restores every membership with a single banner", async () => {
    notify.clear();
    const get = mountWith(twice, vi.fn(async () => ({ ok: false, error: "multi-move rejected" })));
    await act(async () => void get().move("a", null, "all"));
    expect(get().data.memberships).toEqual(twice.memberships);
    expect(notify.get().map(n => n.title)).toEqual(["Couldn’t Move Video"]);
  });
});
