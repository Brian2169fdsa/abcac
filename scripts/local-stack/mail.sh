#!/usr/bin/env bash
# Show the newest emails caught by the local mail catcher (Mailpit) and the links inside them.
#   scripts/local-stack/mail.sh                 newest 5 messages
#   scripts/local-stack/mail.sh someone@x.test  newest message to that address, with its links
# Web inbox: http://127.0.0.1:54324
set -euo pipefail
MAILPIT="${MAILPIT_URL:-http://127.0.0.1:54324}"
node - "$MAILPIT" "${1:-}" <<'JS'
const [base, to] = process.argv.slice(2);
const j = async (p) => (await fetch(base + p)).json();
const list = to ? await j(`/api/v1/search?query=${encodeURIComponent("to:" + to)}&limit=1`) : await j("/api/v1/messages?limit=5");
if (!list.messages?.length) { console.log("No messages."); process.exit(0); }
for (const m of list.messages) {
  console.log(`${m.Created}  to=${m.To.map((t) => t.Address).join(",")}  subject=${m.Subject}`);
  if (to) {
    const full = await j(`/api/v1/message/${m.ID}`);
    const links = [...new Set(((full.HTML || "") + " " + (full.Text || "")).match(/https?:\/\/[^\s"'<>)]+/g) || [])];
    for (const l of links) console.log("  link: " + l.replace(/&amp;/g, "&"));
  }
}
JS
