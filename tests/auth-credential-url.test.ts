import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scrubCredentialsFromUrl, stripCredentialParams } from "@/lib/auth/credential-url";

describe("stripCredentialParams", () => {
  it("leaves a query string without a password alone", () => {
    expect(stripCredentialParams("")).toBeNull();
    expect(stripCredentialParams("?next=%2Faccount")).toBeNull();
    expect(stripCredentialParams("?error=link_invalid&email=a%40b.org")).toBeNull();
  });

  it("removes the password and the email submitted with it", () => {
    expect(stripCredentialParams("?email=a%40b.org&password=Secret1!")).toBe("");
  });

  it("keeps unrelated parameters such as next and error", () => {
    expect(stripCredentialParams("?next=%2Faccount%2Fceus&email=a%40b.org&password=x&error=auth")).toBe(
      "?next=%2Faccount%2Fceus&error=auth",
    );
  });

  it("covers the sign-up and reset field names", () => {
    expect(stripCredentialParams("?first=A&last=B&email=a%40b.org&phone=1&cert_status=applying&pw=x&pw2=x&terms=on")).toBe("");
    expect(stripCredentialParams("?pw2=only")).toBe("");
  });

  it("strips an empty password parameter too", () => {
    expect(stripCredentialParams("?password=&next=%2Fx")).toBe("?next=%2Fx");
  });
});

describe("scrubCredentialsFromUrl", () => {
  const fakeWindow = (search: string, hash = "") => {
    const replaceState = vi.fn();
    const win = { location: { pathname: "/login", search, hash }, history: { state: { k: 1 }, replaceState } };
    return { win: win as unknown as Pick<Window, "location" | "history">, replaceState };
  };

  it("rewrites the current history entry without the credentials", () => {
    const { win, replaceState } = fakeWindow("?email=a%40b.org&password=x&next=%2Faccount", "#top");
    expect(scrubCredentialsFromUrl(win)).toBe(true);
    expect(replaceState).toHaveBeenCalledWith({ k: 1 }, "", "/login?next=%2Faccount#top");
  });

  it("does nothing when there is no credential in the URL", () => {
    const { win, replaceState } = fakeWindow("?next=%2Faccount");
    expect(scrubCredentialsFromUrl(win)).toBe(false);
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("is a no-op outside a browser", () => {
    expect(scrubCredentialsFromUrl(undefined)).toBe(false);
  });
});

describe("forms that take a password never submit as a GET", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const files = [
    "src/app/login/page.tsx",
    "src/app/signup/page.tsx",
    "src/app/forgot/page.tsx",
    "src/app/reset-password/page.tsx",
    "src/components/profile-form.tsx",
  ];

  it.each(files)("%s: every <form> declares method=\"post\"", (file) => {
    const forms = read(file).match(/<form\b[^>]*>/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toContain('method="post"');
  });

  it.each(["src/app/login/page.tsx", "src/app/signup/page.tsx", "src/app/forgot/page.tsx"])(
    "%s: submit stays disabled until hydrated, and the URL is scrubbed on mount",
    (file) => {
      const source = read(file);
      expect(source).toContain("disabled={loading || !hydrated}");
      expect(source).toContain("scrubCredentialsFromUrl()");
    },
  );
});
