# Staff guide: the ABCAC Admin Console

> **Read this first.** This guide was written from the portal's code on 2026-12-11. It has not been
> click-tested in a browser. Menu names and button labels are copied from the code. If a screen does
> not match a step here, tell the developer which step.

Words used in this guide:

- **Member page** means the page for one person. You reach it by clicking a member's name anywhere in the console.
- **Left menu** means the list down the left side of the Admin Console.
- A number in a maroon bubble next to a menu item is how many items are waiting there.

---

## 1. Sign in

1. Go to your site address and add `/admin` to the end.
2. You are sent to **Member Login**. Enter your email and password and click **Sign In**.
3. You land on the **Dashboard** ("Command center").

Good to know:

- If you are sent to the member portal instead, your account does not have a staff role. Ask a superadmin (section 21).
- From the member portal, staff see an **Admin Console** button at the top. From the console, **⇄ Switch to Member View** takes you back.
- To leave, click **Sign out** at the bottom of the left menu.
- Forgot your password? On the login page click **Forgot password?**, enter your email, click **Send Reset Link**, and open the email on the same computer and browser. Click the link in it, then **Continue** on the page that opens.

## 2. The Dashboard

The Dashboard shows six counts (Total members, Pending approvals, Documents pending, Open requests, Exam pre-registrations, Certs expiring (60d)), a **Needs attention** list with the oldest waiting items first, and credentials expiring within 60 days.

1. Start each day here.
2. Click **Review** on any item in **Needs attention** to open the right queue.
3. Items that have waited 7 days or more are marked **Overdue**.

## 3. Find a member

There are three ways.

**Members (best for browsing and filtering)**

1. Left menu → **Members**.
2. Under **Member directory**, type a name or email in **Search by name or email…**.
3. Optionally pick **All statuses** → Pending, Approved, Rejected or Deactivated, and **All roles**.
4. Click **Search**. Click **Clear** to start over.
5. Click the member's name to open their member page.

**Search (quickest)**

1. Left menu → **Search**.
2. Type a name or email, press Enter or click **Search**.
3. Click the name. Only the first 50 matches show, so add more of the name if you do not see the person.

**Legacy Records (the old roster)**

1. Left menu → **Legacy Records**.
2. Search by name, email or certificate number.
3. The **Account** column says **Created — open →** if the person already has a portal account (click it), or **None** if they do not.

## 4. Approve or reject a new account

New people who sign up on the website fill in a registration form and then wait for you.

1. Left menu → **Account Approvals**. Oldest are at the top.
2. Read the row. **Self-reported #** is the certificate number the person typed. **Legacy match (email)** or **Legacy match (cert #)** means the portal found them in the old roster.
3. Click the member's name if you want to see everything they entered.
4. To approve, click **Approve**.
   - The account opens up straight away.
   - Certifications the person reported that were waiting become active.
   - The member gets a notice in the portal, and an email titled "Your ABCAC account is approved" if email is set up.
5. To send it back, click **Reject**. A box asks "What needs to change before approval?". Type the reason and click OK. Clicking Cancel does nothing.
   - The member sees your reason on their registration page and can fix it and resubmit.
   - They get an email titled "Your ABCAC account needs changes" if email is set up.

If you see "This account was already reviewed", another staff member got there first. The list refreshes by itself.

## 5. Invite a member

Use this when you want to create an account for someone yourself.

1. Left menu → **Members**.
2. Click **Invite a new member** to open the form.
3. Fill in **First name**, **Last name**, **Email**, and **Phone (optional)**.
4. Click **Send invitation**.
5. You should see "Invitation sent to … The account is approved and ready once they set a password."

What happens: the person gets an email with a link to set a password. Their account is already approved, so they skip the approval queue. An invited account is always a plain member, never staff.

- "A member with that email already exists." Search for them instead (section 3).
- "The invitation was sent, but the account could not be pre-approved." Approve them from the list (section 4).

