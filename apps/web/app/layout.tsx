import type { Metadata, Viewport } from 'next';
import { ConfigGate } from '@/components/ConfigGate';
import './globals.css';

export const metadata: Metadata = {
  title: 'ViralLens Docs: chat with your documents',
  description: 'Ask questions about your own PDFs and get answers with page-level citations.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <ConfigGate>{children}</ConfigGate>
      </body>
    </html>
  );
}
