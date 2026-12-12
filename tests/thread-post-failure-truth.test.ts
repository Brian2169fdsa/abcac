// ABCAC — a message the thread store refused is never shown as a message sent.
//
// ── Why this file is separate from tests/thread-unreadable-truth.test.ts ─────
// That file renders the panel through react-dom/server, which gives real HTML
// but only the FIRST render: there is no way to press Send. The worst outcome
// in this feature is on the other side of that button — a member who believes
// they asked ABCAC for help, and waits for an answer that was never stored.
// Migration 076 is unapplied, so every insert answers PostgREST 42P01 right
// now, and supabase-js RESOLVES it: nothing throws, and an insert read through
// `!error` alone would have looked like a send.
//
// So this file drives the component instead. `useState` is replaced with a
// scripted store (no jsdom, no react-testing-library — project rule), the
// component is called as the plain function it is, the handlers are taken from
// the tree it returns and invoked, and the NEXT tree is read for what the person
// would then see. react-dom is deliberately absent here: mocking `react` would
// reach inside the real renderer too, which is why the two halves are two files.
//
// Both directions, every time: a refused post must say so and keep the text,
// and a post that landed must say "Sent." and clear the box. A panel that cried
// wolf on a successful send would be just as wrong.
//
// Every id and row below is invented. No real member data appears.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { deepCollapsed } from "./helpers/element-walk";

// ── The scripted `useState` ─────────────────────────────────────────────────
//
// One slot per useState call, in call order, which is exactly React's own rule.
// `cursor` is reset before each render so the same component sees the same
// slots again, and a setter writes the slot without re-rendering — the test
// decides when to render, so an assertion can never race a React scheduler.
const slots: unknown[] = [];
let cursor = 0;

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    default: (actual as { default?: unknown }).default ?? actual,
    useState: (initial: unknown) => {
      const slot = cursor++;
      if (!(slot in slots)) {
        slots[slot] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      }
      const set = (next: unknown) => {
        slots[slot] = typeof next === "function" ? (next as (p: unknown) => unknown)(slots[slot]) : next;
      };
      return [slots[slot], set];
    },
  };
});

import * as React from "react";
// The component is compiled with the classic JSX runtime and carries no
// `import React`, so its factory resolves against the global. `createElement`
// here is the real one — only `useState` is scripted above.
(globalThis as unknown as { React: typeof React }).React = React;

import { siteConfig } from "@/lib/site-config";
import { THREAD_POST_ERROR, THREAD_EMPTY_BODY_ERROR } from "@/lib/application-threads-server";
import { ApplicationThread } from "@/components/application-thread";

type PostResult = { ok: true } | { ok: false; error: string };
type Element = { type?: unknown; props?: Record<string, unknown> };

