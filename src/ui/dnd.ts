import type { DragSource, DropTarget } from "./appState";

/**
 * Pointer Events でのドラッグ＆ドロップ（マウスとタッチの両方で動く）。
 * - ドラッグ元: data-src に DragSource の JSON
 * - ドロップ先: data-drop に DropTarget の JSON
 * ドラッグせずにタップしたときは、カードを選んでからドロップ先をタップしても動かせる。
 */
export interface DndOptions {
  root: HTMLElement;
  canDrop: (source: DragSource, target: DropTarget) => boolean;
  onDrop: (source: DragSource, target: DropTarget) => void;
  /** 置けない場所に落としたとき。 */
  onReject: (source: DragSource, target: DropTarget) => void;
  onSelect: (source: DragSource | null) => void;
  getSelected: () => DragSource | null;
}

const DRAG_THRESHOLD = 6;

function parse<T>(el: Element | null, attr: string): T | null {
  const raw = el?.getAttribute(attr);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function encode(value: DragSource | DropTarget): string {
  return JSON.stringify(value).replace(/"/g, "&quot;");
}

export function sameSource(a: DragSource | null, b: DragSource | null): boolean {
  return !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
}

/** いま選択またはドラッグ中のカードを置ける場所に印を付ける。 */
export function markTargets(
  root: HTMLElement,
  source: DragSource | null,
  canDrop: DndOptions["canDrop"],
): void {
  for (const el of root.querySelectorAll<HTMLElement>("[data-drop]")) {
    const target = parse<DropTarget>(el, "data-drop");
    el.classList.toggle("drop-ok", !!source && !!target && canDrop(source, target));
  }
}

function targetAt(x: number, y: number): { el: HTMLElement; target: DropTarget } | null {
  const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]") ?? null;
  const target = parse<DropTarget>(hit, "data-drop");
  return hit && target ? { el: hit, target } : null;
}

export function setupDnd(options: DndOptions): void {
  const { root, canDrop, onDrop, onReject, onSelect, getSelected } = options;
  let start: {
    x: number;
    y: number;
    el: HTMLElement;
    source: DragSource | null;
    id: number;
  } | null = null;
  let ghost: HTMLElement | null = null;
  let hover: HTMLElement | null = null;

  const clearHover = () => {
    hover?.classList.remove("drop-hover");
    hover = null;
  };

  root.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const el = event.target as HTMLElement;
    if (el.closest("button, input, select, summary, a")) return;
    const srcEl = el.closest<HTMLElement>("[data-src]");
    const dropEl = el.closest<HTMLElement>("[data-drop]");
    if (!srcEl && !dropEl) return;
    start = {
      x: event.clientX,
      y: event.clientY,
      el: srcEl ?? (dropEl as HTMLElement),
      source: parse<DragSource>(srcEl, "data-src"),
      id: event.pointerId,
    };
    if (srcEl) event.preventDefault();
  });

  window.addEventListener("pointermove", (event) => {
    if (!start || event.pointerId !== start.id || !start.source) return;
    if (!ghost) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD) return;
      ghost = start.el.cloneNode(true) as HTMLElement;
      ghost.classList.add("drag-ghost");
      const rect = start.el.getBoundingClientRect();
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      document.body.append(ghost);
      document.body.classList.add("dragging");
      start.el.classList.add("drag-origin");
      markTargets(root, start.source, canDrop);
    }
    ghost.style.transform = `translate(${event.clientX}px, ${event.clientY}px) translate(-50%, -50%)`;
    const hit = targetAt(event.clientX, event.clientY);
    if (hit?.el !== hover) {
      clearHover();
      if (hit && canDrop(start.source, hit.target)) {
        hover = hit.el;
        hover.classList.add("drop-hover");
      }
    }
  });

  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (!start || event.pointerId !== start.id) return;
    const s = start;
    start = null;
    if (ghost) {
      ghost.remove();
      ghost = null;
      document.body.classList.remove("dragging");
      s.el.classList.remove("drag-origin");
      clearHover();
      markTargets(root, getSelected(), canDrop);
      if (cancelled || !s.source) return;
      const hit = targetAt(event.clientX, event.clientY);
      if (!hit) return;
      if (canDrop(s.source, hit.target)) onDrop(s.source, hit.target);
      else onReject(s.source, hit.target);
      return;
    }
    if (cancelled) return;
    // タップ: 選択中のカードがあり、ここに置けるなら置く。そうでなければカードを選ぶ
    const selected = getSelected();
    const dropTarget = parse<DropTarget>(s.el.closest("[data-drop]"), "data-drop");
    if (selected && !sameSource(selected, s.source) && dropTarget) {
      if (canDrop(selected, dropTarget)) {
        onDrop(selected, dropTarget);
        return;
      }
      // カード以外（空きスロットなど）をタップしたときは理由を出す。カードなら選び直す
      if (!s.source) {
        onReject(selected, dropTarget);
        return;
      }
    }
    if (s.source) onSelect(sameSource(selected, s.source) ? null : s.source);
    else onSelect(null);
  };

  window.addEventListener("pointerup", (e) => finish(e, false));
  window.addEventListener("pointercancel", (e) => finish(e, true));
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") onSelect(null);
  });
}
