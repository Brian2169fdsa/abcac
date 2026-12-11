// Which of a member's documents belong to an application packet.
//
// A paper packet uploaded in the application workspace
// (components/digital-application-workspace.tsx → uploadPaper) is stored twice:
// as a row in `documents` (so it is listed on the Documents page and staff can
// review it) and as `paperDocumentPath` inside the application's member_notes
// JSON (forms/actions.ts → saveDigitalApplication). A Certification Sync
// request records its uploads the same way.
//
// The application itself locks the moment it leaves "draft" (the workspace's
// `locked`, and saveDigitalApplication refuses to write a submitted packet).
// The document row must follow the same rule: while the application is
// submitted, under review or decided, the member may not rename or delete the
// file it rests on — that would hollow out a packet ABCAC is reviewing. A
// document no application refers to is a standalone upload and stays editable
// while it is pending (guard_document_write / guard_document_delete, 053).
//
// Pure: the page (to hide the controls) and the server actions (to refuse the
// write) share it, so the screen and the rule cannot disagree.

export interface PacketApplication {
  id: string;
  status?: string | null;
  member_notes?: string | null;
}

export interface PacketLink {
  applicationId: string;
  status: string | null;
  /** True once the application has left "draft": the packet is locked with it. */
  locked: boolean;
}

/** An application is locked for the member from the moment it is submitted. */
export function isApplicationLocked(status: string | null | undefined): boolean {
  return status !== "draft";
}

/**
 * The application whose packet this file is part of, or null for a standalone
 * upload. When more than one application refers to the file, a locked one wins.
 */
export function packetLinkFor(filePath: string | null | undefined, applications: readonly PacketApplication[]): PacketLink | null {
  const path = typeof filePath === "string" ? filePath.trim() : "";
  if (!path) return null;
  let found: PacketLink | null = null;
  for (const application of applications) {
    if (typeof application.member_notes !== "string" || !application.member_notes.includes(path)) continue;
    const link: PacketLink = { applicationId: application.id, status: application.status ?? null, locked: isApplicationLocked(application.status) };
    if (link.locked) return link;
    found ??= link;
  }
  return found;
}

export const LOCKED_PACKET_MESSAGE =
  "This file is part of an application packet you have submitted, so it can't be changed or deleted here. Message ABCAC if it needs to be replaced.";
export const DRAFT_PACKET_DELETE_MESSAGE =
  "This file is the paper packet for one of your draft applications, so it can't be deleted here. Upload a replacement from the application instead.";
