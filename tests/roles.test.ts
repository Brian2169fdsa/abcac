import { describe, it, expect } from "vitest";
import {
  roleLabel,
  roleRank,
  isAtLeast,
  isSuperadmin,
  isAdmin,
  isAdminRole,
  isSuperadminRole,
  isStaffRole,
  isLimitedStaffRole,
  isPortalRole,
  isPrivilegeEscalation,
  escalationWarning,
  ASSIGNABLE_ROLES,
  type PortalRole,
} from "@/lib/auth/roles";

const TIERS: PortalRole[] = ["member", "staff", "admin", "superadmin"];

describe("roleLabel", () => {
  it("returns the human-readable label for each tier", () => {
    expect(roleLabel("member")).toBe("Member");
    expect(roleLabel("staff")).toBe("Limited staff");
    expect(roleLabel("admin")).toBe("Admin");
    expect(roleLabel("superadmin")).toBe("Superadmin");
  });
});

describe("roleRank", () => {
  it("orders member < staff < admin < superadmin", () => {
    expect(roleRank("member")).toBe(0);
    expect(roleRank("staff")).toBe(1);
    expect(roleRank("admin")).toBe(2);
    expect(roleRank("superadmin")).toBe(3);
    expect(roleRank("member")).toBeLessThan(roleRank("staff"));
    expect(roleRank("staff")).toBeLessThan(roleRank("admin"));
    expect(roleRank("admin")).toBeLessThan(roleRank("superadmin"));
  });
});

describe("isAtLeast", () => {
  it("is true when the role meets or exceeds the minimum", () => {
    expect(isAtLeast("superadmin", "admin")).toBe(true);
    expect(isAtLeast("admin", "admin")).toBe(true);
    expect(isAtLeast("superadmin", "superadmin")).toBe(true);
    expect(isAtLeast("member", "member")).toBe(true);
  });

  it("is false when the role is below the minimum", () => {
    expect(isAtLeast("member", "admin")).toBe(false);
    expect(isAtLeast("admin", "superadmin")).toBe(false);
    expect(isAtLeast("member", "superadmin")).toBe(false);
  });

  it("treats every tier as at least 'member'", () => {
    for (const role of TIERS) {
      expect(isAtLeast(role, "member")).toBe(true);
    }
  });
});

describe("isSuperadmin", () => {
  it("is true only for the superadmin tier", () => {
    expect(isSuperadmin("superadmin")).toBe(true);
    expect(isSuperadmin("admin")).toBe(false);
    expect(isSuperadmin("member")).toBe(false);
  });
});

describe("isAdmin", () => {
  it("is true for admin and superadmin", () => {
    expect(isAdmin("admin")).toBe(true);
    expect(isAdmin("superadmin")).toBe(true);
  });

  it("is false for member and for limited staff", () => {
    expect(isAdmin("member")).toBe(false);
    expect(isAdmin("staff")).toBe(false);
  });
});

describe("isAdminRole (null-safe raw DB predicate)", () => {
  it("is true for admin and superadmin", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("superadmin")).toBe(true);
  });

  it("is false for member, unknown, null, and undefined", () => {
    expect(isAdminRole("member")).toBe(false);
    expect(isAdminRole("staff")).toBe(false);
    expect(isAdminRole(null)).toBe(false);
    expect(isAdminRole(undefined)).toBe(false);
  });
});

describe("isSuperadminRole (null-safe raw DB predicate)", () => {
  it("is true only for superadmin", () => {
    expect(isSuperadminRole("superadmin")).toBe(true);
    expect(isSuperadminRole("admin")).toBe(false);
    expect(isSuperadminRole("member")).toBe(false);
    expect(isSuperadminRole(null)).toBe(false);
    expect(isSuperadminRole(undefined)).toBe(false);
  });
});

