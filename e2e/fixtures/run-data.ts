/**
 * Names of everything one run creates, derived from the run id. Member
 * journeys create these; the staff journey (09) finds them by the same names.
 */
import { RUN_ID, unique } from "./env";

/** The account journey 1 registers and journey 9 approves. */
export const signupAccount = {
  firstName: "Eden",
  lastName: `E2E${RUN_ID}`,
  fullName: `Eden E2E${RUN_ID}`,
  email: `e2e-signup-${RUN_ID}@test.local`,
  password: "Test-Passw0rd!",
};

export const runData = {
  /** Journey 3: paper packet uploaded with the applicant's initial application. */
  applicationPacketFile: `e2e-initial-packet-${RUN_ID}.pdf`,
  /** Journey 5: paper packet uploaded with the holder's recertification. */
  renewalPacketFile: `e2e-recert-packet-${RUN_ID}.pdf`,
  /** Journey 4: CEU the holder logs. */
  ceu: { course: unique("Ethics Workshop"), provider: unique("Provider"), hours: "2", category: "Ethics" },
  /** Journey 7: the holder's three requests. */
  nameChange: { newName: unique("New Name") },
  verification: { purpose: unique("Employer verification"), recipient: unique("Recipient") },
  reciprocity: { credential: "CADAC", destination: unique("Destination Board"), boardEmail: `board-${RUN_ID}@test.local` },
  /** Journey 8: message the holder sends to ABCAC. */
  memberMessage: { subject: unique("Member question"), body: "Sent by the end-to-end suite." },
  /** Journey 9: what staff create. */
  staffMessage: { subject: unique("Staff note"), body: "Sent to the member by the end-to-end suite." },
  examReference: `SMT-${RUN_ID}`,
  documentRejection: "Rejected by the end-to-end suite: page 2 is missing.",
  deactivationReason: "Deactivated by the end-to-end suite.",
  staffInvoice: { description: unique("Renewal fee"), amount: "150.00", reference: `CHK-${RUN_ID}` },
  /** Journey 6: preferred testing area on the candidate's new exam request. */
  examLocation: unique("Phoenix area"),
};
