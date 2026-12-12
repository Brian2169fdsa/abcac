// ABCAC — logging CEU hours is two writes, and a half-done submission must
// never cost the member their hours.
//
// ── The class of defect ─────────────────────────────────────────────────────
// src/components/ceu-submit-form.tsx wrote a file into the `ceu-certificates`
// Storage bucket and then a row into public.ceu_records. Two services, no
// transaction. In the old order — upload first, insert second — the file was
// the half that survived:
//
//   * upload ok, insert refused → a certificate sitting in a bucket with no row
//     pointing at it, and the member's typed entry gone. They retype it, which
//     is the other failure below.
//   * a later write of certificate_url failing → a row naming a file that is
//     not there, which a reviewer opens and gets nothing from.
//
// The order is now row-first, file-second, so the HOURS are the half that
// survives: a failed upload leaves a real submission in the review queue with
// certificate_url null — a state the schema has always allowed, because the
// certificate is optional on the form — and the member is told only that the
// file did not attach. Nothing in this file is allowed to assert the old order.
//
// ── Submitting twice ────────────────────────────────────────────────────────
// A disabled button is a render behind the click, and a member whose response
// was lost to a dropped connection will try again regardless. So the duplicate
// is caught before the write, and a REJECTED record never counts as one —
// resubmitting a corrected entry is the intended next step after a rejection.
//
// Nothing leaves this process: the client is a fake, console.error is captured,
// and every name, provider and certificate below is invented.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  ALLOWED_CERTIFICATE_EXTENSIONS,
  CEU_CERTIFICATE_BUCKET,
  CEU_CERTIFICATE_NOT_ATTACHED,
  CEU_DUPLICATE,
  CEU_FILE_TOO_LARGE,
  CEU_FILE_WRONG_TYPE,
  CEU_HOURS_INVALID,
  CEU_INCOMPLETE,
  CEU_SAVE_FAILED,
  MAX_CERTIFICATE_BYTES,
  ceuCertificatePath,
  fileExtension,
  findDuplicateCeuRecord,
  submitCeuRecord,
  validateCeuSubmission,
  type CeuSubmissionFields,
} from "@/lib/ceu-submission";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

/** Words that only ever appear in text written by a database, not by ABCAC. */
const DB_WORDS = /constraint|relation|supabase|postgres|\brls\b|violates|PGRST|\bSQL\b|bucket_id/i;

const MEMBER = "00000000-0000-4000-8000-000000000abc";

const FIELDS: CeuSubmissionFields = {
  course: "Ethics in Peer Support",
  provider: "Saguaro Training Collective",
  hours: "6",
  category: "Ethics",
  date: "2026-04-02",
};

const FILE = { name: "ethics certificate.pdf", size: 2048 };

type Step = { kind: "select" | "insert" | "update"; payload?: unknown } | { kind: "upload" | "remove"; path?: unknown };

/**
 * A fake Supabase client that RECORDS the order of the writes, because the
 * order is the fix. Every query resolves — a refused read or write in
 * supabase-js is a resolved `{ data: null, error }`, never a throw, which is
 * the whole reason these failures were invisible.
 */
