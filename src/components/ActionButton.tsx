'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** POST to an API route; show errors; refresh server data on success. */
export function ActionButton({ url, body, label, confirm, testId, className }: { url: string; body?: unknown; label: string; confirm?: string; testId?: string; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="action">
      <button
        className={className ?? 'btn'}
        data-testid={testId}
        disabled={busy}
        onClick={async () => {
          if (confirm && !window.confirm(confirm)) return;
          setBusy(true);
          setErr(null);
          const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
          const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
          setBusy(false);
          if (!j.ok) setErr(j.error);
          else {
            if (j.result?.diff) sessionStorage.setItem('npw-last-diff', JSON.stringify(j.result.diff));
            router.refresh();
          }
        }}
      >
        {busy ? 'Working…' : label}
      </button>
      {err && <span className="err" role="alert">{err}</span>}
    </span>
  );
}
