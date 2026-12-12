import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { makeClient, type ResultFor } from "./helpers/supabase-fake";
import { joinSplitName, nameColumns, splitFullName } from "@/lib/person-name";
import { parseFullName } from "@/lib/automation/registry";
import { blankComments } from "./helpers/supabase-queries";

const serverRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
const adminRef: { current: ReturnType<typeof makeClient> | null } = { current: null };
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: () => serverRef.current!.client,
  createSupabaseAdminClient: () => adminRef.current!.client,
}));

const { decideRequest } = await import("@/app/(admin)/admin/requests/decide-request");

function setup(adminResult: ResultFor) {
  serverRef.current = makeClient({ id: "admin1" }, (table) =>
    table === "profiles" ? { data: { portal_role: "admin" } } : { data: null },
  );
  adminRef.current = makeClient({ id: "admin1" }, adminResult);
}

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  serverRef.current = null;
  adminRef.current = null;
});

/**
 * Splitting one full name into the three columns a certificate prints from.
 *
 * THE DEFECT
 *   `name_change_requests.new_name` is one string; `profiles` keeps first,
 *   middle and last. TWO pieces of code split it, and they disagreed:
 *
 *     the admin console's Approve  "Maria de la Cruz" → middle "de",    last "la Cruz"
 *     the automation's apply       "Maria de la Cruz" → middle "de la", last "Cruz"
 *
 *   So the same approved request put a different name on the certificate
 *   depending on which path applied it. Both were also wrong.
 *
 *   The second half of the defect was quieter: the admin path wrapped its
 *   profile write in try/catch. supabase-js RESOLVES a failed update, so the
 *   catch never fired — a refused or rowless write left the member on their
 *   OLD name while the request was marked completed and the member was emailed
 *   that it had been approved.
 *
 * No real member data: every name here is invented.
 */

describe("the one rule", () => {
  it("is the rule both call sites use", () => {
    // parseFullName is kept as a name, not as a second implementation.
    for (const name of ["Jane Smith", "Maria de la Cruz", "Hank Williams Jr", "Cher"]) {
      expect(parseFullName(name), name).toEqual(splitFullName(name));
    }
  });

  it("keeps a surname particle with the surname", () => {
    // The case both old versions got wrong, and the one that prints.
    expect(splitFullName("Maria de la Cruz")).toEqual({ first: "Maria", middle: null, last: "de la Cruz" });
    expect(splitFullName("Jan van der Berg")).toEqual({ first: "Jan", middle: null, last: "van der Berg" });
    expect(splitFullName("Ana dos Santos")).toEqual({ first: "Ana", middle: null, last: "dos Santos" });
    expect(splitFullName("Ludwig von Mises")).toEqual({ first: "Ludwig", middle: null, last: "von Mises" });
    expect(splitFullName("Omar al Rashid")).toEqual({ first: "Omar", middle: null, last: "al Rashid" });
  });

  it("keeps a middle name that comes before a particle", () => {
    expect(splitFullName("Maria Elena de la Cruz")).toEqual({
      first: "Maria",
      middle: "Elena",
      last: "de la Cruz",
    });
  });

  it("does not read a surname that happens to be a particle word as a particle", () => {
    // "Robert De" is someone's name, not a prefix with nothing after it.
    expect(splitFullName("Robert De")).toEqual({ first: "Robert", middle: null, last: "De" });
  });

  it("keeps a suffix with the surname instead of reading it as one", () => {
    expect(splitFullName("Hank Williams Jr")).toEqual({ first: "Hank", middle: null, last: "Williams Jr" });
    expect(splitFullName("Hank Williams Jr.")).toEqual({ first: "Hank", middle: null, last: "Williams Jr." });
    expect(splitFullName("John Carter III")).toEqual({ first: "John", middle: null, last: "Carter III" });
    expect(splitFullName("John Quincy Carter III")).toEqual({
      first: "John",
      middle: "Quincy",
      last: "Carter III",
    });
  });

  it("handles the ordinary cases the roster is mostly made of", () => {
    expect(splitFullName("Jane Smith")).toEqual({ first: "Jane", middle: null, last: "Smith" });
    expect(splitFullName("Jane Q Smith")).toEqual({ first: "Jane", middle: "Q", last: "Smith" });
    expect(splitFullName("Jane Anne Marie Smith")).toEqual({
      first: "Jane",
      middle: "Anne Marie",
      last: "Smith",
    });
  });

  it("handles one name, no name, and stray whitespace", () => {
    expect(splitFullName("Cher")).toEqual({ first: "Cher", middle: null, last: "" });
    expect(splitFullName("  Cher  ")).toEqual({ first: "Cher", middle: null, last: "" });
    expect(splitFullName("   ")).toEqual({ first: "", middle: null, last: "" });
    expect(splitFullName("")).toEqual({ first: "", middle: null, last: "" });
    expect(splitFullName("  Jane   Q    Smith ")).toEqual({ first: "Jane", middle: "Q", last: "Smith" });
  });

  it("never loses or invents a word", () => {
    // Whatever the split, the name that will print has to be the name asked
    // for. This is the property that matters on a certificate.
    for (const name of [
      "Jane Smith",
      "Jane Q Smith",
      "Maria de la Cruz",
      "Maria Elena de la Cruz",
      "Hank Williams Jr",
      "John Quincy Carter III",
      "Jan van der Berg",
      "Cher",
    ]) {
      expect(joinSplitName(splitFullName(name)), name).toBe(name.trim().replace(/\s+/g, " "));
    }
  });
});

