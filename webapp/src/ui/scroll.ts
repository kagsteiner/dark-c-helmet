// Scrolling an element into view inside its own scrolling box only. scrollIntoView() also
// scrolls the page (and every other scrolling ancestor), which on a phone moves the board out
// of view after every move.

function scrolls(el: HTMLElement): { x: boolean; y: boolean } {
  const s = getComputedStyle(el);
  const can = (v: string) => v === "auto" || v === "scroll";
  return { x: can(s.overflowX) && el.scrollWidth > el.clientWidth, y: can(s.overflowY) && el.scrollHeight > el.clientHeight };
}

/** Scrolls the nearest scrolling ancestor of `el` (horizontally and vertically, each on its
 *  own) just enough to show `el`. The page itself never scrolls. */
export function scrollIntoContainer(el: Element | null | undefined): void {
  if (!(el instanceof HTMLElement)) return;
  let needX = true;
  let needY = true;
  for (let box = el.parentElement; box && box !== document.body && (needX || needY); box = box.parentElement) {
    const can = scrolls(box);
    if (!can.x && !can.y) continue;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (needX && can.x) {
      const left = b.left + box.clientLeft;
      const right = left + box.clientWidth;
      if (r.left < left) box.scrollLeft -= left - r.left;
      else if (r.right > right) box.scrollLeft += Math.min(r.right - right, r.left - left);
      needX = false;
    }
    if (needY && can.y) {
      const top = b.top + box.clientTop;
      const bottom = top + box.clientHeight;
      if (r.top < top) box.scrollTop -= top - r.top;
      else if (r.bottom > bottom) box.scrollTop += Math.min(r.bottom - bottom, r.top - top);
      needY = false;
    }
  }
}
