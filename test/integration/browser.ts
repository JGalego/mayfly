/** A page a browser ended up on after following redirects. */
export interface Page {
  readonly url: string;
  readonly status: number;
  readonly body: string;
}

/** Just enough of a browser to sign in: follows redirects and, like browsers on localhost, shares cookies across ports. */
export class Browser {
  readonly #cookies = new Map<string, string>();
  readonly #hosts: Readonly<Record<string, string>>;

  /** Hosts, with their ports, that it reaches at others, as a hosts file would send a name to loopback. */
  constructor(hosts: Readonly<Record<string, string>> = {}) {
    this.#hosts = hosts;
  }

  get(url: string): Promise<Page> {
    return this.#follow(url, { method: "GET" });
  }

  /** Drops the cookies whose names start so, as when one site's session ends. */
  forget(prefix: string): void {
    for (const name of [...this.#cookies.keys()]) if (name.startsWith(prefix)) this.#cookies.delete(name);
  }

  /** Follows the first link on a page whose address matches. */
  follow(page: Page, address: RegExp): Promise<Page> {
    const href = [...page.body.matchAll(/<a[^>]*href="([^"]*)"/g)].map(([, found = ""]) => unescapeHtml(found)).find((found) => address.test(found));
    if (href === undefined) throw new Error(`no link to ${address} on ${page.url}`);
    return this.get(new URL(href, page.url).href);
  }

  /** Submits the first form on a page. */
  submit(page: Page, fields: Record<string, string>): Promise<Page> {
    return this.#follow(formAction(page), { method: "POST", body: new URLSearchParams(fields) });
  }

  async #follow(url: string, init: RequestInit): Promise<Page> {
    let response = await this.#fetch(url, init);
    while (response.status >= 300 && response.status < 400) {
      url = new URL(response.headers.get("location") ?? "", url).href;
      response = await this.#fetch(url, { method: "GET" });
    }
    return { url, status: response.status, body: await response.text() };
  }

  async #fetch(url: string, init: RequestInit): Promise<Response> {
    const cookie = [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const target = new URL(url);
    target.host = this.#hosts[target.host] ?? target.host;
    const response = await fetch(target, { ...init, redirect: "manual", headers: { accept: "text/html", cookie } });
    for (const setCookie of response.headers.getSetCookie()) this.#keep(setCookie);
    if (response.status >= 300 && response.status < 400) await response.body?.cancel();
    return response;
  }

  #keep(setCookie: string): void {
    const [pair = ""] = setCookie.split(";");
    const separator = pair.indexOf("=");
    this.#cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
  }
}

function formAction(page: Page): string {
  const action = /<form[^>]*action="([^"]*)"/.exec(page.body)?.[1];
  if (action === undefined) throw new Error(`no form on ${page.url}`);
  return new URL(unescapeHtml(action), page.url).href;
}

/** An attribute's value as a browser reads it. Go's templates write '+' as &#43; and '&' as &amp;, among others. */
function unescapeHtml(text: string): string {
  const named: Readonly<Record<string, string>> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return text.replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
    return named[name.toLowerCase()] ?? entity;
  });
}
