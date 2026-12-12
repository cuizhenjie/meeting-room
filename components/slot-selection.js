"use client";
import { useEffect, useRef, useState } from "react";
import { checkSlot, times } from "./model";

const HOLD_MS = 400;
const MOVE_TOLERANCE = 8;
const selectable = (node) => node && !node.disabled &&
  ["free", "selected"].includes(node.dataset.state);

// A gesture is transactional: cancel or an invalid release restores its starting selection.
// Ordinary taps still reach SlotMatrix's existing click/keyboard selection handler.
export function useSlotSelection({ selection, select, bookings, onIssue, contextKey, suppressClickRef }) {
  const matrixRef = useRef(null), gesture = useRef(null), localSuppressClick = useRef(false);
  const suppressClick = suppressClickRef || localSuppressClick;
  const latest = useRef(null);
  const [dragging, setDragging] = useState(false);
  latest.current = { selection, select, bookings, onIssue, contextKey };

  function cellAt(x, y) {
    const hit = document.elementFromPoint(x, y), td = hit?.closest("td");
    // Padding and row borders belong to the same time cell as its button. During
    // edge scrolling the stationary pointer necessarily crosses those small gaps.
    let node = hit?.closest(".slot-cell") || td?.querySelector(".slot-cell");
    if (!node && td?.parentElement.classList.contains("day-close")) {
      const rows = td.parentElement.parentElement.rows;
      node = rows[rows.length - 2]?.cells[td.cellIndex]?.querySelector(".slot-cell");
    }
    return node && matrixRef.current?.contains(node) ? node : null;
  }

  function discard(g = gesture.current, abandonSelection = false) {
    if (!g) return;
    // A released touch may dispatch its compatibility click onto replacement
    // cells after a date/room change. The discarded gesture must not select one.
    // A fresh pointerdown resets this guard; keyboard clicks (detail=0) bypass it.
    suppressClick.current = true;
    if (gesture.current === g) gesture.current = null;
    clearTimeout(g.hold);
    cancelAnimationFrame(g.frame);
    if (abandonSelection && (latest.current.selection === g.next || latest.current.selection === g.previous))
      latest.current.select(null);
    setDragging(false);
    try {
      if (g.capture.hasPointerCapture(g.pointerId)) g.capture.releasePointerCapture(g.pointerId);
    } catch {}
  }

  function currentContext(g) {
    return g.contextKey === latest.current.contextKey && matrixRef.current?.contains(g.capture);
  }

  function restore(g) {
    latest.current.select(g.previous);
  }

  function preview(g, node) {
    let next, reason = "";
    if (!node || node.dataset.room !== g.roomId || node.dataset.date !== g.date) {
      reason = "请在同一会议室、同一天内拖动，已保留原选择。";
    } else {
      const index = times.indexOf(node.dataset.start);
      next = {
        roomId: g.roomId, date: g.date,
        start: times[Math.min(g.index, index)],
        end: times[Math.max(g.index, index) + 1],
      };
      if (index < 0 || node.disabled || checkSlot(latest.current.bookings, g.roomId, next))
        reason = "所选范围包含不可用时段，已保留原选择。";
    }
    g.invalid = Boolean(reason);
    g.reason = reason;
    if (reason) {
      if (g.previewKey !== "invalid") restore(g);
      g.previewKey = "invalid";
    } else {
      g.next = next;
      const key = next.start + "/" + next.end;
      if (g.previewKey !== key) latest.current.select(next);
      g.previewKey = key;
    }
  }

  function finish(cancelled = false) {
    const g = gesture.current;
    if (!g) return;
    // Navigation and refreshed room lists own their reset. Never reinsert an old
    // date's selection because a previous pointer/hold finishes after that change.
    if (!currentContext(g)) { discard(g, true); return; }
    gesture.current = null;
    clearTimeout(g.hold);
    cancelAnimationFrame(g.frame);
    if (g.active) {
      // Recheck live data on release; a refresh may have changed availability mid-drag.
      const conflict = g.next && checkSlot(latest.current.bookings, g.roomId, g.next);
      if (cancelled || g.invalid || conflict) {
        restore(g);
        latest.current.onIssue(cancelled
          ? "选时已取消，已保留原选择。"
          : g.reason || "所选范围包含不可用时段，已保留原选择。");
      } else {
        latest.current.select(g.next);
        latest.current.onIssue("");
      }
      suppressClick.current = true;
    } else if (g.moved || cancelled) {
      suppressClick.current = true;
    }
    setDragging(false);
    try {
      if (g.capture.hasPointerCapture(g.pointerId)) g.capture.releasePointerCapture(g.pointerId);
    } catch {}
  }

  function activate(g) {
    if (gesture.current !== g) return;
    if (!currentContext(g)) { discard(g, true); return; }
    if (!selectable(g.capture)) { discard(g); return; }
    clearTimeout(g.hold);
    g.active = true;
    setDragging(true);
    try { g.capture.setPointerCapture(g.pointerId); } catch {}
    preview(g, g.capture);
  }

  function autoScroll(g) {
    if (g.frame || !g.active || !g.moved) return;
    const tick = () => {
      g.frame = null;
      if (gesture.current !== g || !g.active || !matrixRef.current) return;
      if (!currentContext(g)) { discard(g, true); return; }
      const root = matrixRef.current, box = root.getBoundingClientRect();
      const top = Math.max(0, box.top) + root.querySelector("thead").getBoundingClientRect().height;
      const summary = document.querySelector(".slot-summary")?.getBoundingClientRect();
      const bottom = Math.min(innerHeight, box.bottom,
        summary && summary.top > box.top ? summary.top : Infinity);
      if (g.x < box.left || g.x > box.right || g.y < top || g.y > bottom) return;
      const under = cellAt(g.x, g.y);
      if (!under || under.dataset.room !== g.roomId || under.dataset.date !== g.date) return;
      const delta = g.y < top + 30 ? -10 : g.y > bottom - 30 ? 10 : 0;
      if (!delta) return;
      const before = root.scrollTop;
      root.scrollTop += delta;
      if (root.scrollTop === before) {
        // The mobile page can be taller than the screen. Once the grid reaches
        // its own limit, reveal any rows still hidden beyond the viewport/footer
        // so a held selection can continue to the opening or closing time.
        const page = document.scrollingElement;
        const clipped = delta < 0 ? box.top < 0 : box.bottom > bottom;
        if (!page || !clipped) return;
        const pageBefore = page.scrollTop;
        // Do not move the grid beyond the stationary pointer on the last step.
        page.scrollTop += delta < 0
          ? Math.max(delta, box.top)
          : Math.min(delta, box.bottom - bottom);
        if (page.scrollTop === pageBefore) return;
      }
      preview(g, cellAt(g.x, g.y));
      g.frame = requestAnimationFrame(tick);
    };
    g.frame = requestAnimationFrame(tick);
  }

  function move(g, x, y) {
    if (!currentContext(g)) { discard(g, true); return; }
    g.x = x;
    g.y = y;
    const distance = Math.hypot(x - g.startX, y - g.startY);
    if (!g.active) {
      if (distance <= MOVE_TOLERANCE) return;
      g.moved = true;
      // A touch moving before the hold threshold belongs to native scrolling.
      if (g.pointerType === "touch") { finish(true); return; }
      activate(g);
    }
    if (distance > MOVE_TOLERANCE) g.moved = true;
    preview(g, cellAt(x, y));
    autoScroll(g);
  }

  function onPointerDown(event) {
    if (!event.isPrimary || event.button !== 0) {
      if (gesture.current) finish(true);
      return;
    }
    if (gesture.current) finish(true);
    suppressClick.current = false;
    const node = event.target.closest?.(".slot-cell");
    if (!selectable(node)) return;
    const g = {
      pointerId: event.pointerId, pointerType: event.pointerType,
      startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY,
      roomId: node.dataset.room, date: node.dataset.date,
      index: times.indexOf(node.dataset.start), capture: node,
      previous: latest.current.selection, active: false, moved: false, invalid: false,
      contextKey: latest.current.contextKey,
    };
    gesture.current = g;
    if (event.pointerType === "touch") {
      g.hold = setTimeout(() => activate(g), HOLD_MS);
    } else {
      // Capture on the button itself so an ordinary click keeps its native target.
      try { node.setPointerCapture(event.pointerId); } catch {}
    }
  }

  function onPointerMove(event) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    if (g.pointerType !== "touch" && event.buttons === 0) { finish(true); return; }
    move(g, event.clientX, event.clientY);
    if (g.active && event.pointerType !== "touch") event.preventDefault();
  }

  function onPointerUp(event) {
    const g = gesture.current;
    if (!g || event.pointerId !== g.pointerId) return;
    if (g.active) preview(g, cellAt(event.clientX, event.clientY));
    finish();
  }

  function onPointerCancel(event) {
    if (gesture.current?.pointerId === event.pointerId) finish(true);
  }

  useEffect(() => {
    setDragging(false);
    const root = matrixRef.current;
    if (!root) return;
    // touch-action is decided at gesture start. A non-passive move handler lets
    // a stationary long press become selection without disabling ordinary swipes.
    function touchMove(event) {
      const g = gesture.current;
      if (!g || g.pointerType !== "touch") return;
      if (event.touches.length !== 1) { finish(true); return; }
      if (g.active && event.cancelable) event.preventDefault();
      const point = event.touches[0];
      move(g, point.clientX, point.clientY);
    }
    const cancel = () => finish(true);
    const hidden = () => { if (document.visibilityState !== "visible") cancel(); };
    root.addEventListener("touchmove", touchMove, { passive: false });
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      root.removeEventListener("touchmove", touchMove);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", hidden);
      const g = gesture.current;
      if (g?.contextKey === contextKey) discard(g, g.contextKey !== latest.current.contextKey);
      // Parent navigation owns its selection reset; do not restore an old date on unmount.
    };
  }, [contextKey]);

  return {
    matrixRef, dragging,
    events: {
      onPointerDown, onPointerMove, onPointerUp, onPointerCancel,
      onLostPointerCapture: onPointerCancel,
      onContextMenu(event) { if (gesture.current?.pointerType === "touch") event.preventDefault(); },
      onClickCapture(event) {
        // Keyboard activation has detail=0 and must never be swallowed.
        if (suppressClick.current && event.detail !== 0) {
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onKeyDown(event) {
        if (event.key === "Escape" && gesture.current) { event.preventDefault(); finish(true); }
      },
    },
  };
}
