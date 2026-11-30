# Design: sign in with an account people already have

Status: proposed on 2026-11-30.

Everyone signs in to an app with an email and a password Mayfly made of six random words, which the owner sends each person. One sign-in then lasts 30 days on that device, across every app, and a password manager can fill it, but the first time on each device someone types it. On a Pond, where a phone is the main way in, that is most sign-ins, and it is the owner's first complaint about using one.

The goal is for people to sign in with an account they already have, through whichever provider the owner chooses, with no password from Mayfly. Mayfly isn't tied to any one provider: Tailscale is one choice among many. Passwords stay, for anyone without such an account, and as the way in that needs no one else.

## Proposal

Sign-in already goes through Dex, which brokers other providers through its connectors. The owner adds a provider in **Settings → People → Sign-in** with four things: its name, its issuer URL, and the client ID and secret it gave Mayfly. Each becomes a Dex OpenID Connect connector, and Dex's sign-in page lists them above the email and password. One form covers Google, Microsoft, GitLab, Authentik, Keycloak, Pocket ID, which signs in with passkeys, and Tailscale's `tsidp`.

```mermaid
flowchart LR
  browser(["Browser"]) --> proxy["oauth2-proxy<br/>in the app's pod"]
  proxy -->|"not signed in"| dex["Dex<br/>one issuer"]
  dex -->|"email and password"| local["Mayfly's people"]
  dex -->|"Sign in with …"| provider(["The owner's provider"])
  proxy -->|"email, groups"| runtime["Runtime"] --> app["App"]
```

### Who gets in

Mayfly's list of people stays the only list, by email, and the owner still shares each app with people on it. A provider proves an email, nothing more:

- Dex gives each sign-in through a provider one group, `email-` and the email, with `newGroupFromClaims`. It ignores the provider's own groups, as it does unless `insecureEnableGroups` is on, so no provider can claim the owner's group or anyone else's.
- Each app's proxy lets in the email groups of the owner and of each person the app is shared with, beside the password groups it lets in today. Its settings list groups in YAML, so a group may now hold `@` and `+` too. An email with other characters, which Mayfly's list allows, signs in with its password alone.
- Groups match exactly, so a provider must give the email as Mayfly has it, in lower case. Google and Microsoft do for most accounts.
- oauth2-proxy refuses an email the provider says it hasn't verified. Dex passes that on in `email_verified`.

So a person signs in either way, with the same email, and sees the same records: apps keep records by email.

Removing a person, or no longer sharing an app with them, deploys the app again without their groups, and the proxy checks the groups on every request, so their sessions end at once, as today. Removing a provider stops new sign-ins through it. Sessions it opened last until they expire, at most 7 days, unless the owner removes the person too.

### Who is who

Apps see `user.email` as today, and `user.groups` holds `owner` for the owner, whichever way they signed in. The runtime adds it when the email is the owner's, which Mayfly passes to each app as `MAYFLY_OWNER`, beside `MAYFLY_SIGN_OUT`. Mayfly runs every app again after it updates, built on its new runtime, so this reaches apps made before.

### Where people come back

A provider sends people back to Dex at the redirect address the owner registers with it, which Settings shows beside the form:

| Where Mayfly runs | Redirect address |
|---|---|
| A Pond, or a computer with phone access on | Dex on the tailnet name, as phones reach it: `https://<host>.<tailnet>.ts.net:25556/dex/callback` |
| A computer with phone access off | `http://localhost:5556/dex/callback` |

Dex keeps a sign-in under way by its own ID, which it passes to the provider as the state, not in a cookie, so a laptop that started at `localhost` finishes on the tailnet name and lands back on the app's localhost door. Turning phone access on or off changes the address, and Settings says to update it with each provider.

### When a provider is down

Dex looks each provider up as it starts. One that doesn't answer is left out until Dex next starts, and the rest work, passwords included: Dex 2.46 starts on the connectors it could open. Dex also fills in `$VARIABLES` in its settings unless told not to, which would change a client secret holding a `$`, so Mayfly turns that off.

## What the owner does

Once per provider: register Mayfly with it as a web application, with the redirect address, and paste its issuer, client ID and secret into Settings. Google, Microsoft and the like take a few minutes in their consoles. A provider the owner runs at home, such as Pocket ID or `tsidp`, registers clients in its own admin page.

## Not in this

- Linking accounts. A person is their email: whatever provider proves it, they're the same person.
- A provider's own groups, roles or allowed domains.
- SAML, LDAP and GitHub's non-OIDC sign-in, which Dex supports but the form doesn't.
- Suggesting people to share with from the network Mayfly runs on. Tailscale lists the login names of the people on a tailnet, and Share could offer them with one tap. That comes after, through the network's port, so a network that can't list people shows none.

## Checks

- Unit: Dex's config with providers, each app's allowed groups, the runtime's groups, the form's checks, and the redirect address in each place.
- Integration, on Podman: a second Dex stands in for a provider. A shared person signs in to an app through it with no Mayfly password. Someone it isn't shared with is refused. The owner signed in through it is `owner` in the app. Dex's own accounts are always verified, so refusing an unverified email rests on oauth2-proxy's default, `insecure_oidc_allow_unverified_email` off, which Mayfly leaves as it is.

## Plan

1. The form, Dex's connectors, the email groups, the owner's group in the runtime, and the integration test.
2. Dex's sign-in page in Mayfly's look, listing the providers.
3. Suggestions in Share from the network.
