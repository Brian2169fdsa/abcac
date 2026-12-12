"use client";

import { useState } from "react";
import { FileDown, Loader2 } from "lucide-react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { downloadPdf, generateCertificatePdf, generateWalletCardPdf } from "@/lib/certificate-pdf";
import { logAndMask } from "@/lib/member-safe-error";
import { Button } from "@/components/ui/button";

// These failures used to raise a browser dialog. The member reads a line of
// text under the buttons instead, and the real reason (a storage refusal, a
// pdf-lib throw) goes to the console through logAndMask, never to the screen.
const SCAN_FAILED =
  "We couldn't open your certificate scan just now. Please try again, and contact ABCAC if it keeps happening.";
const CERTIFICATE_FAILED =
  "We couldn't build your certificate PDF just now. Please try again, and contact ABCAC if it keeps happening.";
const WALLET_FAILED =
  "We couldn't build your wallet card PDF just now. Please try again, and contact ABCAC if it keeps happening.";

interface Cert {
  cert_type: string | null;
  cert_number: string | null;
  ic_rc_level: string | null;
  issued_date: string | null;
  expiration_date: string | null;
  /** Storage path (member-documents) to the admin-uploaded physical certificate, if any. */
  certificate_url?: string | null;
}

/** Downloads the official certificate / wallet card as real PDF files generated
 *  from the certification record ABCAC issued, plus the admin-uploaded scan
 *  when one exists. */
/** Historical credential names can contain path separators ("CAC/ADC"). */
function fileSafe(value: string | null | undefined) {
  return (value ?? "credential").replace(/[^\w.-]+/g, "-");
}

export function CertificateActions({ cert, memberName }: { cert: Cert; memberName: string }) {
  const [busy, setBusy] = useState<"file" | "cert" | "wallet" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const pdfData = {
    memberName,
    certType: cert.cert_type ?? "ABCAC Credential",
    certNumber: cert.cert_number,
    icRcLevel: cert.ic_rc_level,
    issuedDate: cert.issued_date,
    expirationDate: cert.expiration_date,
  };

  async function downloadFile() {
    if (!cert.certificate_url) return;
    setBusy("file");
    // Clear the previous failure so a successful retry leaves nothing behind.
    setNotice(null);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.storage
        .from("member-documents")
        .createSignedUrl(cert.certificate_url, 3600);
      if (error || !data) throw error ?? new Error("no signed url returned");
      window.open(data.signedUrl, "_blank");
    } catch (err) {
      setNotice(logAndMask("account/certificates:open-scan", err, SCAN_FAILED));
    } finally {
      setBusy(null);
    }
  }

  async function certificate() {
    setBusy("cert");
    setNotice(null);
    try {
      downloadPdf(await generateCertificatePdf(pdfData), `ABCAC-Certificate-${fileSafe(cert.cert_type)}.pdf`);
    } catch (err) {
      setNotice(logAndMask("account/certificates:certificate-pdf", err, CERTIFICATE_FAILED));
    } finally {
      setBusy(null);
    }
  }

  async function wallet() {
    setBusy("wallet");
    setNotice(null);
    try {
      downloadPdf(await generateWalletCardPdf(pdfData), `ABCAC-Wallet-Card-${fileSafe(cert.cert_type)}.pdf`);
    } catch (err) {
      setNotice(logAndMask("account/certificates:wallet-pdf", err, WALLET_FAILED));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={certificate} disabled={busy !== null}>
          {busy === "cert" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileDown className="h-4 w-4" aria-hidden />}
          Certificate PDF
        </Button>
        <Button variant="outline" size="sm" onClick={wallet} disabled={busy !== null}>
          {busy === "wallet" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileDown className="h-4 w-4" aria-hidden />}
          Wallet Card PDF
        </Button>
        {cert.certificate_url && (
          <Button variant="ghost" size="sm" onClick={downloadFile} disabled={busy !== null}>
            {busy === "file" ? "Opening…" : "Original Scan"}
          </Button>
        )}
      </div>
      {notice && <p role="status" className="mt-2 text-xs text-red-600">{notice}</p>}
    </div>
  );
}
