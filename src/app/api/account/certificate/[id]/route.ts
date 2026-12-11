import { readFile } from "node:fs/promises";
import path from "node:path";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { certificateDownloadBlock, CERTIFICATE_BLOCK_MESSAGE } from "@/lib/certifications";
import {
  certificateVerifyUrl,
  generateCertificatePdf,
  generateWalletCardPdf,
  type CertificatePdfData,
} from "@/lib/certificate-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/account/certificate/<certification id>?kind=certificate|wallet
//
// The member's official certificate / wallet card PDF. The document is built
// HERE, from the database row, so what a member can download is decided by the
// server and not by what the page handed to the browser:
//   * signed-in user only (401 otherwise);
//   * the certification must be THEIR row (RLS on the cookie-bound client plus
//     an explicit member_id filter — another member's id reads as 404);
//   * the account must be approved and the credential active and not past its
//     expiration date (403 otherwise — expired / revoked / pending rows never
//     produce a certificate).
// The PDF carries a QR code to the public /verify page for the number.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Historical credential names can contain path separators ("CAC/ADC"). */
function fileSafe(value: string | null | undefined) {
  return (value ?? "credential").replace(/[^\w.-]+/g, "-") || "credential";
}

/** A brand PNG from /public/brand: local file first, same-origin fetch as a fallback. */
async function brandPng(file: string, origin: string): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await readFile(path.join(process.cwd(), "public", "brand", file)));
  } catch {
    /* not on disk in this runtime — fall through to the deployed static asset */
  }
  try {
    const res = await fetch(new URL(`/brand/${file}`, origin), { cache: "force-cache" });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** Public site origin for the QR link: the configured site URL, else this request's origin. */
function publicOrigin(req: Request): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      /* fall through */
    }
  }
  return new URL(req.url).origin;
}

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(req: Request, { params }: { params: { id: string } }): Promise<Response> {
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind") === "wallet" ? "wallet" : "certificate";
  if (!UUID.test(params.id ?? "")) return text("Not found", 404);

  const supabase = createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return text("Unauthorized", 401);

  const [{ data: profile }, { data: cert }] = await Promise.all([
    supabase.from("profiles").select("first_name,last_name,account_status").eq("id", user.id).maybeSingle(),
    supabase
      .from("certifications")
      .select("id,member_id,cert_type,cert_number,ic_rc_level,issued_date,expiration_date,status")
      .eq("id", params.id)
      .eq("member_id", user.id)
      .maybeSingle(),
  ]);
  if (!cert || cert.member_id !== user.id) return text("Not found", 404);

  const block = certificateDownloadBlock(cert, profile?.account_status ?? null);
  if (block) return text(CERTIFICATE_BLOCK_MESSAGE[block], 403);

  const origin = publicOrigin(req);
  // The wallet card has no brand mark: the only light-on-dark wordmark in
  // /public/brand has an opaque background that shows as a box on the card.
  const sealPng = kind === "certificate" ? await brandPng("abcac-wordmark-maroon.png", url.origin) : null;

  const data: CertificatePdfData = {
    memberName: [profile?.first_name, profile?.last_name].filter(Boolean).join(" ") || "Member",
    certType: cert.cert_type ?? "ABCAC Credential",
    certNumber: cert.cert_number,
    icRcLevel: cert.ic_rc_level,
    issuedDate: cert.issued_date,
    expirationDate: cert.expiration_date,
    verifyUrl: certificateVerifyUrl(origin, cert.cert_number, cert.cert_type),
    sealPng,
  };

  let bytes: Uint8Array;
  try {
    bytes = kind === "wallet" ? await generateWalletCardPdf(data) : await generateCertificatePdf(data);
  } catch {
    return text("Could not generate the PDF. Please try again.", 500);
  }

  const name = `ABCAC-${kind === "wallet" ? "Wallet-Card" : "Certificate"}-${fileSafe(cert.cert_type)}.pdf`;
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