/** Depth-first search for the first element whose props carry `key`. */
function findByProp(node: unknown, key: string, depth = 0): Element | null {
  if (depth > 60 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByProp(child, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const element = node as Element;
  if (element.props && key in element.props) return element;
  if (element.props) {
    for (const value of Object.values(element.props)) {
      const hit = findByProp(value, key, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function findTextarea(tree: unknown): Element {
  const hit = findByProp(tree, "maxLength");
  expect(hit, "no textarea in the panel").not.toBeNull();
  return hit!;
}

/** One mounted panel, driven by hand. */
function mount(side: "member" | "admin", post: (body: string) => Promise<PostResult>) {
  let tree: unknown = null;
  const render = () => {
    cursor = 0;
    tree = (ApplicationThread as unknown as (p: unknown) => unknown)({
      messages: [],
      side,
      loadError: null,
      readStampError: null,
      post,
    });
    return tree;
  };
  render();
  return {
    /** What a reader would see, adjacent text nodes joined and whitespace collapsed. */
    text: () => deepCollapsed(tree),
    /** What is still in the composer. */
    typed: () => String(findTextarea(tree).props!.value ?? ""),
    type(value: string) {
      const area = findTextarea(tree);
      (area.props!.onChange as (e: unknown) => void)({ target: { value } });
      render();
    },
    async send() {
      const form = findByProp(tree, "onSubmit");
      expect(form, "no form in the panel").not.toBeNull();
      await (form!.props!.onSubmit as (e: unknown) => Promise<void>)({ preventDefault: () => {} });
      render();
    },
  };
}

const REFUSED: PostResult = { ok: false, error: THREAD_POST_ERROR };
const QUESTION = "Has my packet been received?";
const SENT_MEMBER = "Sent. The administrator will see it with this record.";
const SENT_ADMIN = "Sent. The member sees it in their portal, with this record.";
const ROUTE = `email ${siteConfig.contact.email}`;

beforeEach(() => {
  slots.length = 0;
  cursor = 0;
});

describe("the harness renders the real component", () => {
  it("draws the member's composer, so these assertions are about the panel itself", () => {
    const panel = mount("member", async () => ({ ok: true }));
    expect(panel.text()).toContain("Ask the administrator");
    expect(panel.typed()).toBe("");
  });
});

describe("a member whose message could not be stored", () => {
  it("is told it was not sent, and is never told it was", async () => {
    const panel = mount("member", async () => REFUSED);
    panel.type(QUESTION);
    await panel.send();
    expect(panel.text()).toContain("could not send that message");
    expect(panel.text()).not.toContain(SENT_MEMBER);
    expect(panel.text()).not.toContain("Sent.");
  });

  it("still has every word they typed", async () => {
    const panel = mount("member", async () => REFUSED);
    panel.type(QUESTION);
    await panel.send();
    expect(panel.typed()).toBe(QUESTION);
  });

  it("is given a way to reach ABCAC that does not go through this panel", async () => {
    const panel = mount("member", async () => REFUSED);
    panel.type(QUESTION);
    await panel.send();
    const shown = panel.text();
    expect(shown).toContain(siteConfig.contact.email);
    expect(shown).toContain(siteConfig.contact.phone);
    expect(shown).toContain("do not retype it here");
  });

  it("is never shown the database's own words", async () => {
    const panel = mount("member", async () => ({
      ok: false,
      error: THREAD_POST_ERROR,
    }));
    panel.type(QUESTION);
    await panel.send();
    const shown = panel.text();
    expect(shown).not.toContain("does not exist");
    expect(shown).not.toContain("42P01");
    expect(shown).not.toContain("application_messages");
  });
});

describe("a member whose message WAS stored", () => {
  it("is told it was sent", async () => {
    const panel = mount("member", async () => ({ ok: true }));
    panel.type(QUESTION);
    await panel.send();
    expect(panel.text()).toContain(SENT_MEMBER);
  });

  it("has an empty box again, because the message is somewhere else now", async () => {
    const panel = mount("member", async () => ({ ok: true }));
    panel.type(QUESTION);
    await panel.send();
    expect(panel.typed()).toBe("");
  });

  it("is NOT handed the emergency contact route — nothing went wrong", async () => {
    const panel = mount("member", async () => ({ ok: true }));
    panel.type(QUESTION);
    await panel.send();
    const shown = panel.text();
    expect(shown).not.toContain(ROUTE);
    expect(shown).not.toContain("do not retype it here");
  });
});

describe("a member who pressed Send on an empty box", () => {
  it("is asked to write something, and the store is never touched", async () => {
    const calls: string[] = [];
    const panel = mount("member", async (body) => {
      calls.push(body);
      return { ok: true };
    });
    await panel.send();
    expect(panel.text()).toContain(THREAD_EMPTY_BODY_ERROR);
    expect(calls).toEqual([]);
  });

  it("is NOT told to phone ABCAC over a textarea they have not filled in", async () => {
    const panel = mount("member", async () => ({ ok: true }));
    await panel.send();
    const shown = panel.text();
    expect(shown).not.toContain(ROUTE);
    expect(shown).not.toContain(siteConfig.contact.phone);
  });
});

describe("a retry that works clears the alarm", () => {
  it("stops offering the contact route once the message lands", async () => {
    let refuse = true;
    const panel = mount("member", async () => (refuse ? REFUSED : { ok: true }));
    panel.type(QUESTION);
    await panel.send();
    expect(panel.text()).toContain(ROUTE);

    refuse = false;
    await panel.send();
    const shown = panel.text();
    expect(shown).toContain(SENT_MEMBER);
    expect(shown).not.toContain(ROUTE);
    expect(panel.typed()).toBe("");
  });
});

describe("the administrator's side of the same failure", () => {
  it("is told the reply was not sent, and keeps the text", async () => {
    const panel = mount("admin", async () => REFUSED);
    panel.type("Your packet is in the queue.");
    await panel.send();
    expect(panel.text()).toContain("could not send that message");
    expect(panel.text()).not.toContain(SENT_ADMIN);
    expect(panel.typed()).toBe("Your packet is in the queue.");
  });

  it("is not told how to email ABCAC, because they ARE ABCAC", async () => {
    const panel = mount("admin", async () => REFUSED);
    panel.type("Your packet is in the queue.");
    await panel.send();
    const shown = panel.text();
    expect(shown).not.toContain(siteConfig.contact.email);
    expect(shown).not.toContain(siteConfig.contact.phone);
  });

  it("is told its reply landed when it did", async () => {
    const panel = mount("admin", async () => ({ ok: true }));
    panel.type("Your packet is in the queue.");
    await panel.send();
    expect(panel.text()).toContain(SENT_ADMIN);
    expect(panel.typed()).toBe("");
  });
});
