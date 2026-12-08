# Trying out stage 2

The web app and the built-in assistant. Do this on your phones, each on your
own, with the same trip open.

## Before you start

1. Update the container to the newest image and set, next to what stage 1
   needed: `SECRETS_KEY` (from `openssl rand -base64 32`; keep a copy apart
   from your database backups). See "Stored keys" in the README. Web search
   now comes from a tool server added in Settings → Tool servers (see "Tool
   servers" in the README); a `SEARXNG_URL` left in your `.env` is ignored.
   If your `.env` still has `AI_PROVIDER`, `AI_API_KEY` or `AI_MODEL`, remove
   them: they are no longer read.
2. Open `https://<your-host>/` on your phone. The first time it asks for your
   name and the access token. Use your own first name: it is shown next to
   the changes you make.
3. Add the assistant's provider in the app: open a trip and tap the gear.
   Settings is one page: **You** (your name), **Access** (the token), **AI**
   and **Tool servers**; scroll to **AI**. **Add a provider** (Anthropic
   with your API key), tap **Test** (expect "The provider answered with claude-opus-5-5."), save,
   and under **Assistant** choose it and tap **Use this for the assistant**.
   Expect: "The assistant uses: Anthropic / claude-opus-5-5", the provider
   listed with "Key saved", and the key never shown again.
4. For web search, under **Tool servers** tap **Add a tool server**: your
   search gateway's address and key, then **Test**. Expect: one sentence
   naming its tools (with a search-only key, `search_searxng_web_search`
   and `search_web_url_read`). Save it.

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

**Itineraries**

- [ ] In the assistant tap **Generate options**. This takes a minute or two.
      Expect: lines such as "Created …" appearing one by one, then a short
      comparison of four to six routes. All driving figures come from the
      routing service.
- [ ] Open **Itineraries** (the tabs are Brief, Itineraries, Places). Expect:
      one card per route with a small map, the stops with nights and dates,
      driving time and distance, the longest drive, and no red warnings on
      a fresh set. A route over the Channel has a line of its own for the
      crossing ("1 crossing 35 min · 58 km") and one for door to door;
      the Driving line never includes the crossing.

**Mixing**

- [ ] In the assistant tap **Mix options** and say, for example, *"take the
      coast from Southern Coasts and Wales from Wales and the Marches"* (use
      the names of two of your routes). Expect: one new route built from both,
      the two originals untouched, one line "Created …" with an Undo button,
      and a short summary of which stops came from which route, with totals
      from the routing service. When it is not clear what you want, it first
      asks one short question naming your routes.
- [ ] Open **Itineraries**. Expect: the new route as an extra card, its nights
      adding up and no red warnings (or the assistant said what it could not
      fix); the two originals look exactly as before. Ideas you had on a
      stop it took are on the new route too.
- [ ] Without the button, ask for a mix in your own words, e.g. *"combine
      the first half of Grand North with the Wales part of Wales and the
      Marches"*. Expect: the same kind of result.

**Changing one route by hand**

Mixing is the assistant's; by hand you change one route at a time on its own
page: reorder, add and remove stops, and change nights.

- [ ] On **Itineraries**, tap a route's name. Expect: its page, with a
      larger map and the stops as one list from home and back, the drive
      between each pair, nights, dates and totals, and no buttons on the
      stops. Tap a drive ("→ 2 h 10 driving · 140 km"). Expect: a page for
      that leg with its time, distance and a map; the back link returns to
      the route.
