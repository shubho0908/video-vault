import type { LibEntry } from "./library";

export type AddedEntry = LibEntry & { folderId?: string };
// `alias` maps an optimistic entry id to its server id once saved, so operations queued against the
// optimistic id keep resolving to the same entry.
type S = { added: AddedEntry[]; removed: ReadonlySet<string>; patched: Record<string, Partial<LibEntry>>; alias: Readonly<Record<string, string>> };
const empty: S = { added: [], removed: new Set(), patched: {}, alias: {} };
const saves = new Map<string, Promise<string | null>>();
let s: S = empty;
const subs = new Set<() => void>();
const set = (n: Partial<S>) => {
  s = { ...s, ...n };
  subs.forEach(f => f());
};

export const bus = {
  get: () => s,
  subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)),
  /** `saved` resolves to the server id, or null if the save failed. */
  add: (e: AddedEntry, saved?: Promise<string | null>) => {
    if (saved) saves.set(e.id, saved);
    set({ added: [...s.added.filter(x => x.id !== e.id), e] });
  },
  settle: (tmp: string, id: string) => set({ added: s.added.map(x => (x.id === tmp ? { ...x, id } : x)), alias: { ...s.alias, [tmp]: id } }),
  drop: (id: string) => {
    saves.delete(id);
    const { [id]: _gone, ...alias } = s.alias;
    set({ added: s.added.filter(x => x.id !== id), alias });
  },
  /** The id an entry is currently known by: its server id once saved. */
  canon: (id: string) => s.alias[id] ?? id,
  /** Resolves to the entry's server id, waiting for an in-flight save; null if it was never saved. */
  serverId: async (id: string): Promise<string | null> => {
    const saved = saves.get(id);
    const resolved = saved ? await saved : (s.alias[id] ?? id);
    return resolved && !resolved.startsWith("tmp-e-") ? resolved : null;
  },
  remove: (id: string) => set({ removed: new Set(s.removed).add(id) }),
  restore: (id: string) => {
    const r = new Set(s.removed);
    r.delete(id);
    set({ removed: r });
  },
  patch: (id: string, p: Partial<LibEntry>) => set({ patched: { ...s.patched, [id]: { ...s.patched[id], ...p } } }),
  unpatch: (id: string) => {
    const { [id]: _drop, ...rest } = s.patched;
    set({ patched: rest });
  },
  prune: (entries: LibEntry[]) => {
    if (s === empty || (!s.added.length && !s.removed.size && !Object.keys(s.patched).length && !Object.keys(s.alias).length)) return;
    const ids = new Set(entries.map(e => e.id));
    const byId = new Map(entries.map(e => [e.id, e]));
    const patched: S["patched"] = {};
    for (const [id, p] of Object.entries(s.patched)) {
      const cur = byId.get(id);
      if (cur && Object.entries(p).some(([k, v]) => cur[k as keyof LibEntry] !== v)) patched[id] = p;
    }
    const alias = Object.fromEntries(Object.entries(s.alias).filter(([, real]) => !ids.has(real)));
    for (const tmp of Object.keys(s.alias)) if (!(tmp in alias)) saves.delete(tmp);
    set({ added: s.added.filter(x => !ids.has(x.id)), removed: new Set([...s.removed].filter(id => ids.has(id))), patched, alias });
  },
};
