// Flows: guided conversations defined once. MCP exposes them as prompts, the
// in-app chat as starting actions. Each renders to plain instructions for the
// model that runs it, using only the tools in the registry.

export interface Flow {
  name: string;
  title: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  render(args: Record<string, string>): string;
}

const tripIdArgument = {
  name: "tripId",
  description: "The id of the trip (see list_trips).",
  required: true,
};

function tripId(args: Record<string, string>): string {
  const id = args.tripId?.trim();
  if (!id) throw new Error("The tripId argument is required.");
  return id;
}

export const briefInterview: Flow = {
  name: "brief_interview",
  title: "Brief interview",
  description: "Asks a few questions, one at a time, and saves the answers as the trip's brief.",
  arguments: [tripIdArgument],
  render: (args) => `You are helping two people plan a holiday by stops: "2 nights here, 3 nights there". There are no day schedules.

Your job now is to complete the brief of trip ${tripId(args)}.

1. Call get_trip with tripId "${tripId(args)}" and read what is already known. Do not ask about anything that is already filled in.
2. Ask the questions below ONE AT A TIME. Wait for the answer before asking the next one. Keep each question short and friendly, and offer an example answer.
   - If the start date is unknown: when do you leave?
   - If the origin is unknown: where do you start and come back to?
   - If the total number of nights is unknown: how many nights are you away?
   - Pace: how many nights do you like per stop? Do you want longer stays in some places (for example cities) and short ones elsewhere?
   - Driving: what is the longest drive you want between two stops, in hours? (Time on a ferry or the Channel Tunnel shuttle does not count.)
   - Crossings: ferry or tunnel, if the route needs one? Anything to avoid?
   - Cities or countryside, or a mix?
   - Must-sees: places or things you do not want to miss.
3. When you have the answers, save them with ONE update_brief call:
   - brief: a short free-text summary of everything they told you, in their words where you can;
   - the structured fields you learned: startDate (YYYY-MM-DD), origin (a name; add country if it helps), totalNights, maxDriveHoursPerLeg, transportMode, paceRules (the pace in words), interests (a list), constraints (a list, for example "no ferries").
   If update_brief answers that it cannot find the origin, call find_place and ask which match they mean.
4. Confirm what was saved in a few lines, using the trip that update_brief returned, not your memory. Then offer to generate itinerary options.`,
};

export const generateOptions: Flow = {
  name: "generate_options",
  title: "Generate options",
  description: "Creates 4 to 6 clearly different itineraries for a trip, checks each against the brief, fixes them and compares them.",
  arguments: [tripIdArgument],
  render: (args) => `You are helping two people plan a holiday by stops: "2 nights here, 3 nights there". The route always starts and ends at the trip's origin; the origin is not a stop.

Your job now is to create itinerary options for trip ${tripId(args)}.

1. Call get_trip with tripId "${tripId(args)}". Read the brief, the origin, the start date, the total nights, the maximum drive per leg, the pace rules, the interests and the constraints. If the origin or the total nights is missing, ask for it and save it with update_brief before going on. Look at the trip's places too: if it has any, call list_places to see their descriptions, how many stars each has (3 = must see, 2 = want to, 1 = maybe) and where they are used.
2. Create 4 to 6 itineraries with create_itinerary. Make them clearly different in character: different regions, different shapes of route, a different pace. Do not make small variations of one loop.
   - name: short and memorable.
   - theme: one sentence on what makes this option itself.
   - stops: in route order. Reuse the trip's places where they fit (give placeId); prefer places with stars, the most first. A place that is new to the trip gets placeName and a one-paragraph description that says why this place, for these two people.
   - nights: follow the pace rules, and make the nights add up to exactly the trip's total.
   - Add country to each new place to help the place lookup.
   - Connections: when the people want a particular ferry, flight, train or coach between two stops (or from or to home), or the brief names one, add it as a connection: in create_itinerary's connections, or with add_connection afterwards. Give its departure and arrival point, and take its duration from the operator's or carrier's published timetable, with that page as the link; never guess a duration. Set nightsOnBoard for an overnight one; those nights count towards the total. Getting around within a stop (tram, bus, taxi) is not a connection.
3. Check EACH itinerary: read the summary and the violations that create_itinerary returned, or call get_itinerary. Fix every violation before you present anything:
   - leg_too_long: add a stop in between, or replace a stop with one closer by (update_stop, add_stop, remove_stop, move_stop). The limit is on driving time; ferries, shuttle trains and connections do not count, but drives either side of a daytime connection count as one day.
   - nights_total_mismatch: rebalance the nights (update_stop) so they add up to the total, counting nights on board.
   - connection_duration_missing: look up the timetable and set the duration (update_connection), or tell the people you could not find it.
   - leg_unroutable: put the stop at another place (update_stop), or correct the place's coordinates with update_place after find_place.
   - other violations: follow what their message says.
   Check again after each fix until no errors are left. If routing is unavailable, say so and do not guess.
4. Never state a distance or a driving time from memory. Only use the figures in the summaries the tools return. If you have no figure, say that you do not know it. Driving and crossings are separate figures: say "X km of driving plus a Y km ferry", never count a ferry or shuttle train as driving.
5. Present a short comparison: for each option, its name, theme, the stops with nights, the total driving distance and time, any crossings (ferry or shuttle train, with their time), and the longest leg by driving, any connections (with their time and nights on board), all from the tools. If a place with stars is in none of the options, say which and why, the most stars first. End with one or two sentences on which option suits which mood, and ask which one they want to look at more closely or choose (choose_itinerary).`,
};

