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
 * opens the chat (and, while it is docked beside the page on a wide window,
 * closes it again). It shows even when the server has no AI provider; the
 * panel then says so in one sentence, since other pages point to the
 * assistant. The conversation itself lives in the trip's chat session, so
 * closing the panel keeps it. The panel stays mounted once opened, so it
 * animates closed and open again like any dialog. Whether it is open is the
 * trip page's, which makes room for it when it is docked.
 */
export function AssistantSlot({
  tripId,
  open,
  onOpenChange,
}: {
  tripId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [wanted, setWanted] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="px-3 text-muted-foreground"
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerDown={preload}
        onFocus={preload}
        onClick={() => {
          setWanted(true);
          onOpenChange(!open);
        }}
      >
        Assistant
      </Button>
      {wanted || open ? (
        // Nothing to show while it loads: the panel appears as soon as it can.
        <Suspense fallback={null}>
          <AssistantPanel tripId={tripId} open={open} onOpenChange={onOpenChange} />
        </Suspense>
      ) : null}
    </>
  );
}
