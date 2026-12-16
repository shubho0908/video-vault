"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  createFolderAction,
  deletePlaylistAction,
  placeEntryAction,
  renameFolderAction,
} from "@/app/actions";
import { bus, type AddedEntry } from "./lib-bus";
import { notify } from "./notify";

export type LibEntry = {
  id: string;
  title: string;
  topic: string;
  youtubeId: string;
};
export type LibFolder = { id: string; name: string };
export type Membership = { playlistId: string; entryId: string };
export type LibraryData = {
  entries: LibEntry[];
  folders: LibFolder[];
  memberships: Membership[];
};
export const DEFAULT_FOLDER_NAME = "untitled folder";
// "root": the Library top level (folders + videos that are in no folder). "all": every video, flat, wherever
// it is filed. "unfiled": only videos in no folder. Anything else is a folder id.
export type Location = "root" | "all" | "unfiled" | (string & {});
export const isFolderLoc = (loc: Location | null | undefined): loc is string => !!loc && loc !== "root" && loc !== "all" && loc !== "unfiled";

// `silent`: the failure was already reported elsewhere (e.g. the folder was never created); roll back without a second banner.
type Result = { ok: boolean; error?: string; silent?: boolean };
type Commands = {
  create: (name: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  rename: (id: string, name: string) => Promise<Result>;
  place: (input: { entryId: string; fromIds: string[]; toId: string | null }) => Promise<Result>;
  remove: (id: string) => Promise<Result>;
};

export const serverCommands: Commands = {
  create: createFolderAction,
  rename: renameFolderAction,
  place: placeEntryAction,
  remove: deletePlaylistAction,
};

type Op = { apply: (d: LibraryData) => LibraryData };
let tmpN = 0;

// Entries created in this session but not yet in server data: add them (and the folder they were created
// in) to `d`. Once an entry is present in `d` its membership is whatever `d` says, so later moves win.
function withPending(d: LibraryData, added: readonly AddedEntry[], keep: (id: string) => string): LibraryData {
  const have = new Set(d.entries.map(e => e.id));
  const fresh = added.filter(e => !have.has(e.id));
  if (!fresh.length) return d;
  const folders = new Set(d.folders.map(f => f.id));
  const filed = fresh.flatMap(e => {
    const playlistId = e.folderId && keep(e.folderId);
    return playlistId && folders.has(playlistId) ? [{ playlistId, entryId: e.id }] : [];
  });
  return { ...d, entries: [...d.entries, ...fresh], memberships: filed.length ? [...d.memberships, ...filed] : d.memberships };
}

// Layer pending operations over confirmed state; rolling back one operation must preserve the others.
export function useLibrary(initial: LibraryData, commands: Commands = serverCommands) {
  const [base, setBase] = useState(initial);
  const [ops, setOps] = useState<Op[]>([]);
  const [error, setError] = useState<string | null>(null);
  const real = useRef(new Map<string, string>());
  const creating = useRef(new Map<string, Promise<string | null>>());
  const ui = useRef(new Map<string, string>());
  const shared = useSyncExternalStore(bus.subscribe, bus.get, bus.get);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const keep = (id: string) => ui.current.get(id) ?? id;
    setBase({
      entries: initial.entries,
      folders: initial.folders.map(f => ({ ...f, id: keep(f.id) })),
      memberships: initial.memberships.map(m => ({ ...m, playlistId: keep(m.playlistId) })),
    });
    bus.prune(initial.entries);
  }, [initial]);

  const data = useMemo(() => {
    // Pending entries enter the pipeline *before* the user's operations so a move or removal overrides
    // the folder the entry was created in.
    const start = withPending(base, shared.added, id => ui.current.get(id) ?? id);
    const folded = ops.reduce((d, o) => o.apply(d), start);
    const entries = folded.entries.filter(e => !shared.removed.has(e.id)).map(e => (shared.patched[e.id] ? { ...e, ...shared.patched[e.id] } : e));
    return { ...folded, entries };
  }, [base, ops, shared]);

  // Every failed mutation is rolled back (its op is dropped) and reported as a notification.
  const fail = useCallback((title: string, message?: string) => {
    const text = message || "Something went wrong. Please try again.";
    setError(text);
    notify.error(title, text);
  }, []);

  // Server calls run strictly in the order the user made them, so the server always ends in the state the
  // optimistic UI shows (e.g. A→B then B→C can never land as A→C→B).
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const run = useCallback((apply: Op["apply"], call: () => Promise<Result>, failTitle: string, commit: Op["apply"] = apply) => {
    const op: Op = { apply };
    setOps(o => [...o, op]);
    const settled = queue.current.then(call).catch((): Result => ({ ok: false }));
    queue.current = settled;
    settled.then(res => {
      if (res.ok) setBase(d => commit(d));
      else if (!res.silent) fail(failTitle, res.error);
      setOps(o => o.filter(x => x !== op));
    });
  }, [fail]);

  const serverId = useCallback(async (id: string) => (await creating.current.get(id)) ?? real.current.get(id) ?? id, []);

  const filedIds = useMemo(() => new Set(data.memberships.map(m => m.entryId)), [data.memberships]);
  const byFolder = useMemo(() => {
    const m = new Map<string, Set<string>>();
    data.memberships.forEach(x => (m.get(x.playlistId) ?? m.set(x.playlistId, new Set()).get(x.playlistId)!).add(x.entryId));
    return m;
  }, [data.memberships]);

  const entriesIn = useCallback(
    (loc: Location) => {
      if (loc === "all") return data.entries;
      if (loc === "root" || loc === "unfiled") return data.entries.filter(e => !filedIds.has(e.id));
      const ids = byFolder.get(loc);
      return ids ? data.entries.filter(e => ids.has(e.id)) : [];
    },
    [data.entries, filedIds, byFolder]
  );

  const createFolder = useCallback(
    async (name: string) => {
      const id = `tmp-${++tmpN}`;
      const add = (d: LibraryData): LibraryData => (d.folders.some(f => f.id === id) ? d : { ...d, folders: [...d.folders, { id, name }] });
      const pending = commands
        .create(name)
        .catch(() => ({ ok: false, id: undefined, error: "Something went wrong." }))
        .then(res => {
          creating.current.delete(id);
          if (res.ok && res.id) {
            real.current.set(id, res.id);
            ui.current.set(res.id, id);
            return res.id;
          }
          fail("Couldn’t Create Folder", res.error ?? `“${name}” was not created. Please try again.`);
          return null;
        });
      creating.current.set(id, pending);
      const op: Op = { apply: add };
      setOps(o => [...o, op]);
      pending.then(rid => {
        if (rid) {
          setBase(add);
          notify.success("Folder Created", name === DEFAULT_FOLDER_NAME ? "A new folder was added to your library." : `“${name}” was added to your library.`);
        }
        setOps(o => o.filter(x => x !== op));
      });
      return id;
    },
    [commands, fail]
  );

  const failMissing = { ok: false, error: "Nothing to update: it was not created.", silent: true } as const;

  const renameFolder = (id: string, name: string) =>
    run(
      d => ({ ...d, folders: d.folders.map(f => (f.id === id ? { ...f, name } : f)) }),
      async () => {
        const sid = await serverId(id);
        return sid === id && id.startsWith("tmp-") ? failMissing : commands.rename(sid, name);
      },
      "Couldn’t Rename Folder"
    );

  const deleteFolder = (id: string) =>
    run(
      d => ({
        ...d,
        folders: d.folders.filter(f => f.id !== id),
        memberships: d.memberships.filter(m => m.playlistId !== id),
      }),
      async () => {
        const sid = await serverId(id);
        return sid === id && id.startsWith("tmp-") ? failMissing : commands.remove(sid);
      },
      "Couldn’t Delete Folder"
    );

  /** Take an entry out of `from` (one folder, several, or none) and put it in `toId`; null = back to the Library root. */
  const place = (entryId: string, from: string | readonly string[] | null, toId: string | null) => {
    const fromIds = (from === null ? [] : typeof from === "string" ? [from] : [...new Set(from)]).filter(f => f !== toId);
    // An entry still being saved is known by its optimistic id until the server answers; resolve it lazily.
    const apply = (d: LibraryData): LibraryData => {
      const id = bus.canon(entryId);
      return {
        ...d,
        memberships: [
          ...d.memberships.filter(m => !(m.entryId === id && fromIds.includes(m.playlistId))),
          ...(toId && !d.memberships.some(m => m.playlistId === toId && m.entryId === id) ? [{ playlistId: toId, entryId: id }] : []),
        ],
      };
    };
    run(
      apply,
      async () => {
        const [entry, froms, to] = await Promise.all([bus.serverId(entryId), Promise.all(fromIds.map(serverId)), toId ? serverId(toId) : null]);
        // The entry's save failed (already reported), so there is nothing to move.
        if (!entry) return failMissing;
        // A folder that was never created cannot be a source or a target.
        if (froms.some(f => f.startsWith("tmp-")) || (to !== null && to.startsWith("tmp-"))) return failMissing;
        return commands.place({ entryId: entry, fromIds: froms, toId: to });
      },
      "Couldn’t Move Video",
      // Commit pending entries too: once the entry is in confirmed state its new placement cannot be undone
      // by the folder it was originally created in.
      d => apply(withPending(d, bus.get().added.filter(e => e.id === bus.canon(entryId)), id => ui.current.get(id) ?? id))
    );
  };

  /**
   * Move (or, with `copy`, add) an entry to a folder; `toId` null sends it back to the Library root.
   * `view` is where the user is looking: a folder view moves the entry out of that folder only, while a
   * collection view (All Videos, search) is not a place, so a move there takes the entry out of every folder
   * it is in. Returns whether anything changed (false = already exactly there, no request sent).
   */
  const move = (entryId: string, toId: string | null, view: Location, copy = false): boolean => {
    const id = bus.canon(entryId);
    const mine = data.memberships.filter(m => m.entryId === id).map(m => m.playlistId);
    const taken = copy ? [] : (isFolderLoc(view) ? [view] : mine).filter(f => f !== toId && mine.includes(f));
    if (toId ? mine.includes(toId) && !taken.length : !taken.length) return false;
    place(entryId, taken, toId);
    return true;
  };

  // Server id for a folder the UI may still know by its optimistic id; null while it has none (unsaved or failed).
  const folderServerId = useCallback(
    async (loc: Location): Promise<string | null> => {
      if (!isFolderLoc(loc)) return null;
      const sid = await serverId(loc);
      return sid.startsWith("tmp-") ? null : sid;
    },
    [serverId]
  );
  const folderParam = useCallback(
    (loc: Location): string | null => (!isFolderLoc(loc) ? null : (real.current.get(loc) ?? (loc.startsWith("tmp-") ? null : loc))),
    []
  );
  const pendingFolder = useCallback((loc: Location) => isFolderLoc(loc) && loc.startsWith("tmp-") && !real.current.has(loc), []);

  const clearError = useCallback(() => setError(null), []);

  return { data, error, clearError, entriesIn, createFolder, renameFolder, deleteFolder, place, move, folderServerId, folderParam, pendingFolder };
}

export const newEntryHref = (folderId: string | null) =>
  folderId ? `/entries/new?folder=${encodeURIComponent(folderId)}` : "/entries/new";

export const thumb = (youtubeId: string) =>
  `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg`;

export function spring(response: number, damping: number, steps = 40) {
  const w = (2 * Math.PI) / response;
  const z = damping;
  const pts: string[] = [];
  let end = 0;
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * response * 2.2;
    const wd = w * Math.sqrt(Math.max(1 - z * z, 0));
    const v =
      z >= 1
        ? 1 - (1 + w * t) * Math.exp(-w * t)
        : 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
    pts.push(v.toFixed(4));
    end = v;
  }
  pts[pts.length - 1] = "1";
  void end;
  return { easing: `linear(${pts.join(",")})`, duration: Math.round(response * 2.2 * 1000) };
}
