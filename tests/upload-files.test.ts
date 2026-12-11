import { describe, expect, it } from "vitest";
import {
  MAX_SAFE_FILE_NAME_LENGTH,
  MAX_UPLOAD_BYTES,
  buildMemberUploadPath,
  errorMessage,
  fileExtension,
  recordNotSavedMessage,
  sanitizeFileName,
  validateUploadFile,
} from "@/lib/upload-files";

describe("sanitizeFileName", () => {
  it("keeps a plain name and lower-cases the extension", () => {
    expect(sanitizeFileName("Transcript-2024_final.PDF")).toBe("Transcript-2024_final.pdf");
  });

  it("replaces spaces and unsafe characters", () => {
    expect(sanitizeFileName("my résumé (final)#2.pdf")).toBe("my_resume_final_2.pdf");
    expect(sanitizeFileName("a%20b&c=d?.png")).toBe("a_20b_c_d.png");
  });

  it("drops directory parts and traversal", () => {
    expect(sanitizeFileName("../../etc/passwd.pdf")).toBe("passwd.pdf");
    expect(sanitizeFileName("C:\\fakepath\\scan.jpg")).toBe("scan.jpg");
    expect(sanitizeFileName("..hidden..name..png")).toBe("hidden.name.png");
  });

  it("only ever returns letters, digits, dot, dash and underscore", () => {
    for (const name of ["日本語.pdf", "💥.png", "a/b\\c:d*e?f\"g<h>i|j.jpg", "   .pdf", "", "no-extension", "x.tar.gz"]) {
      const safe = sanitizeFileName(name);
      expect(safe, name).toMatch(/^[A-Za-z0-9._-]+$/);
      expect(safe.startsWith("."), name).toBe(false);
    }
    expect(sanitizeFileName("日本語.pdf")).toBe("file.pdf");
    expect(sanitizeFileName("")).toBe("file");
  });

  it("caps the length and keeps the extension", () => {
    const safe = sanitizeFileName(`${"a".repeat(300)}.pdf`);
    expect(safe.length).toBe(MAX_SAFE_FILE_NAME_LENGTH);
    expect(safe.endsWith(".pdf")).toBe(true);
    expect(sanitizeFileName(`${"b".repeat(50)}.jpeg`, 20)).toBe(`${"b".repeat(15)}.jpeg`);
  });
});

describe("buildMemberUploadPath", () => {
  it("is <member id>/<timestamp>_<safe name>", () => {
    expect(buildMemberUploadPath("uid-1", "My File.pdf", 1700000000000)).toBe("uid-1/1700000000000_My_File.pdf");
    expect(buildMemberUploadPath("uid-1", "../x/evil name.png", 5)).toBe("uid-1/5_evil_name.png");
  });
});

describe("validateUploadFile — matches the bucket limits", () => {
  const ok = { name: "a.pdf", size: 1024, type: "application/pdf" };

  it("accepts pdf / jpg / jpeg / png up to 10 MB", () => {
    expect(validateUploadFile(ok)).toBeNull();
    expect(validateUploadFile({ name: "a.JPG", size: 1, type: "image/jpeg" })).toBeNull();
    expect(validateUploadFile({ name: "a.jpeg", size: 1, type: "image/jpeg" })).toBeNull();
    expect(validateUploadFile({ name: "a.png", size: MAX_UPLOAD_BYTES, type: "image/png" })).toBeNull();
    // Some browsers report no type at all.
    expect(validateUploadFile({ name: "a.pdf", size: 1, type: "" })).toBeNull();
  });

  it("rejects other extensions", () => {
    for (const name of ["a.docx", "a.exe", "a.pdf.exe", "a.heic", "noext"]) {
      expect(validateUploadFile({ name, size: 1, type: "" }), name).toMatch(/PDF, JPG, or PNG/);
    }
  });

  it("rejects a content type that does not match the extension", () => {
    expect(validateUploadFile({ name: "a.pdf", size: 1, type: "text/html" })).toMatch(/does not look like/);
    expect(validateUploadFile({ name: "a.png", size: 1, type: "application/pdf" })).toMatch(/does not look like/);
  });

  it("rejects empty and oversized files", () => {
    expect(validateUploadFile({ ...ok, size: 0 })).toMatch(/empty/);
    expect(validateUploadFile({ ...ok, size: MAX_UPLOAD_BYTES + 1 })).toMatch(/10 MB/);
  });
});

describe("fileExtension / error messages", () => {
  it("reads the last extension", () => {
    expect(fileExtension("a.b.PDF")).toBe("pdf");
    expect(fileExtension(".hidden")).toBe("");
    expect(fileExtension("trailing.")).toBe("");
  });

  it("reads messages from Error objects and plain Supabase-style errors", () => {
    expect(errorMessage(new Error("boom"), "x")).toBe("boom");
    expect(errorMessage({ message: "violates check constraint", code: "23514" }, "x")).toBe("violates check constraint");
    expect(errorMessage(null, "fallback")).toBe("fallback");
    expect(recordNotSavedMessage({ message: "row-level security" })).toContain("row-level security");
    expect(recordNotSavedMessage({ message: "row-level security" })).toMatch(/uploaded, but its record could not be saved/);
  });
});
