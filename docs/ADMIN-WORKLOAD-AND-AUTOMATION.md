# What the ABCAC administrator does, and what to automate

Source: read-only review of the abcac@abcac.org mailbox on December 11, 2026. Covered: all 2,389 conversations in Sent Items (April 2018 to December 2026), the current inbox (about 120), about 850 archived inbound messages (2021 to 2023), and the named folders. Categories are keyword-based estimates, not exact counts. Attachments were not opened. No personal details of applicants are recorded here.

## The job in one paragraph

One administrator runs the office through this mailbox. The work is answering "how do I get certified or tested" questions, registering exam candidates with SMT, relaying exam approvals and scores, processing reciprocity transfers, chasing renewals and missing paperwork, building and emailing certificates, and handling the board's own paperwork (meetings, IC&RC invoices, state filings). The administrator has changed over the years; the process lives in the mailbox and in ClickUp, not in a system.

## Volume

| Year | Sent conversations | Largest categories |
| --- | --- | --- |
| 2018 | 214 | Exam 128, applications 30 |
| 2019 | 283 | Exam 170, applications 36, reciprocity 32 |
| 2020 | 194 | Exam 133 |
| 2021 | 156 | Exam 94 |
| 2022 | 273 | Exam 97, applications 45, reciprocity 44 |
| 2023 | 257 | Exam 90, reciprocity 54, applications 48 |
| 2024 | 256 | Exam 110, reciprocity 43 |
| 2025 | 234 | Exam 69, reciprocity 46, renewals 38 |
| 2026 | about 520 | Applications 141, exam 133, renewals 127, reciprocity 54 |

2026 is roughly double any earlier year. Exam work has been the largest single task every year for eight years.

## The recurring tasks

| # | Task | How it is done today | Evidence |
| --- | --- | --- | --- |
| 1 | Exam pre-registration | Website form "New Tester Paid" arrives by email. Admin checks payment was captured, asks by email whether AZBBHE approved the candidate, then enters the candidate with SMT by hand and emails "you have been pre-registered, look for an email from SMT" | About 148 "pre-registered" emails since 2018 |
| 2 | Approval to schedule | SMT/Prometric sends "Approval to Schedule" notices to the ABCAC mailbox. Admin forwards each to a ClickUp task for that candidate | 131 forwards, 2022 to 2026 |
| 3 | Exam scores | Score report PDFs arrive; admin emails them to the candidate and sends the week's reports to an outside contact every Friday (appears to be the state licensing side; confirm) | 109 "exam results" emails since 2018 |
| 4 | Pass follow-up | Congratulation email inviting licensure candidates to also get ABCAC certified | 62 since 2018 |
| 5 | Exam problems | Admin escalates remote-proctoring and scheduling problems to SMT on the candidate's behalf | Ongoing |
| 6 | "How do I..." questions | Website contact forms and direct emails; many forms arrive blank and get a manual "how can I help" reply | 25 blank-form replies in 2026 alone |
| 7 | Reciprocity in | Standard welcome email with the General Application attached and a $150 payment link; certificate emailed after both come back | Saved template in "Welcome Email" folder |
| 8 | Reciprocity out | Admin explains the process and works with IC&RC; IC&RC launched a new reciprocity portal in December 2026 and the admin is in training on it | 40 to 55 conversations a year |
| 9 | Renewals | Members email CE certificates and pay separately; admin matches payment to paperwork and chases whichever is missing | Renewal mail rose from 38 (2025) to 127 (2026) |
| 10 | Certificates | Built by hand and emailed; one-off Stripe links for printed or sealed copies; corrections when a date or name is wrong | Recurring |
| 11 | Verifications | Employers, other boards and former Southwest Certification Board (SCB) holders ask for written verification | 10 to 20 a year |
| 12 | SCB transition | SCB credential holders are being moved to ABCAC, with client files and a welcome letter | "SCB Transfer" folder |
| 13 | AHCCCS peer support processing | People pay $150 to have a peer support certification processed for AHCCCS approval | Recurring since 2023 |
| 14 | CEU providers | Provider numbers, approval letters, application changes | "CEU Provider Info" folder |
| 15 | Board and organization | Agendas, minutes, IC&RC dues and invoices, state corporation filings, tax, vendor bills | Board and invoice folders |

