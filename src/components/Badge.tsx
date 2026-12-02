import { stateLabel } from '@/lib/labels';
import { STATE_TONE } from './labels';

export function Badge({ v, label, tone }: { v: string | null | undefined; label?: string; tone?: 'good' | 'warn' | 'bad' | 'info' | 'muted' }) {
  const t = tone ?? STATE_TONE[v ?? ''] ?? 'muted';
  return <span className={`badge ${t}`} data-state={v ?? ''}>{label ?? stateLabel(v)}</span>;
}
