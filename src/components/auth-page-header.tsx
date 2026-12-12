import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";

/**
 * Masthead for the four standalone auth pages (/login, /signup, /forgot,
 * /reset-password).
 *
 * Those pages render outside the (site) layout, so they carried no logo and no
 * way back: a member who opened a sign-in link and decided not to sign in had
 * only the browser's back button, and nothing on the page said whose portal it
 * was. The logo links home as well, which is what people try first.
 */
export function AuthPageHeader() {
  return (
    <div className="mx-auto flex w-full max-w-lg items-center justify-between gap-4 px-5 pt-10">
      <Link href="/" aria-label="ABCAC home" className="inline-flex">
        <BrandLogo priority className="h-10 sm:h-11" />
      </Link>
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted transition-colors hover:text-brand"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden />
        Back to site
      </Link>
    </div>
  );
}
