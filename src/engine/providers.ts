import type { SignInProvider, State } from "./state.ts";

/** A provider as the owner gives it, before Mayfly names it. */
export type NewProvider = Omit<SignInProvider, "id">;

/** A provider as a page shows it: never its secret. */
export type ProviderView = Omit<SignInProvider, "clientSecret">;

// The sign-in service's own way in, with a password, which a provider's name can't take.
const PASSWORDS = "local";
const LONGEST_NAME = 40;

/** Adds a provider people may sign in through, named for the sign-in page from what the owner calls it. */
export function withProvider(state: State, { name, issuer, clientId, clientSecret }: NewProvider): { readonly state: State; readonly provider: SignInProvider } {
  const called = name.trim();
  if (called === "" || called.length > LONGEST_NAME) throw new Error(`Name the provider in 1 to ${LONGEST_NAME} characters`);
  const provider = { id: idFor(called), name: called, issuer: issuerOf(issuer), clientId: required(clientId, "client ID"), clientSecret: required(clientSecret, "client secret") };
  if (providersOf(state).some((other) => other.id === provider.id || other.name.toLowerCase() === called.toLowerCase())) throw new Error(`\`${called}\` is here already`);
  return { state: { ...state, providers: [...providersOf(state), provider] }, provider };
}

/** Removes a provider: no one signs in through it again. */
export function withoutProvider(state: State, id: string): State {
  if (!providersOf(state).some((provider) => provider.id === id)) throw new Error("That provider isn't here");
  return { ...state, providers: providersOf(state).filter((provider) => provider.id !== id) };
}

export function providersOf(state: State): readonly SignInProvider[] {
  return state.providers ?? [];
}

export function providerView({ clientSecret: _secret, ...view }: SignInProvider): ProviderView {
  return view;
}

// Letters and digits from the name, so the sign-in page's addresses read as it does.
function idFor(name: string): string {
  const id = name
    .normalize("NFKD")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  if (id === "") throw new Error("Name the provider with a letter or digit in it");
  return id === PASSWORDS ? `${id}-provider` : id;
}

// Where its discovery starts: http or https, with no query or fragment. As typed, since the sign-in service checks it against what
// the provider calls itself, letter for letter, a final slash included.
function issuerOf(text: string): string {
  const issuer = text.trim();
  const url = URL.parse(issuer);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:") || url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "" || issuer.includes("?") || issuer.includes("#")) {
    throw new Error("Enter the provider's issuer URL, such as https://accounts.google.com");
  }
  return issuer;
}

function required(text: string, what: string): string {
  const value = text.trim();
  if (value === "") throw new Error(`Enter the ${what} the provider gave Mayfly`);
  return value;
}
