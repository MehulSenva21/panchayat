import { type PrismaService } from './prisma.service';

export type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

export interface ActorContext {
  actorId: string;
  requestId?: string;
}

/**
 * Runs `work` in one transaction with `app.actor_id` / `app.request_id` set for its duration, so
 * database audit triggers (role and permission changes, department reclassification) record who
 * made the change and in which request.
 */
export async function withActor<T>(
  prisma: PrismaService,
  actor: ActorContext,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.actor_id', ${actor.actorId}, true),
                              set_config('app.request_id', ${actor.requestId ?? ''}, true)`;
    return work(tx);
  });
}
