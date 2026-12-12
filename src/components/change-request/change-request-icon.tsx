/**
 * The "Request a change" mark.
 *
 * Purpose-made rather than borrowed from lucide, because this launcher sits one
 * screen-corner away from the AI assistant's speech bubble and the two must not
 * read as the same button. The assistant is a conversation; this is a written
 * request about the page you are looking at. So the mark is a DOCUMENT with a
 * PENCIL across it and a small spark at the corner: "change this page", with a
 * hint that something intelligent helps you word it.
 *
 * Drawing rules it has to survive:
 *   - legible at 20px and 24px, so there are only seven elements, no detail
 *     narrower than ~1.5 units in the 24-unit box, and the one small shape
 *     (the spark) is FILLED rather than stroked — thin strokes mush when a
 *     24-unit box is rasterised into 20 device pixels, filled areas do not;
 *   - `currentColor` only, never a hard-coded hex, so it inherits the button's
 *     text colour in both the launcher (white on brand) and the panel header;
 *   - `aria-hidden`, because every place it is used already has a text label or
 *     an aria-label — announcing it twice is worse than not announcing it;
 *   - `focusable="false"`, which IE/Edge-legacy aside is still what stops some
 *     engines putting an inline SVG in the tab order.
 */

export function ChangeRequestIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      {/* Page: left edge, foot, and the stub of the foot the pencil crosses. */}
      <path d="M14.25 3.25H5.75A1.75 1.75 0 0 0 4 5v14a1.75 1.75 0 0 0 1.75 1.75H11" />
      {/* Top-right corner: the diagonal of a folded sheet, then its right edge. */}
      <path d="M14.25 3.25 18 7v3.75" />
      <path d="M14.25 3.25v2.5a1.25 1.25 0 0 0 1.25 1.25H18" />
      {/* Two lines of writing. Short, so they stay two marks and not a smudge. */}
      <path d="M7.5 10h4" />
      <path d="M7.5 13.5h2.75" />
      {/* Pencil, tip landing on the foot of the page. */}
      <path d="M19.2 12.1a1.65 1.65 0 0 1 2.33 2.33l-5.6 5.6-3.1.77.77-3.1z" />
      {/* Ferrule, the one detail that makes the shape above read as a pencil. */}
      <path d="M17.8 13.5 20.13 15.83" />
      {/* Spark. Filled, for the reason in the header comment. */}
      <path
        d="M20.6 2.4 21.35 4.25 23.2 5 21.35 5.75 20.6 7.6 19.85 5.75 18 5 19.85 4.25Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}