- [ ] Tap the drive that crosses the Channel. Expect: the line on the route
      reads "… driving · … km" with "+ car shuttle train 35 min" (or "+
      ferry …") after it. Its page lists Driving, the crossing by name
      (e.g. "Car shuttle train Le Shuttle") and Door to door, then a
      sentence measuring only the driving against the brief's limit ("The
      crossing does not count."). **Previous leg** and **Next leg** step
      along the route.
- [ ] Tap **Edit stops** (also on each card). Expect: a handle on the left
      of each stop, − and + where the nights were, and a **…** menu. Drag a
      stop by its handle to another place, or use **Move up** / **Move
      down** in its menu. Expect: the list keeps the new order at once,
      drive times and totals follow, and **Undo** in the notice puts it back.
- [ ] Tap **+** three times quickly on one stop. Expect: one notice (one
      change, one Undo), the dates below shift, and a plain sentence when
      the nights no longer add up.
- [ ] **Add a stop** at the bottom, e.g. York. Expect: it is added at the
      end and can then be moved. **Remove…** one from its menu. Expect: a
      question first, then a notice with **Undo** that brings it back.
- [ ] **Choose this route** at the top of the page. Expect: it says Chosen,
      also on its card on Itineraries; choosing another one moves the mark.
- [ ] Open the old addresses `…/route/options`, `…/route/mix` and
      `…/route/compare`. Expect: Itineraries each time.

**Stops, places and ideas**

- [ ] Tap a stop's name. Expect: its page with its nights and dates, the
      drive in and the drive out (each opens its leg page), and its place to
      read: description, a small map, ideas and how many comments there
      are. Nothing about the place can be changed here; **Open place** goes
      to the place's page.
- [ ] On the place's page, tap **Edit name and description** and change the
      description. Expect: the sheet says it is shared by the itineraries
      that use the place; after saving, every route that goes there shows
      the new text, and the notice has **Undo**.
- [ ] Add an idea by hand on the place's page, with a link, and tick **Book
      ahead**. Expect: it shows on the stop's page of every route through
      that place, and in its "To book ahead" list.
- [ ] Add a comment, then edit it. Expect: your name, the time and
      "edited". The other phone sees it without reloading. **Remove** it and
      tap **Undo**: it is back.

**Places**

- [ ] Open **Places**. Expect: every place of the trip, starred ones first,
      each with the routes it is used in ("Not used in an itinerary" for one
      no route uses any more) and quiet counts of ideas and comments.
- [ ] Tap the star of a place lower in the list. Expect: it moves to the
      top, and its stops show a small star on the route pages.
- [ ] **Add a place**, e.g. Portsmouth. Expect: its page opens, not used in
      an itinerary, with **Delete Portsmouth**. Delete it: back on Places,
      with **Undo**. Add a place the trip already has, e.g. Bath. Expect:
      no second Bath; its page opens with a notice saying so.
- [ ] Open a place that a route uses. Expect: no Delete button, but a
      sentence naming the routes that use it.
- [ ] Ask the assistant: *"Find a few things to do in Bath and add them as
      ideas"*. Expect: it searches the web, then adds ideas that each have a
      link to where it found them; each addition has an Undo button.
- [ ] Only once `FEATURE_REQUESTS_REPO` is set and your gateway offers the
      GitHub issue tools (see "Feature requests" in the README): tell the
      assistant *"I wish it could show the weather at each stop"*. Expect: it
      says the app cannot, checks for an existing request, and shows a short
      draft without your trip's places or dates, and files nothing yet.
      Answer *"yes"*. Expect: one new issue in that repository, labelled
      `from-app`, ending with your name, and its link in the chat.

**Together**

- [ ] Both open the same route's page. One of you moves a stop or changes
      nights.
      Expect: the other phone shows it within a couple of seconds, with a
      short note saying who changed what. Nothing needs reloading.
- [ ] While one of you has the assistant making changes, the other watches
      Itineraries. Expect: the cards update by themselves.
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
  each, no drive over the limit), the assistant mixing two of them, a copy
  of the mix adjusted by hand on its page (a stop moved, nights shifted),
  choosing it, researched ideas with links to a stop.
- That flow, editing a route's page (dragging by mouse and finger, Move up
  and down, nights, add, remove and undo), and live updates run as browser
  tests on every change.

These checks used a scripted stand-in for the AI model and recorded routing
and search answers, because no AI key or search service was available yet.
The first real conversation with a real model is yours; if it behaves oddly
(asks several questions at once, stops half way, states distances that are
not on the cards), that is useful to hear.

## Known limits

- Chats are not saved: closing the browser tab forgets the conversation (the
  changes it made stay).
- If the phone was asleep, the page catches up when you come back to it.
