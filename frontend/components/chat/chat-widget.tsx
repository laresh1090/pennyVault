"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

/*
 * React port of residem/js/pv-chat.js. Answers are canned so the widget can be demoed.
 * Backend hook: send questions to an assistant API and handoff messages to a support inbox.
 * Any element with a data-chat-open attribute opens the chat (used on the contact page).
 */

type TopicKey = "installments" | "affiliates" | "harjota" | "pricing" | "human";

const TOPICS: Record<TopicKey, { label: string; reply: string; link?: { href: string; text: string }; handoff?: boolean }> = {
  installments: {
    label: "Installments",
    reply:
      "PennyVault Installments lets your customers pay for big-ticket items over 3 to 6 months. You paste one script tag on your site and every payment settles to your bank through Paystack. It's live now and you can test it free in sandbox.",
    link: { href: "/installments", text: "Explore Installments" },
  },
  affiliates: {
    label: "Affiliates",
    reply:
      "PennyVault Affiliates is a no-code affiliate program: a sign-up page for affiliates, tracked links, and commission payouts in one go. Choose it when you sign up and you can have your program ready in a few minutes.",
    link: { href: "/affiliates", text: "Explore Affiliates" },
  },
  harjota: {
    label: "Harjota",
    reply:
      "Harjota brings sales from all your outlets (shop, website, social, PennyVault) together with your costs, and tells you every week whether you made a profit and which outlet made the difference. Add your outlets when you sign up.",
    link: { href: "/harjota", text: "Explore Harjota" },
  },
  pricing: {
    label: "Pricing",
    reply:
      "There's no setup fee and sandbox testing is always free. Installments charges a small percentage only when a customer's payment goes through. Affiliates and Harjota are free in sandbox, and we confirm your live rate before you take real sales.",
    link: { href: "/pricing", text: "See pricing" },
  },
  human: {
    label: "Talk to a person",
    reply:
      "Sure. Leave your email and a short message below and someone from the team will get back to you, usually within one working day.",
    handoff: true,
  },
};

const MATCH: [RegExp, TopicKey][] = [
  [/install|instal|plan|pay later|monthly/i, "installments"],
  [/affiliat|referr|commission|partner/i, "affiliates"],
  [/harjota|profit|loss|report|outlet|accounting/i, "harjota"],
  [/price|pricing|cost|fee|how much/i, "pricing"],
  [/human|person|agent|someone|call|speak|talk/i, "human"],
];

const ALL: TopicKey[] = ["installments", "affiliates", "harjota", "pricing", "human"];

type Msg = { id: number; who: "bot" | "me"; text: string; link?: { href: string; text: string }; email?: string; typing?: boolean };

