import { useState, type ImgHTMLAttributes } from "react";
import { MapPin } from "lucide-react";
import type { ImageRef } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * A picture from outside the app (Wikimedia, decision 56), loaded the same
 * way everywhere: lazily, decoded off the main thread, without telling the
 * picture's host which page asked for it. Its frame keeps its size while it
 * loads, so nothing jumps; a picture that fails to load takes its frame
 * away with it rather than leave a broken icon.
 */
export function Picture({
  src,
  alt,
  width,
  height,
  frameClassName,
  className,
  eager = false,
  title,
  ...rest
}: {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  /** Size and shape of the frame; the picture fills it. */
  frameClassName?: string;
  className?: string;
  /** The first slide of a gallery: wanted at once, not when scrolled to. */
  eager?: boolean;
  title?: string;
} & Pick<ImgHTMLAttributes<HTMLImageElement>, "draggable" | "sizes">) {
  // Remembered per address, so a new picture after a failed one shows again.
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return null;
  return (
    <span className={cn("block overflow-hidden bg-muted", frameClassName)} data-picture>
      <img
        src={src}
        alt={alt}
        width={width}
        height={height}
        title={title}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
        className={cn("block size-full object-cover", className)}
        {...rest}
      />
    </span>
  );
}

/** "Roman Baths: Jane Doe, CC BY-SA 4.0": who made a picture and under which licence, for a tooltip. */
export function creditLine(image: Pick<ImageRef, "credit" | "license"> & { title?: string }): string {
  const who = [image.credit.trim() || "Unknown author", image.license.trim()].filter(Boolean).join(", ");
  return image.title?.trim() ? `${image.title.trim()}: ${who}` : who;
}

/** The alt text of a place's picture: its place, and what it shows when that is known. */
export function altText(placeName: string, title?: string): string {
  const what = title?.replace(/^File:/i, "").replace(/\.[a-z]{3,4}$/i, "").trim();
  return what && what.toLowerCase() !== placeName.toLowerCase() ? `${placeName}: ${what}` : placeName;
}

/**
 * A place's cover as a small square (the Places list, a stop's row). With
 * no picture: nothing, or with `keepRoom` a quiet empty square, so a list
 * where some places have pictures stays aligned.
 */
export function Thumb({
  image,
  placeName,
  keepRoom = false,
  className,
}: {
  image: ImageRef | null;
  placeName: string;
  keepRoom?: boolean;
  className?: string;
}) {
  if (!image) {
    return keepRoom ? (
      <span aria-hidden className={cn("flex shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground/40", className)}>
        <MapPin className="size-4" />
      </span>
    ) : null;
  }
  return (
    <Picture
      src={image.thumbUrl}
      alt=""
      title={`${placeName}. ${creditLine(image)}`}
      width={image.width}
      height={image.height}
      frameClassName={cn("shrink-0 rounded-md", className)}
    />
  );
}
