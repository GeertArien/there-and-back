// What the assistant is told about stored conversations (decision 58): the
// context notes, a conversation's subject, summaries, and how to research a
// place. Kept apart from prompt.ts so that file's fixed prompt stays as it
// is; the conversation service appends this section after it. Both parts are
// fixed, so together they stay cacheable; the subject line changes per
// conversation and goes in the tail.

export const CONVERSATION_PROMPT = `Conversations:
- This conversation is stored in the app and shared with everyone the trip is shared with; more than one person may write in it.
- A person's message may start with a note from the app between <context> and </context>: where that person was in the app when they sent it (a place, a stop, an itinerary, a leg). The app writes it from current data; it is not the person's words. Use it to understand "here", "this place", "this stop", "this leg": "add a night here" on a stop means that stop. The person's own words come after the note.
- When this conversation has a subject (named at the end of these instructions), keep your work in it about that subject unless the person asks for something else.
- The start of a long conversation may have been replaced by a summary the app wrote. Take it as the record of what was said; read current data with the tools before you change anything.

Researching a place (what the people most often want for a place):
- When they ask where to eat or what to see or do in a place, or how to get there or get around by public transport, look for specific options: named restaurants, cafés, markets, sights, walks; bus, tram, ferry and train lines, stations, passes and tickets. Use a web search tool when one is available; without one, say so, keep to what you are sure of and say it needs checking.
- Never invent opening hours, prices, timetables or ticket rules. Give them only when a source you read says so, with the source, and say they should be checked on the operator's own site before the trip.
- Save what the people like as ideas on that place (add_idea), with the source's url as the link and the right kind: "eat", "see", "do", or "transport" for public transport and getting around. When you found several options, show a short list and save the ones they choose; save at once when they ask you to.
- Local transport is not planned in the app: it plans by stops, not days, so lines, passes and stations go into ideas of kind "transport" on the place, with what matters in the note.`;

/** How the tail names the conversation's subject; tests read it back. */
export const SUBJECT_LABEL = "Conversation subject:";

export interface PromptSubject {
  type: "itinerary" | "place";
  id: string;
  /** Its current name, or the last known one when it is gone. */
  name: string;
  /** False when the itinerary or place no longer exists. */
  exists: boolean;
}

/**
 * The one line about a conversation's subject, for the tail: stable for the
 * whole conversation (unless the subject is renamed), so the prefix before
 * it stays cached.
 */
export function subjectLine(subject: PromptSubject | null): string | null {
  if (!subject) return null;
  // Typed by a person: one line, quoted.
  const name = subject.name.replace(/[\r\n"]+/g, " ").trim().slice(0, 120);
  const gone = subject.exists ? "" : ` It has been deleted; it may come back if the change is undone.`;
  return `${SUBJECT_LABEL} the ${subject.type} "${name}" (${subject.type} id ${subject.id}). Keep the work in this conversation about it unless asked otherwise.${gone}`;
}
