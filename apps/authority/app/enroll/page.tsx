"use client";

import { useState } from "react";
import Link from "next/link";
import {
  VIRTUAL_CARD_ISSUER,
  downloadEidCardFile,
  generateVirtualCardKeyPairs,
  saveStoredCard,
  type VirtualIdCardFile,
} from "@/lib/client-eid";

type EnrollStep = "EGN" | "OTP" | "ISSUED";

interface IssuedCardSecrets {
  card: VirtualIdCardFile;
  pin1: string;
  pin2: string;
  puk: string;
}

export default function EnrollPage() {
  const [step, setStep] = useState<EnrollStep>("EGN");
  const [egn, setEgn] = useState("");
  const [otp, setOtp] = useState("");
  const [enrollmentToken, setEnrollmentToken] = useState("");
  const [issuedResult, setIssuedResult] = useState<IssuedCardSecrets | null>(
    null
  );

  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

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

      // Clear raw EGN from client memory immediately after submission (Invariant #2)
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

  async function handleVerifyOtpAndIssueCard(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const cleanedOtp = otp.replace(/\D/g, "");
    if (cleanedOtp.length !== 6) {
      setErrorMessage("Please enter the 6-digit verification code.");
      return;
    }

    setIsLoading(true);
    try {
      setStatusMessage(
        "Generating ECDSA P-256 authentication & signing keypairs in your browser..."
      );
      const keyPairs = await generateVirtualCardKeyPairs();

      setStatusMessage(
        "Verifying OTP and registering your Virtual Smart Card public keys..."
      );
      const res = await fetch("/api/auth/enroll/issue-card", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enrollmentToken,
          otp: cleanedOtp,
          authPublicKey: keyPairs.authPublicKey,
          signPublicKey: keyPairs.signPublicKey,
        }),
      });

      const data = (await res.json()) as {
        issued?: boolean;
        cardNumber?: string;
        holderName?: string;
        issuedAt?: string;
        pin1?: string;
        pin2?: string;
        puk?: string;
        error?: string;
      };

      if (
        !res.ok ||
        !data.issued ||
        !data.cardNumber ||
        !data.holderName ||
        !data.pin1 ||
        !data.pin2 ||
        !data.puk
      ) {
        setErrorMessage(
          data.error ?? "Invalid or expired verification code."
        );
        return;
      }

      // Build .eid card JSON containing ONLY card metadata + ECDSA P-256 keypairs
      // (NEVER raw EGN, PIN1, PIN2, or PUK)
      const card: VirtualIdCardFile = {
        version: 1,
        issuer: VIRTUAL_CARD_ISSUER,
        cardNumber: data.cardNumber,
        holderName: data.holderName,
        issuedAt: data.issuedAt ?? new Date().toISOString(),
        authPublicKey: keyPairs.authPublicKey,
        authPrivateKey: keyPairs.authPrivateKey,
        signPublicKey: keyPairs.signPublicKey,
        signPrivateKey: keyPairs.signPrivateKey,
      };

      saveStoredCard(card);

      setOtp("");
      setDevOtp(null);
      setEnrollmentToken("");
      setDownloaded(false);
      setIssuedResult({
        card,
        pin1: data.pin1,
        pin2: data.pin2,
        puk: data.puk,
      });
      setStep("ISSUED");
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network or Web Crypto error while issuing Virtual ID Card."
      );
    } finally {
      setIsLoading(false);
      setStatusMessage(null);
    }
  }

  function handleDownloadCard() {
    if (!issuedResult) return;
    downloadEidCardFile(issuedResult.card);
    setDownloaded(true);
  }

  function handleRestart() {
    setStep("EGN");
    setEgn("");
    setOtp("");
    setEnrollmentToken("");
    setIssuedResult(null);
    setInfoMessage(null);
    setDevOtp(null);
    setErrorMessage(null);
    setStatusMessage(null);
    setDownloaded(false);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center px-6 py-12">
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
          Virtual Smart Card Issuance
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Issue Your Bulgarian Virtual ID Card
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Verify your voter eligibility with a one-time code to generate an
          Estonian-style Virtual Smart Card with independent ECDSA P-256
          authentication (PIN1) and signing (PIN2) keypairs.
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
                : step === "ISSUED"
                  ? "bg-emerald-50 text-emerald-800"
                  : "bg-slate-100 text-slate-500"
            }`}
          >
            2. Verify OTP
          </li>
          <li
            className={`rounded-lg px-2 py-2 ${
              step === "ISSUED"
                ? "bg-emerald-700 text-white"
                : "bg-slate-100 text-slate-500"
            }`}
          >
            3. Card &amp; PINs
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

        {statusMessage && (
          <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {statusMessage}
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
                Your EGN is validated for checksum and 18+ age strictly in
                memory, hashed with salted SHA-256, and never persisted in plain
                text.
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
          <form onSubmit={handleVerifyOtpAndIssueCard} className="mt-6 space-y-4">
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
                {isLoading
                  ? "Generating Smart Card..."
                  : "Verify Code & Issue Virtual Card"}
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

        {step === "ISSUED" && issuedResult && (
          <div className="mt-6 space-y-6">
            {/* Visual Bulgarian Smart Card */}
            <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-slate-900 via-emerald-950 to-slate-900 p-6 text-white shadow-lg">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald-300">
                    Republic of Bulgaria • Virtual eID
                  </p>
                  <p className="mt-1 text-lg font-bold tracking-tight">
                    {issuedResult.card.holderName}
                  </p>
                </div>
                <div className="flex h-10 w-13 items-center justify-center rounded-lg border border-amber-300/60 bg-amber-400/20 font-mono text-[10px] font-bold text-amber-200">
                  CHIP
                </div>
              </div>

              <div className="mt-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-[10px] uppercase tracking-widest text-slate-400">
                    Card Number
                  </p>
                  <p className="mt-0.5 font-mono text-xl font-bold tracking-wider text-white">
                    {issuedResult.card.cardNumber}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] uppercase tracking-widest text-slate-400">
                    Key Suite
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-emerald-300">
                    ECDSA P-256 (Auth + Sign)
                  </p>
                </div>
              </div>
            </div>

            {/* One-Time PIN Envelope */}
            <div
              data-testid="pin-envelope"
              className="rounded-xl border-2 border-amber-300 bg-amber-50 p-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-bold uppercase tracking-wide text-amber-950">
                  One-Time Security Envelope — Save These Codes Now
                </h2>
                <span className="rounded-full bg-amber-200 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                  Shown Once
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-amber-900">
                Only salted SHA-256 hashes are stored on the server, and these
                codes are <strong>NOT</strong> saved in your browser or `.eid`
                card file. Write them down before leaving this page.
              </p>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-amber-200 bg-white p-3.5 text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    PIN1 (Login)
                  </p>
                  <p className="mt-1 font-mono text-2xl font-bold tracking-[0.25em] text-slate-900 select-all">
                    {issuedResult.pin1}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">4 digits</p>
                </div>

                <div className="rounded-xl border border-amber-200 bg-white p-3.5 text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    PIN2 (Vote Sign)
                  </p>
                  <p className="mt-1 font-mono text-2xl font-bold tracking-[0.2em] text-slate-900 select-all">
                    {issuedResult.pin2}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">5 digits</p>
                </div>

                <div className="rounded-xl border border-amber-200 bg-white p-3.5 text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    PUK (Unlock)
                  </p>
                  <p className="mt-1 font-mono text-xl font-bold tracking-[0.12em] text-slate-900 select-all">
                    {issuedResult.puk}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">8 digits</p>
                </div>
              </div>
            </div>

            {/* Browser Save Confirmation + Download Button */}
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              Your Virtual ID Card (
              <span className="font-mono font-semibold">
                {issuedResult.card.cardNumber}
              </span>
              ) has been automatically saved to this browser&apos;s storage. Download
              a backup <span className="font-mono">.eid</span> file to use it on
              another device or after clearing browser data.
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleDownloadCard}
                className="flex-1 rounded-xl border border-emerald-700 bg-white px-4 py-3 text-sm font-semibold text-emerald-800 transition hover:bg-emerald-50"
              >
                {downloaded
                  ? `Downloaded ${issuedResult.card.cardNumber}.eid ✓`
                  : `Download Virtual Card (${issuedResult.card.cardNumber}.eid)`}
              </button>
              <Link
                href="/login"
                className="flex-1 rounded-xl bg-sky-700 px-4 py-3 text-center text-sm font-semibold text-white transition hover:bg-sky-800"
              >
                Proceed to Card Tap Login →
              </Link>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
