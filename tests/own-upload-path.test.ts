import { describe, expect, it } from "vitest";
import { isOwnUploadPath } from "@/lib/upload-files";

const me = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

describe("isOwnUploadPath", () => {
  it("accepts a file inside the member's own folder", () => {
    expect(isOwnUploadPath(me, `${me}/applications/1_packet.pdf`)).toBe(true);
    expect(isOwnUploadPath(me, `${me}/certification-sync/1_form.pdf`)).toBe(true);
  });
  it("refuses another member's folder", () => {
    expect(isOwnUploadPath(me, `${other}/applications/1_packet.pdf`)).toBe(false);
  });
  it("refuses traversal, empty and malformed paths", () => {
    expect(isOwnUploadPath(me, `${me}/../${other}/x.pdf`)).toBe(false);
    expect(isOwnUploadPath(me, `${me}//x.pdf`)).toBe(false);
    expect(isOwnUploadPath(me, `${me}/`)).toBe(false);
    expect(isOwnUploadPath(me, `${me}x/file.pdf`)).toBe(false);
    expect(isOwnUploadPath(me, "")).toBe(false);
    expect(isOwnUploadPath(me, null)).toBe(false);
    expect(isOwnUploadPath("", "/x.pdf")).toBe(false);
  });
});
