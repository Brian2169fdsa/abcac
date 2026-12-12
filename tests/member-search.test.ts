import { describe, it, expect } from "vitest";
import {
  sanitizeSearchTerm,
  searchTerms,
  buildMemberSearchFilter,
  memberDisplayName,
  memberHref,
  SEARCH_LIMIT,
} from "@/lib/member-search";

describe("sanitizeSearchTerm", () => {
  it("keeps ordinary names untouched", () => {
    expect(sanitizeSearchTerm("Jane Smith")).toBe("Jane Smith");
  });

  it("strips the characters that are PostgREST filter syntax", () => {
    // `,` `(` `)` `.` `:` `"` `'` `\` would otherwise break out of the ilike
    // value and corrupt the whole `or=` expression.
    expect(sanitizeSearchTerm("Smith, Jane")).toBe("Smith Jane");
    expect(sanitizeSearchTerm("O'Brien (ret.)")).toBe("O Brien ret");
    expect(sanitizeSearchTerm('a,b.c:d"e')).toBe("a b c d e");
  });

  it("strips ILIKE wildcards so a search cannot widen to everyone", () => {
    expect(sanitizeSearchTerm("%")).toBe("");
    expect(sanitizeSearchTerm("%%%")).toBe("");
    expect(sanitizeSearchTerm("_")).toBe("");
    expect(sanitizeSearchTerm("Ja%ne")).toBe("Ja ne");
  });

  it("strips `*`, which PostgREST expands to `%` in like/ilike", () => {
    // PostgREST documents `*` as the wildcard for its like/ilike operators, so
    // leaving it in sent `ILIKE '%%%'` to Postgres and matched every member.
    expect(sanitizeSearchTerm("*")).toBe("");
    expect(sanitizeSearchTerm("***")).toBe("");
    expect(sanitizeSearchTerm("Ja*ne")).toBe("Ja ne");
    expect(sanitizeSearchTerm("*a*")).toBe("a");
  });

  it("collapses whitespace and trims", () => {
    expect(sanitizeSearchTerm("  Jane   Smith  ")).toBe("Jane Smith");
    expect(sanitizeSearchTerm("\t\nJane\n")).toBe("Jane");
  });

  it("returns an empty string for input with nothing usable", () => {
    expect(sanitizeSearchTerm("")).toBe("");
    expect(sanitizeSearchTerm("   ")).toBe("");
    expect(sanitizeSearchTerm(",,,...")).toBe("");
  });
});

describe("searchTerms", () => {
  it("splits a query into words", () => {
    expect(searchTerms("Jane Smith")).toEqual(["Jane", "Smith"]);
  });

  it("de-duplicates case-insensitively", () => {
    expect(searchTerms("Smith smith SMITH")).toEqual(["Smith"]);
  });

  it("caps the number of words used", () => {
    expect(searchTerms("a b c d e f g")).toHaveLength(4);
  });

  it("is empty when nothing usable remains", () => {
    expect(searchTerms("")).toEqual([]);
    expect(searchTerms("%%%")).toEqual([]);
  });
});

