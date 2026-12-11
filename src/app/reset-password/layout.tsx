import type { Metadata } from "next";

// The page is a client component, so its document title comes from here
// (rendered as "Set a new password | ABCAC" by the root layout's title template).
export const metadata: Metadata = { title: "Set a new password" };

export default function ResetPasswordLayout({ children }: { children: React.ReactNode }) {
  return <main id="main">{children}</main>;
}
