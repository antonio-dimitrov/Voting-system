"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  loadStoredCards,
  parseEidCardFile,
  removeStoredCard,
  saveStoredCard,
  signChallengeWithCardKey,
  type VirtualIdCardFile,
} from "@/lib/client-eid";

type AuthMode = "PIN1" | "PUK_UNLOCK";

export default function LoginPage() {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [storedCards, setStoredCards] = useState<VirtualIdCardFile[]>([]);
  const [selectedCard, setSelectedCard] = useState<VirtualIdCardFile | null>(
    null
  );
  const [mode, setMode] = useState<AuthMode>("PIN1");

  // PIN1 login inputs
  const [pin1, setPin1] = useState("");

  // PUK unlock inputs
  const [puk, setPuk] = useState("");
  const [newPin1, setNewPin1] = useState("");
  const [newPin2, setNewPin2] = useState("");

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    const cards = loadStoredCards();
    setStoredCards(cards);
    if (cards.length === 1) {
      setSelectedCard(cards[0]);
    }
  }, []);

  function handleSelectCard(card: VirtualIdCardFile) {
    setSelectedCard(card);
    setPin1("");
    setPuk("");
    setNewPin1("");
    setNewPin2("");
    setErrorMessage(null);
    setSuccessMessage(null);
    setMode("PIN1");
  }

  function handleRemoveCard(cardNumber: string) {
    const nextCards = removeStoredCard(cardNumber);
    setStoredCards(nextCards);
    if (selectedCard?.cardNumber === cardNumber) {
      setSelectedCard(nextCards[0] ?? null);
    }
  }

  async function handleImportEidFile(e: React.ChangeEvent<HTMLInputElement>) {
    setErrorMessage(null);
    setSuccessMessage(null);

    const file = e.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      const text = await file.text();
      const parsed = parseEidCardFile(text);
      const updated = saveStoredCard(parsed);
      setStoredCards(updated);
      setSelectedCard(parsed);
      setMode("PIN1");
      setSuccessMessage(
        `Loaded Virtual ID Card ${parsed.cardNumber} (${parsed.holderName}).`
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to read the selected .eid Virtual ID Card file."
      );
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handlePin1Login(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard) {
      setErrorMessage("Please tap a stored Virtual ID Card or import a .eid file.");
      return;
    }

    const cleanedPin1 = pin1.replace(/\D/g, "");
    if (cleanedPin1.length !== 4) {
      setErrorMessage("Please enter your 4-digit PIN1.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
      setStatusMessage("Requesting authentication challenge from server...");
      const challengeRes = await fetch("/api/auth/login/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cardNumber: selectedCard.cardNumber,
          purpose: "login",
        }),
      });

      const challengeData = (await challengeRes.json()) as {
        challengeToken?: string;
        challenge?: string;
        locked?: boolean;
        error?: string;
      };

      if (challengeRes.status === 423 || challengeData.locked) {
        setPin1("");
        setMode("PUK_UNLOCK");
        setErrorMessage(
          challengeData.error ??
            "This Virtual ID Card is locked. Enter your 8-digit PUK to unlock it."
        );
        return;
      }

      if (
        !challengeRes.ok ||
        !challengeData.challengeToken ||
        !challengeData.challenge
      ) {
        setErrorMessage(
          challengeData.error ?? "Unable to initialize Smart Card login."
        );
        return;
      }

      setStatusMessage(
        "Signing challenge locally with your Virtual ID Card ECDSA auth key..."
      );
      const signature = await signChallengeWithCardKey(
        selectedCard.authPrivateKey,
        challengeData.challenge
      );

      setStatusMessage("Verifying ECDSA auth signature and PIN1...");
      const verifyRes = await fetch("/api/auth/login/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          challengeToken: challengeData.challengeToken,
          cardNumber: selectedCard.cardNumber,
          signature,
          pin1: cleanedPin1,
        }),
      });

      const verifyData = (await verifyRes.json()) as {
        authenticated?: boolean;
        locked?: boolean;
        remainingAttempts?: number;
        error?: string;
      };

      // Clear PIN1 immediately from client memory
      setPin1("");

      if (verifyRes.status === 423 || verifyData.locked) {
        setMode("PUK_UNLOCK");
        setErrorMessage(
          verifyData.error ??
            "Virtual ID Card locked after 3 failed PIN1 attempts. Enter your 8-digit PUK to unlock."
        );
        return;
      }

      if (!verifyRes.ok || !verifyData.authenticated) {
        setErrorMessage(
          verifyData.error ?? "Virtual ID Card authentication failed."
        );
        return;
      }

      router.push("/vote");
      router.refresh();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Authentication could not be completed. Please try again."
      );
    } finally {
      setIsLoading(false);
      setStatusMessage(null);
    }
  }

  async function handlePukUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard) {
      setErrorMessage("Please tap or import the locked Virtual ID Card first.");
      return;
    }

    const cleanedPuk = puk.replace(/\D/g, "");
    const cleanedNewPin1 = newPin1.replace(/\D/g, "");
    const cleanedNewPin2 = newPin2.replace(/\D/g, "");

    if (cleanedPuk.length !== 8) {
      setErrorMessage("Please enter your 8-digit PUK code.");
      return;
    }
    if (cleanedNewPin1.length !== 4) {
      setErrorMessage("New PIN1 must be exactly 4 digits.");
      return;
    }
    if (cleanedNewPin2.length !== 5) {
      setErrorMessage("New PIN2 must be exactly 5 digits.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
      setStatusMessage("Requesting PUK unlock challenge...");
      const challengeRes = await fetch("/api/auth/login/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cardNumber: selectedCard.cardNumber,
          purpose: "unlock",
        }),
      });

      const challengeData = (await challengeRes.json()) as {
        challengeToken?: string;
        challenge?: string;
        error?: string;
      };

      if (
        !challengeRes.ok ||
        !challengeData.challengeToken ||
        !challengeData.challenge
      ) {
        setErrorMessage(
          challengeData.error ?? "Unable to initialize PUK unlock."
        );
        return;
      }

      setStatusMessage("Signing unlock proof with your Virtual ID Card...");
      const signature = await signChallengeWithCardKey(
        selectedCard.authPrivateKey,
        challengeData.challenge
      );

      setStatusMessage("Verifying 8-digit PUK and setting new PIN1 & PIN2...");
      const unlockRes = await fetch("/api/auth/card/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeToken: challengeData.challengeToken,
          cardNumber: selectedCard.cardNumber,
          signature,
          puk: cleanedPuk,
          newPin1: cleanedNewPin1,
          newPin2: cleanedNewPin2,
        }),
      });

      const unlockData = (await unlockRes.json()) as {
        unlocked?: boolean;
        message?: string;
        error?: string;
      };

      setPuk("");
      setNewPin1("");
      setNewPin2("");

      if (!unlockRes.ok || !unlockData.unlocked) {
        setErrorMessage(unlockData.error ?? "PUK unlock failed.");
        return;
      }

      setMode("PIN1");
      setSuccessMessage(
        unlockData.message ??
          "Card unlocked! Sign in below with your new 4-digit PIN1."
      );
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network or cryptographic error while unlocking card."
      );
    } finally {
      setIsLoading(false);
      setStatusMessage(null);
    }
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
        <p className="text-xs font-semibold uppercase tracking-widest text-sky-700">
          Simulated Estonian Smart Card Authentication
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Tap Virtual ID Card &amp; Enter PIN1
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Select a Virtual ID Card stored in this browser or import your{" "}
          <span className="font-mono">.eid</span> card file, then authenticate
          with your 4-digit PIN1 to begin a 15-minute voting session.
        </p>

        {/* Step 1: Tap / Load Virtual ID Card */}
        <section className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">
              1. Tap / Load Virtual ID Card
            </h2>
            <label className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100">
              Import .eid File
              <input
                ref={fileInputRef}
                type="file"
                accept=".eid,.json,application/json"
                onChange={handleImportEidFile}
                className="hidden"
              />
            </label>
          </div>

          {storedCards.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-center">
              <p className="text-sm font-medium text-slate-700">
                No Virtual ID Card detected in this browser.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Import a downloaded <span className="font-mono">.eid</span> card
                file above, or{" "}
                <Link
                  href="/enroll"
                  className="font-semibold text-emerald-700 hover:underline"
                >
                  issue a new Virtual ID Card
                </Link>
                .
              </p>
            </div>
          ) : (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {storedCards.map((card) => {
                const isActive = selectedCard?.cardNumber === card.cardNumber;
                return (
                  <div
                    key={card.cardNumber}
                    className={`relative rounded-xl border p-4 transition ${
                      isActive
                        ? "border-sky-600 bg-sky-50/70 ring-2 ring-sky-600/20"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectCard(card)}
                      className="w-full text-left"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-300">
                          {card.cardNumber}
                        </span>
                        {isActive && (
                          <span className="text-[11px] font-bold text-sky-700">
                            Tapped ✓
                          </span>
                        )}
                      </div>
                      <p className="mt-2 truncate text-sm font-semibold text-slate-900">
                        {card.holderName}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        ECDSA P-256 Auth &amp; Sign Card
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveCard(card.cardNumber)}
                      title="Remove card from this browser"
                      className="mt-2 text-[11px] font-medium text-slate-400 hover:text-red-600"
                    >
                      Remove from browser
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {errorMessage && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
          >
            {errorMessage}
          </div>
        )}

        {successMessage && (
          <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            {successMessage}
          </div>
        )}

        {statusMessage && (
          <div className="mt-5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
            {statusMessage}
          </div>
        )}

        {/* Step 2A: PIN1 Login Form */}
        {selectedCard && mode === "PIN1" && (
          <form onSubmit={handlePin1Login} className="mt-6 space-y-4 border-t border-slate-100 pt-5">
            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="login-pin1"
                  className="block text-sm font-semibold text-slate-800"
                >
                  2. Enter 4-Digit PIN1 for{" "}
                  <span className="font-mono text-sky-800">
                    {selectedCard.cardNumber}
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setMode("PUK_UNLOCK");
                    setErrorMessage(null);
                    setSuccessMessage(null);
                  }}
                  className="text-xs font-medium text-amber-700 hover:underline"
                >
                  Unlock Card with PUK
                </button>
              </div>
              <input
                id="login-pin1"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={4}
                value={pin1}
                onChange={(e) =>
                  setPin1(e.target.value.replace(/\D/g, "").slice(0, 4))
                }
                placeholder="••••"
                required
                className="mt-1.5 block w-full rounded-xl border border-slate-300 px-4 py-3 font-mono text-xl tracking-[0.5em] text-slate-900 outline-none transition focus:border-sky-600 focus:ring-2 focus:ring-sky-600/20"
              />
              <p className="mt-1.5 text-xs text-slate-500">
                3 consecutive wrong PIN1 attempts lock the Virtual ID Card and
                require your 8-digit PUK to unlock.
              </p>
            </div>

            <button
              type="submit"
              disabled={isLoading || pin1.length !== 4}
              className="w-full rounded-xl bg-sky-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading
                ? "Verifying Card & PIN1..."
                : "Sign In with Virtual ID Card"}
            </button>
          </form>
        )}

        {/* Step 2B: PUK Unlock Form */}
        {selectedCard && mode === "PUK_UNLOCK" && (
          <form
            onSubmit={handlePukUnlock}
            className="mt-6 space-y-4 rounded-xl border border-amber-200 bg-amber-50/70 p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-amber-950">
                  Unlock Virtual ID Card with PUK
                </h2>
                <p className="mt-0.5 text-xs text-amber-900">
                  Card{" "}
                  <span className="font-mono font-semibold">
                    {selectedCard.cardNumber}
                  </span>{" "}
                  — enter your 8-digit PUK and choose new PIN1 and PIN2 codes.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMode("PIN1");
                  setErrorMessage(null);
                }}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                Back to PIN1
              </button>
            </div>

            <div>
              <label
                htmlFor="unlock-puk"
                className="block text-xs font-semibold text-slate-800"
              >
                8-Digit PUK Code
              </label>
              <input
                id="unlock-puk"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                value={puk}
                onChange={(e) =>
                  setPuk(e.target.value.replace(/\D/g, "").slice(0, 8))
                }
                placeholder="••••••••"
                required
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-base tracking-[0.35em] text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="unlock-new-pin1"
                  className="block text-xs font-semibold text-slate-800"
                >
                  New 4-Digit PIN1 (Login)
                </label>
                <input
                  id="unlock-new-pin1"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  value={newPin1}
                  onChange={(e) =>
                    setNewPin1(e.target.value.replace(/\D/g, "").slice(0, 4))
                  }
                  placeholder="••••"
                  required
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-base tracking-[0.4em] text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                />
              </div>

              <div>
                <label
                  htmlFor="unlock-new-pin2"
                  className="block text-xs font-semibold text-slate-800"
                >
                  New 5-Digit PIN2 (Ballot Sign)
                </label>
                <input
                  id="unlock-new-pin2"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={5}
                  value={newPin2}
                  onChange={(e) =>
                    setNewPin2(e.target.value.replace(/\D/g, "").slice(0, 5))
                  }
                  placeholder="•••••"
                  required
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-base tracking-[0.35em] text-slate-900 outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/20"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={
                isLoading ||
                puk.length !== 8 ||
                newPin1.length !== 4 ||
                newPin2.length !== 5
              }
              className="w-full rounded-xl bg-amber-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? "Unlocking Card..." : "Unlock Card & Save New PINs"}
            </button>
          </form>
        )}

        <div className="mt-6 border-t border-slate-100 pt-5 text-center text-sm text-slate-600">
          Need a Virtual ID Card?{" "}
          <Link
            href="/enroll"
            className="font-semibold text-emerald-700 hover:text-emerald-800 hover:underline"
          >
            Issue Virtual ID Card
          </Link>
        </div>
      </div>
    </main>
  );
}
