"use client";

import { useState } from "react";
import Link from "next/link";
import {
  browserSupportsWebAuthn,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";

type EnrollStep = "EGN" | "OTP" | "PASSKEY" | "COMPLETE";

export default function EnrollPage() {
  const [step, setStep] = useState<EnrollStep>("EGN");
  const [egn, setEgn] = useState("");
  const [otp, setOtp] = useState("");
  const [enrollmentToken, setEnrollmentToken] = useState("");
  const [registrationToken, setRegistrationToken] = useState("");
  const [registrationOptions, setRegistrationOptions] =
    useState<PublicKeyCredentialCreationOptionsJSON | null>(null);

  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setInfoMessage(null);
    setDevOtp(null);

    const cleanedEgn = egn.replace(/\D/g, "");
    if (cleanedEgn.length !== 10) {
      setErrorMessage("Please enter a valid 10-digit Bulgarian EGN.");
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch("/api/auth/enroll/request-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ egn: cleanedEgn }),
      });

      const data = (await res.json()) as {
        message?: string;
        enrollmentToken?: string;
        devOtp?: string;
        error?: string;
      };

      // Clear raw EGN from client memory immediately after submission
      setEgn("");

      if (!res.ok) {
        setErrorMessage(data.error ?? "Unable to process enrollment request.");
        return;
      }

      setInfoMessage(
        data.message ??
          "If this EGN is eligible, a verification code has been sent."
      );
      if (data.enrollmentToken) {
        setEnrollmentToken(data.enrollmentToken);
      }
      if (data.devOtp) {
        setDevOtp(data.devOtp);
      }
      setStep("OTP");
    } catch {
      setErrorMessage("Network error while requesting verification code.");
    } finally {
      setIsLoading(false);
    }
  }

  async function triggerWebAuthnRegistration(
    token: string,
    options: PublicKeyCredentialCreationOptionsJSON
  ) {
    setErrorMessage(null);

    if (!browserSupportsWebAuthn()) {
      setErrorMessage(
        "This browser does not support WebAuthn Passkeys. Please use a modern browser."
      );
      return;
    }

    setIsLoading(true);
    try {
      const attestationResponse = await startRegistration({
        optionsJSON: options,
      });

      const verifyRes = await fetch("/api/auth/enroll/verify-passkey", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          registrationToken: token,
          response: attestationResponse,
        }),
      });

      const verifyData = (await verifyRes.json()) as {
        enrolled?: boolean;
        error?: string;
      };

      if (!verifyRes.ok || !verifyData.enrolled) {
        setErrorMessage(
          verifyData.error ?? "Passkey registration verification failed."
        );
        return;
      }

      setRegistrationToken("");
      setRegistrationOptions(null);
      setDevOtp(null);
      setStep("COMPLETE");
    } catch (err) {
      const message =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Biometric Passkey prompt was cancelled or timed out. Click the button below to try again."
          : err instanceof Error && err.name === "InvalidStateError"
            ? "A Passkey from this authenticator is already enrolled for your account."
            : "Passkey creation failed. Please try again.";
      setErrorMessage(message);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);

    const cleanedOtp = otp.replace(/\D/g, "");
    if (cleanedOtp.length !== 6) {
      setErrorMessage("Please enter the 6-digit verification code.");
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch("/api/auth/enroll/verify-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentToken,
          otp: cleanedOtp,
        }),
      });

      const data = (await res.json()) as {
        verified?: boolean;
        registrationToken?: string;
        options?: PublicKeyCredentialCreationOptionsJSON;
        error?: string;
      };

      if (!res.ok || !data.verified || !data.registrationToken || !data.options) {
        setErrorMessage(data.error ?? "Invalid or expired verification code.");
        return;
      }

      setOtp("");
      setDevOtp(null);
      setRegistrationToken(data.registrationToken);
      setRegistrationOptions(data.options);
      setStep("PASSKEY");
      setIsLoading(false);

      await triggerWebAuthnRegistration(data.registrationToken, data.options);
    } catch {
      setErrorMessage("Network error while verifying code.");
      setIsLoading(false);
    }
  }

  function handleRestart() {
    setStep("EGN");
    setEgn("");
    setOtp("");
    setEnrollmentToken("");
    setRegistrationToken("");
    setRegistrationOptions(null);
    setInfoMessage(null);
    setDevOtp(null);
    setErrorMessage(null);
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
        <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700">
          Passkey Enrollment
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Enroll Your Biometric Passkey
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Verify your voter eligibility with a one-time code, then register a
          device-bound FIDO2 / WebAuthn Passkey for passwordless voting.
        </p>

        {/* Step Indicator */}
        <ol className="mt-6 grid grid-cols-3 gap-2 text-center text-xs font-medium">
          <li
            className={`rounded-lg px-2 py-2 ${
              step === "EGN"
                ? "bg-emerald-700 text-white"
                : "bg-emerald-50 text-emerald-800"
            }`}
          >
            1. EGN Check
          </li>
          <li
            className={`rounded-lg px-2 py-2 ${
              step === "OTP"
                ? "bg-emerald-700 text-white"
                : step === "PASSKEY" || step === "COMPLETE"
                  ? "bg-emerald-50 text-emerald-800"
                  : "bg-slate-100 text-slate-500"
            }`}
          >
            2. Verify OTP
          </li>
          <li
            className={`rounded-lg px-2 py-2 ${
              step === "PASSKEY" || step === "COMPLETE"
                ? "bg-emerald-700 text-white"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            3. Save Passkey
          </li>
        </ol>

        {errorMessage && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {infoMessage && step === "OTP" && (
          <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {infoMessage}
          </div>
        )}

        {devOtp && step === "OTP" && (
          <div
            data-testid="dev-otp-banner"
            className="mt-4 rounded-xl border-2 border-dashed border-amber-400 bg-amber-50 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                  Dev Mode OTP Banner (Local Testing Only)
                </p>
                <p className="mt-1 text-xs text-amber-900">
                  No SMS/email provider is connected locally. Use this 6-digit
                  code (also printed in the server terminal):
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOtp(devOtp)}
                className="rounded-md bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-amber-800"
              >
                Auto-Fill Code
              </button>
            </div>
            <p className="mt-3 font-mono text-2xl font-bold tracking-[0.35em] text-amber-950">
              {devOtp}
            </p>
          </div>
        )}

        {step === "EGN" && (
          <form onSubmit={handleRequestOtp} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="enroll-egn"
                className="block text-sm font-medium text-slate-800"
              >
                Bulgarian EGN (10 digits)
              </label>
              <input
                id="enroll-egn"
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
                className="mt-1.5 block w-full rounded-xl border border-slate-300 px-4 py-3 font-mono text-base tracking-widest text-slate-900 outline-none transition focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                Your EGN is verified and hashed strictly in memory — never
                stored in plain text.
              </p>
            </div>

            <button
              type="submit"
              disabled={isLoading || egn.length !== 10}
              className="w-full rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? "Checking Eligibility..." : "Request Verification Code"}
            </button>
          </form>
        )}

        {step === "OTP" && (
          <form onSubmit={handleVerifyOtp} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="enroll-otp"
                className="block text-sm font-medium text-slate-800"
              >
                6-Digit Verification Code
              </label>
              <input
                id="enroll-otp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={otp}
                onChange={(e) =>
                  setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))
                }
                placeholder="000000"
                required
                className="mt-1.5 block w-full rounded-xl border border-slate-300 px-4 py-3 font-mono text-lg tracking-[0.4em] text-slate-900 outline-none transition focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20"
              />
            </div>

            <div className="flex gap-3">
              <button
                type="submit"
                disabled={isLoading || otp.length !== 6}
                className="flex-1 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoading ? "Verifying Code..." : "Verify Code & Create Passkey"}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                disabled={isLoading}
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Start Over
              </button>
            </div>
          </form>
        )}

        {step === "PASSKEY" && (
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              Verification code accepted. Follow your device&apos;s biometric or
              security key prompt to register your Passkey.
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                disabled={isLoading || !registrationOptions}
                onClick={() => {
                  if (registrationToken && registrationOptions) {
                    void triggerWebAuthnRegistration(
                      registrationToken,
                      registrationOptions
                    );
                  }
                }}
                className="flex-1 rounded-xl bg-emerald-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoading
                  ? "Waiting for Biometric Passkey..."
                  : "Retry Passkey Prompt"}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                disabled={isLoading}
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {step === "COMPLETE" && (
          <div className="mt-6 space-y-5">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5">
              <h2 className="text-base font-semibold text-emerald-950">
                Passkey Enrolled Successfully
              </h2>
              <p className="mt-1 text-sm text-emerald-800">
                Your biometric Passkey has been cryptographically verified and
                saved. You can now authenticate on the Voter Login page.
              </p>
            </div>

            <div className="flex flex-wrap gap-3">
              <Link
                href="/login"
                className="flex-1 rounded-xl bg-sky-700 px-4 py-3 text-center text-sm font-semibold text-white transition hover:bg-sky-800"
              >
                Proceed to Voter Login →
              </Link>
              <Link
                href="/"
                className="rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                Home
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
