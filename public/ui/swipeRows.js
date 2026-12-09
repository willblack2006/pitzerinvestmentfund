// Phone card rows (M2): swipe left on a ticker row = set alert, swipe right = add to list.
// Long-press already opens the row menu (interact.js). Only active at <= 480px.
import { openListMenu } from "../listMenu.js";

export const SWIPE_MIN = 70;
// Pure: which action does a horizontal drag mean? (null when too short or mostly vertical)
export function swipeAction(dx, dy, min = SWIPE_MIN) {
  if (Math.abs(dx) < min || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? "alert" : "list";
}
const symbolOfRow = (tr) => {
  const a = tr.querySelector('a[href^="#/research/"]');
  const m = a && /#\/research\/([^/?]+)/.exec(a.getAttribute("href"));
  return m ? decodeURIComponent(m[1]).toUpperCase() : null;
};

export function bindSwipeRows(root) {
  if (!root || root._swipeBound) return;
  root._swipeBound = true;
  let start = null;
  root.addEventListener("touchstart", (e) => {
    const tr = e.target.closest?.("table.card-rows tr");
    if (!tr || e.touches.length !== 1 || !matchMedia("(max-width: 480px)").matches) { start = null; return; }
    start = { tr, x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });
  root.addEventListener("touchend", (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const act = swipeAction(t.clientX - start.x, t.clientY - start.y);
    const sym = symbolOfRow(start.tr);
    const tr = start.tr;
    start = null;
    if (!act || !sym) return;
    if (act === "alert") location.hash = `#/research/${encodeURIComponent(sym)}/thesis?alert=1`;
    else openListMenu(tr, sym);
  }, { passive: true });
}
