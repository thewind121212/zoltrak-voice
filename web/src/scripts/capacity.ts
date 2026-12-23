export const MAX_STREAMS = 4;

/** One flag per stream slot: true = busy. */
export function dots(active: number, max = MAX_STREAMS): boolean[] {
  return Array.from({ length: max }, (_, i) => i < active);
}

type Health = { active?: number; waiting?: number; proxy?: string };

/** Polls /health every 2 s while the tab is visible and paints [data-dot] / [data-waiting]. */
export function startCapacity(el: HTMLElement): void {
  const dotEls = [...el.querySelectorAll<HTMLElement>("[data-dot]")];
  const waitEl = el.querySelector<HTMLElement>("[data-waiting]");

  const paint = (h: Health | null) => {
    const active = h?.active ?? 0;
    const waiting = h?.waiting ?? 0;
    el.dataset.state = h?.proxy ?? "down";
    dots(active).forEach((on, i) => dotEls[i]?.toggleAttribute("data-on", on));
    if (waitEl) {
      waitEl.textContent = waiting > 0 ? `${waiting} chờ` : "";
      waitEl.hidden = waiting === 0;
    }
    el.setAttribute("aria-label", h ? `${active}/${MAX_STREAMS} luồng đang đọc, ${waiting} đang chờ` : "Engine giọng chưa sẵn sàng");
  };

  const tick = async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const res = await fetch("/health", { cache: "no-store" });
      paint(await res.json());
    } catch {
      paint(null);
    }
  };

  setInterval(tick, 2000);
  document.addEventListener("visibilitychange", tick);
  tick();
}
