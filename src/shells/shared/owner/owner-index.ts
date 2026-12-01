// What the page says while it can't reach Mayfly, as when it has just opened, or the phone's way to the Pond dropped.
const CONNECTING = '<p id="connecting" role="status" hidden>Connecting to Mayfly…</p>';

/**
 * The owner's page from the tab's: the same page, loading the scripts that let it run in a browser, with only its own files allowed,
 * a way to pair the device, and what a phone needs to keep it on its Home Screen. Podman Desktop's theme isn't there, so the page's
 * own colours show.
 */
export function ownerIndex(tab: string, unpaired: string): string {
  return [
    ["{{cspSource}}", "'self'"],
    // Podman Desktop carries the tab's messages. A browser fetches them from Mayfly, on the page's own origin, as it does the manifest.
    ["default-src 'none';", "default-src 'none'; connect-src 'self'; manifest-src 'self';"],
    ['<script src="ui.js"></script>', '<script src="owner.js"></script>'],
    ['<link rel="stylesheet" href="ui.css">', [
      '<link rel="stylesheet" href="ui.css">',
      '<link rel="stylesheet" href="owner.css">',
      '<link rel="icon" href="logo.svg" type="image/svg+xml">',
      '<link rel="manifest" href="manifest.webmanifest">',
      '<link rel="apple-touch-icon" href="icon.png">',
      '<meta name="apple-mobile-web-app-title" content="Mayfly">',
      '<meta name="theme-color" content="#8e51ff">',
    ].join("\n    ")],
    ['    <div id="loading"', `${unpaired.trimEnd()}\n\n    ${CONNECTING}\n\n    <div id="loading"`],
  ].reduce((page, [from, to]) => replaceOnce(page, from ?? "", to ?? ""), tab);
}

function replaceOnce(page: string, from: string, to: string): string {
  if (!page.includes(from)) throw new Error(`The tab's page has no ${from} for the owner's page to replace`);
  return page.replaceAll(from, to);
}