export default function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [seen, setSeen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [chips, setChips] = useState<TopicKey[]>([]);
  const [awaitingEmail, setAwaitingEmail] = useState(false);
  const [input, setInput] = useState("");
  const nextId = useRef(1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const push = useCallback((m: Omit<Msg, "id">) => {
    const id = nextId.current++;
    setMessages((list) => [...list, { ...m, id }]);
    return id;
  }, []);

  // Show "typing..." for a moment, then run `then`.
  const typing = useCallback(
    (then: () => void) => {
      const id = push({ who: "bot", text: "", typing: true });
      setTimeout(() => {
        setMessages((list) => list.filter((m) => m.id !== id));
        then();
      }, 700);
    },
    [push],
  );

  const answer = useCallback(
    (key: TopicKey) => {
      const t = TOPICS[key];
      typing(() => {
        push({ who: "bot", text: t.reply, link: t.link });
        if (t.handoff) {
          setAwaitingEmail(true);
          setChips([]);
        } else {
          setChips(ALL.filter((k) => k !== key));
        }
      });
    },
    [push, typing],
  );

  const setOpenState = useCallback(
    (on: boolean) => {
      setOpen(on);
      if (on) {
        setSeen(true);
        if (!started) {
          setStarted(true);
          push({ who: "bot", text: "Hi there! I'm the PennyVault assistant. What would you like to know about?" });
          setChips(ALL);
        }
        setTimeout(() => inputRef.current?.focus(), 50);
      }
    },
    [push, started],
  );

  // Escape closes; any [data-chat-open] element opens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.("[data-chat-open]");
      if (el) {
        e.preventDefault();
        setOpenState(true);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [setOpenState]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [messages]);

  const pickChip = (key: TopicKey) => {
    push({ who: "me", text: TOPICS[key].label });
    setChips([]);
    answer(key);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (!q) return;
    setInput("");
    push({ who: "me", text: q });
    setChips([]);

    if (awaitingEmail) {
      // Backend hook: POST /support/messages { text, page: location.pathname }
      const email = (q.match(/[^\s@]+@[^\s@]+\.[^\s@]+/) || [])[0];
      typing(() => {
        if (email) {
          push({ who: "bot", text: "Thanks! We've got your message and will reply to ", email });
          setAwaitingEmail(false);
          setChips(["installments", "affiliates", "harjota", "pricing"]);
        } else {
          push({ who: "bot", text: "Thanks! Please include your email address too, so the team knows where to reply." });
        }
      });
      return;
    }

    // Backend hook: send q to the assistant API and render its reply
    const hit = MATCH.find(([re]) => re.test(q));
    if (hit) {
      answer(hit[1]);
      return;
    }
    typing(() => {
      push({ who: "bot", text: "I'm not sure about that one yet. Would you like to ask the team directly?" });
      setChips(["human", "installments", "affiliates", "harjota"]);
    });
  };

  return (
    <div className={`pvc${open ? " open" : ""}`}>
      <button
        className="pvc-launch"
        type="button"
        aria-label="Chat with PennyVault"
        aria-expanded={open}
        onClick={() => setOpenState(!open)}
      >
        <i className="fa-regular fa-comments pvc-i-open"></i>
        <i className="fa-regular fa-xmark pvc-i-close"></i>
        {!seen && <span className="pvc-dot"></span>}
      </button>

      <div className="pvc-panel" role="dialog" aria-label="PennyVault chat" hidden={!open}>
        <div className="pvc-head">
          <span className="pvc-avatar">
            <i className="fa-regular fa-vault"></i>
          </span>
          <div>
            <b>PennyVault</b>
            <span>
              <i className="pvc-online"></i>Usually replies in a few minutes
            </span>
          </div>
          <button className="pvc-x" type="button" aria-label="Close chat" onClick={() => setOpenState(false)}>
            <i className="fa-regular fa-xmark"></i>
          </button>
        </div>

        <div className="pvc-body" ref={bodyRef} aria-live="polite">
          {messages.map((m) => (
            <div key={m.id} className={`pvc-msg ${m.who}`}>
              {m.typing ? (
                <span className="pvc-typing">
                  <i></i>
                  <i></i>
                  <i></i>
                </span>
              ) : (
                <Fragment>
                  {m.text}
                  {m.email && (
                    <>
                      <b>{m.email}</b> soon.
                    </>
                  )}
                  {m.link && (
                    <Link className="pvc-link" href={m.link.href}>
                      {m.link.text} <i className="fa-regular fa-arrow-right"></i>
                    </Link>
                  )}
                </Fragment>
              )}
            </div>
          ))}
        </div>

        <div className="pvc-chips">
          {chips.map((k) => (
            <button key={k} type="button" onClick={() => pickChip(k)}>
              {TOPICS[k].label}
            </button>
          ))}
        </div>

        <form className="pvc-input" onSubmit={submit}>
          <input
            ref={inputRef}
            type="text"
            name="q"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={awaitingEmail ? "Your email and message..." : "Type your question..."}
            autoComplete="off"
            aria-label="Message"
          />
          <button type="submit" aria-label="Send">
            <i className="fa-regular fa-paper-plane-top"></i>
          </button>
        </form>
        <div className="pvc-foot">
          Powered by PennyVault &middot; <Link href="/contact">Other ways to reach us</Link>
        </div>
      </div>
    </div>
  );
}
