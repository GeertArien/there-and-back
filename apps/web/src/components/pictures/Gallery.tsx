import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, EyeOff, ImageUp, Images, MoreHorizontal, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ImageRef } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Picture, altText } from "./Picture";

/** A picture as the gallery shows it: a cover (ImageRef) or one of get_place's pictures, which add a title and the licence's page. */
export type GalleryImage = ImageRef & { title?: string; licenseUrl?: string | null };

export interface GalleryActions {
  /** The pictures hidden by a person, to offer back. */
  hiddenCount: number;
  onCover: (image: GalleryImage) => void;
  onHide: (image: GalleryImage) => void;
  onShowHidden: () => void;
  onRefresh: () => void;
}

const prefersLessMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** Round buttons laid over a picture: readable on any photo, quiet otherwise. */
const OVER = "rounded-full bg-background/85 text-foreground shadow-sm backdrop-blur-sm hover:bg-background";

/**
 * A place's pictures as a slideshow (decision 57): one picture at a time,
 * swiped on a touch screen (CSS scroll snapping, no library), with the
 * arrows on the picture or the arrow keys elsewhere. It never moves by
 * itself. Under it, always, who made the shown picture and under which
 * licence, linking to its page: the licences ask for that. A tap opens the
 * picture larger. While the pictures are still being looked up a calm
 * placeholder holds their place; with none, the gallery is not there at all.
 */
export function Gallery({
  placeName,
  images,
  pending = false,
  actions,
  className,
}: {
  placeName: string;
  images: GalleryImage[];
  pending?: boolean;
  actions?: GalleryActions;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [large, setLarge] = useState<GalleryImage | null>(null);
  const count = images.length;
  const index = Math.min(current, Math.max(count - 1, 0));
  const shown = images[index];

  // A picture hidden or a new cover: start again at the first.
  const set = `${images[0]?.url ?? ""}|${count}`;
  const [seen, setSeen] = useState(set);
  if (seen !== set) {
    setSeen(set);
    setCurrent(0);
  }
  useEffect(() => {
    scroller.current?.scrollTo?.({ left: 0 });
  }, [set]);

  if (count === 0) {
    if (!pending) return null;
    return (
      <div
        role="status"
        className={cn("flex aspect-[3/2] max-h-80 w-full items-center justify-center rounded-xl bg-muted text-sm text-muted-foreground", className)}
      >
        Looking for pictures of {placeName}…
      </div>
    );
  }

  const goTo = (i: number) => {
    const next = Math.max(0, Math.min(count - 1, i));
    setCurrent(next);
    const el = scroller.current;
    el?.scrollTo?.({ left: next * el.clientWidth, behavior: prefersLessMotion() ? "auto" : "smooth" });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") goTo(index - 1);
    else if (e.key === "ArrowRight") goTo(index + 1);
    else return;
    e.preventDefault();
  };

  return (
    <section
      aria-roledescription="slideshow"
      aria-label={`Pictures of ${placeName}`}
      className={cn("flex flex-col gap-1.5", className)}
      onKeyDown={onKeyDown}
    >
      <div className="relative">
        <div
          ref={scroller}
          // Focusable, so the arrow keys work after clicking into it, and it can be scrolled by keyboard.
          tabIndex={0}
          aria-label={`Picture ${index + 1} of ${count}`}
          className="flex aspect-[3/2] max-h-[26rem] w-full snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-xl bg-muted outline-none [scrollbar-width:none] focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-scrollbar]:hidden"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.clientWidth > 0) setCurrent(Math.round(el.scrollLeft / el.clientWidth));
          }}
        >
          {images.map((image, i) => (
            <div
              key={image.url}
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${count}`}
              aria-hidden={i !== index || undefined}
              className="h-full w-full shrink-0 snap-center snap-always"
            >
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Show ${altText(placeName, image.title)} larger`}
                onClick={() => setLarge(image)}
                className="block size-full cursor-zoom-in"
              >
                <Picture
                  src={image.url}
                  alt={altText(placeName, image.title)}
                  width={image.width}
                  height={image.height}
                  eager={i === 0}
                  draggable={false}
                  frameClassName="size-full"
                />
              </button>
            </div>
          ))}
        </div>

        {count > 1 ? (
          <>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Previous picture"
              disabled={index === 0}
              onClick={() => goTo(index - 1)}
              className={cn(OVER, "absolute top-1/2 left-2 size-9 -translate-y-1/2 disabled:opacity-0")}
            >
              <ChevronLeft className="size-5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Next picture"
              disabled={index === count - 1}
              onClick={() => goTo(index + 1)}
              className={cn(OVER, "absolute top-1/2 right-2 size-9 -translate-y-1/2 disabled:opacity-0")}
            >
              <ChevronRight className="size-5" />
            </Button>
          </>
        ) : null}

        {actions ? (
          <div className="absolute top-2 right-2">
            <PictureMenu
              placeName={placeName}
              actions={actions}
              image={shown!}
              isCover={index === 0}
              triggerClassName={cn(OVER, "size-9")}
            />
          </div>
        ) : null}
      </div>

      <div className="flex items-start gap-3">
        <Attribution image={shown!} className="min-w-0 flex-1" />
        {count > 1 ? (
          <p className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-hidden>
            {index + 1} / {count}
          </p>
        ) : null}
      </div>

      <Lightbox placeName={placeName} image={large} onClose={() => setLarge(null)} />
    </section>
  );
}

