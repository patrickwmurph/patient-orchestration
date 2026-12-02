'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Claims or releases each listed task individually, so per-task ownership and audit records are preserved. */
export function ClaimButton({ taskIds, action = 'claim', label = action === 'claim' ? 'Claim' : 'Release', testId = action }: { taskIds: string[]; action?: 'claim' | 'release'; label?: string; testId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        className="pagelink"
        data-testid={testId}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          for (const id of taskIds) {
            const res = await fetch(`/api/tasks/${id}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
            const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
            if (!j.ok) { setErr(j.error); break; }
          }
          setBusy(false);
          router.refresh();
        }}
      >
        {busy ? 'Working…' : label}
      </button>
      {err && <span className="err" role="alert">{err}</span>}
    </>
  );
}