## 6. Deactivate or reactivate an account

**Deactivate**

1. Left menu → **Members**, find the person.
2. In the **Manage** column click **Deactivate**.
3. Type a reason (required, kept in the audit log) and click OK.

The person is signed out and cannot sign in until you reactivate them. Their credentials are not changed. If the credential should also stop showing as active to the public, change it on the member page (section 15, "Change a credential").

You cannot deactivate yourself, and you cannot deactivate a staff account. A superadmin must first change that person's role to Member.

**Reactivate**

1. Left menu → **Members**, set the status filter to **Deactivated**, click **Search**.
2. Click **Reactivate** on the row.

You can do the same from the member page: under **Status / role**, pick the account status and click **Save**.

## 7. Review CEUs

1. Left menu → **CEU Review**. Waiting submissions are first, oldest at the top.
2. Check the course, provider, hours, category and completion date. If there is a certificate, click the button in the **Cert** column to open it.
3. Click **Approve**, or click **Reject**.
4. If you reject, a box asks for a reason. It is optional and the member sees it. Cancel does nothing.

The member gets a notice in the portal either way. Once you decide, the member can no longer edit or delete that record. Changed your mind? Click **Reopen** to send it back to waiting, then decide again.

CEUs have only Approve and Reject. "Needs revision" is for documents only.

## 8. Review documents and ask for documents

Left menu → **Documents**. The page has three parts.

**Request a Document** (ask a member to upload something)

1. Pick the **Member**.
2. Type the **Document Type**, for example "Updated transcript".
3. Add a **Note (optional)**.
4. Click **Request Document**. The member sees the request highlighted on their Document Upload page.

**Open Document Requests**

1. When the document has arrived (uploaded, or received another way), click **Fulfill** on that row.

**Document Review**

1. Click the file name to open it.
2. Click one of:
   - **Approve**.
   - **Needs revision**. You must type what the member has to fix. They see it.
   - **Reject**. The reason is optional. They see it.
3. The member gets a notice in the portal. **Reopen** sends a decided document back to waiting.

You can also request a document or review one from the member page, in the **Documents** section and under **Quick actions**.

## 9. Requests: name change, verification, reciprocity

Left menu → **Requests**. There are three boxes. Waiting requests are at the top of each.

**Name Change Requests**

1. Click the button in the **Doc** column to see the supporting ID.
2. Click **Approve** or **Deny**.
3. Approve changes the name on the member's record straight away. Check the result on the member page: the portal splits the new name into first, middle and last, and can get a two-word surname wrong. Fix it with **Edit personal info** if needed.
4. Deny asks for an optional reason that the member sees.
5. The member is emailed the outcome if email is set up.

**Verification Requests**

The **Source** column says **portal** (a member asked) or **public** (an employer or agency used the website form).

1. Check the member's credential on their member page first.
2. Click **Verified**, or click **Not Verified**.
3. **Not Verified** opens a box: "Reason (optional — shown to the member as "Note from ABCAC")". Type the reason, then click **Confirm Not Verified**. **Cancel** backs out.
4. The portal creates a letter (PDF), emails the requester the outcome with the letter attached, and separately tells the member. For a member's own request the letter is saved and you can open it with **View letter**.
5. **Reopen** puts a decided request back in the queue.

If you see "The decision was saved, but the note could not be stored", tell the developer. A database update is missing.

If a box says "The decision was saved, but an email was NOT sent to …", your decision stands but the person named was not emailed (email is not set up, or the email service refused it). Contact them another way. The same box can appear for name change and reciprocity decisions.

**Reciprocity Requests**

1. Read the direction (out of AZ or into AZ), credential, and the other board.
2. Click **Approve** or **Deny**. Deny asks for an optional reason the member sees.
3. When you approve a transfer **out of** Arizona, the portal emails the destination board at the address on the request. If the row says "No board email on file — the board will not be notified on approval", contact that board yourself.
4. Transfers out of Arizona carry a fee. The status shows "fee paid" once it is settled. To record a check, see section 13.

