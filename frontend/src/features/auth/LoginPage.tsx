import { useEffect, useRef, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Loading } from "../../components/Loading";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { Brand } from "../../components/Brand";
import { APP_NAME } from "../../lib/app";
import { safeNext } from "../../lib/safeNext";
import { useAuth, type LoginResult } from "./AuthProvider";

export const LOGIN_MESSAGES = {
  invalid: "Wrong username or password. If you've tried several times, wait 15 minutes.",
  error: "Couldn't connect. Check your internet connection and try again.",
  expired: "Your session ended. Please sign in again.",
} as const;

function messageFor(result: Extract<LoginResult, { ok: false }>): string {
  if (result.kind === "rate_limited") {
    return result.retryAfter === undefined
      ? "Too many attempts. Try again in a moment."
      : `Too many attempts. Try again in ${result.retryAfter} seconds.`;
  }
  return LOGIN_MESSAGES[result.kind];
}

export function LoginPage() {
  useEffect(() => {
    document.title = `Sign in · ${APP_NAME}`;
  }, []);
  const { state, expired, login } = useAuth();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  if (state.status === "loading") return <Loading label="Checking your session" />;
  if (state.status === "authenticated") return <Navigate to={next} replace />;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSubmitting(true);
    setError(null);
    const result = await login(String(form.get("username") ?? ""), String(form.get("password") ?? ""));
    setSubmitting(false);
    if (!result.ok) setError(messageFor(result));
  }

  return (
    <main id="main" className="mx-auto flex min-h-screen max-w-login flex-col justify-center gap-6 px-4 py-10">
      <div className="flex justify-center">
        <Brand />
      </div>
      <form onSubmit={onSubmit} className="rounded-lg border border-line bg-surface p-6 shadow-card" noValidate>
        <h1 className="text-title">Sign in</h1>
        {expired && !error && <p className="mt-2 text-ink-muted">{LOGIN_MESSAGES.expired}</p>}
        {error && (
          <p ref={errorRef} tabIndex={-1} role="alert" className="mt-4 rounded-md bg-danger-soft px-4 py-3 text-danger">
            {error}
          </p>
        )}
        <div className="mt-5 space-y-4">
          <Field label="Username" name="username" autoComplete="username" required autoFocus={!error} />
          <Field label="Password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <Button type="submit" className="mt-6 w-full" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </main>
  );
}