describe("isStaffRole (admin-console ENTRY gate)", () => {
  it("is true for staff, admin and superadmin", () => {
    expect(isStaffRole("staff")).toBe(true);
    expect(isStaffRole("admin")).toBe(true);
    expect(isStaffRole("superadmin")).toBe(true);
  });

  it("is false for member, unknown, null and undefined", () => {
    expect(isStaffRole("member")).toBe(false);
    expect(isStaffRole("wizard")).toBe(false);
    expect(isStaffRole(null)).toBe(false);
    expect(isStaffRole(undefined)).toBe(false);
  });
});

describe("limited staff is NOT an admin", () => {
  // The whole point of the tier: every mutating gate in the app calls
  // isAdminRole, so if this ever returns true for staff the role stops being
  // limited everywhere at once.
  it("is excluded from the write gate", () => {
    expect(isAdminRole("staff")).toBe(false);
    expect(isSuperadminRole("staff")).toBe(false);
  });

  it("but may open the console", () => {
    expect(isStaffRole("staff")).toBe(true);
  });

  it("is identified exactly by isLimitedStaffRole", () => {
    expect(isLimitedStaffRole("staff")).toBe(true);
    expect(isLimitedStaffRole("admin")).toBe(false);
    expect(isLimitedStaffRole("superadmin")).toBe(false);
    expect(isLimitedStaffRole("member")).toBe(false);
    expect(isLimitedStaffRole(null)).toBe(false);
  });
});

describe("isPortalRole", () => {
  it("accepts the four known tiers", () => {
    for (const role of TIERS) expect(isPortalRole(role)).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isPortalRole("wizard")).toBe(false);
    expect(isPortalRole("")).toBe(false);
    expect(isPortalRole(null)).toBe(false);
    expect(isPortalRole(undefined)).toBe(false);
    expect(isPortalRole(2)).toBe(false);
  });
});

describe("ASSIGNABLE_ROLES", () => {
  it("lists every tier, least privileged first", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["member", "staff", "admin", "superadmin"]);
  });
});

describe("isPrivilegeEscalation (what must be confirmed)", () => {
  it("is true when granting admin", () => {
    expect(isPrivilegeEscalation("member", "admin")).toBe(true);
    expect(isPrivilegeEscalation("staff", "admin")).toBe(true);
    expect(isPrivilegeEscalation(null, "admin")).toBe(true);
    expect(isPrivilegeEscalation(undefined, "admin")).toBe(true);
    expect(isPrivilegeEscalation("wizard", "admin")).toBe(true);
  });

  it("is true when granting superadmin, including from admin", () => {
    expect(isPrivilegeEscalation("member", "superadmin")).toBe(true);
    expect(isPrivilegeEscalation("staff", "superadmin")).toBe(true);
    expect(isPrivilegeEscalation("admin", "superadmin")).toBe(true);
  });

  it("is false for demotions — taking power away is never slowed down", () => {
    expect(isPrivilegeEscalation("superadmin", "admin")).toBe(false);
    expect(isPrivilegeEscalation("admin", "staff")).toBe(false);
    expect(isPrivilegeEscalation("admin", "member")).toBe(false);
    expect(isPrivilegeEscalation("superadmin", "member")).toBe(false);
  });

  it("is false for moves that grant no write access", () => {
    // staff cannot write, so promoting a member to staff needs no confirmation.
    expect(isPrivilegeEscalation("member", "staff")).toBe(false);
    expect(isPrivilegeEscalation("member", "member")).toBe(false);
  });

  it("is false for a no-op at the same tier", () => {
    expect(isPrivilegeEscalation("admin", "admin")).toBe(false);
    expect(isPrivilegeEscalation("superadmin", "superadmin")).toBe(false);
  });
});

describe("escalationWarning", () => {
  it("names what admin and superadmin can do", () => {
    expect(escalationWarning("admin")).toContain("refund");
    expect(escalationWarning("superadmin")).toContain("highest level of access");
  });

  it("is empty for tiers that grant no write access", () => {
    expect(escalationWarning("staff")).toBe("");
    expect(escalationWarning("member")).toBe("");
  });
});