function makeCeuClient(opts: {
  probe?: { data?: unknown; error?: unknown };
  insert?: { data?: unknown; error?: unknown };
  upload?: { error?: unknown };
  update?: { error?: unknown; rows?: unknown[] };
  remove?: { error?: unknown };
} = {}) {
  const steps: Step[] = [];
  const client = {
    from: (table: string) => {
      expect(table).toBe("ceu_records");
      const builder: Record<string, unknown> = {};
      let op: "select" | "insert" | "update" = "select";
      let payload: unknown;
      const filters: Array<{ col: string; val: unknown }> = [];
      const settle = () => {
        steps.push({ kind: op, payload });
        if (op === "select") return { data: opts.probe?.data ?? [], error: opts.probe?.error ?? null };
        if (op === "insert") {
          return {
            data: opts.insert?.error ? null : (opts.insert?.data ?? { id: "rec-1" }),
            error: opts.insert?.error ?? null,
          };
        }
        // An UPDATE that matched a row answers with it. `rows: []` is the
        // matched-nothing shape — PostgREST reports no error for a zero-row
        // match — so a test that wants that case asks for it explicitly.
        return { data: opts.update?.rows ?? [{ id: "rec-1" }], error: opts.update?.error ?? null };
      };
      builder.select = (arg: unknown) => {
        if (op === "select") payload = arg;
        return builder;
      };
      builder.insert = (arg: unknown) => {
        op = "insert";
        payload = arg;
        return builder;
      };
      builder.update = (arg: unknown) => {
        op = "update";
        payload = arg;
        return builder;
      };
      builder.eq = (col: string, val: unknown) => {
        filters.push({ col, val });
        return builder;
      };
      builder.single = () => Promise.resolve(settle());
      builder.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
        Promise.resolve(settle()).then(onF, onR);
      (builder as { filters: typeof filters }).filters = filters;
      return builder;
    },
    storage: {
      from: (bucket: string) => {
        expect(bucket).toBe(CEU_CERTIFICATE_BUCKET);
        return {
          upload: (p: string) => {
            steps.push({ kind: "upload", path: p });
            return Promise.resolve({ data: null, error: opts.upload?.error ?? null });
          },
          remove: (paths: string[]) => {
            steps.push({ kind: "remove", path: paths });
            return Promise.resolve({ data: null, error: opts.remove?.error ?? null });
          },
        };
      },
    },
  };
  return { client: client as never, steps };
}

const kinds = (steps: Step[]) => steps.map((s) => s.kind);

let logged: string[] = [];
let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = [];
  spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => spy.mockRestore());

// ── Validation: nothing reaches Postgres that Postgres would only refuse ─────
describe("validateCeuSubmission", () => {
  it("names the missing field rather than letting a NOT NULL refuse it", () => {
    for (const key of ["course", "provider", "hours", "category", "date"] as const) {
      expect(validateCeuSubmission({ ...FIELDS, [key]: "" })).toBe(CEU_INCOMPLETE);
    }
    expect(validateCeuSubmission(FIELDS)).toBeNull();
  });

  it("rejects hours that are not a positive number NUMERIC(4,1) can hold", () => {
    // "" is caught as an incomplete field; these are the ones that used to be
    // parseFloat'd into NaN or into a numeric overflow and sent to the database.
    for (const hours of ["abc", "0", "-2", "1000", "99999"]) {
      expect(validateCeuSubmission({ ...FIELDS, hours })).toBe(CEU_HOURS_INVALID);
    }
    for (const hours of ["0.5", "6", "12.5", "999.9"]) {
      expect(validateCeuSubmission({ ...FIELDS, hours })).toBeNull();
    }
  });

  it("checks the certificate against the bucket's own 10MB / PDF-JPG-PNG limits", () => {
    expect(validateCeuSubmission(FIELDS, { name: "c.pdf", size: MAX_CERTIFICATE_BYTES + 1 })).toBe(
      CEU_FILE_TOO_LARGE,
    );
    expect(validateCeuSubmission(FIELDS, { name: "c.pdf", size: MAX_CERTIFICATE_BYTES })).toBeNull();
    expect(validateCeuSubmission(FIELDS, { name: "scan.heic", size: 10 })).toBe(CEU_FILE_WRONG_TYPE);
    expect(validateCeuSubmission(FIELDS, { name: "noextension", size: 10 })).toBe(CEU_FILE_WRONG_TYPE);
    for (const ext of ALLOWED_CERTIFICATE_EXTENSIONS) {
      expect(validateCeuSubmission(FIELDS, { name: `CERT.${ext.toUpperCase()}`, size: 10 })).toBeNull();
    }
  });

  it("every sentence it returns is ABCAC's own words", () => {
    for (const line of [CEU_INCOMPLETE, CEU_HOURS_INVALID, CEU_FILE_TOO_LARGE, CEU_FILE_WRONG_TYPE]) {
      expect(line).not.toMatch(DB_WORDS);
    }
  });
});

