import { type PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type AuditService } from '../audit/audit.service';
import { type PermissionService } from './permission.service';
import { PromoteSuperAdminService } from './promote-super-admin.service';

describe('PromoteSuperAdminService.find', () => {
  const active = (id: string) => ({
    id,
    phone: '+919724921022',
    username: null,
    status: 'ACTIVE',
    deletedAt: null,
    roleAssignments: [],
  });
  const serviceReturning = (rows: unknown[]) => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const service = new PromoteSuperAdminService(
      { user: { findMany } } as unknown as PrismaService,
      {} as AuditService,
      {} as PermissionService,
    );
    return { service, findMany };
  };

  it('refuses an identifier that matches more than one account (defence in depth: both columns are unique)', async () => {
    const { service } = serviceReturning([active('a'), active('b')]);
    await expect(service.find({ kind: 'phone', phone: '+919724921022' })).rejects.toMatchObject({
      response: { code: 'CONFLICT', message: expect.stringMatching(/more than one account/) as unknown },
    });
  });

  it('refuses an invalid identifier without querying', async () => {
    const { service, findMany } = serviceReturning([]);
    await expect(service.find({ kind: 'invalid' })).rejects.toMatchObject({
      response: { code: 'BAD_REQUEST' },
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('shows only the masked number', async () => {
    const { service } = serviceReturning([active('a')]);
    const target = await service.find({ kind: 'phone', phone: '+919724921022' });
    expect(target.maskedPhone).toBe('*********1022');
    expect(JSON.stringify(target)).not.toContain('9724921022');
  });
});
