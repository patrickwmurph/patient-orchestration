'use client';
import { useRouter } from 'next/navigation';
import { ROLES, ROLE_LABEL } from '@/lib/permissions';

export function RoleSwitcher({ role }: { role: string }) {
  const router = useRouter();
  return (
    <label className="role">
      Demo role:{' '}
      <select
        data-testid="role-select"
        value={role}
        onChange={async (e) => {
          await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: e.target.value }) });
          router.refresh();
        }}
      >
        {ROLES.map((v) => (
          <option key={v} value={v}>{ROLE_LABEL[v]}</option>
        ))}
      </select>
    </label>
  );
}
