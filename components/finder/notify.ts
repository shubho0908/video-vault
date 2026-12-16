export type NoticeKind = "success" | "error" | "info";
export type Notice = { id: number; kind: NoticeKind; title: string; body?: string };

const MAX_VISIBLE = 4;
const DUPLICATE_WINDOW_MS = 1500;

let notices: readonly Notice[] = [];
let nextId = 1;
let lastAt = new Map<string, number>();
const subs = new Set<() => void>();
const emit = (next: readonly Notice[]) => {
  notices = next;
  subs.forEach(f => f());
};

function push(kind: NoticeKind, title: string, body?: string) {
  // Collapse identical notifications fired back to back (e.g. a retry loop) into one banner.
  const key = `${kind}\u0000${title}\u0000${body ?? ""}`;
  const now = Date.now();
  if (now - (lastAt.get(key) ?? 0) < DUPLICATE_WINDOW_MS) return;
  lastAt = new Map([...lastAt].filter(([, t]) => now - t < DUPLICATE_WINDOW_MS)).set(key, now);
  const id = nextId++;
  emit([...notices, { id, kind, title, body }].slice(-MAX_VISIBLE));
  return id;
}

/** App-wide macOS-style notification banners; rendered once by <Notifications />. */
export const notify = {
  get: () => notices,
  subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)),
  success: (title: string, body?: string) => push("success", title, body),
  error: (title: string, body?: string) => push("error", title, body),
  info: (title: string, body?: string) => push("info", title, body),
  dismiss: (id: number) => {
    if (notices.some(n => n.id === id)) emit(notices.filter(n => n.id !== id));
  },
  clear: () => emit([]),
};
