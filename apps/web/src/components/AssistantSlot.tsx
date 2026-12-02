import { lazy, Suspense, useState } from "react";
import { Button } from "@/components/ui/button";

// The panel (and the chat with it) loads when someone reaches for the
// button, not with the app: a finger on it or focus starts the download, so
// it is usually there by the time the tap lands.
const loadPanel = () => import("@/assistant/AssistantPanel");
const AssistantPanel = lazy(() => loadPanel().then((m) => ({ default: m.AssistantPanel })));
const preload = () => {
  void loadPanel();
};

/**
 * The assistant's place in the trip header: a quiet "Assistant" button that
 * opens the chat. It shows even when the server has no AI provider; the
 * panel then says so in one sentence, since other pages point to the
 * assistant. The conversation itself lives in the trip's chat session, so
 * closing the panel keeps it. The panel stays mounted once opened, so it
 * animates closed and open again like any dialog.
 */
export function AssistantSlot({ tripId }: { tripId: string }) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="px-3 text-muted-foreground"
        aria-haspopup="dialog"
        onPointerDown={preload}
        onFocus={preload}
        onClick={() => {
          setWanted(true);
          setOpen(true);
        }}
      >
        Assistant
      </Button>
      {wanted ? (
        // Nothing to show while it loads: the panel appears as soon as it can.
        <Suspense fallback={null}>
          <AssistantPanel tripId={tripId} open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
