# Changelog

## Unreleased

### New

- **Hugging Face** is a provider: add a token and pick one of the models it hosts.
- Each model shows its provider's logo, an OpenAI-compatible one's read off its endpoint.
- On an iPhone, add your Pond's page to the Home Screen and it opens **already paired**, with nothing to copy.
- A model can run **on your computer**: pick a file from Hugging Face, and Mayfly downloads it, checks it and runs it in Podman with llama.cpp.

## 0.4.0

In Podman Desktop, open **Extensions**, choose **Install custom…**, and enter `ghcr.io/jgalego/mayfly-extension:0.4.0`.

### New

- **Apps keep records.** An app declares the kinds of record it keeps, and the runtime checks each one. Every version is tried on a copy of the records, and one they don't fit doesn't deploy.
- **Backups.** Mayfly copies an app's records before each change that could touch them. An undo whose records don't fit offers the backup from before, and developer mode restores a backup or exports the records as JSON.
- **Make apps from your phone.** Pair a phone in Settings, then make and change apps from a page on your tailnet.
- **People** you share apps with are one list, each with a password you can choose.
- **Stop** ends the model's work under way.
- **Health** shows a line per service that opens its logs.
- **Usage** over the last hour and day, models with names of their own, and setup checks that tick off as they finish.

### Changed

- Messages are one short sentence, every button has an icon, and commands are highlighted as you type them.
- Small models' replies are read the way they write them: any code fence, a name however it's dressed, and the last code block.
- An app whose port another program holds moves to a free one, as sign-in does.
- Sign-in starts again only when something it needs changed, not on every deploy.
- Mayfly removes what work cut short left as Podman Desktop opens, and the setup checks name volumes of records nothing uses.

### Fixed

- **Tailscale no longer holds up Mayfly.** With phone access on, apps deploy, start and go, and phone access turns off, whatever Tailscale says. What it couldn't do shows in Settings, and Mayfly does it once Tailscale answers.
- **A password reset no longer locks out someone who was signed in.**
- **A restore cut short leaves the records as they were.** A copy replaces records only once it's whole.
- **Apps show as stopped when Podman stops answering**, and why shows once rather than every 10 seconds.
- **After an update, apps are tried on the new runtime** before they run on it.
- **The model hears when its edits didn't apply**, rather than that they did.
- **The trial refuses a home page with scripts the browser blocks**, such as an `onclick`.
- **Nothing waits for good**: a Podman command gives up after 10 minutes, and a model that goes quiet is said to have stopped answering.
- The state is written to disk before it replaces the last one, which stays as a fallback.

### Security

- Dex and oauth2-proxy are pinned by digest, as the runtime is.
- An app can't set another app's session cookie, or sign-in's.
- `/fix` sends an app's errors as `errors.txt`, which the conversation shows, fenced as data and without the paths anyone can choose.
- Keys with characters no key has are refused when saved.
- See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Earlier

See the [releases](https://github.com/JGalego/mayfly/releases).
