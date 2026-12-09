import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { NewSubject } from "./conversations";
import { assistantPanel } from "./panel-store";

/**
 * A quiet way into the assistant from a page about something ("Ask the
 * assistant about Bath"): the panel opens on the newest conversation about
 * it, or starts one, with its starting suggestions.
 */
export function AskAssistant({ subject, className }: { subject: NewSubject; className?: string }) {
  return (
    <Button variant="ghost" className={cn("max-w-full self-start px-2 text-tint", className)} onClick={() => assistantPanel.askAbout(subject)}>
      <MessageCircle /> <span className="truncate">Ask the assistant about {subject.name}</span>
    </Button>
  );
}
