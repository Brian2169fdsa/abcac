import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { blankComments } from "./helpers/supabase-queries";
import { choosePacket, packetCandidates } from "@/lib/digital-packet-rows";

/**
 * `?application=<id>` must open THAT packet, or nothing.
 *
 * THE DEFECT (D12 in docs/CERT-APPLICATION-FLOW-AUDIT.md)
 *   /account/forms read the member's packets for the workflow with `.limit(10)`
 *   and then looked for the requested id INSIDE that list. A member with more
 *   than ten packets for one workflow — or any case where the requested row
 *   sorted outside the first ten — clicked a row in Application Status and was
 *   handed a DIFFERENT packet. The id they asked for stayed in the address bar,
 *   nothing on the page said anything had happened, and they would then fill in
 *   a whole application against the wrong record.
 *
 * THE FIX, IN TWO HALVES
 *   1. The id is read on its own terms when the bounded list did not carry it,
 *      pinned to the member and the workflow — so a packet beyond the tenth is
 *      found, and a guessed id is not.
 *   2. When it still cannot be produced, the page opens NOTHING and says why.
 *      Falling back to another of the member's packets is the bug, not a
 *      kindness.
 *
 * Both halves are tested in the over-firing direction too: refusing to open a
 * packet that IS available would be just as broken and would look greener.
 */

const ROOT = path.join(__dirname, "..");
const PAGE = "src/app/(portal)/account/forms/page.tsx";
const LIB = "src/lib/digital-packet-rows.ts";
const source = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const code = (f: string) => blankComments(source(f));

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    status: "draft",
    member_notes: JSON.stringify({
      version: 1,
      requestKind: "digital_application_packet",
      submissionMode: "digital",
      workflowKey: "initial:lisac",
      workflowTitle: "LISAC",
      credential: "LISAC",
      documents: [],
      savedAt: "2026-12-11T21:40:00.000Z",
    }),
    submitted_at: null,
    ...overrides,
  };
}

describe("choosing the packet the URL names", () => {
  it("opens the requested packet when it is available", () => {
    const candidates = packetCandidates([row({ id: "a" }), row({ id: "b" })]);
    const chosen = choosePacket({ candidates, requestedId: "b" });
    // The over-firing guard: a refusal that also refused this would look green
    // and be useless.
    expect(chosen.packet?.row.id).toBe("b");
    expect(chosen.requestedMissing).toBe(false);
  });

  it("opens nothing, rather than another packet, when the id is not theirs", () => {
    const candidates = packetCandidates([row({ id: "a" }), row({ id: "b" })]);
    const chosen = choosePacket({ candidates, requestedId: "not-mine" });
    expect(chosen.requestedMissing).toBe(true);
    expect(chosen.packet).toBeNull();
    // The two fallbacks that used to fire are still computed — the page uses
    // them elsewhere — but they are not what gets opened.
    expect(chosen.draft?.row.id).toBe("a");
  });

  it("does not report missing when no id was asked for", () => {
    const candidates = packetCandidates([row({ id: "a" })]);
    expect(choosePacket({ candidates }).requestedMissing).toBe(false);
    expect(choosePacket({ candidates, requestedId: "" }).requestedMissing).toBe(false);
    expect(choosePacket({ candidates, requestedId: null }).requestedMissing).toBe(false);
  });

  it("still opens the newest draft when nothing was asked for", () => {
    const candidates = packetCandidates([row({ id: "a" }), row({ id: "b" })]);
    expect(choosePacket({ candidates }).packet).not.toBeNull();
  });

  it("pins the refusal in the library, not only at the call site", () => {
    const lib = code(LIB);
    expect(lib).toContain("const requestedMissing = Boolean(input.requestedId) && !requested;");
    expect(lib).toContain("const packet = startedNew || requestedMissing ? null :");
  });
});

describe("the page's reads, as written", () => {
  const page = () => code(PAGE);

  it("reads the requested id exactly, and only when the list missed it", () => {
    const text = page();
    expect(text).toContain("if (requestedId && !candidates.some((candidate) => candidate.row.id === requestedId))");
    expect(text).toMatch(/\.eq\("id", requestedId\)/);
  });

  it("pins the member and the workflow on that read", () => {
    const text = page();
    const exact = text.slice(text.indexOf(".eq(\"id\", requestedId)"));
    // Without these, a guessed id would open someone else's packet — the admin
    // client bypasses RLS, so this is the whole boundary.
    expect(exact).toMatch(/\.eq\("member_id", memberId\)/);
    expect(exact).toMatch(/\.in\("app_type", appTypeAliases\(workflow\.appType\)\)/);
    expect(exact).toMatch(/\.eq\("cert_type", workflow\.certType\)/);
  });

  it("binds that read's error instead of discarding it", () => {
    const text = page();
    expect(text).toContain("const { data: exact, error: exactError }");
    expect(text).toContain('logAndMask("account/forms:load-requested-packet", exactError');
  });

  it("tells a failed read apart from an absent packet", () => {
    const text = page();
    // One sentence for each. Saying "we have no application with that
    // reference" to a member whose packet is sitting there is the same lie in a
    // politer form.
    expect(text).toContain("else if (exact)");
    expect(text).toContain("We have no application with that reference on your account.");
    expect(text).toContain("We have not opened a different application in its place.");
  });

  it("refuses before the rest of the page's reads run", () => {
    const text = page();
    const refusal = text.indexOf("if (requestedId && (requestedError || requestedMissing))");
    expect(refusal).toBeGreaterThan(-1);
    // The CALL, not the import at the top of the file.
    for (const later of ["await latestPaperExtractionJob(", "application_signer_requests", "payment_submissions"]) {
      expect(text.indexOf(later), later).toBeGreaterThan(refusal);
    }
  });

  it("asks both reads for the same columns, from one named list", () => {
    const text = page();
    expect(text).toContain("const PACKET_SELECT =");
    const selects = text.match(/\.select\(PACKET_SELECT\)/g);
    // A column in one read and not the other would arrive as undefined on
    // whichever path happened to run.
    expect(selects).toHaveLength(2);
    expect(text).not.toContain('.select("id,status,member_notes,submitted_at,reviewed_at');
  });

  it("merges the exact row in front of the bounded list", () => {
    expect(page()).toContain("resolved = [...packetCandidates([exact]), ...candidates]");
    expect(page()).toContain("choosePacket({ candidates: resolved, requestedId");
  });

  it("never shows the member a raw database message", () => {
    const text = source(PAGE);
    expect(text).not.toMatch(/\{(exactError|rowsError)\}/);
    expect(text).toContain("MEMBER_LOAD_ERROR");
  });
});
