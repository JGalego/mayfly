// One turn of a spinner, as in ui.css.
const SPIN_MS = 800;

/** Builds an element from text and other elements. Text stays text: nothing in it can become markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== "") node.className = className;
  node.append(...children);
  return node;
}

// The page is redrawn as work progresses. Every spinner keeps time with the clock, so a redrawn one
// carries on from where the old one was instead of starting its turn again.
export function keepTime<T extends HTMLElement>(spinning: T): T {
  spinning.style.setProperty("--spin-delay", `-${Math.round(performance.now() % SPIN_MS)}ms`);
  return spinning;
}

/** Names the buttons of something a redraw builds again, by their place in it, so focus can follow each to the one built in its place. */
export function focusKeys<T extends HTMLElement>(built: T, name: string): T {
  const buttons = built instanceof HTMLButtonElement ? [built] : [...built.querySelectorAll("button")];
  for (const [index, button] of buttons.entries()) button.dataset.focusKey = `${name}:${index}`;
  return built;
}

/** Redraws, then focuses the button built in place of the one that had focus, which the redraw took away. */
export function keepingFocus(redraw: () => void): void {
  const before = document.activeElement;
  const key = before instanceof HTMLElement ? before.dataset.focusKey : undefined;
  redraw();
  if (key === undefined || before?.isConnected === true) return;
  document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`)?.focus();
}
