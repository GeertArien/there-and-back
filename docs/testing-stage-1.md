# Trying out stage 1

Stage 1 has no screens yet. What you can try is the planner itself, by talking
to it from a chat app (Claude, or any other client that speaks MCP). A phone
works as long as the chat app on it can use your MCP connection.

## Before you start

1. Start the app on the server (see "Quick start" in the README) with a
   routing and a geocoding provider set. Without a key, this works:
   `ROUTING_PROVIDER=osrm`, `OSRM_BASE_URL=https://router.project-osrm.org`,
   `GEOCODING_PROVIDER=nominatim`.
2. Open `https://<your-host>/api/health`. You should see `"status":"ok"`.
3. Connect your chat app to `https://<your-host>/api/mcp` with your token
   (see "Connecting an MCP client" in the README). The app should list about
   twenty tools and two prompts.

## Things to try

- [ ] **Start a trip.** Say: *"Create a trip called UK road trip."*
      Expect: a confirmation with the trip's name.
- [ ] **The interview.** Start the prompt **Brief interview** (or say *"Interview
      us for the brief of this trip"*). Expect: a few short questions, one at a
      time (pace, longest drive, ferry or tunnel, cities or countryside,
      must-sees), then a summary of what was saved.
- [ ] **Or paste the brief.** Say: *"Trip around the UK by car, leaving from
      Antwerp, 3 weeks. We don't want to see everything. 1-2 nights where there
      is one good thing to see, 3-4 nights where there is more to do or it's a
      nice place to relax. No drive longer than 4.5 hours."*
      Expect: it saves Antwerp as the start, 21 nights and the 4.5 hour limit.
- [ ] **Options.** Start the prompt **Generate options**. Expect: four to six
      routes that really differ (south coast, Wales, the north, Scotland…),
      each with a list of stops and nights that add up to 21, the total
      distance, and the longest drive. The driving figures come from the
      routing service; ask *"where do those numbers come from?"* if in doubt.
- [ ] **Break a rule on purpose.** Say: *"Remove Keswick from the Scotland
      option."* Expect: it tells you the nights no longer add up and that one
      drive is now too long, and offers to fix it.
- [ ] **Undo.** Say: *"Undo that."* Expect: Keswick is back, with the same
      nights as before.
- [ ] **Mix.** Start the prompt **Mix options** and say: *"Take the coast from
      the south coast option and Wales from the Wales option, and call it Our
      mix."* Expect: one new route built from both, the two originals
      unchanged, nights that add up to 21, no drive over 4.5 hours, and a short
      summary of what came from which option, with the routing service's
      figures. Without what to mix, it first asks one short question naming
      the options.
- [ ] **Choose.** Say: *"Mark Our mix as the chosen one."* Then ask *"Which
      option is chosen?"* Expect: only Our mix.
- [ ] **Dates.** Say: *"We leave on 3 July."* then *"Show me Our mix with
      dates."* Expect: an arrival and departure date for every stop and the day
      you are home again.
- [ ] **Ideas.** Say: *"Add an idea to Bath: Roman Baths, book ahead."* then
      *"What do we need to book ahead in Our mix?"* Expect: the Roman Baths in
      the list.
- [ ] **Both of you.** Each connect your own chat app and change the same trip.
      Expect: each of you sees the other's changes when asking for the trip
      again.

## What was already checked

With the brief above and real routing (OpenStreetMap data), five routes were
created through an MCP client, each 21 nights and with no drive over 4.5 hours.
For example: Antwerp to Rye is 310 km and 3 h 43 including the Channel
crossing; the longest drive in any of the five is Glencoe to Keswick at
4 h 25.

## Known limits

- A long ferry (Hull, Newcastle) counts as driving time, so it breaks the
  "longest drive" rule.
- The web screens and the built-in assistant come in stage 2.
