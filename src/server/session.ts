import { cookies } from 'next/headers';
import type { Actor } from './services/audit';
import { redirect } from 'next/navigation';
import { can, DEMO_ACTORS, landingPath, ROLES, type Capability, type Role } from '../lib/permissions';

/** Demo roles only (no production auth). Server-side role checks use this actor. */

export async function currentActor(): Promise<Actor> {
  const c = await cookies();
  const r = c.get('npw_role')?.value as Role | undefined;
  const role: Role = r && ROLES.includes(r) ? r : 'intake';
  return { role, name: DEMO_ACTORS[role] };
}

/** Server-side page guard: a role without the capability is sent to its own landing page. */
export async function requirePage(capability: Capability): Promise<Actor> {
  const actor = await currentActor();
  if (!can(actor.role, capability)) redirect(landingPath(actor.role));
  return actor;
}