describe("buildMemberSearchFilter", () => {
  it("returns null for an empty query so the caller does not match everyone", () => {
    expect(buildMemberSearchFilter("")).toBeNull();
    expect(buildMemberSearchFilter("   ")).toBeNull();
    expect(buildMemberSearchFilter("%")).toBeNull();
  });

  it("matches one word across first name, last name and email", () => {
    const filter = buildMemberSearchFilter("Smith");
    expect(filter).toBe("first_name.ilike.%Smith%,last_name.ilike.%Smith%,email.ilike.%Smith%");
  });

  it("MATCHES A FULL NAME — the bug this module exists to fix", () => {
    // The old filter asked whether first_name contained the whole string
    // "Jane Smith", which is true of nobody, so searching a member's actual
    // full name found nothing.
    const filter = buildMemberSearchFilter("Jane Smith")!;
    expect(filter).toContain("and(first_name.ilike.%Jane%,last_name.ilike.%Smith%)");
  });

  it("matches a full name typed in either order", () => {
    const filter = buildMemberSearchFilter("Smith Jane")!;
    expect(filter).toContain("and(first_name.ilike.%Smith%,last_name.ilike.%Jane%)");
    expect(filter).toContain("and(first_name.ilike.%Jane%,last_name.ilike.%Smith%)");
  });

  it("keeps the loose single-field clauses, so it is never narrower than before", () => {
    const filter = buildMemberSearchFilter("Jane Smith")!;
    expect(filter).toContain("first_name.ilike.%Jane%");
    expect(filter).toContain("last_name.ilike.%Jane%");
    expect(filter).toContain("email.ilike.%Jane%");
    expect(filter).toContain("first_name.ilike.%Smith%");
    expect(filter).toContain("last_name.ilike.%Smith%");
    expect(filter).toContain("email.ilike.%Smith%");
  });

  it("pairs the FIRST and LAST word when a middle name is typed", () => {
    const filter = buildMemberSearchFilter("Jane Q Smith")!;
    expect(filter).toContain("and(first_name.ilike.%Jane%,last_name.ilike.%Smith%)");
    expect(filter).toContain("first_name.ilike.%Q%");
  });

  it("survives a comma-separated name without producing a malformed filter", () => {
    // "Smith, Jane" used to inject a stray comma into the `or=` list, which
    // PostgREST rejects with a 400 and a raw database error on screen.
    const filter = buildMemberSearchFilter("Smith, Jane")!;
    expect(filter).toContain("and(first_name.ilike.%Jane%,last_name.ilike.%Smith%)");
    expect(filter).not.toContain("%Smith,");
  });

  it("returns null for a query that is only wildcards", () => {
    // Every wildcard form must collapse to null so the caller runs no query at
    // all, rather than one that matches everyone.
    for (const query of ["%", "_", "*", "***", "* *", "%*_"]) {
      expect(buildMemberSearchFilter(query)).toBeNull();
    }
  });

  it("never emits a wildcard that PostgREST would widen to every member", () => {
    for (const query of ["%", "% %", "_", "*", "**", "*a*", "Jane*", "Jane", "Jane Smith", "a b c d e f"]) {
      const filter = buildMemberSearchFilter(query);
      if (filter === null) continue;
      expect(filter).not.toContain("*");
    }
  });

  it("never emits a bare wildcard clause that would match every member", () => {
    for (const query of ["%", "% %", "_", "*", "Jane", "Jane Smith", "a b c d e f"]) {
      const filter = buildMemberSearchFilter(query);
      if (filter === null) continue;
      expect(filter).not.toContain("ilike.%%");
      expect(filter).not.toContain("ilike.% %");
    }
  });

  it("truncates an absurdly long query instead of building a giant filter", () => {
    const filter = buildMemberSearchFilter("x".repeat(5000))!;
    expect(filter.length).toBeLessThan(600);
  });
});

describe("memberDisplayName", () => {
  it("joins first and last name", () => {
    expect(memberDisplayName({ first_name: "Jane", last_name: "Smith" })).toBe("Jane Smith");
  });

  it("falls back to a single available name part", () => {
    expect(memberDisplayName({ first_name: "Jane", last_name: null })).toBe("Jane");
    expect(memberDisplayName({ first_name: null, last_name: "Smith" })).toBe("Smith");
  });

  it("falls back to the email, then an em dash", () => {
    expect(memberDisplayName({ first_name: null, last_name: null, email: "j@x.test" })).toBe("j@x.test");
    expect(memberDisplayName({ first_name: null, last_name: null, email: null })).toBe("—");
    expect(memberDisplayName({})).toBe("—");
  });
});

describe("memberHref", () => {
  it("points at the member's admin detail page, so a result is clickable", () => {
    expect(memberHref("abc-123")).toBe("/admin/members/abc-123");
  });
});

describe("SEARCH_LIMIT", () => {
  it("is a sane page size", () => {
    expect(SEARCH_LIMIT).toBe(25);
  });
});

describe("buildMemberSearchFilter with extraColumns", () => {
  it("also matches the extra columns loosely", () => {
    const filter = buildMemberSearchFilter("12345", { extraColumns: ["cert_number"] })!;
    expect(filter).toContain("cert_number.ilike.%12345%");
    expect(filter).toContain("first_name.ilike.%12345%");
  });

  it("still builds the full-name pair for a two-word query", () => {
    const filter = buildMemberSearchFilter("Jane Smith", { extraColumns: ["cert_number"] })!;
    expect(filter).toContain("and(first_name.ilike.%Jane%,last_name.ilike.%Smith%)");
    expect(filter).toContain("cert_number.ilike.%Jane%");
  });

  it("is unchanged when no extra columns are given", () => {
    expect(buildMemberSearchFilter("Smith", { extraColumns: [] })).toBe(
      buildMemberSearchFilter("Smith"),
    );
  });
});
