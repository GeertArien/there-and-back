import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplyMarkdown } from "./Markdown";

const html = (text: string) => renderToStaticMarkup(<ReplyMarkdown text={text} />);

describe("assistant replies as Markdown", () => {
  it("renders paragraphs, lists, bold and italic", () => {
    const out = html("**Southern Coasts**: *calm*.\n\n- Bath 2\n- Rye 1\n\n1. one");
    expect(out).toContain("<strong");
    expect(out).toContain("Southern Coasts</strong>");
    expect(out).toContain("<em>calm</em>");
    expect(out).toMatch(/<ul[^>]*>\s*<li[^>]*>Bath 2<\/li>/);
    expect(out).toContain("<ol");
    expect(out.match(/<p/g)).toHaveLength(1);
  });

  it("opens links in a new tab without handing over the opener or the referrer", () => {
    const out = html("See [the Roman Baths](https://www.romanbaths.co.uk/visit).");
    expect(out).toContain('href="https://www.romanbaths.co.uk/visit"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it("lets no HTML through: tags in the text are dropped, never rendered", () => {
    const out = html('Hi <script>alert(1)</script><img src=x onerror="alert(2)"> <b>bold</b> <a href="https://evil.example">x</a>\n\n<div onclick="x()">block</div>');
    expect(out).not.toMatch(/<script|<img|<b>|<div|onerror|onclick|evil\.example/);
    expect(out).toContain("Hi");
  });

  it("drops unsafe link targets and images", () => {
    const out = html("[click](javascript:alert(1)) ![tracker](https://tracker.example/p.gif) [data](data:text/html;base64,PHNjcmlwdD4=)");
    expect(out).not.toMatch(/javascript:|<img|tracker\.example|data:text/);
    expect(out).toContain("click");
  });
});
