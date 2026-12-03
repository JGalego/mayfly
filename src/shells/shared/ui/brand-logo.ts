import { MARKS } from "./brand-marks.ts";
import type { Brand } from "./brands.ts";
import { h } from "./dom.ts";

const SVG = "http://www.w3.org/2000/svg";

/** A provider's logo on its colour. Hidden from screen readers, which read the model's facts beside it. */
export function brandLogo(brand: Brand): HTMLElement {
  const { name, tile, ink, evenodd, paths } = MARKS[brand];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  if (evenodd) svg.setAttribute("fill-rule", "evenodd");
  for (const drawn of paths) {
    const { d, fill, opacity } = typeof drawn === "string" ? { d: drawn, fill: undefined, opacity: undefined } : drawn;
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    if (fill !== undefined) path.setAttribute("fill", fill);
    if (opacity !== undefined) path.setAttribute("fill-opacity", opacity);
    svg.append(path);
  }
  const badge = h("span", "brand-logo", svg);
  badge.setAttribute("aria-hidden", "true");
  badge.title = name;
  badge.style.setProperty("--tile", tile);
  if (ink !== undefined) badge.style.setProperty("--ink", ink);
  return badge;
}