## 10. Applications

1. Left menu → **Applications**.
2. Each row shows the member, type, credential, whether it is signed, **Fee paid** or **Unpaid**, the date and the status.
3. Click the member's name to open the application.
4. On the application page you can read the **Digital packet** or open an **Uploaded paper packet** with **Open secure file**, see **Outside signer status**, and see whether the fee is paid.
5. Change **Application status** to one of: submitted, under review, approved, rejected. Click **Save**.
6. If you choose **rejected**, a box opens: **Note to the member (required)**. Say why the application was not approved. You cannot save a rejection without it. The member reads this note with the decision, so do not put internal comments in it.
7. The member gets a notice in the portal when the status changes.

Board member applications are here too. A person applying to join the board fills the application in inside the Member Portal, and it arrives on this page like any other application. It no longer goes to the Inbox.

To leave a note for the member or an expected finish date:

1. Open the member page → **Applications** section.
2. Under **Set reviewer notes & estimated completion**, fill in the notes and **Est. completion (member-visible)** and save. The member sees the note on their Application Status page as "Note from ABCAC". A note can be up to 2,000 characters; a longer one is refused and nothing is saved.

After you approve an application, one step is usually left. The row shows an amber link that takes you to it:

- **Issue the … credential →** on an approved first-time (initial) application. It opens the member's page with that application already selected on the issue form. Follow section 15.
- **Approve the renewal →** on an approved renewal application. It opens the Renewals page with that member already searched for. Follow section 14.

The link disappears once the step is done.

A fee can only be recorded while the application is submitted or under review. Record the fee before you approve.

## 11. Exam pre-registrations, start to finish

Statuses the member sees, in order: **Awaiting payment** → **Ready for ABCAC review** → **ABCAC is pre-registering you** → **Pre-registration complete**. Two side tracks: **More information needed** and **Cancelled**.

1. Left menu → **Exam Registration**. Paid requests waiting for you are listed first.
2. Click **Review →** on a row.
3. Check **Tester details** (legal name, email, date of birth, address matching ID, exam, mode) and **Request details**. Open any **Supporting documents**.
4. If accommodations were requested, check **Accommodations application**. "None filed yet" means the member still owes you the accommodations form.
5. **If the top of the page says Payment pending:** the request cannot move forward until payment is recorded. If a check or money order arrived, record it in the **Payment** box (section 13). The page then shows **Paid**.
6. Under **SMT processing**, click **Start processing**. The member is told "ABCAC started your exam pre-registration".
7. Register the candidate with SMT the way you normally do.
8. Type the SMT number in **SMT candidate / registration reference**.
9. Click **Mark pre-registered & notify**. The reference is required. The member gets a portal notice, a portal message and an email saying to watch for SMT's email.

Side tracks:

- **Request information**: type what you need in **Staff or member-facing note** first (required). The member sees that note. Status becomes "More information needed".
- **Cancel request**: the note, if you type one, is what the member is told.

Careful: whatever is in the note box is saved with the request and the member can see it. Do not type private staff comments there.

## 12. Create or void an invoice

**Create**

1. Left menu → **Invoices** (or the **Invoices** section on a member page).
2. Pick the **Member**, type a **Description** (for example "Renewal Fee") and the **Amount (USD)**.
3. Click **Create Invoice**. You should see "Invoice INV-… created." The number is assigned automatically.
4. The member gets a notice and sees the invoice under **Invoices & Receipts**.

Tip: put the word "renewal" in the description of a renewal invoice. The Renewals page (section 14) only recognises renewal invoices that way.

**Void, or fix a mistake**

1. Open the member page → **Invoices** section → **Manage existing invoices**.
2. Click **Void** to cancel an invoice. The member sees "Closed — no payment due".
3. Click **Edit** to change the description or amount. The amount cannot be changed once the invoice is paid.
4. **Mark paid** and **Mark unpaid** only flip the label. They do not record a payment in Finance and do not notify the member. When money actually arrived, use **Record offline payment** instead (section 13).

