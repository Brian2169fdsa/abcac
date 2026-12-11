import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: () => ({}) }));

import { csvResponse, escCsv, toCsv } from "@/app/api/admin/export/csv";

describe("CSV writing", () => {
  it("prefixes cells a spreadsheet would run as a formula with a single quote", () => {
    expect(escCsv("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(escCsv("+1 480 555 0100")).toBe("'+1 480 555 0100");
    expect(escCsv("-5")).toBe("'-5");
    expect(escCsv("@handle")).toBe("'@handle");
    expect(escCsv("\tx")).toBe("'\tx");
    expect(escCsv('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
  });

  it("leaves ordinary text and numbers alone", () => {
    expect(escCsv("Jane")).toBe("Jane");
    expect(escCsv("a=b")).toBe("a=b");
    expect(escCsv("jane@example.org")).toBe("jane@example.org");
    expect(escCsv(150)).toBe("150");
    expect(escCsv(0)).toBe("0");
    expect(escCsv(null)).toBe("");
    expect(escCsv(undefined)).toBe("");
  });

  it("quotes commas, quotes and line breaks", () => {
    expect(escCsv("Doe, Jane")).toBe('"Doe, Jane"');
    expect(escCsv('The "Board"')).toBe('"The ""Board"""');
    expect(escCsv("line1\nline2")).toBe('"line1\nline2"');
    expect(toCsv([["Name", "Note"], ["Doe, Jane", "=1+1"], []])).toBe('Name,Note\n"Doe, Jane",\'=1+1\n');
  });

  it("downloads as a UTF-8 file Excel reads correctly", async () => {
    const res = csvResponse("members", [["Name"], ["José Peña"]]);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="members.csv"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes)).toBe("Name\nJosé Peña");
  });
});
