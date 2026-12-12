// ABCAC — shared constants for certification revocation.
//
// These live outside the server-action file because a "use server" module may
// only export async functions: Next refuses to compile an exported const there.
// The revoke action and its tests both read this.

/** Max length of the staff-entered revocation reason stored on the row. */
export const REVOKE_REASON_MAX = 2000;
