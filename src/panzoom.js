// Pan and zoom for an SVG inside a viewport element.
// Drag or two-finger scroll pans, pinch or Ctrl/Cmd + wheel zooms around the pointer.
// A drag does not count as a click, so clicks on diagram boxes keep working.

const MIN = 0.05, MAX = 4, DRAG = 4;

export function panzoom(viewport, svg) {
  const view = { x: 0, y: 0, k: 1 };
  const width = svg.viewBox.baseVal.width, height = svg.viewBox.baseVal.height;
  svg.style.width = `${width}px`;
  svg.style.height = `${height}px`;
  svg.style.transformOrigin = "0 0";

  const apply = () => { svg.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`; };

  // Zoom by a factor while keeping the point (px, py) of the viewport in place.
  function zoomAt(factor, px, py) {
    const k = Math.min(MAX, Math.max(MIN, view.k * factor));
    view.x = px - (px - view.x) * (k / view.k);
    view.y = py - (py - view.y) * (k / view.k);
    view.k = k;
    apply();
  }

  // Fit the width and start at the top. Tall diagrams stay readable and can be panned.
  function fit() {
    const w = viewport.clientWidth, pad = 12;
    view.k = Math.max(MIN, Math.min(1, (w - 2 * pad) / width));
    view.x = (w - width * view.k) / 2;
    view.y = pad;
    apply();
  }

  const center = () => [viewport.clientWidth / 2, viewport.clientHeight / 2];

  viewport.addEventListener("wheel", ev => {
    ev.preventDefault();
    const r = viewport.getBoundingClientRect();
    if (ev.ctrlKey || ev.metaKey) {
      // Trackpad pinch arrives as a wheel event with ctrlKey and small deltas.
      zoomAt(Math.exp(-ev.deltaY * (ev.deltaMode ? 0.05 : 0.01)), ev.clientX - r.left, ev.clientY - r.top);
    } else {
      view.x -= ev.deltaX;
      view.y -= ev.deltaY;
      apply();
    }
  }, { passive: false });

  let drag = null, dragged = false;
  viewport.addEventListener("pointerdown", ev => {
    if (ev.button !== 0 || ev.target.closest(".toolbar")) return;
    // Keeps the browser from starting a text selection. The click on a box still follows.
    ev.preventDefault();
    drag = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
    dragged = false;
  });
  viewport.addEventListener("pointermove", ev => {
    if (!drag) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < DRAG) return;
    if (!dragged) {
      dragged = true;
      viewport.classList.add("dragging");
      try { viewport.setPointerCapture(ev.pointerId); } catch {}
    }
    view.x = drag.vx + dx;
    view.y = drag.vy + dy;
    apply();
  });
  const end = () => { drag = null; viewport.classList.remove("dragging"); };
  viewport.addEventListener("pointerup", end);
  viewport.addEventListener("pointercancel", end);
  // Swallow the click that follows a drag, before it reaches the diagram's click handler.
  viewport.addEventListener("click", ev => { if (dragged) { ev.stopPropagation(); dragged = false; } }, true);

  return {
    fit,
    zoomIn: () => zoomAt(1.25, ...center()),
    zoomOut: () => zoomAt(0.8, ...center()),
  };
}
