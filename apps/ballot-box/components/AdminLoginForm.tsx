"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function AdminLoginForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setIsLoading(true);

    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ password }),
      });

      const data = (await res.json()) as {
        authenticated?: boolean;
        error?: string;
      };

      setPassword("");

      if (!res.ok || !data.authenticated) {
        setErrorMessage(data.error ?? "Invalid password.");
        return;
      }

      router.refresh();
    } catch {
      setErrorMessage("Unable to reach the server. Try again.");
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6 py-12">
      <div className="rounded-2xl border border-[#E2E7EE] bg-white p-8">
        <h1 className="text-xl font-semibold tracking-tight text-[#111827]">
          Admin Sign In
        </h1>
        <p className="mt-1.5 text-sm text-[#5B6472]">
          Enter the admin password to continue.
        </p>

        {errorMessage && (
          <div
            role="alert"
            className="mt-5 rounded-lg border border-[#F5C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-sm text-[#B42318]"
          >
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label
              htmlFor="admin-password"
              className="block text-sm font-medium text-[#111827]"
            >
              Password
            </label>
            <input
              id="admin-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              className="mt-1.5 block w-full rounded-lg border border-[#E2E7EE] bg-white px-3.5 py-2.5 text-sm text-[#111827] outline-none transition focus:border-[#1D3E6A] focus:ring-2 focus:ring-[#1D3E6A]/15"
            />
          </div>

          <button
            type="submit"
            disabled={isLoading || password.length === 0}
            className="w-full rounded-lg bg-[#1D3E6A] px-4 py-2.5 text-sm font-medium text-white transition hover:bg-[#163154] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D3E6A] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isLoading ? "Signing in..." : "Sign In"}
          </button>
        </form>

        <div className="mt-6 text-center">
          <Link
            href="/results"
            className="text-sm font-medium text-[#5B6472] transition hover:text-[#1D3E6A]"
          >
            Back to Results
          </Link>
        </div>
      </div>
    </main>
  );
}
