import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * RETIRED. The public website used to post a standalone board application here
 * (it wrote a row to contact_messages and emailed the office). The board
 * application now has one intake: the Member Portal workflow below, which
 * creates a real `applications` record that staff review.
 *
 * This endpoint stores nothing and sends nothing. It answers 410 Gone so an old
 * cached copy of the form gets a clear message instead of a silent failure.
 */
const BOARD_APPLICATION_PORTAL_URL = "/account/forms?workflow=board%3Amember";

function gone() {
  return NextResponse.json(
    {
      error: "gone",
      message:
        "The board member application is now completed in the ABCAC Member Portal. Sign in (or create a free account) and start the Board Application there. Nothing was submitted from this page.",
      portal_url: BOARD_APPLICATION_PORTAL_URL,
    },
    { status: 410, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST() {
  return gone();
}

export async function GET() {
  return gone();
}
