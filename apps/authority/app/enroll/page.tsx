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

type SecretKey = "pin1" | "pin2" | "puk";

export default function EnrollPage() {
  const [step, setStep] = useState<EnrollStep>("EGN");
  const [egn, setEgn] = useState("");
  const [otp, setOtp] = useState("");
  const [enrollmentToken, setEnrollmentToken] = useState("");
  const [issuedResult, setIssuedResult] = useState<IssuedCardSecrets | null>(
    null
  );

  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<SecretKey | null>(null);

  async function handleRequestOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setDevOtp(null);

    const cleanedEgn = egn.replace(/\D/g, "");
    if (cleanedEgn.length !== 10) {
      setErrorMessage("Enter a valid 10-digit EGN.");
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
        setErrorMessage(data.error ?? "Unable to request a verification code.");
        return;
      }

      if (data.enrollmentToken) {
        setEnrollmentToken(data.enrollmentToken);
      }
      if (data.devOtp) {
        setDevOtp(data.devOtp);
      }
      setStep("OTP");
    } catch {
      setErrorMessage("Unable to reach the server. Try again.");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleVerifyOtpAndIssueCard(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);

    const cleanedOtp = otp.replace(/\D/g, "");
    if (cleanedOtp.length !== 6) {
      setErrorMessage("Enter the 6-digit verification code.");
      return;
    }

    setIsLoading(true);
    try {
      const keyPairs = await generateVirtualCardKeyPairs();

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
        setErrorMessage(data.error ?? "Invalid or expired verification code.");
        return;
      }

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
          : "Unable to create your Virtual ID Card. Try again."
      );
    } finally {
      setIsLoading(false);
    }
  }

  function handleDownloadCard() {
    if (!issuedResult) return;
    downloadEidCardFile(issuedResult.card);
    setDownloaded(true);
  }

  async function handleCopySecret(key: SecretKey, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  }

  function handleRestart() {
    setStep("EGN");
    setEgn("");
    setOtp("");
    setEnrollmentToken("");
    setIssuedResult(null);
    setDevOtp(null);
    setErrorMessage(null);
    setDownloaded(false);
    setCopiedKey(null);
  }

  const steps: { id: EnrollStep; label: string }[] = [
    { id: "EGN", label: "Identity" },
    { id: "OTP", label: "Verify" },
    { id: "ISSUED", label: "Card Ready" },
  ];

  const activeStepIndex = steps.findIndex((s) => s.id === step);

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-12">
      <div className="mb-6 flex items-center justify-between">
        <Link
          href="/"
          className="text-sm font-medium text-[#5B6472] transition hover:text-[#111827]"
        >
          Back
        </Link>
        <Link
          href="/login"
          className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
        >
          Sign In
        </Link>
      </div>

      <div className="rounded-2xl border border-[#E2E7EE] bg-white p-8">
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
          Enroll Virtual ID Card
        </h1>
        <p className="mt-1.5 text-sm text-[#5B6472]">
          {step === "EGN" &&
            "Enter your 10-digit EGN to receive a verification code."}
          {step === "OTP" &&
            "Enter the 6-digit verification code to create your card."}
          {step === "ISSUED" &&
            "Your card is saved to this browser. Save your PINs and PUK below."}
        </p>

        <ol className="mt-6 grid grid-cols-3 gap-2">
          {steps.map((item, idx) => {
            const isCurrent = idx === activeStepIndex;
            const isDone = idx < activeStepIndex;
            return (
              <li key={item.id} className="space-y-1.5">
                <div
                  className={`h-1 rounded-full ${
                    isCurrent || isDone ? "bg-[#1D3E6A]" : "bg-[#E2E7EE]"
                  }`}
                />
                <span
                  className={`block text-xs font-medium ${
                    isCurrent ? "text-[#111827]" : "text-[#5B6472]"
                  }`}
                >
                  {idx + 1}. {item.label}
                </span>
              </li>
            );
          })}
        </ol>

        {errorMessage && (
          <div
            role="alert"
            className="mt-6 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]"
          >
            {errorMessage}
          </div>
        )}

        {step === "EGN" && (
          <form onSubmit={handleRequestOtp} className="mt-6 space-y-5">
            <div>
              <label
                htmlFor="enroll-egn"
                className="block text-sm font-medium text-[#111827]"
              >
                National ID Number (EGN)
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
                placeholder="10 digits"
                required
                className="mt-2 block w-full rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 font-mono text-base tracking-[0.2em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading || egn.length !== 10}
              className="w-full rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Checking..." : "Send Verification Code"}
            </button>
          </form>
        )}

        {step === "OTP" && (
          <div className="mt-6 space-y-5">
            {devOtp && (
              <div
                data-testid="dev-otp-banner"
                className="rounded-xl border border-[#C7D6EA] bg-[#EDF2F8] p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-[#1D3E6A]">
                      Prototype Verification Code
                    </p>
                    <p className="mt-1 font-mono text-2xl font-semibold tracking-[0.28em] tabular-nums text-[#111827]">
                      {devOtp}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOtp(devOtp)}
                    className="rounded-lg border border-[#C7D6EA] bg-white px-3 py-1.5 text-xs font-medium text-[#1D3E6A] transition hover:bg-[#F6F7F9]"
                  >
                    Fill code
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleVerifyOtpAndIssueCard} className="space-y-5">
              <div>
                <label
                  htmlFor="enroll-otp"
                  className="block text-sm font-medium text-[#111827]"
                >
                  Verification Code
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
                  placeholder="6 digits"
                  required
                  className="mt-2 block w-full rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 font-mono text-lg tracking-[0.35em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                />
              </div>

              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={isLoading || otp.length !== 6}
                  className="flex-1 rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isLoading ? "Creating card..." : "Verify Code"}
                </button>
                <button
                  type="button"
                  onClick={handleRestart}
                  disabled={isLoading}
                  className="rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 text-sm font-medium text-[#5B6472] transition hover:bg-[#F6F7F9] hover:text-[#111827]"
                >
                  Start Over
                </button>
              </div>
            </form>
          </div>
        )}

        {step === "ISSUED" && issuedResult && (
          <div className="mt-6 space-y-6">
            {/* Visual Virtual ID Card */}
            <div className="rounded-xl bg-[#1D3E6A] p-6 text-white">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-white/70">
                    Virtual ID Card
                  </p>
                  <p className="mt-1 truncate text-lg font-semibold">
                    {issuedResult.card.holderName}
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-xs font-medium text-white">
                  Saved to browser
                </span>
              </div>

              <div className="mt-8 flex flex-wrap items-end justify-between gap-3 border-t border-white/15 pt-4">
                <div>
                  <p className="text-xs text-white/70">Card number</p>
                  <p className="mt-0.5 font-mono text-lg font-semibold tracking-wider tabular-nums">
                    {issuedResult.card.cardNumber}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadCard}
                  className="rounded-lg bg-white px-3.5 py-2 text-xs font-medium text-[#1D3E6A] transition hover:bg-[#EDF2F8]"
                >
                  {downloaded ? "Downloaded .eid" : "Download .eid"}
                </button>
              </div>
            </div>

            {/* PIN1, PIN2, PUK side-by-side with copy buttons */}
            <div data-testid="pin-envelope" className="space-y-2.5">
              <p className="text-sm font-medium text-[#111827]">
                Save your codes now. They are shown only once.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {(
                  [
                    {
                      key: "pin1" as const,
                      label: "PIN1",
                      hint: "Sign in",
                      value: issuedResult.pin1,
                    },
                    {
                      key: "pin2" as const,
                      label: "PIN2",
                      hint: "Cast vote",
                      value: issuedResult.pin2,
                    },
                    {
                      key: "puk" as const,
                      label: "PUK",
                      hint: "Unlock card",
                      value: issuedResult.puk,
                    },
                  ] as const
                ).map((item) => (
                  <div
                    key={item.key}
                    className="flex flex-col justify-between rounded-xl border border-[#E2E7EE] bg-[#F6F7F9] p-3.5"
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="text-xs font-semibold text-[#111827]">
                          {item.label}
                        </span>
                        <span className="text-xs text-[#5B6472]">
                          {item.hint}
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-lg font-semibold tracking-wider tabular-nums text-[#111827] select-all">
                        {item.value}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopySecret(item.key, item.value)}
                      className="mt-3 w-full rounded-md border border-[#E2E7EE] bg-white px-2.5 py-1.5 text-xs font-medium text-[#111827] transition hover:bg-[#EDF2F8] hover:border-[#C7D6EA]"
                    >
                      {copiedKey === item.key ? "Copied" : "Copy"}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <Link
              href="/login"
              className="flex w-full items-center justify-center rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A]"
            >
              Sign In
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}
