import { ArrowUpRight } from "lucide-react";
import { linkHost } from "@/lib/ideas";
import { cn } from "@/lib/utils";

/**
 * An idea's link, shown as its site ("visitbath.co.uk"), opened in a new tab
 * without giving the page a handle on this one. Anything that is not an
 * http(s) link is not shown as a link at all.
 */
export function IdeaLink({ link, className }: { link: string; className?: string }) {
  const host = linkHost(link);
  if (!host) return null;
  return (
    <a
      href={link}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex min-h-11 items-center gap-0.5 self-start rounded-sm text-muted-foreground underline decoration-border underline-offset-4 outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      {host}
      <ArrowUpRight className="size-3.5" aria-hidden />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
