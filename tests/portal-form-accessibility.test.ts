import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("digital application workspace", () => {
  const source = read("src/components/digital-application-workspace.tsx");

  it("checks the documents insert before reporting a paper packet as uploaded", () => {
    const upload = source.slice(source.indexOf("async function uploadPaper"), source.indexOf("async function save("));
    expect(upload).toContain("const { error: recordError } = await supabase.from(\"documents\").insert(");
    const failure = upload.indexOf("if (recordError)");
    const success = upload.indexOf("setPaperPath(path)");
    expect(failure).toBeGreaterThan(-1);
    expect(success).toBeGreaterThan(failure);
    const failureBranch = upload.slice(failure, success);
    expect(failureBranch).toContain(".remove([path])"); // orphaned storage object is cleaned up
    expect(failureBranch).toContain("setError(");
    expect(failureBranch).toContain("return;");
    expect(upload.indexOf("Paper packet uploaded.")).toBeGreaterThan(success);
  });

  it("labels the paper file input and exposes the selected mode", () => {
    expect(source).toContain('<label htmlFor="paper-packet-file"');
    expect(source).toContain('id="paper-packet-file" type="file"');
    expect(source).toContain('aria-pressed={mode === "digital"}');
    expect(source).toContain('aria-pressed={mode === "paper"}');
  });

  it("keeps the sticky submit bar clear of the assistant launcher", () => {
    const widget = read("src/components/assistant/chat-widget.tsx");
    // Launcher: 56px wide, 20px from the right edge. The bar reserves 80px.
    expect(widget).toContain("fixed bottom-5 right-5 z-50");
    const bars = source.match(/sticky bottom-4 z-20[^"`]*/g) ?? [];
    expect(bars).toHaveLength(2);
    for (const bar of bars) expect(bar).toContain("pr-20");
  });
});

describe("notification settings", () => {
  const source = read("src/components/notification-settings.tsx");

  it("gives every toggle an accessible name tied to its visible label", () => {
    expect(source).toContain("htmlFor={`pref-${t.key}`}");
    expect(source).toContain("id={`pref-${t.key}`}");
    expect(source).toContain("aria-labelledby={`pref-${t.key}-label`}");
  });

  it("sends name changes to the Requests page, which has the form", () => {
    expect(source).toContain('href="/account/requests#name-change"');
    expect(source).not.toContain("on the Profile page");
    expect(read("src/app/(portal)/account/requests/page.tsx")).toContain('id="name-change"');
  });
});

describe("assistant chat panel", () => {
  const widget = read("src/components/assistant/chat-widget.tsx");

  it("is a named dialog that Escape closes, returning focus to the launcher", () => {
    expect(widget).toContain('role="dialog"');
    expect(widget).toContain("aria-label={title}");
    expect(widget).toContain('e.key === "Escape"');
    expect(widget).toContain("launcherRef.current?.focus()");
    expect(widget).toContain("ref={launcherRef}");
    // The close button takes the same path, so focus is restored either way.
    expect(widget).toContain("onClick={closePanel}");
  });
});
