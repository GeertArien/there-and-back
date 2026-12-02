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
   - Driving: what is the longest drive you want between two stops, in hours?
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

1. Call get_trip with tripId "${tripId(args)}". Read the brief, the origin, the start date, the total nights, the maximum drive per leg, the pace rules, the interests and the constraints. If the origin or the total nights is missing, ask for it and save it with update_brief before going on.
2. Create 4 to 6 itineraries with create_itinerary. Make them clearly different in character: different regions, different shapes of route, a different pace. Do not make small variations of one loop.
   - name: short and memorable.
   - theme: one sentence on what makes this option itself.
   - stops: in route order, each with a one-paragraph reason that says why this place, for these two people.
   - nights: follow the pace rules, and make the nights add up to exactly the trip's total.
   - Add country to each stop to help the place lookup.
3. Check EACH itinerary: read the summary and the violations that create_itinerary returned, or call get_itinerary. Fix every violation before you present anything:
   - leg_too_long: add a stop in between, or replace a stop with one closer by (update_stop, add_stop, remove_stop, move_stop).
   - nights_total_mismatch: rebalance the nights (update_stop) so they add up to the total.
   - leg_unroutable: replace the place, or give it better coordinates after find_place.
   - other violations: follow what their message says.
   Check again after each fix until no errors are left. If routing is unavailable, say so and do not guess.
4. Never state a distance or a driving time from memory. Only use the figures in the summaries the tools return. If you have no figure, say that you do not know it.
5. Present a short comparison: for each option, its name, theme, the stops with nights, the total distance and driving time, and the longest leg, all from the tools. End with one or two sentences on which option suits which mood, and ask which one they want to look at more closely or choose (choose_itinerary).`,
};

export const FLOWS: Flow[] = [briefInterview, generateOptions];