describe("ceuCertificatePath", () => {
  it("puts the file in the member's OWN folder — the bucket's RLS policy requires it", () => {
    const p = ceuCertificatePath(MEMBER, "cert.pdf", 1700);
    expect(p.split("/")[0]).toBe(MEMBER);
    expect(p).toBe(`${MEMBER}/1700_cert.pdf`);
  });

  it("reduces an uploaded name to ONE path segment", () => {
    // A name carrying a separator would otherwise push the file into a
    // sub-folder of the member's folder.
    const p = ceuCertificatePath(MEMBER, "a/b/c.pdf", 1700);
    expect(p.split("/")).toHaveLength(2);
    expect(p.endsWith(".pdf")).toBe(true);
    expect(p).not.toContain("a/b");
  });

  it("keeps the extension while making the rest of the name plain", () => {
    // The extension is lowercased so one member's "CERT.PDF" and another's
    // "cert.pdf" land on the same, predictable shape for a reviewer.
    expect(ceuCertificatePath(MEMBER, "ethics certificate (final).PDF", 9)).toBe(
      `${MEMBER}/9_ethics-certificate-final.pdf`,
    );
    expect(fileExtension("x.JPEG")).toBe("jpeg");
    expect(fileExtension("nodot")).toBe("");
  });

  it("never produces an empty name segment", () => {
    expect(ceuCertificatePath(MEMBER, "###.pdf", 5)).toBe(`${MEMBER}/5_certificate.pdf`);
  });
});

describe("findDuplicateCeuRecord", () => {
  const existing = [
    {
      id: "already",
      course_name: " Ethics In Peer Support ",
      provider: "saguaro training collective",
      hours: "6.0",
      completion_date: "2026-04-02",
      status: "pending",
    },
  ];

  it("matches the same entry whatever the case and spacing", () => {
    expect(findDuplicateCeuRecord(existing, FIELDS)?.id).toBe("already");
  });

  it("is not fooled into matching a genuinely different entry", () => {
    expect(findDuplicateCeuRecord(existing, { ...FIELDS, hours: "3" })).toBeNull();
    expect(findDuplicateCeuRecord(existing, { ...FIELDS, date: "2026-04-03" })).toBeNull();
    expect(findDuplicateCeuRecord(existing, { ...FIELDS, provider: "Another Provider" })).toBeNull();
    expect(findDuplicateCeuRecord(existing, { ...FIELDS, course: "Cultural Humility" })).toBeNull();
    expect(findDuplicateCeuRecord([], FIELDS)).toBeNull();
  });

  it("a REJECTED record does not block the corrected resubmission", () => {
    const rejected = [{ ...existing[0], status: "rejected" }];
    expect(findDuplicateCeuRecord(rejected, FIELDS)).toBeNull();
    // An approved one does block: those hours are already counted.
    expect(findDuplicateCeuRecord([{ ...existing[0], status: "approved" }], FIELDS)?.id).toBe("already");
  });
});

