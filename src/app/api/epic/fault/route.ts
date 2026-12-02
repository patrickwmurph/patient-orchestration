import { handle } from '@/server/api';
import { setFault, type Fault } from '@/server/epic/receiver';
import { requireCapability, audit } from '@/server/services/audit';
import { getDb } from '@/server/db';

export async function POST(req: Request) {
  return handle(({ actor, body }) => {
    requireCapability(actor, 'epic.operate', 'Fault injection');
    const f = String(body.fault) as Fault;
    if (!['none', 'fail_next', 'timeout_after_accept_next'].includes(f)) throw new Error('Unknown fault');
    setFault(f);
    audit(getDb(), { referralId: null, actor: actor.name, entityType: 'epic_receiver', entityId: 'mock', action: 'epic.fault_injection', after: { fault: f } });
    return { fault: f };
  }, req);
}
