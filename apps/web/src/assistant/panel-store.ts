// Whether the assistant's panel is open, and what a page asked it to talk
// about. Small and loaded with the app (the panel itself loads on first
// use), so any page can open the panel: the trip's header, or "Ask the
// assistant about Bath" on a place's page.
import { Store } from "@/lib/stores/store";
import type { NewSubject } from "./conversations";

export interface AssistantPanelState {
  open: boolean;
  /** A page asked for a conversation about this; the panel takes it when it opens. */
  about: NewSubject | null;
  /** The open conversation, or the list of them. Opening the panel shows the conversation. */
  view: "thread" | "list";
}

export class AssistantPanelStore extends Store<AssistantPanelState> {
  constructor() {
    super({ open: false, about: null, view: "thread" });
  }

  setOpen(open: boolean): void {
    if (open !== this.state.open) this.setState(open ? { open, view: "thread" } : { open, about: null });
  }

  setView(view: "thread" | "list"): void {
    if (view !== this.state.view) this.setState({ view });
  }

  /** Opens the panel on the newest conversation about `subject`, or a new one about it. */
  askAbout(subject: NewSubject): void {
    this.setState({ open: true, about: subject, view: "thread" });
  }

  /** The page's request, once: the panel acts on it and it is gone. */
  takeAbout(): NewSubject | null {
    const about = this.state.about;
    if (about) this.setState({ about: null });
    return about;
  }
}

export const assistantPanel = new AssistantPanelStore();