// ── The two writes ───────────────────────────────────────────────────────────
describe("submitCeuRecord writes the ROW before the FILE", () => {
  it("happy path: probe, insert with no certificate_url, upload, then attach", async () => {
    const { client, steps } = makeCeuClient();
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE, now: 42 });
    expect(result).toEqual({ status: "saved", recordId: "rec-1" });
    expect(kinds(steps)).toEqual(["select", "insert", "upload", "update"]);
    // The insert cannot name a file that has not been uploaded yet.
    expect(steps[1]).toMatchObject({ payload: expect.objectContaining({ certificate_url: null, status: "pending" }) });
    expect(steps[2]).toMatchObject({ path: `${MEMBER}/42_ethics-certificate.pdf` });
    expect(steps[3]).toMatchObject({ payload: { certificate_url: `${MEMBER}/42_ethics-certificate.pdf` } });
  });

  it("with no certificate the storage bucket is never touched", async () => {
    const { client, steps } = makeCeuClient();
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: null });
    expect(result).toEqual({ status: "saved", recordId: "rec-1" });
    expect(kinds(steps)).toEqual(["select", "insert"]);
  });

  it("a refused INSERT uploads nothing, so no file is orphaned", async () => {
    const { client, steps } = makeCeuClient({
      insert: { error: { code: "42501", message: 'new row violates row-level security policy for table "ceu_records"' } },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE });
    expect(result).toEqual({ status: "failed", error: CEU_SAVE_FAILED });
    expect(kinds(steps)).toEqual(["select", "insert"]);
    expect(kinds(steps)).not.toContain("upload");
  });

  it("a refused UPLOAD keeps the hours — the submission is in the queue, not lost", async () => {
    const { client, steps } = makeCeuClient({
      upload: { error: { message: "new row violates row-level security policy for bucket ceu-certificates" } },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE });
    expect(result).toEqual({
      status: "saved_without_certificate",
      recordId: "rec-1",
      notice: CEU_CERTIFICATE_NOT_ATTACHED,
    });
    // The row stays as inserted: certificate_url is never set to a path whose
    // file is not there.
    expect(kinds(steps)).toEqual(["select", "insert", "upload"]);
    expect(steps.some((s) => s.kind === "update")).toBe(false);
  });

  it("a refused ATTACH leaves no row pointing at a file, and tries to take the file back", async () => {
    const { client, steps } = makeCeuClient({
      update: { error: { code: "P0001", message: "This CEU record has already been reviewed" } },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE, now: 7 });
    expect(result.status).toBe("saved_without_certificate");
    if (result.status === "saved_without_certificate") {
      expect(result.notice).toBe(CEU_CERTIFICATE_NOT_ATTACHED);
      expect(result.recordId).toBe("rec-1");
    }
    expect(kinds(steps)).toEqual(["select", "insert", "upload", "update", "remove"]);
    expect(steps[4]).toMatchObject({ path: [`${MEMBER}/7_ethics-certificate.pdf`] });
  });

  it("an ATTACH that matched NO ROW is reported like a refused one, not as saved", async () => {
    // PostgREST reports no error for a zero-row match, so without reading the
    // row count this returned `saved` — the member told the certificate was
    // attached while certificate_url stayed null and the file sat in the bucket
    // with nothing pointing at it. The reviewer would read "Not attached" on a
    // submission the member believes is complete.
    const { client, steps } = makeCeuClient({ update: { rows: [] } });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE, now: 7 });
    expect(result.status).toBe("saved_without_certificate");
    if (result.status === "saved_without_certificate") {
      expect(result.notice).toBe(CEU_CERTIFICATE_NOT_ATTACHED);
      expect(result.recordId).toBe("rec-1");
    }
    // Same compensating remove as the refused-attach path: no row points at it.
    expect(kinds(steps)).toEqual(["select", "insert", "upload", "update", "remove"]);
  });

  it("the member is never asked to retype an entry that WAS saved", async () => {
    // The distinction the copy has to carry: "failed" sends them back to the
    // form, "saved_without_certificate" must not.
    const { client } = makeCeuClient({ upload: { error: { message: "network" } } });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE });
    if (result.status !== "saved_without_certificate") throw new Error("expected a saved record");
    expect(result.notice).toMatch(/saved/i);
    expect(result.notice).toMatch(/not lost|still/i);
    expect(result.notice).not.toMatch(/could not save/i);
    expect(CEU_SAVE_FAILED).toMatch(/could not save/i);
  });
});

