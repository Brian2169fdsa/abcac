import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  NO_EMAIL_LABEL,
  UNNAMED_MEMBER_LABEL,
  memberDisplayName,
  memberPickerLabel,
  memberPickerOptions,
} from "@/lib/member-picker";

const ROOT = path.resolve(__dirname, "..");

describe("memberPickerLabel", () => {
  it("shows the email beside the name", () => {
    expect(memberPickerLabel({ id: "a", first_name: "Ada", last_name: "Byron", email: "ada@example.test" })).toBe(
      "Ada Byron (ada@example.test)",
    );
  });

  it("says so when there is no email, instead of printing empty brackets", () => {
    expect(memberPickerLabel({ id: "a", first_name: "Ada", last_name: "Byron", email: null })).toBe(
      `Ada Byron (${NO_EMAIL_LABEL})`,
    );
    expect(memberPickerLabel({ id: "a", first_name: "Ada", last_name: "Byron", email: "   " })).toBe(
      `Ada Byron (${NO_EMAIL_LABEL})`,
    );
  });

  it("falls back to the email alone when there is no name", () => {
    expect(memberPickerLabel({ id: "a", first_name: null, last_name: null, email: "ada@example.test" })).toBe(
      "ada@example.test",
    );
  });

  it("falls back to a placeholder when there is neither", () => {
    expect(memberPickerLabel({ id: "a" })).toBe(UNNAMED_MEMBER_LABEL);
  });

  it("tolerates a half-filled name", () => {
    expect(memberDisplayName({ id: "a", first_name: " Ada ", last_name: null })).toBe("Ada");
    expect(memberPickerLabel({ id: "a", first_name: "Ada", email: "ada@example.test" })).toBe(
      "Ada (ada@example.test)",
    );
  });
});

describe("memberPickerOptions — the two same-named accounts", () => {
  const brianA = {
    id: "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    first_name: "Brian",
    last_name: "Reinhart",
    email: "brian@example.test",
  };
  const brianB = {
    id: "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    first_name: "Brian",
    last_name: "Reinhart",
    email: "b.reinhart@example.test",
  };

  it("tells two same-named accounts apart by their email", () => {
    const options = memberPickerOptions([brianA, brianB]);
    expect(options.map((o) => o.label)).toEqual([
      "Brian Reinhart (brian@example.test)",
      "Brian Reinhart (b.reinhart@example.test)",
    ]);
    expect(new Set(options.map((o) => o.label)).size).toBe(2);
  });

  it("keeps the ids attached to the right rows", () => {
    const options = memberPickerOptions([brianA, brianB]);
    expect(options.map((o) => o.id)).toEqual([brianA.id, brianB.id]);
  });

  it("appends a short id when even the email cannot separate them", () => {
    const options = memberPickerOptions([brianA, { ...brianB, email: brianA.email }]);
    expect(options[0].label).toBe("Brian Reinhart (brian@example.test) · 11111111");
    expect(options[1].label).toBe("Brian Reinhart (brian@example.test) · 22222222");
  });

  it("appends a short id for two same-named accounts with no email at all", () => {
    const options = memberPickerOptions([
      { ...brianA, email: null },
      { ...brianB, email: null },
    ]);
    expect(new Set(options.map((o) => o.label)).size).toBe(2);
    expect(options[0].label).toContain(NO_EMAIL_LABEL);
  });

  it("leaves a unique name alone — no id noise on an ordinary option", () => {
    expect(memberPickerOptions([brianA, { ...brianB, first_name: "Dana" }])[0].label).toBe(
      "Brian Reinhart (brian@example.test)",
    );
  });

  it("handles an empty roster", () => {
    expect(memberPickerOptions([])).toEqual([]);
  });
});

describe("every admin member picker uses the shared label", () => {
  // The four pickers take {id,label} options built by the page that renders
  // them. Each page must build them here, or one picker quietly goes back to
  // showing a bare name.
  const PAGES = [
    "src/app/(admin)/admin/invoices/page.tsx",
    "src/app/(admin)/admin/messaging/page.tsx",
    "src/app/(admin)/admin/members/page.tsx",
    "src/app/(admin)/admin/members/[id]/page.tsx",
    "src/app/(admin)/admin/documents/page.tsx",
  ];

  it.each(PAGES)("%s builds its options with memberPickerOptions", (page) => {
    const src = readFileSync(path.join(ROOT, page), "utf8");
    expect(src).toContain("memberPickerOptions");
  });

  it("is the only place a member email is pasted into a picker label", () => {
    for (const page of PAGES) {
      const src = readFileSync(path.join(ROOT, page), "utf8");
      // The old hand-rolled labels all looked like `(${p.email})`.
      expect(src).not.toMatch(/\(\$\{\s*p(rofile)?\.email/);
    }
  });
});