An invoice that says refunded or disputed is locked. That status comes from Stripe and must be handled in the Stripe dashboard.

## 13. Record a check or money order

The form is the same everywhere. Only where you find the button differs.

| What was paid | Where the button is |
|---|---|
| Exam pre-registration | **Exam Registration** → **Review →** → **Payment** box |
| Invoice | **Invoices** → the row's **Receipt / payment** column, or member page → **Manage existing invoices** |
| Application fee | **Applications** → open the application → under the fee status |
| Reciprocity fee (out of Arizona) | **Requests** → **Reciprocity Requests** → the row's **Actions** column |

Steps:

1. Click **Record offline payment**.
2. Check **Amount (USD)**. It is pre-filled where the portal knows the price. For an invoice it is locked to the invoice total. If the check is for a different amount, edit the invoice first.
3. Pick the **Method**: Check, Money order, Cash or Other.
4. Type the **Check / reference # (optional)**.
5. Set **Date received**. It cannot be in the future.
6. Add a **Staff note (optional, kept in the audit log)**. The member never sees this note.
7. Click **Record payment**. You should see "Offline payment recorded."

This cannot be undone from the console, so check the amount before you click.

**What the member then sees**

| Paid item | In the portal | Status change |
|---|---|---|
| Exam | Notice "Exam registration payment received" | Request moves to "Ready for ABCAC review". A staff task "Pre-register … exam candidate with SMT" is added under **Tasks** on the member page (and in the AI Agent task list). |
| Invoice | Notice "Payment received" | Invoice shows as paid, with a receipt to download. |
| Application fee | Notice "Application fee received" | Application moves from submitted to under review. The fee shows as paid. |
| Reciprocity fee | Notice "Payment received" | The request shows the fee as paid. |

In every case the member also gets an email titled "Your ABCAC payment receipt" (if email is set up) showing the amount, method and date, and the payment appears under their **Invoices & Receipts** and in your **Finance** page marked as an offline payment.

## 14. Renewals

Left menu → **Renewals** opens the **Renewals Pipeline**. It lists every credential that is expiring soon, being renewed, or lapsed. This is where a renewal is approved.

Stages: **Lapsed**, **Upcoming**, **Invoiced**, **Paid — processing**, **Renewed**.

1. Use **Filter by stage** to see one stage, or search by member, email or certificate number.
2. Each row shows the credential, its expiration date, the member's continuing education, and whether a renewal fee is on file.
3. Click **Member record** to open that member's page, or their email address to write to them.

How a renewal normally runs:

1. The member submits a recertification packet from their portal. It appears under **Applications** as a renewal.
2. The member pays, or you record their check on the application (section 13).
3. Review the packet and their CEUs (the member page shows **Renewal compliance**).
4. Set the application to **approved** (section 10).
5. Click the amber **Approve the renewal →** link on that application, or go to **Renewals** and find the credential.
6. Click **Approve renewal** on the credential's row. A box shows exactly what will happen: the old expiration date, the new one, and the renewal fee it rests on.
7. Click **Confirm renewal**.

What **Approve renewal** does: it moves the credential's expiration date forward by that credential's renewal cycle (set under **Schedules**), turns an expired credential back to active, sends the member a portal notice and an email, and records the approval in the audit log. You do not edit the date by hand.

Things to know:

- **No fee on file.** The box says "No renewal fee is on file". Record the check or money order first (section 13). If the board has decided to renew without a fee, tick **Approve without a recorded renewal fee** and type the reason (at least 10 characters). The reason is kept in the audit log.
- **CEUs short.** The box warns you if continuing education is not complete. It does not stop you. Check before you confirm.
- **Already renewed.** A credential cannot be approved twice for the same cycle. If someone has already approved it, the page says so and shows the new expiration date.
- **No schedule.** If the page says there is no renewal schedule for the credential, add one under **Schedules** first.
- If the **Certificate Issuance** automation is switched on (section 20), it can extend a paid, approved renewal by itself. It leaves the same record as a staff approval, so the application stops asking for a next step and the renewal cannot be approved a second time by mistake.

