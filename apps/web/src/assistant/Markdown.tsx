import Markdown, { type Components } from "react-markdown";

// The assistant's replies are untrusted text (they can quote web pages), so
// they are rendered as plain Markdown only: react-markdown builds React
// elements and never sets HTML, `skipHtml` drops any HTML in the text, the
// default URL filter drops javascript: and other unsafe links, and only the
// elements below are kept. Images are left out on purpose: an image in a
// reply would load from wherever the text points. Anything else is unwrapped
// to its text.
const ALLOWED = ["p", "br", "strong", "em", "a", "ul", "ol", "li", "code", "pre", "blockquote", "h1", "h2", "h3", "h4", "hr", "del"];

const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-words text-tint underline decoration-tint/40 underline-offset-2 hover:decoration-tint"
    >
      {children}
    </a>
  ),
  p: ({ children }) => <p className="my-0 [&:not(:first-child)]:mt-3">{children}</p>,
  ul: ({ children }) => <ul className="my-0 list-disc pl-5 [&:not(:first-child)]:mt-3">{children}</ul>,
  ol: ({ children }) => <ol className="my-0 list-decimal pl-5 [&:not(:first-child)]:mt-3">{children}</ol>,
  li: ({ children }) => <li className="mt-1">{children}</li>,
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  code: ({ children }) => <code className="rounded bg-muted px-1 py-0.5 text-[0.9em]">{children}</code>,
  pre: ({ children }) => <pre className="overflow-x-auto rounded-md bg-muted p-3 text-sm [&:not(:first-child)]:mt-3 [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
  blockquote: ({ children }) => <blockquote className="border-l-2 pl-3 text-muted-foreground [&:not(:first-child)]:mt-3">{children}</blockquote>,
  // Headings in a chat reply read as a bold line, not a page title.
  h1: ({ children }) => <p className="font-semibold [&:not(:first-child)]:mt-3">{children}</p>,
  h2: ({ children }) => <p className="font-semibold [&:not(:first-child)]:mt-3">{children}</p>,
  h3: ({ children }) => <p className="font-semibold [&:not(:first-child)]:mt-3">{children}</p>,
  h4: ({ children }) => <p className="font-semibold [&:not(:first-child)]:mt-3">{children}</p>,
  hr: () => <hr className="my-3 border-border" />,
};

/** An assistant reply as simple Markdown: paragraphs, lists, bold and italic, plain links. */
export function ReplyMarkdown({ text }: { text: string }) {
  return (
    <Markdown skipHtml allowedElements={ALLOWED} unwrapDisallowed components={components}>
      {text}
    </Markdown>
  );
}
