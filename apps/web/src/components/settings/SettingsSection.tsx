import type { ReactNode, Ref } from "react";

/** A heading inside a section (Assistant, Providers): small, quiet. */
export const SUBHEADING = "text-sm font-medium tracking-wide text-muted-foreground uppercase";

/**
 * One section of the Settings page: a heading the page can scroll to and
 * focus (`/settings/ai`), a line on whom it applies to (this device, or
 * everyone on the server), and its content. Sections follow each other with
 * a rule between them; no tabs, so the whole page reads top to bottom on a
 * phone.
 */
export function SettingsSection({
  id,
  title,
  note,
  headingRef,
  children,
}: {
  id: string;
  title: string;
  /** Whom it applies to, when the section before has not said so. */
  note?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-6 border-t pt-8 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-1">
        {/* Focusable from code only (tabIndex -1), so a deep link can move focus here; the header's height is kept clear when scrolled to. */}
        <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="scroll-mt-24 font-display text-2xl outline-none">
          {title}
        </h2>
        {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}
