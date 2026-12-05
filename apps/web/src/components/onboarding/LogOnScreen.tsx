"use client";

import { useLoginWithEmail } from "@privy-io/react-auth";
import { useId, useRef, useState, type FormEvent } from "react";
import { SquareButton } from "@/components/retro/Button";
import { LogOnBrand, LogOnShell } from "@/components/retro/LogOnShell";
import { NewUserAvatar, NoteAvatar, UserTile } from "@/components/retro/Tile";
import { maskEmail, type LastUser } from "@/lib/last-user";

type Step = "email" | "code";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Privy errors carry `privyErrorCode`; turn the common ones into plain words. */
function describeLoginError(error: unknown): string {
  const code = (error as { privyErrorCode?: string } | null)?.privyErrorCode;
  if (code === "invalid_credentials")
    return "That code didn't work. Check it, or send a new one.";
  if (code === "too_many_requests")
    return "Too many tries. Wait a minute, then send a new code.";
  if (code === "disallowed_plus_email") return "Addresses with a + aren't allowed. Use another email.";
  if (code === "invalid_data") return "That doesn't look like a valid email address.";
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong. Try again.";
}

export function LogOnScreen({
  lastUser,
  onForgetUser,
}: {
  lastUser: LastUser | null;
  onForgetUser: () => void;
}) {
  const returning = lastUser !== null;
  const [expanded, setExpanded] = useState(false);
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showHint, setShowHint] = useState(false);
  const { sendCode, loginWithCode, state } = useLoginWithEmail();
  // Set synchronously so auto-submit on the 6th digit and Enter can't both fire.
  const codeInFlight = useRef(false);

  const sending = state.status === "sending-code";
  const submitting = state.status === "submitting-code";
  const panelId = useId();
  const emailId = useId();
  const codeId = useId();
  const msgId = useId();

  async function send(to: string, resend = false) {
    setError(null);
    setNotice(null);
    try {
      await sendCode({ email: to });
      setSentTo(to);
      setCode("");
      setStep("code");
      if (resend) setNotice(`New code sent to ${maskEmail(to)}.`);
    } catch (e) {
      setError(describeLoginError(e));
    }
  }

  async function submitCode(value: string) {
    if (!/^\d{6}$/.test(value) || submitting || codeInFlight.current) return;
    codeInFlight.current = true;
    setError(null);
    setNotice(null);
    try {
      await loginWithCode({ code: value });
      // Privy flips `authenticated`; the parent moves on to the next screen.
    } catch (e) {
      setError(describeLoginError(e));
      setCode("");
    } finally {
      codeInFlight.current = false;
    }
  }

  function selectTile() {
    if (expanded) return;
    setExpanded(true);
    setError(null);
    if (lastUser) {
      // Returning user: go straight to the code box. If sending fails, the
      // error shows there and "?" sends it again, instead of a blank email form.
      setSentTo(lastUser.email);
      setStep("code");
      void send(lastUser.email);
    } else {
      setStep("email");
    }
  }

  function onEmailSubmit(event: FormEvent) {
    event.preventDefault();
    const value = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(value)) {
      setError("Type a full email address, like you@example.com.");
      return;
    }
    void send(value);
  }

  function onCodeSubmit(event: FormEvent) {
    event.preventDefault();
    void submitCode(code);
  }

  function switchEmail() {
    setError(null);
    setNotice(null);
    setCode("");
    setStep("email");
    if (returning) {
      onForgetUser();
      setExpanded(true);
    }
  }

  const status =
    error ?? notice ?? (sending ? "Sending your code…" : submitting ? "Signing you in…" : null);

  const panel = (
    <div className="flex flex-col gap-2">
      {step === "email" ? (
        <form onSubmit={onEmailSubmit} className="flex flex-col gap-2" noValidate>
          <label htmlFor={emailId} className="text-base">
            Type your email address
          </label>
          <div className="flex items-center gap-2">
            <input
              id={emailId}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoFocus
              placeholder="you@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setError(null);
              }}
              disabled={sending}
              aria-describedby={msgId}
              aria-invalid={error ? true : undefined}
              className="rt-input w-full max-w-[280px] text-xl"
            />
            <SquareButton type="submit" icon="arrowRight" label="Send code" disabled={sending || !email.trim()} />
            <SquareButton
              icon="question"
              tone="blue"
              label="Why email?"
              aria-expanded={showHint}
              onClick={() => setShowHint((v) => !v)}
            />
          </div>
          {showHint ? (
            <p className="m-0 max-w-sm text-base leading-5">
              No password. We email you a one-time code, and that email is how you sign back in.
            </p>
          ) : null}
        </form>
      ) : (
        <form onSubmit={onCodeSubmit} className="flex flex-col gap-2">
          <label htmlFor={codeId} className="text-base leading-5">
            Type the 6-digit code we emailed to {maskEmail(sentTo)}
          </label>
          <div className="flex items-center gap-2">
            <input
              id={codeId}
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              pattern="\d{6}"
              maxLength={6}
              placeholder="••••••"
              value={code}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, "").slice(0, 6);
                setCode(digits);
                setError(null);
                if (digits.length === 6) void submitCode(digits);
              }}
              disabled={submitting}
              aria-describedby={msgId}
              aria-invalid={error ? true : undefined}
              className="rt-input w-[180px] tracking-[0.4em]"
            />
            <SquareButton type="submit" icon="arrowRight" label="Sign in" disabled={submitting || code.length !== 6} />
            <SquareButton
              icon="question"
              tone="blue"
              label="Didn't get it? Send a new code"
              disabled={sending}
              onClick={() => void send(sentTo, true)}
            />
          </div>
          <button
            type="button"
            onClick={switchEmail}
            className="self-start bg-transparent p-0 text-base text-white underline underline-offset-4"
          >
            {returning ? "Not you? Use a different email" : "Use a different email"}
          </button>
        </form>
      )}
      <p id={msgId} aria-live="polite" className="m-0 min-h-7">
        {status ? (
          <span className={`rt-pill ${error ? "text-bad-ink" : "text-ink"}`}>{status}</span>
        ) : null}
      </p>
    </div>
  );

  return (
    <LogOnShell
      left={<LogOnBrand prompt={returning ? "To begin, click your user name" : "To begin, click New user"} />}
      right={
        lastUser ? (
          <UserTile
            picture={<NoteAvatar label={lastUser.name.split(".")[0]} />}
            name={lastUser.name}
            sub={expanded ? null : `Signed in before as ${maskEmail(lastUser.email)}`}
            expanded={expanded}
            onSelect={selectTile}
            controlsId={panelId}
          >
            {panel}
          </UserTile>
        ) : (
          <UserTile
            picture={<NewUserAvatar />}
            name="New user"
            sub={expanded ? (step === "email" ? "Step 1 of 2: your email" : "Step 2 of 2: your code") : "Sign up with your email. It takes a minute."}
            expanded={expanded}
            onSelect={selectTile}
            controlsId={panelId}
          >
            {panel}
          </UserTile>
        )
      }
      bottomRight="After you sign in, JobHook sets up your account and your ENS name for you. No seed phrase, no gas. Ethereum Sepolia testnet."
    />
  );
}