Reminder emails for renewals go out automatically each morning at 90, 60 and 30 days, once the owner has switched on scheduled jobs. To send one member's due reminders now, open their member page and click **Run reminders now** under **Reminders**. It only sends what is actually due and never sends the same reminder twice.

The rules for each credential (cycle length, CEU hours, grace period) are under left menu → **Schedules**. **Compliance** lists every active member as **Compliant** or **Behind**.

## 15. Issue a credential

**Issue a new credential**

The quickest way, when the member has an approved first-time application: go to **Applications** and click the amber **Issue the … credential →** link on that application. The member's page opens with the application already selected and the credential and dates filled in. Carry on from step 4.

Otherwise:

1. Open the member page → **Certifications** section → **Issue a certification to this member**. (The same form is at the top of the **Members** page, where you first search for the member with **Find member**.)
2. If the member has an approved application waiting, it is listed under **Approved — awaiting a certificate**. Click it. The credential, issue date and expiration date fill in for you.
3. Otherwise pick the **Credential** yourself.
4. Type the **Certificate Number**. Fill **IC&RC Level** if it applies.
5. Check **Issued Date** and **Expiration Date**.
6. Optionally attach the scanned certificate under **Physical Certificate File** (PDF, JPG or PNG, up to 10 MB).
7. Click **Issue Certification**.

The member gets a notice and can download their certificate and wallet card from **Certificate & Wallet Card**.

"A … certification with number … already exists" means that number is already used for that credential type. See the next part.

**Renewing a credential**

Do not issue a second credential for a renewal, and do not change the expiration date by hand. Use **Approve renewal** on the **Renewals** page (section 14). It moves the date for you, notifies the member and keeps a record.

**Change a credential**

In **Manage existing certifications** you can change the number, level and dates, and set **Status** to active, expired or revoked. You are asked to confirm. The member sees the new status.

## 16. Messages and announcements

**Reply to a member**

1. Left menu → **Messaging**.
2. Under **All threads**, click a thread. Unread messages from the member are marked read when you open it.
3. Type a **Subject** and **Message** and click **Send Reply**.

**Start a new message**

1. Left menu → **Messaging** → **Compose new message**.
2. Pick the **Member**, type the **Subject** and **Message**, click **Send Message**.

You can also message from the member page under **Quick actions** (**Send message**).

The member sees it under **Messages** in their portal, with a notification.

**Send an announcement to many members**

1. Left menu → **Announcements**.
2. Pick the **Audience**: **ABCAC announcements** or **IC&RC updates**.
3. Type the **Subject** and **Message**.
4. Click **Send Announcement** and confirm. It cannot be undone.

Only approved members who have that option switched on in their Account Settings receive it. It goes to their portal Messages, and by email if email is set up. If email is not set up, the green confirmation says so: the announcement reached portal inboxes, but no email was sent. **Recently sent** shows how many people received each one.

## 17. Contact inbox

1. Left menu → **Inbox**.
2. This lists everything sent through the public **Contact Us** form. A submission is saved here even if the email notice to the office failed. Board member applications are no longer sent here: they are filled in inside the Member Portal and appear under **Applications** (section 10). Any that came in from the website before that change are still listed here, marked **Board Application**.
3. Reply to the person by email in the usual way. The portal does not send the reply for you.
4. Click **Mark handled** when it is dealt with. **Reopen** undoes that.

If **Mark handled** shows an error, tell the developer. A database update is missing.

## 18. Reports and exports