describe("the patch written to profiles", () => {
  it("always names middle_name, so a stale middle name cannot survive", () => {
    // "Mary Jane Smith" becoming "Mary Smith" must not leave "Jane" behind, or
    // the certificate still reads Mary Jane Smith.
    const patch = nameColumns("Mary Smith");
    expect(patch).toEqual({ first_name: "Mary", middle_name: null, last_name: "Smith" });
    expect("middle_name" in patch).toBe(true);
  });

  it("carries the split through under the profiles column names", () => {
    expect(nameColumns("Maria Elena de la Cruz")).toEqual({
      first_name: "Maria",
      middle_name: "Elena",
      last_name: "de la Cruz",
    });
  });
});

describe("the admin approve path, as written", () => {
  const FILE = "src/app/(admin)/admin/requests/decide-request.ts";
  const source = readFileSync(path.join(__dirname, "..", FILE), "utf8");
  const code = blankComments(source);

  it("uses the shared rule and carries no split of its own", () => {
    expect(code).toContain('from "@/lib/person-name"');
    expect(code).toContain("const patch = nameColumns(fullName);");
    // The old inline split, in any of its parts.
    expect(code).not.toContain("parts.length > 2 ? parts[1] : null");
    expect(code).not.toMatch(/fullName\.split\(/);
  });

  it("binds the profile write's error instead of a try/catch that catches nothing", () => {
    const block = code.slice(code.indexOf("const patch = nameColumns"));
    expect(block).toContain("const { data: updated, error: nameError }");
    // supabase-js resolves a failed update, so this never fired.
    expect(block).not.toContain("catch (err)");
    expect(block).not.toContain("name change profile update skipped");
  });

  it("reads the row back, because a zero-row update is not an error", () => {
    const block = code.slice(code.indexOf("const patch = nameColumns"));
    expect(block).toMatch(/\.select\("id"\)\s*\n?\s*\.maybeSingle\(\)/);
    expect(block).toContain("if (nameError || !updated)");
  });

  it("tells staff what did and did not happen, without claiming the approval failed", () => {
    expect(code).toContain("The request is approved, but ");
    expect(code).toContain("their certificate name is unchanged");
    expect(code).toContain("Set it by hand in the member's record");
  });

  it("keeps the provider text out of the sentence staff read", () => {
    const block = code.slice(code.indexOf("const patch = nameColumns"));
    expect(block).toContain('logAndMask("admin/requests:decide-name-profile", nameError)');
    expect(block).not.toMatch(/nameError\.message/);
  });

  it("still only writes a name on an approval of a name change", () => {
    expect(code).toContain('if (decision === "approve" && table === "name_change_requests" && row?.member_id)');
  });
});

describe("what the administrator is told when the profile write does not land", () => {
  const approved: ResultFor = (table, op) => {
    if (table === "name_change_requests" && op === "update") {
      return { data: { member_id: "m1", new_name: "Maria de la Cruz" } };
    }
    if (table === "profiles" && op === "select") return { data: { email: null } };
    return { data: null };
  };

  it("writes the shared split when the write lands, and reports success", async () => {
    setup((table, op) =>
      table === "profiles" && op === "update" ? { data: { id: "m1" } } : approved(table, op),
    );
    const result = await decideRequest("name_change_requests", "r1", "approve");
    // The over-firing guard: a version that always complained would look
    // greener than one that works.
    expect(result).toEqual({ ok: true });
    const written = adminRef.current!.callsFor("profiles", "update")[0].payload;
    expect(written).toEqual({ first_name: "Maria", middle_name: null, last_name: "de la Cruz" });
  });

  it("says so when the write is REFUSED", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setup((table, op) =>
      table === "profiles" && op === "update"
        ? { data: null, error: { message: "permission denied for table profiles" } }
        : approved(table, op),
    );
    const result = await decideRequest("name_change_requests", "r1", "approve");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("The request is approved, but Maria de la Cruz was not written");
      // The provider's words never reach staff.
      expect(result.error).not.toContain("permission denied");
    }
    warn.mockRestore();
  });

  it("says so when the write MATCHES NOTHING, which PostgREST does not call an error", async () => {
    setup((table, op) =>
      table === "profiles" && op === "update"
        ? { data: null, error: null }
        : approved(table, op),
    );
    const result = await decideRequest("name_change_requests", "r1", "approve");
    // The old code could not tell this apart from success: it discarded both
    // the error and the row, so a stale member_id left the certificate name
    // unchanged while the member was emailed that the change was approved.
    expect(result.ok).toBe(false);
  });

  it("still audits the decision it really did write, and records the gap", async () => {
    setup((table, op) =>
      table === "profiles" && op === "update" ? { data: null, error: null } : approved(table, op),
    );
    await decideRequest("name_change_requests", "r1", "approve", "looks good");
    // The decision row WAS updated, so the audit trail must not pretend
    // otherwise just because the profile write failed afterwards — an early
    // return would have left a decided request with no audit entry at all.
    expect(adminRef.current!.callsFor("name_change_requests", "update")).toHaveLength(1);
    const audit = adminRef.current!.callsFor("admin_audit_log", "insert")[0];
    expect(audit.payload).toMatchObject({ action: "name_change_requests_completed" });
    expect((audit.payload as { details?: Record<string, unknown> }).details).toEqual({
      note: "looks good",
      profile_name_write: "failed",
    });
  });

  it("does not email the member that their name changed when it did not", async () => {
    process.env.RESEND_API_KEY = "test-key-not-a-real-one";
    setup((table, op) =>
      table === "profiles" && op === "update" ? { data: null, error: null } : approved(table, op),
    );
    await decideRequest("name_change_requests", "r1", "approve");
    // The email is the thing the member would act on, and it would be false.
    // The read that resolves their address is the tell: it never happens.
    const emailLookups = adminRef.current!
      .callsFor("profiles", "select")
      .filter((call) => String(call.payload ?? "").includes("email"));
    expect(emailLookups).toHaveLength(0);
    delete process.env.RESEND_API_KEY;
  });

  it("DOES email on a clean approval", async () => {
    // The over-firing guard for the test above.
    setup((table, op) =>
      table === "profiles" && op === "update" ? { data: { id: "m1" } } : approved(table, op),
    );
    await decideRequest("name_change_requests", "r1", "approve");
    const emailLookups = adminRef.current!
      .callsFor("profiles", "select")
      .filter((call) => String(call.payload ?? "").includes("email"));
    expect(emailLookups.length).toBeGreaterThan(0);
  });
});