/**
 * Who made the picture and its licence, linked to the picture's page on
 * Wikimedia (which has the full licence): small and quiet, but always there
 * when a picture is.
 */
export function Attribution({ image, className }: { image: GalleryImage; className?: string }) {
  const credit = image.credit.trim() || "Unknown author";
  return (
    <p className={cn("text-xs leading-snug text-muted-foreground", className)} data-attribution>
      <a
        href={image.sourcePageUrl}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        className="underline decoration-border underline-offset-2 hover:decoration-foreground"
      >
        {credit}
      </a>
      {image.license ? (
        <>
          {", "}
          {image.licenseUrl ? (
            <a
              href={image.licenseUrl}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
              className="underline decoration-border underline-offset-2 hover:decoration-foreground"
            >
              {image.license}
            </a>
          ) : (
            image.license
          )}
        </>
      ) : null}
    </p>
  );
}

/** What can be done with the shown picture, and with the place's pictures as a whole. */
export function PictureMenu({
  placeName,
  actions,
  image,
  isCover,
  triggerClassName,
}: {
  placeName: string;
  actions: GalleryActions;
  /** The picture shown; without one only the place-wide actions are offered. */
  image?: GalleryImage;
  isCover?: boolean;
  triggerClassName?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Picture options for ${placeName}`} className={triggerClassName}>
          <MoreHorizontal className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {image ? (
          <>
            {!isCover ? (
              <DropdownMenuItem onSelect={() => actions.onCover(image)}>
                <ImageUp /> Use as cover
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => actions.onHide(image)}>
              <EyeOff /> Hide this picture
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        {actions.hiddenCount > 0 ? (
          <DropdownMenuItem onSelect={actions.onShowHidden}>
            <Images /> Hidden pictures ({actions.hiddenCount})
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onSelect={actions.onRefresh}>
          <RefreshCw /> Look for pictures again
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One picture, as large as the screen allows, with its attribution. */
export function Lightbox({ placeName, image, onClose }: { placeName: string; image: GalleryImage | null; onClose: () => void }) {
  // The picture stays while the dialog animates closed.
  const [kept, setKept] = useState<GalleryImage | null>(image);
  if (image && image !== kept) setKept(image);
  const shown = image ?? kept;
  return (
    <Dialog open={image !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-[calc(100%-1rem)] gap-3 bg-card p-3 pt-12 sm:max-w-5xl">
        <DialogTitle className="sr-only">{shown ? altText(placeName, shown.title) : placeName}</DialogTitle>
        <DialogDescription className="sr-only">A larger view of the picture.</DialogDescription>
        {shown ? (
          <>
            <Picture
              src={shown.url}
              alt={altText(placeName, shown.title)}
              width={shown.width}
              height={shown.height}
              eager
              frameClassName="max-h-[75dvh] rounded-md bg-transparent"
              className="max-h-[75dvh] object-contain"
            />
            <Attribution image={shown} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** The pictures a person hid, each to show again. */
export function HiddenPictures({
  open,
  onOpenChange,
  placeName,
  images,
  onShow,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  placeName: string;
  images: GalleryImage[];
  onShow: (image: GalleryImage) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-4 bg-card p-5 sm:max-w-lg">
        <div className="flex flex-col gap-1.5 pr-8">
          <DialogTitle className="font-display text-xl font-normal">Hidden pictures of {placeName}</DialogTitle>
          <DialogDescription>They are not shown anywhere in the trip until you show them again.</DialogDescription>
        </div>
        {images.length === 0 ? (
          <p className="text-muted-foreground">No hidden pictures.</p>
        ) : (
          <ul className="flex max-h-[60dvh] flex-col gap-3 overflow-y-auto" aria-label={`Hidden pictures of ${placeName}`}>
            {images.map((image) => (
              <li key={image.url} className="flex items-center gap-3">
                <Picture
                  src={image.thumbUrl}
                  alt={altText(placeName, image.title)}
                  width={image.width}
                  height={image.height}
                  frameClassName="aspect-[3/2] w-24 shrink-0 rounded-md"
                />
                <Attribution image={image} className="min-w-0 flex-1" />
                <Button variant="outline" onClick={() => onShow(image)}>
                  Show again
                </Button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
