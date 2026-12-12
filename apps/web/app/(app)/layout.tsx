'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import { RequireAuth, useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

function NavLink({ href, children }: { href: string; children: ReactNode }) {
  const active = usePathname().startsWith(href);
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`rounded-md px-3 py-1.5 text-sm font-medium ${active ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
    >
      {children}
    </Link>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  return (
    <RequireAuth>
      <div className="flex h-dvh flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
          <div className="flex items-center gap-4">
            <Link href="/documents" className="hidden sm:block">
              <Logo />
            </Link>
            <nav className="flex gap-1" aria-label="Main">
              <NavLink href="/documents">Documents</NavLink>
              <NavLink href="/chat">Chat</NavLink>
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden max-w-[14rem] truncate text-sm text-slate-500 md:inline">{session?.user.email}</span>
            <button
              onClick={() => supabase().auth.signOut()}
              className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100"
            >
              Sign out
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1">{children}</div>
      </div>
    </RequireAuth>
  );
}
