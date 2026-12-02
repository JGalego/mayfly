import { readJson, writeJson } from "../../adapters/json-file/json-file.ts";
import type { MailAccount } from "../shared/mail-account.ts";
import type { BackupInput } from "../shared/pond-status.ts";
import type { KeyStore } from "../shared/model-provider.ts";

/** What only Mayfly may read: API keys, each under the endpoint it was given for, and the mail account. */
interface Secrets {
  readonly keys: Readonly<Record<string, string>>;
  readonly mail?: MailAccount;
  /** Where the backups go and what unlocks them. */
  readonly backup?: BackupInput;
}

export interface SecretsFile {
  readonly keys: KeyStore;
  readonly mail: { account(): Promise<MailAccount | undefined>; save(account: MailAccount): Promise<void>; remove(): Promise<void> };
  readonly backup: { get(): Promise<BackupInput | undefined>; save(settings: BackupInput): Promise<void>; remove(): Promise<void> };
  /** Brings back the keys and the mail account a backup holds, keeping this Pond's own where it has one. */
  restore(kept: unknown): Promise<void>;
}

/** The secrets in one file that only Mayfly's user can read, where a Pond has no secret storage but its disk. */
export function secretsFile(path: string): SecretsFile {
  // One change after another, so two at once never save over each other.
  let last: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<Secrets> => ((await readJson(path)) as Secrets | undefined) ?? { keys: {} };
  const change = (next: (secrets: Secrets) => Secrets): Promise<void> => {
    const changed = last.catch(() => undefined).then(async () => writeJson(path, next(await read())));
    last = changed;
    return changed;
  };
  return {
    keys: {
      get: async (endpoint) => (await read()).keys[endpoint],
      has: async (endpoint) => (await read()).keys[endpoint] !== undefined,
      save: (endpoint, key) => change((secrets) => ({ ...secrets, keys: { ...secrets.keys, [endpoint]: key } })),
      delete: (endpoint) => change(({ keys: { [endpoint]: _gone, ...keys }, ...secrets }) => ({ ...secrets, keys })),
    },
    mail: {
      account: async () => (await read()).mail,
      save: (account) => change((secrets) => ({ ...secrets, mail: account })),
      remove: () => change(({ mail: _gone, ...secrets }) => secrets),
    },
    backup: {
      get: async () => (await read()).backup,
      save: (settings) => change((secrets) => ({ ...secrets, backup: settings })),
      remove: () => change(({ backup: _gone, ...secrets }) => secrets),
    },
    restore: (kept) =>
      change((secrets) => {
        const { keys = {}, mail } = (kept ?? {}) as Partial<Secrets>;
        const account = secrets.mail ?? mail;
        return { ...secrets, keys: { ...keys, ...secrets.keys }, ...(account === undefined ? {} : { mail: account }) };
      }),
  };
}