## Tools already in use

- **ClickUp**: 334 emails forwarded to ClickUp task addresses since August 2022 (135 in 2026). Each candidate or case appears to be a ClickUp task, and email is forwarded into it as the record.
- **Stripe**: payment links pasted into emails. PayPal was used before (2021).
- **Website forms** (current abcac.org site): every submission is emailed to the admin.
- **IC&RC portals**: a customer portal and, new this month, a reciprocity portal.
- **An automated email system tested in February 2026**: 122 emails went out over three days (Feb 21 to 23) to about 25 recipients: "Certification Expires in 30 Days", "Expires in 7 Days", "Certification Has Expired", "ACTION REQUIRED" and "Your Career Growth Path". Each person got about five. Confirm whether these went to real certificate holders, and make sure the new portal's reminders cannot repeat that.

## What this changes in the build plan

1. **Exam work is the core of the job and needs the most support.** Add to workstream F: store the SMT "Approval to Schedule" notice and the score report on the candidate's record, a "send score to candidate" action, and a weekly score report for the outside contact.
2. **ClickUp is the current case file.** Decide whether the portal replaces it or feeds it. If it stays, the earlier "portal creates a ClickUp task" option fits how the admin already works.
3. **Inbound reciprocity is $150.** The admin's own template says so; the portal's "no fee" label is wrong.
4. **Missing request types**: SCB credential transition, AHCCCS peer support processing, sealed certificate copy.
5. **Reminder safety**: every automated email needs a once-only guard per person per event, a test mode that cannot reach real addresses, and a daily send cap.
6. **Wording**: the admin tells candidates they need "70% or greater". IC&RC reports scaled scores with 500 as passing. Fix this in every template.

## Automation plan, in order of time saved

| Priority | Automation | Replaces | Needs |
| --- | --- | --- | --- |
| 1 | Exam pipeline in the portal: payment auto-confirmed, AZBBHE approval collected at registration, one-click "pre-registered" email, SMT notices and score PDFs filed to the candidate, score emailed to candidate, weekly score digest | Tasks 1 to 5 | Workstream F plus Stripe linkage (D) |
| 2 | Shared inbox triage: an AI step reads each inbound email, labels it (exam, application, renewal, reciprocity, verification, board, vendor), links it to the member record, and drafts a reply from approved templates. The admin approves every send | Task 6 and most first replies | Microsoft 365 mailbox connection; approved template set; the facts table from the content plan |
| 3 | Template library with merge fields: how to get certified, blank form follow-up, AZBBHE question, payment received without documents, documents without payment, reciprocity welcome, pre-registered, passed, certificate attached | Retyped emails | Staff sign-off on wording |
| 4 | Payment and paperwork matching: the portal ties each payment to its application; the admin sees only mismatches | Task 9 chasing | Workstreams B, C, D |
| 5 | Certificate generation on approval, with a paid reissue and sealed-copy option | Task 10 | Decision on certificate design |
| 6 | Renewal reminders at 90, 60 and 30 days, sent once each, with the member's real CE totals | Manual renewal chasing | CEU rules fixed (I); reminder safety above |
| 7 | Verification requests: public form produces a draft letter for one-click approval | Task 11 | Credential data cleaned |
| 8 | Required fields and topic choice on every public form | Blank submissions | Public site fix |
| 9 | Board pack: monthly numbers (applications, exams, renewals, revenue, IC&RC invoices outstanding) generated for the agenda | Part of task 15 | Reliable figures (Q) |

## Rules for any automation here

- Drafts, not sends: no email goes to an applicant, a board, SMT or the state without the admin approving it, until a template has run cleanly for a month.
- Exam scores and background information are sensitive: send only to the candidate and to named, approved recipients.
- Supervisor evaluations are confidential from the applicant (per the application manuals) and must never be included in a reply to them.
- Keep an audit entry for every automated action.

## Still to confirm with the administrator

1. Who receives the Friday score reports, and under what agreement.
2. How candidates are entered with SMT (portal entry, file, or email).
3. Whether ClickUp stays.
4. What happened with the February 2026 reminder emails.
5. Who decides applications: the admin alone, or the credential committee named in the manuals.
