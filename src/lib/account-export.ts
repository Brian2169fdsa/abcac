// ABCAC — the member's own data export: what it says when it cannot be made.
//
// These live here rather than in src/app/api/account/export/route.ts because a
// Next.js route module may only export the handlers and a fixed set of config
// fields; anything else fails `next build` with "not a valid Route export
// field". The route imports them, and tests assert on them, so the sentence the
// member reads is written down in exactly one place. The download control on
// /account/profile reads them too, and the decision it makes about the route's
// answer — save a file, or say why not — is the pure function below, so it can
// be tested without a browser.

import { logAndMask } from "@/lib/member-safe-error";

/**
 * Shown when any section of the record could not be read. Plain English, no
 * database detail — the real reason goes to the server log via `logAndMask`.
 */
export const EXPORT_UNAVAILABLE_MESSAGE =
  "We could not read every part of your ABCAC record just now, so no data file was produced. "
  + "Nothing has been lost and nothing has changed. Try the download again in a moment, and "
  + "contact ABCAC if it keeps happening.";

/** Machine-readable reason on the refusal body. */
export const EXPORT_UNAVAILABLE_CODE = "export_incomplete";

/** Shown when the session has lapsed, so the route answered 401. */
export const EXPORT_SIGNED_OUT_MESSAGE =
  "Your sign-in has expired, so no data file was produced. Sign in again and start the download "
  + "from this page.";

/** Shown for any other failure — a 500, or a request that never arrived. */
export const EXPORT_ERROR_MESSAGE =
  "We could not build your data file just now, and nothing was saved to your device. Nothing has "
  + "been lost and nothing has changed. Try the download again in a moment, and contact ABCAC if it "
  + "keeps happening.";

/** Used when the response carries no usable Content-Disposition filename. */
export const EXPORT_FALLBACK_FILENAME = "abcac-my-data.json";

/**
 * What the download control may do with the route's answer.
 *
 * `save` is the ONLY outcome that puts a file on the member's device.
 */
export type ExportOutcome =
  | { kind: "save"; filename: string }
  | { kind: "refused"; message: string };

/**
 * The filename to save under, taken from Content-Disposition.
 *
 * A name containing UNAVAILABLE is the refusal's own filename and is never
 * saved; if one ever reaches here the fallback is used, so no file called
 * "abcac-my-data-UNAVAILABLE" can land in a member's downloads folder.
 */
export function exportFilename(disposition: string | null | undefined): string {
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition ?? "");
  const name = (match?.[1] ?? "").trim().replace(/[/\\]/g, "");
  if (!name || /UNAVAILABLE/i.test(name)) return EXPORT_FALLBACK_FILENAME;
  return name;
}

/**
 * WHY THE DOWNLOAD CONTROL CANNOT BE A PLAIN `<a download>`.
 *
 * The route refuses with 503 and no member data when any section of the record
 * could not be read (see src/app/api/account/export/route.ts). A browser given
 * an anchor saves whatever comes back, status and all: the member ends up with
 * a JSON file on disk that looks like their export, is really the refusal, and
 * may be forwarded to an employer or another certification board before anyone
 * opens it. So the control fetches, asks this function what it is holding, and
 * saves a file only for `save`.
 *
 * The member-facing sentence is chosen HERE from the status, not read out of
 * the response body: the body's own `message` is already masked by the route,
 * but deciding locally means no provider text can ever reach the member even
 * if something upstream rewrites that body.
 */
export function describeExportResponse(
  status: number,
  refusalCode: string | null | undefined,
  disposition: string | null | undefined,
): ExportOutcome {
  if (status === 503 || refusalCode === EXPORT_UNAVAILABLE_CODE) {
    return { kind: "refused", message: EXPORT_UNAVAILABLE_MESSAGE };
  }
  if (status === 401 || status === 403) {
    return { kind: "refused", message: EXPORT_SIGNED_OUT_MESSAGE };
  }
  if (status < 200 || status > 299) {
    return { kind: "refused", message: EXPORT_ERROR_MESSAGE };
  }
  return { kind: "save", filename: exportFilename(disposition) };
}

/** The refusal's own `error` code, when the response carries one. Read only for
 *  a FAILED response, so a successful body is never consumed before `blob()`. */
async function refusalCode(response: Response): Promise<string | null> {
  if (response.ok) return null;
  try {
    const body: unknown = await response.json();
    const code = (body as { error?: unknown } | null)?.error;
    return code === EXPORT_UNAVAILABLE_CODE ? EXPORT_UNAVAILABLE_CODE : null;
  } catch {
    // A refusal with no JSON body (a proxy's own error page, say) is still a
    // refusal; the status alone then decides what the member is told.
    return null;
  }
}

/**
 * Run one download attempt and return the sentence to show the member, or
 * `null` when a file was saved.
 *
 * The fetch and the save are injected so this — the part that decides whether
 * anything lands on the member's device — is exercised directly by
 * tests/portal-chrome-silent-failures.test.ts rather than only read as source.
 * The component around it holds nothing but the pending flag and the sentence.
 */
export async function performExportDownload(io: {
  fetch: () => Promise<Response>;
  save: (blob: Blob, filename: string) => void;
}): Promise<string | null> {
  try {
    const response = await io.fetch();
    const outcome = describeExportResponse(
      response.status,
      await refusalCode(response),
      response.headers.get("Content-Disposition"),
    );
    if (outcome.kind === "refused") return outcome.message;
    io.save(await response.blob(), outcome.filename);
    return null;
  } catch (detail) {
    // A dropped request, an offline browser, a blocked save. The real detail
    // goes to the console for support; the member gets the plain sentence.
    return logAndMask("account/export:download", detail, EXPORT_ERROR_MESSAGE);
  }
}
