async function copy(text: string, label?: HTMLElement | null): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    if (label) {
      const before = label.textContent;
      label.textContent = "Đã copy";
      setTimeout(() => (label.textContent = before), 1400);
    }
  } catch {
    /* clipboard needs https or localhost; the text stays selectable */
  }
}

/** Tabs (click + arrow keys) and copy buttons in the API section. */
export function mountDocs(root: HTMLElement): void {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];

  const select = (t: HTMLButtonElement) => {
    for (const x of tabs) {
      const on = x === t;
      x.setAttribute("aria-selected", String(on));
      x.tabIndex = on ? 0 : -1;
      root.querySelector<HTMLElement>(`#${x.getAttribute("aria-controls")}`)!.hidden = !on;
    }
  };

  tabs.forEach((t, i) => {
    t.addEventListener("click", () => select(t));
    t.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      select(next);
      next.focus();
    });
  });

  root.querySelector("[data-copy-tab]")?.addEventListener("click", (e) => {
    const panel = root.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) pre');
    if (panel) copy(panel.innerText, (e.currentTarget as HTMLElement).querySelector("[data-copy-label]"));
  });

  root.querySelector("[data-copy]")?.addEventListener("click", () => {
    copy(root.querySelector("[data-copy-source]")?.textContent ?? "");
  });
}
