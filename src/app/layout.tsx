import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';
import { currentActor } from '@/server/session';
import { RoleSwitcher } from '@/components/RoleSwitcher';
import { config } from '@/server/config';
import { can } from '@/lib/permissions';
import { dbStatus } from '@/server/queries';
import { simNow } from '@/server/services/sim-clock';

function operationalTime(): string | null {
  try {
    const s = dbStatus();
    return s.ok ? simNow(s.db) : null;
  } catch {
    return null;
  }
}

export const metadata: Metadata = { title: 'Northpoint referral workbench (mock)' };
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const actor = await currentActor();
  const opTime = operationalTime();
  return (
    <html lang="en">
      <body>
        <div className="synthetic">Synthetic interview mock — fictional data and rules ({config.policyVersion}, evaluated as of {config.asOfDate}). Not for clinical use, payer submission or patient contact. Epic is simulated.{opTime && <> Operational time (simulated): <strong data-testid="op-time">{opTime.replace('T', ' ')}</strong>.</>}</div>
        <header className="top">
          <strong>Northpoint · Stress-echo referral workbench</strong>
          <nav data-testid="main-nav">
            {can(actor.role, 'view.workflowDashboard') && <Link href="/">Workflow Dashboard</Link>}
            {can(actor.role, 'view.performanceDashboard') && <Link href="/performance">Operational Performance Dashboard</Link>}
            {can(actor.role, 'view.operations') && <Link href="/queues">Workqueues</Link>}
            {can(actor.role, 'view.technical') && <Link href="/integration" className="secondary">IT tools: Integration Hub</Link>}
          </nav>
          <RoleSwitcher role={actor.role} />
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
