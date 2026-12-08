/**
 * A short message at the bottom of the screen in place of the browser's alert: it does not stop what the founder is
 * doing, goes away on its own and on a tap. A newer message replaces the one shown.
 */
let shown: { el: HTMLElement; timer: number } | null = null;

export function toast(text: string): void {
  if (shown) {
    clearTimeout(shown.timer);
    shown.el.remove();
  }
  const el = document.createElement("div");
  el.className = "toast";
  el.setAttribute("role", "alert");
  el.textContent = text;
  const close = (): void => {
    el.classList.remove("in");
    setTimeout(() => el.remove(), 200);
    if (shown?.el === el) shown = null;
  };
  el.onclick = close;
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add("in"));
  shown = { el, timer: window.setTimeout(close, Math.min(9000, 3000 + text.length * 50)) };
}