describe("submitCeuRecord refuses a second row for one certificate", () => {
  it("an already-logged entry is not written again", async () => {
    const { client, steps } = makeCeuClient({
      probe: {
        data: [
          {
            id: "already",
            course_name: FIELDS.course,
            provider: FIELDS.provider,
            hours: 6,
            completion_date: FIELDS.date,
            status: "pending",
          },
        ],
      },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: FILE });
    expect(result).toEqual({ status: "rejected", error: CEU_DUPLICATE });
    expect(kinds(steps)).toEqual(["select"]);
  });

  it("a FAILED duplicate probe does not block the submission", async () => {
    // Being unable to check is not a reason to refuse the member's work: a
    // duplicate is recoverable while pending, a refused submission is not.
    const { client, steps } = makeCeuClient({
      probe: { error: { code: "42501", message: "permission denied for table ceu_records" } },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: null });
    expect(result).toEqual({ status: "saved", recordId: "rec-1" });
    expect(kinds(steps)).toEqual(["select", "insert"]);
    expect(logged.join("\n")).toContain("account/ceus:duplicate-probe");
  });

  it("validation refuses before any query at all", async () => {
    const { client, steps } = makeCeuClient();
    const result = await submitCeuRecord(client, {
      memberId: MEMBER,
      fields: { ...FIELDS, hours: "0" },
      file: FILE,
    });
    expect(result).toEqual({ status: "rejected", error: CEU_HOURS_INVALID });
    expect(steps).toEqual([]);
  });
});

describe("the provider's words go to the log and never to the member", () => {
  it("keeps the real detail for staff and shows ABCAC's sentence", async () => {
    const { client } = makeCeuClient({
      insert: {
        error: {
          code: "23514",
          message: 'new row for relation "ceu_records" violates check constraint "ceu_records_category_check"',
        },
      },
    });
    const result = await submitCeuRecord(client, { memberId: MEMBER, fields: FIELDS, file: null });
    if (result.status !== "failed") throw new Error("expected a failed record write");
    expect(result.error).toBe(CEU_SAVE_FAILED);
    expect(result.error).not.toMatch(DB_WORDS);
    // …while the constraint name is still available to whoever has to fix it.
    const log = logged.join("\n");
    expect(log).toContain("account/ceus:insert-record");
    expect(log).toContain("ceu_records_category_check");
  });

  it("no sentence this module shows a member carries database wording", () => {
    for (const line of [CEU_SAVE_FAILED, CEU_CERTIFICATE_NOT_ATTACHED, CEU_DUPLICATE]) {
      expect(line).not.toMatch(DB_WORDS);
      // Says what happened AND what to do next.
      expect(line.length).toBeGreaterThan(40);
    }
    expect(CEU_CERTIFICATE_NOT_ATTACHED).toMatch(/ABCAC/);
    expect(CEU_DUPLICATE).toMatch(/already logged/i);
  });
});

// ── The form that calls it ───────────────────────────────────────────────────
// Client component, node test env by project rule, so these are source-level.
describe("the submit form cannot be double-fired", () => {
  const source = read("src/components/ceu-submit-form.tsx");

  it("keeps the in-flight flag in a ref, which `disabled={loading}` is a render behind", () => {
    expect(source).toMatch(/const inFlight = useRef\(false\)/);
    expect(source).toMatch(/inFlight\.current = true;/);
  });

  it("returns early on a second submit while one is still in flight", () => {
    expect(source).toMatch(/if \(inFlight\.current\) return;/);
    // Before anything is read off the form, so a double-click cannot get as far
    // as a second write.
    const guard = source.indexOf("if (inFlight.current) return;");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(source.indexOf("submitCeuRecord("));
  });

  it("releases the flag in `finally`, or one failure disables the form for good", () => {
    expect(source).toMatch(/finally\s*\{[\s\S]*inFlight\.current = false;[\s\S]*\}/);
  });

  it("does the writing through submitCeuRecord rather than its own two calls", () => {
    expect(source).toContain("submitCeuRecord(");
    // The old order, upload-then-insert, is gone from the component entirely.
    expect(source).not.toContain('supabase.storage.from("ceu-certificates")');
    expect(source).not.toContain('supabase.from("ceu_records").insert');
  });

  it("announces its failure in a region a screen reader reads", () => {
    expect(source).toMatch(/<p role="alert"[^>]*>\s*\{error\}/);
    // And the "saved, but the certificate did not attach" sentence survives the
    // form closing, next to the collapsed button.
    expect(source).toMatch(/\{notice && \(\s*\n?\s*<p role="alert"/);
  });

  it("raises no dialog and reads no provider .message", () => {
    expect(source).not.toMatch(/\balert\s*\(/);
    expect(source).not.toMatch(/\.\s*message\b/);
  });
});
