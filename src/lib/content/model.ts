// ABCAC — the model the content engine writes with.
//
// One place, so the banner staff read, the drafting code, and any audit entry
// can never disagree about what wrote an article.
//
// Verified against the current Claude model table rather than written from
// memory — model ids move, and a stale id is a silent 404 at request time.
//
// Notes for the writer (Chunk 3), from that same table:
//   • thinking is always on for this model: send no `thinking` parameter.
//     `{type: "disabled"}` and `budget_tokens` are both rejected with a 400.
//     Control depth with `output_config.effort` instead.
//   • always check `stop_reason` before reading `content`: a safety classifier
//     can decline with HTTP 200 and `stop_reason: "refusal"`.

/** Model id sent to the API. */
export const WRITER_MODEL_ID = "claude-fable-5-2";

/** How the model is named to staff on screen. */
export const WRITER_MODEL_NAME = "Claude Fable 5.2";
