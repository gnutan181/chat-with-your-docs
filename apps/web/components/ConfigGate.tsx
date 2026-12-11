'use client';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/lib/auth';
import { missingEnv } from '@/lib/env';

/** Fails loudly (and helpfully) when the frontend is deployed without its configuration. */
export function ConfigGate({ children }: { children: ReactNode }) {
  const missing = missingEnv();
  if (missing.length > 0) {
    return (
      <main className="mx-auto max-w-lg p-8">
        <h1 className="text-lg font-semibold">Configuration missing</h1>
        <p className="mt-2 text-sm text-slate-600">Set these environment variables and rebuild the frontend:</p>
        <ul className="mt-3 list-disc pl-5 font-mono text-sm">
          {missing.map((m) => (
            <li key={m}>{m}</li>
          ))}
        </ul>
      </main>
    );
  }
  return <AuthProvider>{children}</AuthProvider>;
}
