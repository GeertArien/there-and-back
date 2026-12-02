import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AssistantPanel } from "@/assistant/AssistantPanel";

/**
 * The assistant's place in the trip header: a quiet "Assistant" button that
 * opens the chat. It shows even when the server has no AI provider; the
 * panel then says so in one sentence, since other pages point to the
 * assistant. The conversation itself lives in the trip's chat session, so
 * closing the panel keeps it.
 */
export function AssistantSlot({ tripId }: { tripId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className="px-3 text-muted-foreground" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Assistant
      </Button>
      <AssistantPanel tripId={tripId} open={open} onOpenChange={setOpen} />
    </>
  );
}
