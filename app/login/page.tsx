"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  browserSupportsWebAuthn,
  startAuthentication,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

export default function LoginPage() {
  const router = useRouter();
  const [egn, setEgn] = useState("");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!browserSupportsWebAuthn()) {
      setErrorMessage(
        "This browser does not support WebAuthn Passkeys. Please use a modern browser."
      );
      return;
    }

    const cleanedEgn = egn.replace(/\D/g, "");
    if (cleanedEgn.length !== 10) {
      setErrorMessage("Please enter a valid 10-digit Bulgarian EGN.");
      return;
    }

    setIsLoading(true);
    try {
      setStatusMessage("Checking eligibility and preparing Passkey challenge...");
      const optionsRes = await fetch("/api/auth/login/options", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ egn: cleanedEgn }),
      });

      const optionsData = (await optionsRes.json()) as {
        authToken?: string;
        options?: PublicKeyCredentialRequestOptionsJSON;
        error?: string;
      };

      // Clear raw EGN from client memory immediately
      setEgn("");

      if (!optionsRes.ok || !optionsData.authToken || !optionsData.options) {
        setStatusMessage(null);
        setErrorMessage(
          optionsData.error ??
            "Unable to start Passkey login. Please verify your EGN is eligible and has an enrolled Passkey."
        );
        return;
      }

      setStatusMessage("Complete biometric verification on your device...");
      const assertionResponse = await startAuthentication({
        optionsJSON: optionsData.options,
      });

      setStatusMessage("Verifying cryptographic signature...");
      const verifyRes = await fetch("/api/auth/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          authToken: optionsData.authToken,
          response: assertionResponse,
        }),
      });

      const verifyData = (await verifyRes.json()) as {
        authenticated?: boolean;
        error?: string;
      };

      if (!verifyRes.ok || !verifyData.authenticated) {
        setStatusMessage(null);
        setErrorMessage(verifyData.error ?? "Passkey authentication failed.");
        return;
      }

      router.push("/vote");
      router.refresh();
    } catch (err) {
      setStatusMessage(null);
      const message =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Biometric verification was cancelled or timed out. Please try again."
          : "Authentication could not be completed. Please try again.";
      setErrorMessage(message);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center px-6 py-12">
      <div className="mb-6">
        <Link
          href="/"
          className="text-sm font-medium text-slate-600 transition hover:text-slate-900"
        >
          ← Back to Home
        </Link>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <p className="text-xs font-semibold uppercase tracking-widest text-sky-700">
          Biometric Voter Authentication
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Voter Login
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Enter your 10-digit Bulgarian EGN and confirm with your enrolled
          Passkey to begin a 15-minute authenticated voting session.
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {statusMessage && !errorMessage && (
          <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {statusMessage}
          </div>
        )}

        <form onSubmit={handleLogin} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="login-egn"
              className="block text-sm font-medium text-slate-800"
            >
              Bulgarian EGN (10 digits)
            </label>
            <input
              id="login-egn"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={10}
              value={egn}
              onChange={(e) =>
                setEgn(e.target.value.replace(/\D/g, "").slice(0, 10))
              }
              placeholder="e.g. 7803196250"
              required
              className="mt-1.5 block w-full rounded-xl border border-slate-300 px-4 py-3 font-mono text-base tracking-widest text-slate-900 outline-none transition focus:border-sky-600 focus:ring-2 focus:ring-sky-600/20"
            />
          </div>

          <button
            type="submit"
            disabled={isLoading || egn.length !== 10}
            className="w-full rounded-xl bg-sky-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isLoading ? "Authenticating..." : "Sign In with Passkey"}
          </button>
        </form>

        <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
          Haven&apos;t registered a Passkey yet?{" "}
          <Link
            href="/enroll"
            className="font-semibold text-emerald-700 hover:text-emerald-800 hover:underline"
          >
            Enroll Passkey
          </Link>
        </div>
      </div>
    </main>
  );
}
