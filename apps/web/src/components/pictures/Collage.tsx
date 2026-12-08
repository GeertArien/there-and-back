import { useRef, useState, useEffect } from "react";
import { Link } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PlaceImageRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Picture, altText, creditLine } from "./Picture";

/**
 * A trip's or an itinerary's pictures side by side, one per place (up to
 * four), as a band of equal tiles: enough to tell trips and itineraries
 * apart at a glance without a slideshow to operate. Nothing when there are
 * none, so a trip without pictures looks as it did. Each tile's tooltip
 * names who made it; `credits` adds a line of attribution under the band,
 * for the larger ones.
 */
export function Collage({
  images,
  max = 4,
  credits = false,
  className,
  tileClassName,
}: {
  images: PlaceImageRef[];
  max?: number;
  credits?: boolean;
  /** The band's height and shape. */
  className?: string;
  tileClassName?: string;
}) {
  const shown = images.slice(0, max);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <div className={cn("flex gap-1 overflow-hidden rounded-lg", className)}>
        {shown.map((image) => (
          <Picture
            key={image.url}
            src={image.thumbUrl}
            alt={altText(image.placeName)}
            title={`${image.placeName}. ${creditLine(image)}`}
            width={image.width}
            height={image.height}
            frameClassName={cn("h-full min-w-0 flex-1", tileClassName)}
          />
        ))}
      </div>
      {credits ? (
        // Folded away: four credits in a row would outweigh the pictures. One tap shows them.
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer select-none py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Picture credits
          </summary>
          <CreditsLine images={shown} className="pt-1" />
        </details>
      ) : null}
    </div>
  );
}

/** "Pictures: Bath, Jane Doe, CC BY-SA 4.0 · Wells, …": each linked to its page, in small print. */
export function CreditsLine({ images, className }: { images: PlaceImageRef[]; className?: string }) {
  return (
    <p className={cn("text-xs leading-snug text-muted-foreground", className)} data-attribution>
      Pictures:{" "}
      {images.map((image, i) => (
        <span key={image.url}>
          {i > 0 ? " · " : null}
          {image.placeName},{" "}
          <a
            href={image.sourcePageUrl}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="underline decoration-border underline-offset-2 hover:decoration-foreground"
          >
            {image.credit.trim() || "unknown author"}
          </a>
          {image.license ? `, ${image.license}` : ""}
        </span>
      ))}
    </p>
  );
}

/**
 * An itinerary's places in pictures, in route order: a strip that scrolls
 * sideways (swiped on a phone, with arrows on a wide screen when it does
 * not fit), each picture named after its place and opening its stop.
 */
export function PictureStrip({
  images,
  hrefOf,
  linkState,
  label,
  className,
}: {
  images: PlaceImageRef[];
  /** Where a picture leads: the stop at its place. */
  hrefOf: (image: PlaceImageRef) => string | undefined;
  linkState?: unknown;
  label: string;
  className?: string;
}) {
  const strip = useRef<HTMLUListElement>(null);
  const [ends, setEnds] = useState({ start: true, end: true });
  const measure = () => {
    const el = strip.current;
    if (!el) return;
    setEnds({ start: el.scrollLeft <= 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  };
  useEffect(() => {
    measure();
    const el = strip.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [images.length]);

  if (images.length === 0) return null;
  const page = (direction: 1 | -1) => {
    const el = strip.current;
    const less = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el?.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: less ? "auto" : "smooth" });
  };

  return (
    <div className={cn("relative", className)}>
      <ul
        ref={strip}
        aria-label={label}
        onScroll={measure}
        className="flex snap-x snap-proximity gap-2 overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]"
      >
        {images.map((image) => {
          const href = hrefOf(image);
          const tile = (
            <>
              <Picture
                src={image.thumbUrl}
                alt=""
                title={creditLine(image)}
                width={image.width}
                height={image.height}
                frameClassName="h-24 w-36 rounded-lg"
              />
              <span className="block w-36 truncate pt-1 text-sm text-muted-foreground">{image.placeName}</span>
            </>
          );
          return (
            <li key={`${image.placeId}-${image.url}`} className="shrink-0 snap-start" aria-label={image.placeName}>
              {href ? (
                <Link
                  to={href}
                  state={linkState}
                  className="block rounded-lg outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {tile}
                </Link>
              ) : (
                tile
              )}
            </li>
          );
        })}
      </ul>
      {/* Mouse users without a sideways wheel: a page at a time. Hidden on touch screens, which swipe. */}
      {!ends.start ? (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Earlier pictures"
          onClick={() => page(-1)}
          className="absolute top-12 left-1 size-9 -translate-y-1/2 rounded-full bg-background/85 shadow-sm backdrop-blur-sm hover:bg-background pointer-coarse:hidden"
        >
          <ChevronLeft className="size-5" />
        </Button>
      ) : null}
      {!ends.end ? (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Later pictures"
          onClick={() => page(1)}
          className="absolute top-12 right-1 size-9 -translate-y-1/2 rounded-full bg-background/85 shadow-sm backdrop-blur-sm hover:bg-background pointer-coarse:hidden"
        >
          <ChevronRight className="size-5" />
        </Button>
      ) : null}
    </div>
  );
}
