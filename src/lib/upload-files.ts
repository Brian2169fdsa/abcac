/**
 * Shared rules for member file uploads to the private storage buckets
 * (member-documents, ceu-certificates, name-change-docs).
 *
 * The limits here mirror the bucket configuration (10 MB; PDF / JPG / PNG), so
 * a file is refused in the browser with a clear message instead of failing in
 * storage. Storage paths never contain the raw file name: only a sanitized one.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ALLOWED_UPLOAD_EXTENSIONS = ["pdf", "jpg", "jpeg", "png"] as const;
export const ALLOWED_UPLOAD_MIME_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png"] as const;
/** Value for <input type="file" accept>. */
export const UPLOAD_ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
/** Longest sanitized file name (extension included) used in a storage path. */
export const MAX_SAFE_FILE_NAME_LENGTH = 80;

const EXTENSION_MIME: Record<string, string[]> = {
  pdf: ["application/pdf"],
  jpg: ["image/jpeg", "image/jpg"],
  jpeg: ["image/jpeg", "image/jpg"],
  png: ["image/png"],
};

/** Lower-case extension without the dot, or "" when the name has none. */
export function fileExtension(name: string): string {
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * A file name that is safe inside a storage path: letters, digits, dot, dash
 * and underscore only, no directory parts, length-capped, extension kept.
 */
export function sanitizeFileName(name: string, maxLength: number = MAX_SAFE_FILE_NAME_LENGTH): string {
  // Drop any directory part ("C:\fakepath\x.pdf", "../../x.pdf").
  const base = String(name ?? "").split(/[\\/]/).pop() ?? "";
  const extension = fileExtension(base).slice(0, 10);
  const stemRaw = extension ? base.slice(0, base.lastIndexOf(".")) : base;
  let stem = stemRaw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents left by NFKD
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/_{2,}/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "");
  if (!stem) stem = "file";
  const suffix = extension ? `.${extension}` : "";
  const room = Math.max(1, maxLength - suffix.length);
  if (stem.length > room) stem = stem.slice(0, room).replace(/[._-]+$/g, "") || "file";
  return `${stem}${suffix}`;
}

/** Storage path for a member upload: `<member id>/<timestamp>_<safe name>`. */
export function buildMemberUploadPath(memberId: string, fileName: string, now: number = Date.now()): string {
  return `${memberId}/${now}_${sanitizeFileName(fileName)}`;
}

/**
 * Check a file against the bucket limits. Returns a message for the member, or
 * null when the file can be uploaded.
 */
export function validateUploadFile(file: { name: string; size: number; type?: string | null }): string | null {
  const extension = fileExtension(file.name);
  if (!(ALLOWED_UPLOAD_EXTENSIONS as readonly string[]).includes(extension)) {
    return "This file type is not accepted. Upload a PDF, JPG, or PNG.";
  }
  // Browsers leave `type` empty for some files; when it is present it must agree.
  const type = (file.type ?? "").toLowerCase();
  if (type && !EXTENSION_MIME[extension].includes(type)) {
    return "This file does not look like a PDF, JPG, or PNG. Upload a PDF, JPG, or PNG.";
  }
  if (!file.size) return "This file is empty. Choose a different file.";
  if (file.size > MAX_UPLOAD_BYTES) {
    return `This file is ${(file.size / (1024 * 1024)).toFixed(1)} MB. The limit is 10 MB.`;
  }
  return null;
}

/** Readable message from anything thrown or returned as an error (Supabase errors are plain objects). */
export function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

/** Message shown when the file reached storage but its database record could not be saved. */
export function recordNotSavedMessage(error: unknown): string {
  return `Your file was uploaded, but its record could not be saved, so nothing was submitted: ${errorMessage(error, "unknown error")}. Please try again, or message ABCAC if this keeps happening.`;
}

/**
 * True when `path` is a storage object inside this member's own folder
 * (`<memberId>/...`). Server actions must check this before storing a path
 * the browser sent: staff later open that path with the service role, so an
 * unchecked value could point at another member's file.
 */
export function isOwnUploadPath(memberId: string, path: string | null | undefined): boolean {
  if (!memberId || typeof path !== "string") return false;
  if (path.length > 500 || path.includes("..") || path.includes("\\") || path.includes("//")) return false;
  return path.startsWith(`${memberId}/`) && path.length > memberId.length + 1;
}
