/**
 * GENERATED — do not edit by hand.
 * Run `npx tsx scripts/build-page-map.ts` after adding or moving a page.
 *
 * Route → the source files behind it. Read by the change-request assistant so
 * a request raised on a page carries the code that draws that page.
 * tests/page-map.test.ts fails if this file drifts from src/app.
 */

export interface PageMapEntry {
  /** The route as the browser shows it, route groups stripped. */
  route: string;
  /** A readable name for the page. */
  label: string;
  /**
   * Repository-relative source files, sorted. NOTE: the page file is NOT
   * reliably first — plain alphabetical order puts a sibling module ahead of
   * it for routes like /admin/approvals (approve-account.ts). Read them
   * through `pageFiles()`, which hoists the page file; indexing `files[0]`
   * directly will sometimes give you the wrong file.
   */
  files: string[];
}

export const PAGE_MAP: readonly PageMapEntry[] = [
  {
    "route": "/",
    "label": "Home",
    "files": [
      "src/app/(site)/page.tsx",
      "src/components/blog/blog-card.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/section.tsx",
      "src/components/service-card.tsx",
      "src/components/stat-card.tsx",
      "src/components/ui/button.tsx",
      "src/lib/blog.ts",
      "src/lib/faqs.ts",
      "src/lib/format.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account",
    "label": "My account",
    "files": [
      "src/app/(portal)/account/page.tsx",
      "src/components/activity-timeline.tsx",
      "src/components/agent/charts.tsx",
      "src/components/agent/member-agent-panel.tsx",
      "src/components/agent/task-rail.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/dashboard/activity-timeline.tsx",
      "src/components/dashboard/kpi-card.tsx",
      "src/components/dashboard/member-tasks-card.tsx",
      "src/components/dashboard/next-steps.tsx",
      "src/components/dashboard/quick-actions.tsx",
      "src/components/dashboard/welcome-banner.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/sign-out-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/activity.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/auth/roles.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/document-checklist.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-payment-visibility.ts",
      "src/lib/member-plan.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/mock/agent-data.ts",
      "src/lib/schedules.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/activity",
    "label": "Account · Activity",
    "files": [
      "src/app/(portal)/account/activity/page.tsx",
      "src/components/activity-timeline.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/lib/account-activity.ts",
      "src/lib/activity.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/applications",
    "label": "Account · Applications",
    "files": [
      "src/app/(portal)/account/applications/page.tsx",
      "src/components/account/applications-status-chip.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/page-hero.tsx",
      "src/components/payments-paused-notice.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/application-stages.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/feature-flags.ts",
      "src/lib/form-library.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/portal-routing.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/applications/[id]",
    "label": "Account · Applications · Detail",
    "files": [
      "src/app/(portal)/account/applications/[id]/page.tsx",
      "src/components/account/applications-status-chip.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/application-thread.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/application-threads-server.ts",
      "src/lib/application-threads.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/apply",
    "label": "Account · Apply",
    "files": [
      "src/app/(portal)/account/apply/page.tsx"
    ]
  },
  {
    "route": "/account/certification",
    "label": "Account · Certification",
    "files": [
      "src/app/(portal)/account/certification/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/certification-hub.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/form-library.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/certification-sync",
    "label": "Account · Certification Sync",
    "files": [
      "src/app/(portal)/account/certification-sync/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/certifications",
    "label": "Account · Certifications",
    "files": [
      "src/app/(portal)/account/certifications/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/certificate-actions.tsx",
      "src/components/page-hero.tsx",
      "src/components/portal-forms.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/certificate-pdf.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/request-rules.ts",
      "src/lib/scoped-write.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/ceus",
    "label": "Account · Ceus",
    "files": [
      "src/app/(portal)/account/ceus/page.tsx",
      "src/components/account/ceu-record-actions.tsx",
      "src/components/brand-logo.tsx",
      "src/components/ceu-submit-form.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/ceu-submission.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/schedules.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/documents",
    "label": "Account · Documents",
    "files": [
      "src/app/(portal)/account/documents/page.tsx",
      "src/components/account/document-actions.tsx",
      "src/components/account/documents-list-card.tsx",
      "src/components/account/open-requests-upload.tsx",
      "src/components/account/section-card.tsx",
      "src/components/account/status-chip.tsx",
      "src/components/brand-logo.tsx",
      "src/components/document-upload.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/document-checklist.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/experience",
    "label": "Account · Experience",
    "files": [
      "src/app/(portal)/account/experience/page.tsx",
      "src/components/account/data-table.tsx",
      "src/components/account/section-card.tsx",
      "src/components/account/status-chip.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/portal-forms.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/request-rules.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/forms",
    "label": "Account · Forms",
    "files": [
      "src/app/(portal)/account/forms/actions.ts",
      "src/app/(portal)/account/forms/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/digital-application-workspace.tsx",
      "src/components/digital-pdf-editor.tsx",
      "src/components/native-form-editor.tsx",
      "src/components/page-hero.tsx",
      "src/components/paper-extraction-panel.tsx",
      "src/components/payments-paused-notice.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/digital-form-progress.ts",
      "src/lib/digital-form-types.ts",
      "src/lib/digital-packet-rows.ts",
      "src/lib/feature-flags.ts",
      "src/lib/form-library.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/native-form-schemas.ts",
      "src/lib/paper-extraction-jobs.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/invoices",
    "label": "Account · Invoices",
    "files": [
      "src/app/(portal)/account/invoices/page.tsx",
      "src/components/account/invoices-status-chip.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/pay-invoice-button.tsx",
      "src/components/receipt-download.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/checkout-error-copy.ts",
      "src/lib/feature-flags.ts",
      "src/lib/figures.ts",
      "src/lib/format.ts",
      "src/lib/invoice-payability.ts",
      "src/lib/member-invoice-receipt.ts",
      "src/lib/member-payment-visibility.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/messages",
    "label": "Account · Messages",
    "files": [
      "src/app/(portal)/account/messages/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/messages-panel.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/utils.ts",
      "src/lib/write-outcome.ts"
    ]
  },
  {
    "route": "/account/notifications",
    "label": "Account · Notifications",
    "files": [
      "src/app/(portal)/account/notifications/actions.ts",
      "src/app/(portal)/account/notifications/helpers.ts",
      "src/app/(portal)/account/notifications/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/portal/mark-all-read-button.tsx",
      "src/components/portal/notification-row.tsx",
      "src/components/section.tsx",
      "src/lib/member-safe-error.ts",
      "src/lib/notifications.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/onboarding",
    "label": "Account · Onboarding",
    "files": [
      "src/app/(portal)/account/onboarding/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/onboarding-flow.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/payments",
    "label": "Account · Payments",
    "files": [
      "src/app/(portal)/account/payments/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/checkout-form.tsx",
      "src/components/page-hero.tsx",
      "src/components/payments-paused-notice.tsx",
      "src/components/portal-product-pay.tsx",
      "src/components/price-tag.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/catalog.ts",
      "src/lib/feature-flags.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/portal-routing.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/profile",
    "label": "Account · Profile",
    "files": [
      "src/app/(portal)/account/profile/page.tsx",
      "src/components/account/export-button.tsx",
      "src/components/account/profile-completeness.tsx",
      "src/components/account/status-chip.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/profile-form.tsx",
      "src/components/section.tsx",
      "src/components/sign-out-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/account-export.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts",
      "src/lib/write-outcome.ts"
    ]
  },
  {
    "route": "/account/renew",
    "label": "Account · Renew",
    "files": [
      "src/app/(portal)/account/renew/page.tsx"
    ]
  },
  {
    "route": "/account/renewals",
    "label": "Account · Renewals",
    "files": [
      "src/app/(portal)/account/renewals/page.tsx",
      "src/components/account/renewals-cert-status.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/schedules.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/requests",
    "label": "Account · Requests",
    "files": [
      "src/app/(portal)/account/requests/page.tsx",
      "src/components/account/reciprocity-pay-button.tsx",
      "src/components/account/requests-history-list.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/portal-forms.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/catalog.ts",
      "src/lib/checkout-error-copy.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/request-rules.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/settings",
    "label": "Account · Settings",
    "files": [
      "src/app/(portal)/account/settings/actions.ts",
      "src/app/(portal)/account/settings/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/directory-listing-settings.tsx",
      "src/components/notification-settings.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/reminder-policy.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/testing",
    "label": "Account · Testing",
    "files": [
      "src/app/(portal)/account/testing/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/testing-draft.ts",
      "src/lib/testing-requests.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/testing/[id]",
    "label": "Account · Testing · Detail",
    "files": [
      "src/app/(portal)/account/testing/[id]/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/application-thread.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/application-threads-server.ts",
      "src/lib/application-threads.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/testing-requests.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/account/testing/checkout",
    "label": "Account · Testing · Checkout",
    "files": [
      "src/app/(portal)/account/testing/checkout/page.tsx",
      "src/components/payments-paused-notice.tsx",
      "src/lib/auth/current-user.ts",
      "src/lib/catalog.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts",
      "src/lib/testing-requests.ts"
    ]
  },
  {
    "route": "/admin",
    "label": "Admin dashboard",
    "files": [
      "src/app/(admin)/admin/page.tsx",
      "src/components/admin/admin-overview.tsx",
      "src/components/admin/attention-queue.tsx",
      "src/lib/format.ts",
      "src/lib/profile-embed.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/agent",
    "label": "Admin · Agent",
    "files": [
      "src/app/(admin)/admin/agent/page.tsx",
      "src/components/agent/admin-agent-workspace.tsx",
      "src/components/agent/charts.tsx",
      "src/components/assistant/markdown.tsx",
      "src/lib/admin-analytics.ts",
      "src/lib/feature-flags.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/admin/announcements",
    "label": "Admin · Announcements",
    "files": [
      "src/app/(admin)/admin/announcements/page.tsx",
      "src/components/admin/announcement-form.tsx",
      "src/components/ui/button.tsx"
    ]
  },
  {
    "route": "/admin/applications",
    "label": "Admin · Applications",
    "files": [
      "src/app/(admin)/admin/applications/page.tsx",
      "src/app/(admin)/admin/members/[id]/cert-actions.ts",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/app-status-control.tsx",
      "src/components/admin/application-stage-history.tsx",
      "src/components/admin/application-stage-trail.tsx",
      "src/components/admin/apply-cert-sync-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/application-stages.ts",
      "src/lib/audit-log.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/auth/roles.ts",
      "src/lib/automation/workflows/cert-sync-apply.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/notification-events.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/applications/[id]",
    "label": "Admin · Applications · Detail",
    "files": [
      "src/app/(admin)/admin/applications/[id]/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-digital-application-review.tsx",
      "src/components/admin/app-status-control.tsx",
      "src/components/application-thread.tsx",
      "src/components/digital-pdf-editor.tsx",
      "src/components/native-form-editor.tsx",
      "src/components/ui/button.tsx",
      "src/lib/application-threads-server.ts",
      "src/lib/application-threads.ts",
      "src/lib/digital-form-types.ts",
      "src/lib/form-library.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/native-form-schemas.ts",
      "src/lib/notification-events.ts",
      "src/lib/payment-linkage.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/admin/approvals",
    "label": "Admin · Approvals",
    "files": [
      "src/app/(admin)/admin/approvals/approve-account.ts",
      "src/app/(admin)/admin/approvals/link-legacy-record.ts",
      "src/app/(admin)/admin/approvals/page.tsx",
      "src/components/admin/account-approval-actions.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/link-legacy-record-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/format.ts",
      "src/lib/legacy-members.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/audit",
    "label": "Admin · Audit",
    "files": [
      "src/app/(admin)/admin/audit/page.tsx",
      "src/lib/audit-log.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation",
    "label": "Admin · Automation",
    "files": [
      "src/app/(admin)/admin/automation/actions.ts",
      "src/app/(admin)/admin/automation/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/automation-queue.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/format.ts",
      "src/lib/reminder-policy.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation/analytics",
    "label": "Admin · Automation · Analytics",
    "files": [
      "src/app/(admin)/admin/automation/analytics/page.tsx",
      "src/components/agent/charts.tsx",
      "src/lib/automation/analytics.ts",
      "src/lib/automation/catalog.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/admin/automation/audit",
    "label": "Admin · Automation · Audit",
    "files": [
      "src/app/(admin)/admin/automation/audit/page.tsx",
      "src/app/api/admin/automation/audit/audit-shared.ts",
      "src/lib/audit-log.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation/config",
    "label": "Admin · Automation · Config",
    "files": [
      "src/app/(admin)/admin/automation/config/config-actions.ts",
      "src/app/(admin)/admin/automation/config/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/automation-config-panel.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/auth/roles.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation/runs/[id]",
    "label": "Admin · Automation · Runs · Detail",
    "files": [
      "src/app/(admin)/admin/automation/runs/[id]/page.tsx",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation/workflows",
    "label": "Admin · Automation · Workflows",
    "files": [
      "src/app/(admin)/admin/automation/workflows/page.tsx",
      "src/lib/automation/analytics.ts",
      "src/lib/automation/catalog.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/automation/workflows/[workflow]",
    "label": "Admin · Automation · Workflows · Detail",
    "files": [
      "src/app/(admin)/admin/automation/workflows/[workflow]/page.tsx",
      "src/components/agent/charts.tsx",
      "src/lib/automation/analytics.ts",
      "src/lib/automation/catalog.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/admin/ceus",
    "label": "Admin · Ceus",
    "files": [
      "src/app/(admin)/admin/ceus/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/review-actions.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-ceu-queue.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/document-decision.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/notification-events.ts",
      "src/lib/review-decision.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/change-requests",
    "label": "Admin · Change Requests",
    "files": [
      "src/app/(admin)/admin/change-requests/page.tsx",
      "src/lib/change-request-pages.ts",
      "src/lib/change-requests-server.ts",
      "src/lib/change-requests.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/change-requests/[id]",
    "label": "Admin · Change Requests · Detail",
    "files": [
      "src/app/(admin)/admin/change-requests/[id]/page.tsx",
      "src/app/(admin)/admin/change-requests/actions.ts",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/change-request-controls.tsx",
      "src/components/ui/button.tsx",
      "src/lib/change-request-pages.ts",
      "src/lib/change-requests-server.ts",
      "src/lib/change-requests.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/compliance",
    "label": "Admin · Compliance",
    "files": [
      "src/app/(admin)/admin/compliance/page.tsx",
      "src/lib/admin-list-window.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/schedules.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content",
    "label": "Admin · Content",
    "files": [
      "src/app/(admin)/admin/content/page.tsx",
      "src/lib/content/calendar.ts",
      "src/lib/content/display.ts",
      "src/lib/content/settings.ts",
      "src/lib/content/setup-state.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content/[id]",
    "label": "Admin · Content · Detail",
    "files": [
      "src/app/(admin)/admin/content/[id]/page.tsx",
      "src/lib/content/display.ts",
      "src/lib/content/settings.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content/facts",
    "label": "Admin · Content · Facts",
    "files": [
      "src/app/(admin)/admin/content/facts/page.tsx",
      "src/lib/content/setup-state.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content/list",
    "label": "Admin · Content · List",
    "files": [
      "src/app/(admin)/admin/content/list/page.tsx",
      "src/lib/content/display.ts",
      "src/lib/content/settings.ts",
      "src/lib/content/setup-state.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content/settings",
    "label": "Admin · Content · Settings",
    "files": [
      "src/app/(admin)/admin/content/settings/page.tsx",
      "src/lib/content/facts.ts",
      "src/lib/content/settings.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/content/topics",
    "label": "Admin · Content · Topics",
    "files": [
      "src/app/(admin)/admin/content/topics/page.tsx",
      "src/lib/blog.ts",
      "src/lib/content/setup-state.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/documents",
    "label": "Admin · Documents",
    "files": [
      "src/app/(admin)/admin/documents/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/fulfill-request-button.tsx",
      "src/components/admin/request-document.tsx",
      "src/components/admin/review-actions.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/document-decision.ts",
      "src/lib/format.ts",
      "src/lib/member-picker.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/notification-events.ts",
      "src/lib/review-decision.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/finance",
    "label": "Admin · Finance",
    "files": [
      "src/app/(admin)/admin/finance/page.tsx",
      "src/components/admin/payment-provenance-badge.tsx",
      "src/lib/admin-payment-provenance.ts",
      "src/lib/figures.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/finance/payments/[id]",
    "label": "Admin · Finance · Payments · Detail",
    "files": [
      "src/app/(admin)/admin/finance/payments/[id]/page.tsx",
      "src/components/admin/payment-provenance-badge.tsx",
      "src/lib/admin-payment-provenance.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/inbox",
    "label": "Admin · Inbox",
    "files": [
      "src/app/(admin)/admin/inbox/page.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/lib/admin-list-window.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/invoices",
    "label": "Admin · Invoices",
    "files": [
      "src/app/(admin)/admin/invoices/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/create-invoice-form.tsx",
      "src/components/admin/send-message-form.tsx",
      "src/components/receipt-download.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/admin-payment-provenance.ts",
      "src/lib/format.ts",
      "src/lib/member-picker.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/legacy",
    "label": "Admin · Legacy",
    "files": [
      "src/app/(admin)/admin/legacy/page.tsx",
      "src/lib/format.ts",
      "src/lib/member-search.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/members",
    "label": "Admin · Members",
    "files": [
      "src/app/(admin)/admin/members/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/issue-cert-form.tsx",
      "src/components/admin/member-list-filters.tsx",
      "src/components/admin/member-list-table.tsx",
      "src/components/admin/member-manage.tsx",
      "src/components/admin/role-badge.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-list-window.ts",
      "src/lib/auth/roles.ts",
      "src/lib/certificate-pdf.ts",
      "src/lib/format.ts",
      "src/lib/member-picker.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/admin/members/[id]",
    "label": "Admin · Members · Detail",
    "files": [
      "src/app/(admin)/admin/approvals/approve-account.ts",
      "src/app/(admin)/admin/members/[id]/billing-actions.ts",
      "src/app/(admin)/admin/members/[id]/cert-actions.ts",
      "src/app/(admin)/admin/members/[id]/cockpit-actions.ts",
      "src/app/(admin)/admin/members/[id]/notify-actions.ts",
      "src/app/(admin)/admin/members/[id]/page.tsx",
      "src/app/(admin)/admin/members/[id]/profile-actions.ts",
      "src/app/(admin)/admin/members/[id]/records-actions.ts",
      "src/app/(admin)/admin/members/[id]/reminder-actions.ts",
      "src/app/(admin)/admin/members/[id]/supervision-actions.ts",
      "src/app/(admin)/admin/members/[id]/task-actions.ts",
      "src/app/(admin)/admin/requests/decide-request.ts",
      "src/app/(admin)/admin/requests/decide-verification.ts",
      "src/components/account/invoices-status-chip.tsx",
      "src/components/activity-timeline.tsx",
      "src/components/admin/account-approval-actions.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/app-status-control.tsx",
      "src/components/admin/cockpit-quick-actions.tsx",
      "src/components/admin/create-invoice-form.tsx",
      "src/components/admin/issue-cert-form.tsx",
      "src/components/admin/member-application-review.tsx",
      "src/components/admin/member-authorization-manage.tsx",
      "src/components/admin/member-cert-manage.tsx",
      "src/components/admin/member-detail-section.tsx",
      "src/components/admin/member-docs-panel.tsx",
      "src/components/admin/member-due-panel.tsx",
      "src/components/admin/member-employment-manage.tsx",
      "src/components/admin/member-invoice-manage.tsx",
      "src/components/admin/member-invoices-panel.tsx",
      "src/components/admin/member-manage.tsx",
      "src/components/admin/member-messages-thread.tsx",
      "src/components/admin/member-notify-prefs.tsx",
      "src/components/admin/member-othercert-manage.tsx",
      "src/components/admin/member-plan-panel.tsx",
      "src/components/admin/member-profile-edit.tsx",
      "src/components/admin/member-progress-panel.tsx",
      "src/components/admin/member-supervision-manage.tsx",
      "src/components/admin/member-tasks-panel.tsx",
      "src/components/admin/payment-provenance-badge.tsx",
      "src/components/admin/request-document.tsx",
      "src/components/admin/request-review-actions.tsx",
      "src/components/admin/review-actions.tsx",
      "src/components/admin/role-badge.tsx",
      "src/components/admin/role-manager.tsx",
      "src/components/admin/send-message-form.tsx",
      "src/components/admin/send-reminder-button.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/activity.ts",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-payment-provenance.ts",
      "src/lib/auth/current-user.ts",
      "src/lib/auth/roles.ts",
      "src/lib/certificate-pdf.ts",
      "src/lib/ceu-compliance.ts",
      "src/lib/directory.ts",
      "src/lib/document-checklist.ts",
      "src/lib/document-decision.ts",
      "src/lib/figures.ts",
      "src/lib/format.ts",
      "src/lib/member-picker.ts",
      "src/lib/member-plan.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/notification-events.ts",
      "src/lib/request-decision.ts",
      "src/lib/review-decision.ts",
      "src/lib/schedules.ts",
      "src/lib/scoped-write.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/messaging",
    "label": "Admin · Messaging",
    "files": [
      "src/app/(admin)/admin/messaging/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/admin-messaging.tsx",
      "src/components/admin/send-message-form.tsx",
      "src/components/ui/button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/format.ts",
      "src/lib/member-picker.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/renewals",
    "label": "Admin · Renewals",
    "files": [
      "src/app/(admin)/admin/renewals/page.tsx",
      "src/lib/application-stages.ts",
      "src/lib/format.ts",
      "src/lib/payment-linkage.ts",
      "src/lib/renewals.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/reports",
    "label": "Admin · Reports",
    "files": [
      "src/app/(admin)/admin/reports/page.tsx",
      "src/components/admin/reports-dashboard.tsx",
      "src/components/agent/charts.tsx",
      "src/lib/admin-reports.ts",
      "src/lib/catalog.ts",
      "src/lib/feature-flags.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/requests",
    "label": "Admin · Requests",
    "files": [
      "src/app/(admin)/admin/requests/decide-request.ts",
      "src/app/(admin)/admin/requests/decide-verification.ts",
      "src/app/(admin)/admin/requests/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/components/admin/request-review-actions.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/admin-list-window.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/profile-embed.ts",
      "src/lib/request-decision.ts",
      "src/lib/request-rules.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/schedules",
    "label": "Admin · Schedules",
    "files": [
      "src/app/(admin)/admin/schedules/page.tsx",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/schedule-editor.tsx",
      "src/components/ui/button.tsx",
      "src/lib/member-safe-error.ts",
      "src/lib/schedules.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/admin/search",
    "label": "Admin · Search",
    "files": [
      "src/app/(admin)/admin/search/page.tsx",
      "src/components/admin/admin-search.tsx",
      "src/components/ui/button.tsx",
      "src/lib/member-safe-error.ts",
      "src/lib/member-search.ts",
      "src/lib/supabase/client.ts"
    ]
  },
  {
    "route": "/admin/testing",
    "label": "Admin · Testing",
    "files": [
      "src/app/(admin)/admin/testing/page.tsx",
      "src/components/admin/admin-list-pager.tsx",
      "src/lib/admin-list-window.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts",
      "src/lib/testing-requests.ts"
    ]
  },
  {
    "route": "/admin/testing/[id]",
    "label": "Admin · Testing · Detail",
    "files": [
      "src/app/(admin)/admin/testing/[id]/page.tsx",
      "src/app/(admin)/admin/testing/actions.ts",
      "src/components/admin/admin-capabilities.tsx",
      "src/components/admin/testing-request-actions.tsx",
      "src/components/application-thread.tsx",
      "src/components/ui/button.tsx",
      "src/components/view-file-button.tsx",
      "src/lib/admin-action-error.ts",
      "src/lib/application-threads-server.ts",
      "src/lib/application-threads.ts",
      "src/lib/format.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/supabase/server.ts",
      "src/lib/testing-requests.ts"
    ]
  },
  {
    "route": "/blog",
    "label": "Blog",
    "files": [
      "src/app/(site)/blog/page.tsx",
      "src/components/blog/blog-card.tsx",
      "src/components/blog/blog-library.tsx",
      "src/components/cta-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/blog.ts",
      "src/lib/format.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/blog/[slug]",
    "label": "Blog · Detail",
    "files": [
      "src/app/(site)/blog/[slug]/page.tsx",
      "src/components/blog/article-content.tsx",
      "src/components/blog/blog-card.tsx",
      "src/components/cta-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/blog.ts",
      "src/lib/format.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/board-application",
    "label": "Board Application",
    "files": [
      "src/app/(site)/board-application/page.tsx",
      "src/components/board-application-form.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/certification-payment",
    "label": "Certification Payment",
    "files": [
      "src/app/(site)/certification-payment/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/portal-routing.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/certification-renewal",
    "label": "Certification Renewal",
    "files": [
      "src/app/(site)/certification-renewal/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/faqs.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/certification-sync",
    "label": "Certification Sync",
    "files": [
      "src/app/(site)/certification-sync/page.tsx",
      "src/components/certification-sync-calculator.tsx",
      "src/components/certification-sync-start.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/cert-sync.ts",
      "src/lib/faqs.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/ceu",
    "label": "Ceu",
    "files": [
      "src/app/(site)/ceu/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/faqs.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/checkout/success",
    "label": "Success",
    "files": [
      "src/app/(site)/checkout/success/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/checkout-outcome.ts",
      "src/lib/stripe.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/code-of-ethics",
    "label": "Code Of Ethics",
    "files": [
      "src/app/(site)/code-of-ethics/page.tsx",
      "src/lib/site-config.ts"
    ]
  },
  {
    "route": "/contact",
    "label": "Contact",
    "files": [
      "src/app/(site)/contact/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/contact-form.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/directory",
    "label": "Directory",
    "files": [
      "src/app/(site)/directory/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/lib/directory.ts",
      "src/lib/format.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/faq",
    "label": "Faq",
    "files": [
      "src/app/(site)/faq/page.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/lib/faqs.ts"
    ]
  },
  {
    "route": "/forgot",
    "label": "Forgot",
    "files": [
      "src/app/forgot/page.tsx",
      "src/components/auth-page-header.tsx",
      "src/components/brand-logo.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth-feedback.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/ic-rc",
    "label": "Ic Rc",
    "files": [
      "src/app/(site)/ic-rc/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/initial-certification",
    "label": "Initial Certification",
    "files": [
      "src/app/(site)/initial-certification/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/faqs.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/login",
    "label": "Login",
    "files": [
      "src/app/login/page.tsx",
      "src/components/auth-page-header.tsx",
      "src/components/brand-logo.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth-feedback.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/client.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/portal",
    "label": "Portal",
    "files": [
      "src/app/(site)/portal/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/ui/button.tsx",
      "src/lib/portal-routing.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/privacy",
    "label": "Privacy",
    "files": [
      "src/app/(site)/privacy/page.tsx",
      "src/lib/site-config.ts"
    ]
  },
  {
    "route": "/reciprocity",
    "label": "Reciprocity",
    "files": [
      "src/app/(site)/reciprocity/page.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/faqs.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/remote-or-inperson",
    "label": "Remote Or Inperson",
    "files": [
      "src/app/(site)/remote-or-inperson/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/page-hero.tsx",
      "src/components/price-tag.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/reset-password",
    "label": "Reset Password",
    "files": [
      "src/app/reset-password/page.tsx",
      "src/components/auth-page-header.tsx",
      "src/components/brand-logo.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth-feedback.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/supabase/client.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/sign/application/[token]",
    "label": "Application · Detail",
    "files": [
      "src/app/sign/application/[token]/page.tsx",
      "src/lib/digital-form-types.ts",
      "src/lib/form-library.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/signer-invitation.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/server.ts"
    ]
  },
  {
    "route": "/signup",
    "label": "Signup",
    "files": [
      "src/app/signup/page.tsx",
      "src/components/auth-page-header.tsx",
      "src/components/brand-logo.tsx",
      "src/components/ui/button.tsx",
      "src/lib/auth-feedback.ts",
      "src/lib/member-safe-error.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/client.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/store",
    "label": "Store",
    "files": [
      "src/app/(site)/store/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/price-tag.tsx",
      "src/components/product-card.tsx",
      "src/components/section.tsx",
      "src/lib/catalog.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/store/[slug]",
    "label": "Store · Detail",
    "files": [
      "src/app/(site)/store/[slug]/page.tsx",
      "src/components/price-tag.tsx",
      "src/components/signin-to-pay.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/feature-flags.ts",
      "src/lib/portal-routing.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/styleguide",
    "label": "Styleguide",
    "files": [
      "src/app/styleguide/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/page-hero.tsx",
      "src/components/price-tag.tsx",
      "src/components/product-card.tsx",
      "src/components/section.tsx",
      "src/components/service-card.tsx",
      "src/components/stat-card.tsx",
      "src/components/trust-badge.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/terms",
    "label": "Terms",
    "files": [
      "src/app/(site)/terms/page.tsx",
      "src/lib/site-config.ts"
    ]
  },
  {
    "route": "/testing",
    "label": "Testing",
    "files": [
      "src/app/(site)/testing/page.tsx",
      "src/components/azbbhe-logo.tsx",
      "src/components/cta-button.tsx",
      "src/components/faq-accordion.tsx",
      "src/components/faq-section.tsx",
      "src/components/price-tag.tsx",
      "src/components/ui/button.tsx",
      "src/lib/catalog.ts",
      "src/lib/faqs.ts",
      "src/lib/portal-routing.ts",
      "src/lib/site-config.ts",
      "src/lib/utils.ts"
    ]
  },
  {
    "route": "/verify",
    "label": "Verify",
    "files": [
      "src/app/(site)/verify/page.tsx",
      "src/components/brand-logo.tsx",
      "src/components/page-hero.tsx",
      "src/components/section.tsx",
      "src/components/ui/button.tsx",
      "src/components/verify-form.tsx",
      "src/lib/directory.ts",
      "src/lib/site-config.ts",
      "src/lib/supabase/server.ts",
      "src/lib/utils.ts",
      "src/lib/verify-lookup.ts"
    ]
  }
] as const;
