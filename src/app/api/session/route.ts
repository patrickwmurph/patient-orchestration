import { NextResponse } from 'next/server';
import { ROLES } from '@/server/services/audit';

export async function POST(req: Request) {
  const { role } = (await req.json()) as { role: string };
  if (!ROLES.includes(role as never)) return NextResponse.json({ ok: false, error: 'Unknown role' }, { status: 400 });
  const res = NextResponse.json({ ok: true });
  res.cookies.set('npw_role', role, { httpOnly: true, sameSite: 'lax', path: '/' });
  return res;
}