1. Left menu → **Reports**.
2. Click **Members CSV**, **Payments CSV** or **Expiring CSV**. Each downloads a spreadsheet file you can open in Excel.
3. Left menu → **Finance** shows the **Financial Report**: revenue, outstanding invoices, refunds, disputes, revenue by product and by month. Click **View** on a payment for its details, including the check number for offline payments.
4. Left menu → **Compliance** shows CEU standing for every active credential.

The charts on the Reports page only appear if the owner has left that feature switched on. The CSV exports always work.

## 19. Audit Log

1. Left menu → **Audit Log**.
2. Every staff action is listed with when, who, what and on which record.
3. Type part of an action name in the filter box (for example `verification`, `offline_payment`, `account_deactivated`) and click **Filter**.
4. Use **Older →** and **← Newer** to page. Click **Member →** to jump to the person.

Reasons you type when deactivating an account and staff notes on offline payments are stored here.

## 20. Automation

Left menu → **Automation**. Tabs across the top: **Console**, **Analytics**, **Workflows**, **Audit**, **Config**.

Automation is a helper that can do routine steps for you or line them up for your approval. **Every workflow starts switched OFF.** The portal works fully with all of them off. Turn them on one at a time, only when the owner has decided to.

**What each workflow does**

| Workflow | What it does |
|---|---|
| Credential Verification | Answers verification requests from the certification records. |
| CEU Review | Approves clean CEU submissions and passes the rest to you. |
| Dunning | Sends payment reminders for invoices unpaid past the grace period. |
| Invoice Generation | Creates renewal invoices for credentials nearing expiration. |
| Document Request | Asks for the missing required document on applications in review. |
| Payment Reconciliation | Matches completed payments to their unpaid invoice. |
| Certificate Issuance | Extends renewed credentials. First-time issuance always comes to you. |
| Certification Sync | Applies clean certification-sync applications. |
| Print Request | Opens a task when a printed certificate is paid for. |
| Account Approval | Approves clean registrations. It never rejects on its own. |
| Name Change | Proposes simple name changes for your approval. |
| Inbox — FAQ | Emails standard answers to public contact-form questions. |
| Inbox — Member | Sorts member messages. |
| Reminders | Keeps a record of each reminder that was sent. |
| Reciprocity | Never automated. Always comes to a person. |
| Refund / Void | Never automated. Always comes to a person. |

**Day to day (Console tab)**

1. **Needs attention** lists proposals. Read the **Staged action**.
2. Click **Approve & run …** to let it happen, or **Reject** so nothing happens.
3. Escalations are things automation refused to do. Handle the item yourself in the normal queue, then click **Dismiss escalation**.
4. **Run sweep now** makes automation check for work immediately instead of waiting for the morning run.
5. **Run history** lists everything it has looked at.

**Switching workflows on and off (Config tab)**

1. Each row has an **Enabled** switch. Any staff member can turn a single workflow on or off.
2. The two threshold boxes control how confident automation must be. Leave them alone unless the developer advises a change.

**The global pause**

At the top of Config is **Global pause**, showing **PAUSED** or **RUNNING**. **Pause engine** stops every workflow at once. **Resume engine** starts them again. Only a superadmin has these buttons. Everyone else sees "Superadmin only". While paused, the Console shows "Globally paused — no workflow will run".

The **Audit** tab lists every automated action and can export it to CSV.

## 21. What only a superadmin can do

- **Give or remove staff access.** On the Members list, the role drop-down in the **Manage** column. On a member page, **Role management** → pick the role → **Update role**. The account must be approved first. A superadmin cannot change their own role.
- **Approve, reject or reactivate a staff account.** Ordinary staff see "This is a staff account. Only a superadmin can change its account status."
- **Deactivate a staff member.** First change their role to Member, then deactivate (section 6).
- **Pause or resume all automation** (section 20).
- **Receive the daily automation summary email**, once scheduled jobs and email are set up.

Everything else in this guide can be done by any staff member with the Admin role.

