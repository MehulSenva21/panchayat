import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type ContentStatus, type VerificationAction } from '../../generated/prisma/enums';
import { withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import {
  type Collection,
  delegateOf,
  type EntryRow,
  snapshotHash,
  specOf,
  toApi,
  transitionInvalid,
} from './collections';
import { FinanceAccessService } from './finance-access.service';
import { FinanceVerificationPolicy } from './verification-policy';

export type WorkflowAction = 'submit' | 'verify' | 'approve' | 'reject' | 'post' | 'publish' | 'unpublish';

interface Transition {
  /** Route permission (also checked against the Panchayat scope). */
  permission: string;
  from: ContentStatus[];
  to: ContentStatus;
  action: VerificationAction;
  publication?: 'PUBLISHED' | 'UNPUBLISHED';
}

const TRANSITIONS: Record<WorkflowAction, Transition> = {
  submit: { permission: 'finance.create', from: ['DRAFT'], to: 'SUBMITTED', action: 'SUBMITTED' },
  verify: { permission: 'content.verify', from: ['SUBMITTED'], to: 'VERIFIED', action: 'VERIFIED' },
  approve: {
    permission: 'finance.approve',
    from: ['SUBMITTED', 'VERIFIED'],
    to: 'APPROVED',
    action: 'APPROVED',
  },
  reject: {
    permission: 'finance.approve',
    from: ['SUBMITTED', 'VERIFIED', 'APPROVED'],
    to: 'DRAFT',
    action: 'REJECTED',
  },
  post: { permission: 'finance.post', from: ['APPROVED'], to: 'POSTED', action: 'POSTED' },
  publish: {
    permission: 'finance.publish',
    from: ['POSTED'],
    to: 'POSTED',
    action: 'PUBLISHED',
    publication: 'PUBLISHED',
  },
  unpublish: {
    permission: 'finance.publish',
    from: ['POSTED'],
    to: 'POSTED',
    action: 'UNPUBLISHED',
    publication: 'UNPUBLISHED',
  },
};

/** Permissions each action needs (route decorators list the first; the service checks all, scoped). */
export function workflowPermissions(collection: Collection, action: WorkflowAction): string[] {
  const spec = specOf(collection);
  const t = TRANSITIONS[action];
  if (action === 'submit') return [spec.createPermission];
  if (action === 'post' && spec.postPermission) return [t.permission, spec.postPermission];
  return [t.permission];
}

/**
 * D1 posting workflow, shared by every finance record type:
 *   DRAFT -> SUBMITTED -> [VERIFIED] -> APPROVED -> POSTED; reject returns to DRAFT; publish / unpublish only POSTED.
 * The database enforces the money rules at posting (D5, D10, sanctions, closed years) and separation of duties;
 * the service checks scope, fund-account limits (D7) and the transition, and records each step.
 */
@Injectable()
export class FinanceWorkflowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: FinanceAccessService,
    private readonly verification: FinanceVerificationPolicy,
  ) {}

  async transition(
    actor: Principal,
    permissions: EffectivePermissions,
    collection: string,
    id: string,
    action: WorkflowAction,
    comment: string | undefined,
    meta: RequestMeta,
  ): Promise<unknown> {
    const spec = specOf(collection);
    let t = TRANSITIONS[action];
    const row = await this.load(spec.collection, id);

    const needed = workflowPermissions(spec.collection, action);
    let place = await this.access.assertPanchayat(permissions, needed[0], row.gramPanchayatId);
    for (const extra of needed.slice(1))
      place = await this.access.assertPanchayat(permissions, extra, row.gramPanchayatId);
    await this.access.assertAccounts(
      actor.userId,
      permissions,
      needed[0],
      place,
      spec.accountFields.map((f) => row[f] as string | null),
    );

    // Verification is optional in Release 1; a state rule can require it (FinanceVerificationPolicy).
    if (action === 'approve' && (await this.verification.requiresVerification(place))) {
      t = { ...t, from: ['VERIFIED'] };
    }
    this.assertState(spec.label, row, action, t);
    if (action === 'approve' || action === 'verify')
      await this.assertNotSubmitter(spec.table, id, actor.userId);

    const now = new Date();
    const data: Record<string, unknown> = t.publication
      ? { publicationStatus: t.publication, publishedAt: t.publication === 'PUBLISHED' ? now : null }
      : { postingStatus: t.to, ...(t.to === 'POSTED' ? { postedAt: now, postedById: actor.userId } : {}) };
    const where: Record<string, unknown> = {
      id,
      postingStatus: { in: t.from },
      ...(t.publication
        ? { publicationStatus: t.publication === 'PUBLISHED' ? 'UNPUBLISHED' : 'PUBLISHED' }
        : {}),
    };
    const role = this.access.actorRole(permissions, needed[0], place);

    const updated = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      async (tx) => {
        const delegate = delegateOf(tx, spec.collection);
        // Conditional update: a concurrent transition (e.g. a second "post" of the same entry) matches no row.
        const { count } = await delegate.updateMany({ where, data });
        if (count === 0) {
          const current = await delegate.findUnique({ where: { id } });
          throw this.stateError(spec.label, current ?? row, action, t);
        }
        const after = (await delegate.findUnique({ where: { id } })) as EntryRow;
        await tx.verificationRecord.create({
          data: {
            entityType: spec.table,
            entityId: id,
            gramPanchayatId: row.gramPanchayatId,
            action: t.action,
            fromStatus: row.postingStatus,
            toStatus: t.to,
            actorId: actor.userId,
            actorRole: role.role,
            actorScopeLevel: role.level,
            comment: comment ?? null,
            snapshotHash: snapshotHash(after),
            requestId: meta.requestId?.slice(0, 64) ?? null,
          },
        });
        return after;
      },
    );
    return toApi(updated);
  }

  private async load(collection: Collection, id: string): Promise<EntryRow> {
    const spec = specOf(collection);
    const row = await delegateOf(this.prisma, collection).findUnique({ where: { id } });
    if (!row || (spec.softDelete && row.deletedAt)) throw AppException.notFound(spec.label);
    return row;
  }

  private assertState(label: string, row: EntryRow, action: WorkflowAction, t: Transition): void {
    const okStatus = t.from.includes(row.postingStatus);
    const okPublication = !t.publication || row.publicationStatus !== t.publication;
    if (!okStatus || !okPublication) throw this.stateError(label, row, action, t);
  }

  private stateError(label: string, row: EntryRow, action: WorkflowAction, t: Transition): AppException {
    const details = {
      postingStatus: row.postingStatus,
      publicationStatus: row.publicationStatus,
      allowedFrom: t.from,
    };
    if (action === 'post' && row.postingStatus === 'POSTED') {
      return new AppException(
        HttpStatus.CONFLICT,
        ErrorCode.ENTRY_ALREADY_POSTED,
        `${label} is already posted (duplicate posting refused)`,
        details,
      );
    }
    if (t.publication && row.postingStatus === 'POSTED') {
      return transitionInvalid(
        `${label} is already ${t.publication === 'PUBLISHED' ? 'published' : 'unpublished'}`,
        details,
      );
    }
    if (t.publication)
      return transitionInvalid(`Only a posted ${label.toLowerCase()} can be ${action}ed`, details);
    return transitionInvalid(
      `${label} cannot be ${action === 'submit' ? 'submitted' : `${action}d`} from ${row.postingStatus}`,
      details,
    );
  }

  private async assertNotSubmitter(entityType: string, entityId: string, userId: string): Promise<void> {
    const submitted = await this.prisma.verificationRecord.findFirst({
      where: { entityType, entityId, action: 'SUBMITTED' },
      orderBy: { id: 'desc' },
      select: { actorId: true },
    });
    if (submitted?.actorId === userId) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.SELF_APPROVAL_NOT_ALLOWED,
        'The person who submitted an entry cannot verify or approve it',
      );
    }
  }
}
