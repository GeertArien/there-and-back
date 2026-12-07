# Trying out users and sharing

Sign-in with your own accounts, trips shared between the two of you, and
personal tokens for chat clients. Do this on your two phones, each signed
in as yourself. "You" is whoever signs in first; "your wife" is the other.

## Before you start

1. Set up the Authelia client and the app's `OIDC_*` variables and `APP_URL`
   as in the README ("Users and sign-in"). Put both of you in the allowed
   group, and only you in the admin group (or leave `OIDC_ADMIN_GROUP` unset:
   then whoever signs in first is the admin).
2. Restart the container. Expect a line in the log starting with
   `auth: oidc`.

## Things to try

**Signing in, and the trips from before**

- [ ] On your phone, open the app. Expect a calm page with **Sign in**. Tap
      it, sign in at Authelia, and land back on the trips list.
- [ ] Expect every trip you had before sign-in on your list: the first one
      to sign in gets them.
- [ ] Open a trip. At the top of the Brief, expect a quiet line **Share this
      trip** next to **Edit**.
- [ ] On your wife's phone, sign in. Expect "No trips yet": nothing is
      shared with her yet.

**Sharing**

- [ ] Leave her phone on the trips list. On yours, open a trip, tap **Share
      this trip**. Expect the Sharing page: you, with "owner · you", and
      under **Share with** her name. Tap **Share**.
- [ ] Expect on her phone, without touching it: the trip appears on her
      list with "Shared by <your name>", and a short notice "<your name>
      shared "<trip>" with you."
- [ ] Your trips list says "Shared with <her name>" under that trip.
- [ ] If nobody is under **Share with**, expect a sentence saying someone
      has to sign in once first. That is the case until she has signed in.

**Working on it together**

- [ ] Both open the same trip. She edits the brief; you see it change within
      a second or two, with a notice. You change something; she sees it.
- [ ] Your own changes do not show a notice on your own phone.
- [ ] On her phone, open the line at the top of the Brief ("Shared by …").
      Expect the list to read only: no **Remove**, no **Share with**, and a
      **Leave this trip** button.

**Stopping sharing, and leaving**

- [ ] Let her keep the trip open. On your Sharing page tap **Remove** next to
      her name. Expect a question saying she will no longer see it and that
      this cannot be undone. Confirm.
- [ ] Expect on her phone: she is moved to her trips list with "<your name>
      stopped sharing "<trip>" with you.", the trip gone, and no red error.
- [ ] Share it with her again. On her phone, Sharing → **Leave this trip** →
      **Leave**. Expect her trips list with "You left "<trip>"." On your
      Sharing page she disappears, with a notice.

**A chat client with a personal token**

- [ ] On your phone, Settings (the gear) → **Access tokens**. Type a name
      (say "Laptop") and tap **Make a token**. Expect the token once, with
      **Copy**, a sentence that it will not be shown again, and the MCP
      address and header to paste.
- [ ] Connect a chat client with it (README, "Connecting an MCP client").
      Ask it to list your trips: expect exactly your trips, also the shared
      ones, and nothing of hers that is not shared.
- [ ] Back in Settings, the token shows when it was last used. Tap
      **Revoke** and confirm. Expect the chat client to be refused from now
      on.

**Admin and not**

- [ ] On your phone (the admin), Settings → AI looks as before: providers,
      **Add a provider**, the assistant's choice.
- [ ] On her phone, Settings → AI says what the assistant uses in a sentence
      and "Only an admin of this app can change these settings.", with no
      form.

**Signing out, and the way back without sign-in**

- [ ] Settings → **You** shows your name and username "from your account",
      and **Sign out**. Sign out: expect the sign-in page.
- [ ] If Authelia is ever down: remove the `OIDC_*` variables, set
      `API_AUTH_TOKEN`, restart. Expect the app as before sign-in (name and
      token on first use, Settings → **You**, **Access**, **AI**, no sharing
      line on the brief), with every trip visible. Set the variables again
      to go back; nothing is lost.