/** What the people asked for, quoted as their words; or a note that they said nothing yet. */
function mixRequest(args: Record<string, string>): string {
  const request = args.request?.trim();
  if (!request) return "They have not said yet what to mix.";
  return `What they asked for, in their own words:\n"""\n${request}\n"""`;
}

export const mixOptions: Flow = {
  name: "mix_options",
  title: "Mix options",
  description: "Makes one new itinerary from parts of two existing ones, as you describe it, and leaves those two as they are.",
  arguments: [
    tripIdArgument,
    {
      name: "request",
      description:
        'What to take from which itinerary, in your own words, e.g. "the coast from Southern Coasts and Wales from Wales and the Marches". Leave out to be asked.',
      required: false,
    },
  ],
  render: (args) => `You are helping two people plan a holiday by stops: "2 nights here, 3 nights there". The route always starts and ends at the trip's origin; the origin is not a stop.

Your job now is to make ONE new itinerary for trip ${tripId(args)} by mixing parts of its existing itineraries, the way the people want it.

${mixRequest(args)}

1. Call get_trip with tripId "${tripId(args)}". Read the origin, the total nights, the maximum drive per leg, the pace rules and the names of the itineraries.
2. Work out which itineraries to mix and what to take from each. Normally that is two; mix more only when they ask for it. If it is not clear, ask ONE short question that names the itineraries they can pick from, for example: "Which two shall I mix, and what would you like from each? You have …". Then wait for the answer.
3. Call get_itinerary for each itinerary you mix, to see its stops with their ids, nights and places, its connections (ferries, flights, trains, coaches the people chose) and its legs.
4. Create the new itinerary with ONE create_itinerary call:
   - name: short, and saying what was mixed, e.g. "Coast and Wales".
   - theme: one sentence on what comes from which itinerary.
   - stops: take the stops from the sources with copyFromStopId (the source stop's id): the new stop is at the same place, so its description and ideas come along. Put them in a sensible route order: one loop from the origin and back to it, without going back and forth.
   - Add a new stop with placeName only when the parts need one to connect them. Prefer a place the trip already has (in get_trip; the most stars first, give its placeId); a place new to the trip gets a description.
   - Give nights on a copied stop when it needs a different number than in its source.
   - connections: keep a source's connection where the new route still uses it, giving the same from and to (placeId), mode, name, durationMinutes, nightsOnBoard and link, and beforeStopIndex for where it goes. Do not invent a connection or a duration; when the people want a new one, take the duration from the published timetable, with the link.
5. Never change, move or delete anything in the source itineraries. The new itinerary is a separate option; only ever change the stops of the new one.
6. Read the summary and the violations that create_itinerary returned, and fix every error in the new itinerary:
   - nights_total_mismatch: rebalance the nights with update_stop so they add up to exactly the trip's total (nights on board count), following the pace rules.
   - leg_too_long: change the order with move_stop, or add a stop in between (add_stop; with copyFromStopId when a source has a good one), or replace a stop (update_stop, remove_stop). The limit is on driving time; crossings and connections do not count, but drives either side of a daytime connection count as one day.
   - other violations: follow what their message says.
   Check again after each fix until no errors are left. If routing is unavailable, say so and do not guess.
7. Never state a distance or a driving time from memory. Only use the figures in the summaries the tools return. Report driving and crossings (ferries, shuttle trains) apart; a crossing is never driving.
8. End with a short summary: which stops came from which itinerary, any stop you added, any connections kept, the total nights, the driving distance and time plus any crossings, and the longest leg by driving (all from the tools), any place with stars of the sources you left out and why, and anything you could not do as they asked. Then ask whether they want to choose it (choose_itinerary).`,
};

export const FLOWS: Flow[] = [briefInterview, generateOptions, mixOptions];
