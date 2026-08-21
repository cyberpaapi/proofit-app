import React, { createContext, useContext, useEffect, useState } from "react";
import { Cloud, Eye, EyeOff, Loader2, LockKeyhole, ServerCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getCloudStatus,
  loginCloudSession,
  logoutCloudSession,
  type CloudStatus,
} from "@/lib/cloud-workspace";

interface CloudContextValue extends CloudStatus {
  signOut: () => Promise<void>;
}

const CloudContext = createContext<CloudContextValue>({
  available: false,
  enabled: false,
  authenticated: false,
  signOut: async () => undefined,
});

export const useCloud = () => useContext(CloudContext);

export function CloudGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<CloudStatus | null>(null);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void getCloudStatus(true).then(setStatus);
  }, []);

  const signOut = async () => {
    await logoutCloudSession();
    setPassword("");
    setStatus(await getCloudStatus(true));
  };

  if (!status) {
    return (
      <div className="min-h-dvh grid place-items-center bg-slate-950 text-white">
        <div className="flex items-center gap-3 text-sm font-medium">
          <Loader2 className="size-5 animate-spin text-orange-400" /> Opening ProofIT workspace…
        </div>
      </div>
    );
  }

  if (!status.available) {
    return (
      <CloudContext.Provider value={{ ...status, signOut }}>
        {children}
      </CloudContext.Provider>
    );
  }

  if (!status.enabled) {
    return (
      <div className="min-h-dvh grid place-items-center bg-slate-950 px-6 text-white">
        <div className="w-full max-w-lg rounded-3xl border border-white/10 bg-slate-900 p-8 shadow-2xl">
          <div className="mb-6 grid size-12 place-items-center rounded-2xl bg-amber-400/10 text-amber-300">
            <ServerCog className="size-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Cloud setup is incomplete</h1>
          <p className="mt-3 text-sm leading-6 text-slate-300">
            Connect a private Vercel Blob store, then add APP_PASSWORD_HASH and SESSION_SECRET to the project environment variables. Redeploy after saving them.
          </p>
          <p className="mt-5 rounded-xl bg-white/5 px-4 py-3 text-xs leading-5 text-slate-400">
            Run <code className="text-slate-200">npm run setup:secrets</code> locally to generate the two values safely.
          </p>
        </div>
      </div>
    );
  }

  if (!status.authenticated) {
    const submit = async (event: React.FormEvent) => {
      event.preventDefault();
      setIsSubmitting(true);
      setError("");
      try {
        setStatus(await loginCloudSession(password));
      } catch (loginError: any) {
        setError(loginError?.message || "Unable to sign in.");
      } finally {
        setIsSubmitting(false);
      }
    };

    return (
      <main className="min-h-dvh grid place-items-center bg-[radial-gradient(circle_at_top_left,_#9a3412,_#020617_58%)] px-6 py-10 text-white">
        <form onSubmit={submit} className="w-full max-w-md rounded-3xl border border-white/10 bg-slate-950/80 p-8 shadow-2xl backdrop-blur">
          <div className="mb-8 flex items-center gap-3">
            <div className="grid size-11 place-items-center rounded-2xl bg-orange-600 text-white shadow-lg shadow-orange-500/20">
              <Cloud className="size-5" />
            </div>
            <div>
              <p className="text-xl font-bold tracking-tight">ProofIT AI</p>
              <p className="text-xs text-slate-400">Private report workspace</p>
            </div>
          </div>
          <div className="mb-6 grid size-12 place-items-center rounded-2xl bg-orange-400/10 text-orange-300">
            <LockKeyhole className="size-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Welcome back</h1>
          <p className="mt-2 text-sm leading-6 text-slate-400">Enter the workspace password to access reports and documents.</p>
          <label htmlFor="workspace-password" className="mt-7 block text-sm font-medium text-slate-200">Workspace password</label>
          <div className="relative mt-2">
            <Input
              id="workspace-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              className="h-12 border-white/10 bg-white/5 pr-12 text-base text-white placeholder:text-slate-600 focus-visible:ring-orange-400"
              placeholder="Enter password"
              required
              autoFocus
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              className="absolute right-1 top-1 grid size-10 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-white/5 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
              aria-label={showPassword ? "Hide password" : "Show password"}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
          <Button type="submit" disabled={isSubmitting || !password} className="mt-6 h-12 w-full bg-orange-700 text-base hover:bg-orange-800">
            {isSubmitting ? <Loader2 className="mr-2 size-4 animate-spin" /> : <LockKeyhole className="mr-2 size-4" />}
            {isSubmitting ? "Signing in…" : "Open workspace"}
          </Button>
        </form>
      </main>
    );
  }

  return (
    <CloudContext.Provider value={{ ...status, signOut }}>
      {children}
    </CloudContext.Provider>
  );
}