## 22. Other things on the member page

- **Quick actions**: message the member or request a document without leaving the page.
- **Tasks**: **Add a task** with a title, due date and priority. Tick **Visible to member** if the member should see it on their dashboard; otherwise it stays internal.
- **Edit personal info**: correct a name, phone or address.
- **Notification Preferences**: switch a member's reminder emails on or off for them.
- **Employment**, **Other Certifications**, **Supervision**: view and correct these records.
- **Member's Next Steps**, **Messages (member's view)**, **Invoices (member's view)**: see exactly what the member sees.
- **Activity timeline**: everything that has happened on this account, newest first.

The left menu also has **AI Agent**, an assistant with charts and a task list. Its chat only answers once the owner has set up its key. It is not needed for any job in this guide.

The assistant is read-only unless the owner switches that off. It can look things up, summarise a member's status, make a plan and draft a message for you to send. It cannot approve or reject accounts or CEUs, issue a credential, decide a verification, send a message or create an invoice. If you ask it to, it will tell you to do it on the matching admin screen, and nothing is changed. The owner can allow those actions with a setting called `ASSISTANT_STAFF_WRITES_ENABLED`; until then, do every job in this guide from its own screen.

---

## What to do when…

**1. A member says "I signed up but never got the confirmation email."**
They probably already have an account, because existing members were given accounts in advance. Ask them to go to the login page, click **Forgot password?** and use the email address ABCAC has on file. Check **Members** or **Legacy Records** for their name to see which email that is. If they are not there at all, use **Invite a new member** (section 5).

**2. A member says their reset or sign-in link "is invalid or has expired."**
Links work once and expire quickly. They open on any device once the new email templates are installed; before that, a link only works in the same browser where it was requested. After clicking the link the member must press **Continue** on the page that opens; the link is not used until they do, so closing that page and clicking the link again is fine. Ask them to request a new one with **Forgot password?**, open it right there and press **Continue**. If it keeps failing for everyone, tell the owner: the sign-in email settings need checking.

**3. A member signed up and can only see "Complete Your Profile."**
Their account is waiting for approval. Check **Account Approvals**. If they are not listed, they have not pressed **Submit for Approval** yet. Ask them to finish the form.

**4. A member cannot sign in at all and gets an error straight away.**
Look them up in **Members**. If the account says Deactivated, reactivate it if that is appropriate (section 6). If it says Approved, ask them to reset their password.

**5. A member mailed a check but their item still says unpaid or "Awaiting payment."**
Nobody has recorded it yet. Follow section 13. If you get "This … is already paid", someone already did; check **Finance**.

**6. You clicked "Start processing" or "Mark pre-registered & notify" and got "Payment has not been recorded for this request yet."**
Record the check or money order first in the **Payment** box on the same page (section 13), then try again.

**7. You recorded a payment against the wrong item or for the wrong amount.**
It cannot be undone from the console. Write down the member, the item and what is wrong, and tell the developer. Do not try to fix it with **Mark unpaid**, which does not remove the payment from Finance.

**8. You approved or rejected the wrong CEU, document or request.**
Click **Reopen** on that row. It returns to waiting. Then make the right decision. The member gets a new notice. For a verification, a new letter is produced on the second decision.

**9. A member did not get an email you expected.**
Their portal notice and message are still there, so ask them to sign in and look under **Notifications** and **Messages**. Then check whether they turned that kind of email off (member page → **Notification Preferences**). If nobody is getting emails, tell the owner: the email service may not be connected.

**10. You see "Your session has expired. Sign in again", "You do not have permission to do that", or "already reviewed / already decided."**
- Session expired: sign in again and repeat the step. Nothing was saved.
- No permission: the action needs a superadmin (section 21), or your role was changed.
- Already reviewed or decided: a colleague handled it first. The page refreshes. Nothing more to do.

For anything else, note the page you were on, what you clicked and the exact wording of the message, and send it to the developer.
