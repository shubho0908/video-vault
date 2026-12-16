"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { notify, type Notice } from "./notify";
import { spring } from "./library";

type Placement = "corner" | "top";

const DURATION: Record<Notice["kind"], number> = { success: 5000, info: 5000, error: 8000 };
const EXIT_MS = 280;
const SETTLE = spring(0.46, 0.84);

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const finished = (a: Animation | undefined) => (a ? a.finished.then(() => undefined, () => undefined) : Promise.resolve());

function Badge({ kind }: { kind: Notice["kind"] }) {
  return (
    <span className="fx-nb-badge" data-kind={kind} aria-hidden>
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {kind === "success" ? <path d="m2.3 5.3 1.9 1.9 3.6-4.3" /> : kind === "error" ? <path d="M5 2.2v3.2M5 7.6v.1" /> : <path d="M5 4.4v3.3M5 2.4v.1" />}
      </svg>
    </span>
  );
}

function Banner({ n, placement }: { n: Notice; placement: Placement }) {
  const el = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const remaining = useRef(DURATION[n.kind]);
  const startedAt = useRef(0);
  const holds = useRef(0);
  const leaving = useRef(false);
  const drag = useRef<{ x: number; y: number; t: number; moved: boolean } | null>(null);
  const offset = useRef(0);
  const dragged = useRef(false);
  const vertical = placement === "top";
  const away = vertical ? "translateY(-140%)" : "translateX(calc(100% + 28px))";
  const at = (d: number) => (vertical ? `translateY(${d}px)` : `translateX(${d}px)`);

  const close = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    clearTimeout(timer.current);
    const node = el.current;
    if (node && typeof node.animate === "function") {
      const from = offset.current ? at(offset.current) : "none";
      const frames: Keyframe[] = reduced()
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ transform: from, opacity: 1 }, { transform: away, opacity: 0.6 }];
      await finished(node.animate(frames, { duration: EXIT_MS, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" }));
    }
    notify.dismiss(n.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n.id, away]);

  const arm = useCallback(() => {
    clearTimeout(timer.current);
    startedAt.current = performance.now();
    timer.current = window.setTimeout(() => void close(), Math.max(remaining.current, 1500));
  }, [close]);
  const hold = useCallback(() => {
    if (holds.current++ || leaving.current) return;
    clearTimeout(timer.current);
    remaining.current -= performance.now() - startedAt.current;
  }, []);
  const release = useCallback(() => {
    holds.current = Math.max(0, holds.current - 1);
    if (!holds.current && !leaving.current) arm();
  }, [arm]);

  useLayoutEffect(() => {
    const node = el.current;
    if (node && typeof node.animate === "function")
      node.animate(
        reduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ transform: vertical ? "translateY(-140%)" : "translateX(calc(100% + 28px))", opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration: reduced() ? 160 : SETTLE.duration, easing: reduced() ? "ease-out" : SETTLE.easing }
      );
    arm();
    return () => clearTimeout(timer.current);
  }, [arm, vertical]);

  function down(e: React.PointerEvent) {
    if (leaving.current || (e.target as HTMLElement).closest("button")) return;
    // A running enter/spring-back animation would override the drag transform; land it first.
    e.currentTarget.getAnimations?.().forEach(a => a.finish());
    drag.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
    hold();
  }
  function move(e: React.PointerEvent) {
    const d = drag.current;
    if (!d || !el.current) return;
    const raw = vertical ? e.clientY - d.y : e.clientX - d.x;
    if (Math.abs(raw) > 4) d.moved = dragged.current = true;
    // Free travel toward the dismiss edge, rubber-band resistance the other way.
    offset.current = vertical ? (raw < 0 ? raw : raw * 0.12) : raw > 0 ? raw : raw * 0.12;
    el.current.style.transform = at(offset.current);
  }
  function up(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d || !el.current) return;
    const dist = vertical ? -offset.current : offset.current;
    const velocity = dist / Math.max(e.timeStamp - d.t, 1);
    release();
    if (dist > 70 || (dist > 12 && velocity > 0.5)) return void close();
    const from = offset.current;
    offset.current = 0;
    el.current.style.transform = "";
    if (from && typeof el.current.animate === "function") el.current.animate([{ transform: at(from) }, { transform: "none" }], { duration: SETTLE.duration, easing: SETTLE.easing });
  }

  return (
    <div className="fx-nb-w" data-nid={n.id}>
      <div
        ref={el}
        className="fx-nb"
        data-kind={n.kind}
        role={n.kind === "error" ? "alert" : "status"}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerEnter={e => e.pointerType === "mouse" && hold()}
        onPointerLeave={e => e.pointerType === "mouse" && release()}
        onFocus={hold}
        onBlur={release}
        onClick={() => (dragged.current ? void (dragged.current = false) : void close())}
      >
        <button className="fx-nb-x" aria-label="Close notification" onClick={e => (e.stopPropagation(), void close())}>
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><path d="m1.2 1.2 5.6 5.6m0-5.6-5.6 5.6" /></svg>
        </button>
        <span className="fx-nb-ic">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" width={38} height={38} draggable={false} />
          <Badge kind={n.kind} />
        </span>
        <div className="fx-nb-t">
          <div className="fx-nb-h"><b>{n.title}</b><time>now</time></div>
          {n.body ? <p>{n.body}</p> : null}
        </div>
      </div>
    </div>
  );
}

export function Notifications({ placement }: { placement: Placement }) {
  const list = useSyncExternalStore(notify.subscribe, notify.get, notify.get);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const stack = useRef<HTMLDivElement>(null);
  const tops = useRef(new Map<string, number>());
  useEffect(() => setHost(document.body), []);

  // FLIP: when a banner arrives or leaves, the others glide to their new slot instead of jumping.
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    stack.current?.querySelectorAll<HTMLElement>("[data-nid]").forEach(w => {
      const id = w.dataset.nid!;
      const top = w.getBoundingClientRect().top;
      next.set(id, top);
      const was = tops.current.get(id);
      if (was !== undefined && Math.abs(was - top) > 0.5 && typeof w.animate === "function" && !reduced())
        w.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: SETTLE.duration, easing: SETTLE.easing });
    });
    tops.current = next;
  }, [list]);

  if (!host) return null;
  return createPortal(
    <div className="fx fx-portal fx-nc" data-placement={placement}>
      <div ref={stack} className="fx-nc-stack" role="region" aria-label="Notifications">
        {[...list].reverse().map(n => <Banner key={n.id} n={n} placement={placement} />)}
      </div>
    </div>,
    host
  );
}
