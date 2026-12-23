// Until /health answers; the engine's real limit (VIENEU_MAX_STREAMS) replaces it.
export const MAX_STREAMS = 4;
let current = MAX_STREAMS;

/** The engine's stream limit as last reported by /health. */
export const maxStreams = () => current;

/** One flag per stream slot: true = busy. */
export function dots(active: number, max = MAX_STREAMS): boolean[] {
  return Array.from({ length: max }, (_, i) => i < active);
}

type Health = { active?: number; waiting?: number; proxy?: string; max_streams?: number };

/** Polls /health every 2 s while the tab is visible and paints [data-dot] / [data-waiting]. */
export function startCapacity(el: HTMLElement): void {
  let dotEls = [...el.querySelectorAll<HTMLElement>("[data-dot]")];
  const waitEl = el.querySelector<HTMLElement>("[data-waiting]");

  const paint = (h: Health | null) => {
    const active = h?.active ?? 0;
    const waiting = h?.waiting ?? 0;
    if (h?.max_streams && h.max_streams !== current) {
      current = h.max_streams;
      const proto = dotEls[0];
      if (proto?.parentElement) {
        // Clone, not createElement: the clone keeps Astro's scoped-style attribute.
        dotEls = Array.from({ length: current }, () => proto.cloneNode() as HTMLElement);
        proto.parentElement.replaceChildren(...dotEls);
      }
      for (const n of document.querySelectorAll("[data-max-streams]")) n.textContent = String(current);
    }
    el.dataset.state = h?.proxy ?? "down";
    dots(active, current).forEach((on, i) => dotEls[i]?.toggleAttribute("data-on", on));
    if (waitEl) {
      waitEl.textContent = waiting > 0 ? `${waiting} chờ` : "";
      waitEl.hidden = waiting === 0;
    }
    el.setAttribute("aria-label", h ? `${active}/${current} luồng đang đọc, ${waiting} đang chờ` : "Engine giọng chưa sẵn sàng");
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
