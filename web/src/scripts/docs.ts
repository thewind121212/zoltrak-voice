import { API_BASE } from "../config.ts";

/** Clipboard API needs https or localhost; LAN visitors (http://10.10.0.27) get the textarea fallback. */
async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* permission denied: try the fallback */
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;opacity:0";
  document.body.append(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  return ok;
}

async function copy(text: string, button: HTMLElement): Promise<void> {
  const label = button.querySelector("[data-copy-label]");
  if (!label) return;
  label.textContent = (await copyText(text)) ? "Đã copy" : "Không copy được";
  setTimeout(() => (label.textContent = "Copy"), 1400);
}

/** Tabs (click + arrow keys) and copy buttons in the API section. */
export function mountDocs(root: HTMLElement): void {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeValue?.includes(API_BASE)) n.nodeValue = n.nodeValue.replaceAll(API_BASE, location.origin);
  }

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

  root.querySelector<HTMLElement>("[data-copy-tab]")?.addEventListener("click", (e) => {
    const panel = root.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) pre');
    if (panel) copy(panel.innerText, e.currentTarget as HTMLElement);
  });

  root.querySelector<HTMLElement>("[data-copy]")?.addEventListener("click", (e) => {
    copy(root.querySelector("[data-copy-source]")?.textContent ?? "", e.currentTarget as HTMLElement);
  });
}
