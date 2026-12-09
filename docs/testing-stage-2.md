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
- [ ] On the route's map, expect numbered pins in the order of the list and
      a ring for home; a leg with a crossing is dotted, with a line under
      the map saying so. Tap a pin. Expect: a small box with the stop's
      name, nights and dates and **Open stop**. Tap a line: from → to, the
      drive and **Open leg**. Swiping with one finger over the map scrolls
      the page (a hint says to tap the map first); after a tap it moves the
      map. Pinching zooms at any time; + and − zoom; the corner button
      fits the whole route again.
- [ ] Tap the pin icon on a stop in the list. Expect: the page scrolls up to
      the map, with that stop's box open.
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

- [ ] Open **Places**. Expect: every place of the trip under quiet headings
      such as "England", "Scotland", "Wales" (a minute after a new trip the
      regions are still being looked up; they appear by themselves), each
      with a small picture, the routes it is used in ("Not used in an
      itinerary" for one no route uses any more), quiet counts of ideas and
      comments, and three stars on the right. A line at the top says what
      the stars mean: 3 must see, 2 want to, 1 maybe.
- [ ] Tap the second star of a place lower in a group. Expect: two stars
      light up, a notice "Gave … 2 stars." with **Undo**, and the place
      moves up within its region. Tap the second star again: the stars are
      cleared. On the route pages its stops show two small stars after the
      name.
- [ ] Tap **By stars** at the top. Expect: one list without headings, the
      places with three stars first. Close the app and open Places again:
      it is still by stars on this phone (the other phone keeps its own
      choice). Tap **By region** to go back.
- [ ] Open a place. Expect: its region and country under the name ("Wales ·
      United Kingdom"). Tap it, type "Snowdonia", save. Expect: on Places
      the place now has a heading of its own. Open it again and tap **Look
      it up again**: it goes back to the looked-up region.

**Pictures**

- [ ] Open a place, e.g. Bath. Expect: a large picture at the top; swipe it
      sideways for the next one (a counter says "2 / 4"). Under the picture,
      always, a small line with who made it and its licence; tapping the
      name opens the picture's page on Wikimedia. Tap the picture itself:
      it opens larger, with the same line.
- [ ] Tap **…** on the picture, **Hide this picture**. Expect: it is gone,
      with **Undo** in the notice. Hide one again, then **…** → **Hidden
      pictures (1)** → **Show again**: it is back.
- [ ] Swipe to another picture, **…** → **Use as cover**. Expect: it moves
      to the front, and the same picture now shows for that place on
      Places, on the route's card under **Itineraries** and on its stop's
      page.
- [ ] **…** → **Look for pictures again**. Expect: a calm "Looking for
      pictures of …" while it looks, then the pictures again. A place with
      no pictures at all shows no empty frame, only its name.
- [ ] Open a route's page. Expect: a strip of its places' pictures under the
      title, each with the place's name; swipe it sideways; tap one to open
      that stop. Each stop in the list has a small picture before its name,
      and a pin's box on the map shows it too.
- [ ] Open **Itineraries**. Expect: up to three small pictures beside each
      card's map, so the routes look different at a glance; the cards are
      no taller than before.
- [ ] Go back to the trips list. Expect: a band of up to four pictures above
      the trip's name (from the chosen route); a trip without pictures
      looks as before. The Brief shows the same band larger, with **Picture
      credits** to open under it.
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

**Ferries and other connections** (the "Scotland & the North" example)

Make a trip from Antwerp starting on a Saturday, 12 nights, at most 4 h
of driving a day, with a route of Newcastle upon Tyne (2 nights),
Edinburgh (3), Pitlochry (2), Alnwick (1) and York (2). Copy that route
(**Copy** in its menu) and call the copy "By ferry". Do this part on a
phone first, then look at it on a laptop.

- [ ] On the original route, expect a red line under Newcastle: the drive
      from Antwerp through the Channel Tunnel is far over 4 h, and the
      totals say 10 nights, 2 short.
- [ ] On "By ferry" tap **Edit stops**, then **Add a connection**. Choose
      **Ferry**, from *IJmuiden ferry terminal*, to *North Shields ferry
      terminal*, name *DFDS IJmuiden – Newcastle*, duration 16 h 15 (from
      DFDS's timetable), one night on board, the DFDS link, and **At the
      start: on the way out**. Expect: a notice "Added the ferry …" with
      Undo, and the ferry as its own quiet row at the top with a ship icon,
      "16 h 15, as entered · 1 night on board" and the departure and
      arrival dates. Above it the drive from Antwerp to IJmuiden, under it
      the short drive from North Shields to Newcastle. Newcastle now starts
      a day later.
- [ ] Add the way home: **Ferry**, from *Hull ferry terminal* to
      *Rotterdam Europoort*, *P&O Hull – Rotterdam*, 12 h, one night on
      board, and leave **At the end: on the way home**. Expect: the ferry
      last, then the drive from Europoort back to Antwerp.
- [ ] Tap **Done**. Expect in the totals: "12 of 12 nights, 2 of them on
      board", a Driving line, a "2 connections" line of its own with the
      ferries' time, door to door, and "Longest driving day: Pitlochry to
      Alnwick, 3 h 14". No red lines anywhere: no day is over 4 h.
- [ ] On the map, expect each ferry as a blue dashed line between two small
      diamonds, unlike the green roads. Tap a ferry's line. Expect: a box
      with the ferry's name, from → to, its time and night on board, and
      **Open leg**. Tap it. Expect: the ferry's own page with "16 h 15, as
      entered", "about 487 km in a straight line", the night on board and
      both dates.
- [ ] Back in **Edit stops**, open York's menu and tap **Move down**.
      Expect: York goes after the ferry home (a notice "Moved York to stop
      5."); move it back up. Drag a ferry by its handle and drop it
      elsewhere, then back: it moves like a stop.
- [ ] Open the ferry home's menu, **Edit connection**, change the minutes
      to 30, **Save**. Expect: "12 h 30, as entered" on its row. Then
      **Remove…** it, confirm, and tap **Undo** in the notice. Expect: it
      is back in the same place.
- [ ] Open **Itineraries**. Expect: on the "By ferry" card each ferry as a
      quiet row between the stops, the nights "12 nights, 2 of them on
      board", the connections on their own line, and the blue dashed lines
      on the small map.
- [ ] Open **Places**. Expect: the four terminals last, under "Ports and
      stations", each saying "Ferry port for … in “By ferry”", their stars
      faint until you point at them. Open one: it says which ferry leaves
      or arrives there, with a link to the ferry's page.
- [ ] Tap **To book ahead** on the route. Expect: both ferries in route
      order, with their dates and the operators' links.
- [ ] On a laptop, point at a ferry's row: its line and both ends light up
      on the map. Point at the line: the row lights up.

**Together**

- [ ] Both open the same route's page. One of you moves a stop or changes
      nights.
      Expect: the other phone shows it within a couple of seconds, with a
      short note saying who changed what. Nothing needs reloading.
- [ ] While one of you has the assistant making changes, the other watches
      Itineraries. Expect: the cards update by themselves.
- [ ] Both change the same stop's nights at about the same time. Expect: the
      last change wins on both phones; nothing breaks.

**On a laptop** (a window at least about 1024 px wide)

- [ ] Open a trip. Expect: no "Route" tab under the trip's name; Brief,
      Itineraries and Places are the only tabs. Every page under them has
      a back link or is one of those three.
- [ ] Open **Itineraries**. Expect: the cards two or three across, and a
      click on a card's map opens that route.
- [ ] Open a route. Expect: the stops on the left and the map on the right,
      the map staying in view while the list scrolls. Point at a stop in
      the list: its pin lights up; point at a pin: its stop lights up.
      Click a pin: the list scrolls to that stop and its box opens.
- [ ] With the pointer on the map, turn the scroll wheel. Expect: the page
      scrolls and a hint says to click the map first. Click the map, then
      scroll: the map zooms and the page stays still. Ctrl with the wheel
      (or a pinch on a touchpad) always zooms. Tab to the map: arrow keys
      move it, + and − zoom, Tab reaches each pin, Enter opens its box.
- [ ] Press **Edit stops** on the route. Expect: editing works as on a
      phone, with the map still beside the list.
- [ ] Open **Places**, a place, a stop and a leg. Expect: a map beside the
      text instead of under it, and lines of text that stay a comfortable
      length. Brief, the trips list, Settings and Sharing stay one centred
      column.
- [ ] Open **Places**. Expect: the groups on the left, the map on the right.
      Point at a region's heading: its places light up on the map. Hover a
      star to see what it means.
- [ ] Open a place. Expect: the pictures above the name, with arrows on the
      picture; click into it and use the arrow keys to move. A route's page
      has its strip of pictures above both the list and the map, and the
      map still starts within the window.
- [ ] Open the **Assistant**. Expect: it opens as a panel on the right; the
      page beside it stays usable (scroll, click, open other pages) and
      narrows to make room. Close it and the page widens again.

**Conversations with the assistant**

On a phone, then on a laptop; first on your own, then with the other person
on the trip.

- [ ] Open the **Assistant** and ask something. Close it, reload the page,
      open it again. Expect: the same conversation, with your question and
      its answer.
- [ ] Tap the speech-bubbles button at the top of the panel. Expect: a list
      of conversations, newest first, each with who started it and when.
      Tap **New conversation**, ask something else, then switch back to the
      first through the list. Expect: each keeps its own messages.
- [ ] Open a place, say Bath, and tap **Ask the assistant about Bath** under
      its ideas. Expect: a new conversation "About Bath", three starters
      (places to eat, things to see and do, public transport) and "Looking
      at: Bath" above the message box. Tap **Places to eat**. Expect: real
      places with links, saved as ideas; on the place page they sit under
      **Eat**.
- [ ] Open the list while on Bath. Expect: Bath's conversations first under
      "About Bath", the rest under "Other conversations".
- [ ] In the panel's menu (three dots): **Rename…**, then **Summarise older
      messages**, then **Delete…**. Expect: the new name in the header and
      the list; a thin line saying older messages are summarised (you still
      see them all); delete asks first, says it is removed for everyone,
      and the list opens without it.
- [ ] With two of you on the same conversation: one asks, the other
      watches. Expect: the other sees "Ann is asking…", cannot send until
      the answer is done, then sees the question with Ann's name and the
      answer. If one of you deletes or renames it, the other's panel follows
      with a short sentence.
- [ ] On a laptop. Expect: the list and the conversation both fit in the
      panel beside the page; the page stays usable.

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
- The laptop layout (no Route tab, the list and map side by side and
  pointing at each other, a pin's box opening its stop, the scroll-wheel
  rule, the assistant beside the page, the itineraries grid) runs as browser
  tests at 1280×800 too.
- The two-ferry example above, built through the page on a copy of a route
  (rows, dates, 12 nights with 2 on board, no day over the limit, the
  ferry's line and its page), a stop moved past a ferry, a duration
  changed, a ferry removed and undone, and the ports on Places, run as
  browser tests on a phone and a laptop, with the terminals and drives
  recorded beforehand.

These checks used a scripted stand-in for the AI model and recorded routing
and search answers, because no AI key or search service was available yet.
The first real conversation with a real model is yours; if it behaves oddly
(asks several questions at once, stops half way, states distances that are
not on the cards), that is useful to hear.

## Known limits

- Conversations are kept until someone deletes them; there is no search
  in old ones.
- If the phone was asleep, the page catches up when you come back to it.
