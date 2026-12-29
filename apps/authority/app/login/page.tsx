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
  const [isCardLocked, setIsCardLocked] = useState(false);

  const [pin1, setPin1] = useState("");
  const [puk, setPuk] = useState("");
  const [newPin1, setNewPin1] = useState("");
  const [newPin2, setNewPin2] = useState("");

  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    const cards = loadStoredCards();
    setStoredCards(cards);
    if (cards.length >= 1) {
      setSelectedCard(cards[0]);
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("locked") === "1") {
      setIsCardLocked(true);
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
    setIsCardLocked(false);
    setMode("PIN1");
  }

  function handleRemoveCard(cardNumber: string) {
    const nextCards = removeStoredCard(cardNumber);
    setStoredCards(nextCards);
    if (selectedCard?.cardNumber === cardNumber) {
      setSelectedCard(nextCards[0] ?? null);
      setIsCardLocked(false);
      setMode("PIN1");
    }
  }

  async function handleImportEidFile(e: React.ChangeEvent<HTMLInputElement>) {
    setErrorMessage(null);
    setSuccessMessage(null);

    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = parseEidCardFile(text);
      const updated = saveStoredCard(parsed);
      setStoredCards(updated);
      setSelectedCard(parsed);
      setIsCardLocked(false);
      setMode("PIN1");
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to read the selected .eid file."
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
      setErrorMessage("Tap a saved card or choose an .eid file first.");
      return;
    }

    const cleanedPin1 = pin1.replace(/\D/g, "");
    if (cleanedPin1.length !== 4) {
      setErrorMessage("Enter your 4-digit PIN1.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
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
        setIsCardLocked(true);
        setMode("PUK_UNLOCK");
        setErrorMessage(
          challengeData.error ?? "This card is locked. Unlock it with your PUK."
        );
        return;
      }

      if (
        !challengeRes.ok ||
        !challengeData.challengeToken ||
        !challengeData.challenge
      ) {
        setErrorMessage(challengeData.error ?? "Unable to start sign in.");
        return;
      }

      const signature = await signChallengeWithCardKey(
        selectedCard.authPrivateKey,
        challengeData.challenge
      );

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
        error?: string;
      };

      setPin1("");

      if (verifyRes.status === 423 || verifyData.locked) {
        setIsCardLocked(true);
        setMode("PUK_UNLOCK");
        setErrorMessage(
          verifyData.error ??
            "This card is locked after 3 failed attempts. Unlock it with your PUK."
        );
        return;
      }

      if (!verifyRes.ok || !verifyData.authenticated) {
        setErrorMessage(verifyData.error ?? "Incorrect PIN1. Try again.");
        return;
      }

      router.push("/vote");
      router.refresh();
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Unable to sign in right now. Try again."
      );
    } finally {
      setIsLoading(false);
    }
  }

  async function handlePukUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCard) {
      setErrorMessage("Tap or choose the locked card first.");
      return;
    }

    const cleanedPuk = puk.replace(/\D/g, "");
    const cleanedNewPin1 = newPin1.replace(/\D/g, "");
    const cleanedNewPin2 = newPin2.replace(/\D/g, "");

    if (cleanedPuk.length !== 8) {
      setErrorMessage("Enter your 8-digit PUK.");
      return;
    }
    if (cleanedNewPin1.length !== 4) {
      setErrorMessage("New PIN1 must be 4 digits.");
      return;
    }
    if (cleanedNewPin2.length !== 5) {
      setErrorMessage("New PIN2 must be 5 digits.");
      return;
    }

    setErrorMessage(null);
    setSuccessMessage(null);
    setIsLoading(true);

    try {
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
        setErrorMessage(challengeData.error ?? "Unable to start card unlock.");
        return;
      }

      const signature = await signChallengeWithCardKey(
        selectedCard.authPrivateKey,
        challengeData.challenge
      );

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
        setErrorMessage(unlockData.error ?? "Unable to unlock card.");
        return;
      }

      setIsCardLocked(false);
      setMode("PIN1");
      setSuccessMessage("Card unlocked. Sign in with your new PIN1.");
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to unlock card."
      );
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 py-12">
      <div className="mb-6 flex items-center justify-between">
        <Link
          href="/"
          className="text-sm font-medium text-[#5B6472] transition hover:text-[#111827]"
        >
          Back
        </Link>
        <Link
          href="/enroll"
          className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
        >
          Enroll Card
        </Link>
      </div>

      <div className="rounded-2xl border border-[#E2E7EE] bg-white p-8">
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
          Sign In
        </h1>
        <p className="mt-1.5 text-sm text-[#5B6472]">
          Tap your Virtual ID Card and enter PIN1.
        </p>

        {/* 1. Prominent Tap Virtual ID Card Area */}
        <section className="mt-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-[#111827]">
              Virtual ID Card
            </span>
            <label className="cursor-pointer rounded-md border border-[#E2E7EE] bg-white px-2.5 py-1 text-xs font-medium text-[#1D3E6A] transition hover:bg-[#EDF2F8] hover:border-[#C7D6EA]">
              Choose .eid File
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
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="mt-3 flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-[#C7D6EA] bg-[#EDF2F8]/60 px-5 py-8 text-center transition hover:bg-[#EDF2F8]"
            >
              <svg
                className="h-7 w-7 text-[#1D3E6A]"
                fill="none"
                viewBox="0 0 24 24"
                strokeWidth={1.6}
                stroke="currentColor"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path strokeLinecap="round" d="M7 10h4M7 14h6" />
              </svg>
              <span className="mt-2.5 text-sm font-medium text-[#111827]">
                Tap Virtual ID Card
              </span>
              <span className="mt-0.5 text-xs text-[#5B6472]">
                Choose your .eid file from this device
              </span>
            </button>
          ) : (
            <div className="mt-3 space-y-2.5">
              {storedCards.map((card) => {
                const isActive = selectedCard?.cardNumber === card.cardNumber;
                return (
                  <div
                    key={card.cardNumber}
                    className={`rounded-xl border p-4 transition ${
                      isActive
                        ? "border-[#1D3E6A] bg-[#EDF2F8]"
                        : "border-[#E2E7EE] bg-white hover:border-[#C7D6EA]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => handleSelectCard(card)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-sm font-semibold tabular-nums text-[#111827]">
                            {card.cardNumber}
                          </span>
                          {isActive && (
                            <span className="rounded-full bg-[#1D3E6A] px-2 py-0.5 text-[11px] font-medium text-white">
                              Ready
                            </span>
                          )}
                        </div>
                        <p className="mt-1 truncate text-sm text-[#5B6472]">
                          {card.holderName}
                        </p>
                      </button>

                      {!isActive ? (
                        <button
                          type="button"
                          onClick={() => handleSelectCard(card)}
                          className="shrink-0 rounded-md border border-[#E2E7EE] bg-white px-2.5 py-1 text-xs font-medium text-[#1D3E6A] transition hover:bg-[#F6F7F9]"
                        >
                          Tap Card
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleRemoveCard(card.cardNumber)}
                          className="shrink-0 text-xs text-[#5B6472] transition hover:text-[#B42318]"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {errorMessage && (
          <div
            role="alert"
            className="mt-5 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]"
          >
            {errorMessage}
          </div>
        )}

        {successMessage && (
          <div className="mt-5 rounded-lg border border-[#BBE0CE] bg-[#ECF6F1] px-4 py-3 text-sm text-[#1E6B4B]">
            {successMessage}
          </div>
        )}

        {/* 2. PIN1 Sign In */}
        {mode === "PIN1" && (
          <form onSubmit={handlePin1Login} className="mt-6 space-y-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="login-pin1"
                  className="block text-sm font-medium text-[#111827]"
                >
                  PIN1
                </label>
                {isCardLocked && selectedCard && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode("PUK_UNLOCK");
                      setErrorMessage(null);
                      setSuccessMessage(null);
                    }}
                    className="text-xs font-medium text-[#B42318] underline underline-offset-2 hover:opacity-80"
                  >
                    Unlock with PUK
                  </button>
                )}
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
                placeholder="4 digits"
                required
                disabled={!selectedCard || isLoading}
                className="mt-2 block w-full rounded-lg border border-[#E2E7EE] bg-white px-4 py-3 font-mono text-lg tracking-[0.4em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15 disabled:bg-[#F6F7F9] disabled:text-[#9CA3AF]"
              />
            </div>

            <button
              type="submit"
              disabled={!selectedCard || isLoading || pin1.length !== 4}
              className="w-full rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Signing in..." : "Sign In"}
            </button>
          </form>
        )}

        {/* 3. PUK Unlock (shown when locked) */}
        {selectedCard && mode === "PUK_UNLOCK" && (
          <form onSubmit={handlePukUnlock} className="mt-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#111827]">
                Unlock with PUK
              </h2>
              <button
                type="button"
                onClick={() => {
                  setMode("PIN1");
                  setErrorMessage(null);
                }}
                className="text-xs font-medium text-[#5B6472] hover:text-[#111827]"
              >
                Back to Sign In
              </button>
            </div>

            <div>
              <label
                htmlFor="unlock-puk"
                className="block text-sm font-medium text-[#111827]"
              >
                PUK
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
                placeholder="8 digits"
                required
                className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-4 py-2.5 font-mono text-base tracking-[0.25em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="unlock-new-pin1"
                  className="block text-sm font-medium text-[#111827]"
                >
                  New PIN1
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
                  placeholder="4 digits"
                  required
                  className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3 py-2.5 font-mono text-base tracking-[0.3em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
                />
              </div>

              <div>
                <label
                  htmlFor="unlock-new-pin2"
                  className="block text-sm font-medium text-[#111827]"
                >
                  New PIN2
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
                  placeholder="5 digits"
                  required
                  className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3 py-2.5 font-mono text-base tracking-[0.3em] tabular-nums text-[#111827] outline-none transition placeholder:font-sans placeholder:text-sm placeholder:tracking-normal placeholder:text-[#9CA3AF] focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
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
              className="w-full rounded-lg bg-[#1D3E6A] px-4 py-3 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isLoading ? "Unlocking..." : "Unlock Card"}
            </button>
          </form>
        )}

        <p className="mt-6 text-center text-sm text-[#5B6472]">
          Need a card?{" "}
          <Link
            href="/enroll"
            className="font-medium text-[#1D3E6A] hover:underline"
          >
            Enroll
          </Link>
        </p>
      </div>
    </main>
  );
}
