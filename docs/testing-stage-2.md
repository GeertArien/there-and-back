# Trying out stage 2

The web app and the built-in assistant. Do this on your phones, each on your
own, with the same trip open.

## Before you start

1. Update the container to the newest image and set, next to what stage 1
   needed: `SECRETS_KEY` (from `openssl rand -base64 32`; keep a copy apart
   from your database backups) and `SEARXNG_URL`. See "Stored keys" and "Web
   search" in the README. SearXNG must have the JSON format switched on. If
   your `.env` still has `AI_PROVIDER`, `AI_API_KEY` or `AI_MODEL`, remove
   them: they are no longer read.
2. Open `https://<your-host>/` on your phone. The first time it asks for your
   name and the access token. Use your own first name: it is shown next to
   the changes you make.
3. Add the assistant's provider in the app: open a trip and tap the gear.
   Settings is one page: **You** (your name), **Access** (the token) and
   **AI**; scroll to **AI**. **Add a provider** (Anthropic with your API key),
   tap **Test** (expect "The provider answered with claude-opus-5-5."), save,
   and under **Assistant** choose it and tap **Use this for the assistant**.
   Expect: "The assistant uses: Anthropic / claude-opus-5-5", the provider
   listed with "Key saved", and the key never shown again.

## Things to try

**The brief**

- [ ] Tap **New trip**, call it "UK road trip". Expect: the Brief page, mostly
      empty.
- [ ] Tap **Assistant**, then **Brief interview**. Answer the questions.
      Expect: one short question at a time, then a line "Updated the brief…"
      with an Undo button, and the Brief page filled in behind the panel.
- [ ] Close the assistant, tap **Edit** on the Brief, set a start date, save.
      Expect: the date shows on the Brief. On the other phone it appears by
      itself within a couple of seconds.

**Options**

- [ ] In the assistant tap **Generate options**. This takes a minute or two.
      Expect: lines such as "Created …" appearing one by one, then a short
      comparison of four to six routes. All driving figures come from the
      routing service.
- [ ] Open **Compare**. Expect: one card per route with a small map, the
      stops with nights and dates, total distance, driving time and the
      longest drive. No red warnings on a fresh set of options.

**Mixing**

- [ ] In the assistant tap **Mix options** and say, for example, *"take the
      coast from Southern Coasts and Wales from Wales and the Marches"* (use
      the names of two of your routes). Expect: one new route built from both,
      the two originals untouched, one line "Created …" with an Undo button,
      and a short summary of which stops came from which route, with totals
      from the routing service. When it is not clear what you want, it first
      asks one short question naming your routes.
- [ ] Open **Compare**. Expect: the new route as an extra card, its nights
      adding up and no red warnings (or the assistant said what it could not
      fix); the two originals look exactly as before. Ideas you had on a
      stop it took are on the new route too.
- [ ] Without the button, ask for a mix in your own words, e.g. *"combine
      the first half of Grand North with the Wales part of Wales and the
      Marches"*. Expect: the same kind of result.
- [ ] By hand, if you prefer: **Copy** a route from its **…** menu as "Our
      mix", then open **Mix**. Drag a stop by its dotted handle (or use its
      **…** menu: Move up, Move down, Move to…) and change nights with **−**
      and **+**. Expect: drive times and totals follow, a plain sentence
      appears where a drive is too long or the nights no longer add up, and
      **Undo** in the notice puts it back.
- [ ] Back on **Compare**, tap **Choose this route** on the mixed route.
      Expect: it says Chosen; choosing another one moves the mark.

**Stops and ideas**

- [ ] Tap a stop's name. Expect: its page with the reason, a small map and
      its ideas.
- [ ] Add an idea by hand, with a link, and tick **Book ahead**. Expect: it
      appears in the "To book ahead" list below, together with the rest of
      that route.
- [ ] Ask the assistant: *"Find a few things to do in Bath and add them as
      ideas"*. Expect: it searches the web, then adds ideas that each have a
      link to where it found them; each addition has an Undo button.

**Together**

- [ ] Both open the same trip. One of you moves a stop or changes nights.
      Expect: the other phone shows it within a couple of seconds, with a
      short note saying who changed what. Nothing needs reloading.
- [ ] While one of you has the assistant making changes, the other watches
      Compare. Expect: the cards update by themselves.
- [ ] Both change the same stop's nights at about the same time. Expect: the
      last change wins on both phones; nothing breaks.

**From a chat app (MCP)**

- [ ] With the web app open on a phone, change the trip from your chat app
      (see stage 1). Expect: the phone shows the change within a couple of
      seconds.

## What was already checked

- Two phone-sized browser windows on one trip: a copy made in one appeared in
  the other at once, a moved stop within half a second.
- The whole flow in the built-in chat: interview, four options (21 nights
  each, no drive over the limit), copy one, move a stop in from another
  option, choose it, add researched ideas with links to a stop.
- That flow, dragging, and live updates run as browser tests on every change.

These checks used a scripted stand-in for the AI model and recorded routing
and search answers, because no AI key or SearXNG address was available yet.
The first real conversation with a real model is yours; if it behaves oddly
(asks several questions at once, stops half way, states distances that are
not on the cards), that is useful to hear.

## Known limits

- A long ferry counts as driving time.
- Chats are not saved: closing the browser tab forgets the conversation (the
  changes it made stay).
- If the phone was asleep, the page catches up when you come back to it.
