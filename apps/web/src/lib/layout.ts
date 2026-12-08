// The wide layout's rules in one place (decision 55). Mobile first: one
// column on a phone. A trip's pages widen with the window (PAGE_WIDTH), and
// the pages that have something to put side by side (a list and its map, a
// text and its map) split into two columns once the page itself is wide
// enough. That is a container query on the trip's <main>, not a media query
// on the window, so the split also gives way when the assistant is docked
// next to the page and takes part of the width.

/** A trip's header and pages: a phone's column, wider from md, a wide page from lg. */
export const PAGE_WIDTH = "max-w-xl md:max-w-3xl lg:max-w-6xl";

/** The side padding that goes with PAGE_WIDTH. */
export const PAGE_PADDING = "px-5 md:px-8";

/** Text, forms and lists that read best at a comfortable line length, also on a wide page. */
export const READING_WIDTH = "w-full max-w-2xl";

/**
 * Two columns once the page is 48rem wide: what is read on the left, its
 * map on the right. Children place themselves with SPLIT_MAIN, SPLIT_ASIDE
 * and SPLIT_REST, so the order on a phone can differ from the columns.
 */
export const SPLIT =
  "flex flex-col gap-7 @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] @3xl:grid-rows-[auto_1fr] @3xl:items-start @3xl:gap-x-10 @3xl:gap-y-7";

/** The left column's first part. */
export const SPLIT_MAIN = "@3xl:col-start-1 @3xl:row-start-1";

/** The left column's second part (under SPLIT_MAIN). */
export const SPLIT_REST = "@3xl:col-start-1 @3xl:row-start-2";

/** The right column, beside both parts; it stays in view while the left column scrolls. */
export const SPLIT_ASIDE =
  "@3xl:col-start-2 @3xl:row-span-2 @3xl:row-start-1 @3xl:sticky @3xl:top-[calc(var(--trip-header-height)+1.5rem)]";

/** A map in the right column: as tall as the window allows, within reason. */
export const ASIDE_MAP_HEIGHT = "@3xl:h-[min(36rem,calc(100dvh-var(--trip-header-height)-3rem))]";
