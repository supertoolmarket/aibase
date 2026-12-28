import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import {
  HR_LEAVE_PERMISSIONS,
  HR_LEAVE_SCHEMA_SQL,
  HrLeaveAiContributorService,
  backendPlugin,
  deriveLeaveApprovalStatus,
  extractLeaveDays,
  frontendPlugin,
  isLeaveProcessKey,
  normalizeLeaveType,
} from '../dist/index.js';

test('hr-leave plugin exports backend/frontend metadata and complete commented RLS schema', () => {
  assert.equal(backendPlugin.name, 'hr-leave');
  assert.equal(frontendPlugin.name, 'hr-leave');
  assert.match(HR_LEAVE_SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS hr_leave_records/);
  assert.match(HR_LEAVE_SCHEMA_SQL, /ENABLE ROW LEVEL SECURITY/);
  assert.match(HR_LEAVE_SCHEMA_SQL, /COMMENT ON TABLE hr_leave_records/);
  assert.match(HR_LEAVE_SCHEMA_SQL, /COMMENT ON COLUMN hr_leave_records\.proc_inst_id/);
  assert.ok(frontendPlugin.extension.routes.some((r) => r.path === '/hr/leave-ledger'));
  assert.ok(frontendPlugin.extension.navItems.some((n) => n.path === '/hr/leave-ledger'));
});

test('hr-leave pure mapping helpers handle leave keys, types, days, and approval statuses', () => {
  assert.equal(isLeaveProcessKey('leave_multi_form_demo'), true);
  assert.equal(isLeaveProcessKey('leave_custom'), true);
  assert.equal(isLeaveProcessKey('expense_reimbursement_approval'), false);

  assert.equal(normalizeLeaveType('annual'), 'annual');
  assert.equal(normalizeLeaveType('病假'), 'sick');
  assert.equal(normalizeLeaveType('调休'), 'comp');

  assert.equal(extractLeaveDays({ requestedDays: 2.5 }), 2.5);
  assert.equal(extractLeaveDays({ leaveDays: '1.5' }), 1.5);
  assert.equal(extractLeaveDays({}), 0);

  assert.equal(deriveLeaveApprovalStatus({ businessStatus: 'APPROVED' }), 'APPROVED');
  assert.equal(deriveLeaveApprovalStatus({ businessStatus: 'REJECTED' }), 'REJECTED');
  assert.equal(deriveLeaveApprovalStatus({ deleteReason: 'starter withdrawn' }), 'WITHDRAWN');
  assert.equal(deriveLeaveApprovalStatus({ endTime: null }), 'RUNNING');
});

test('HrLeaveAiContributorService registers tool, enforces view_all scoping, and localizes output', async () => {
  const captured = [];
  const mockLeaveService = {
    listRecords: async (params) => {
      captured.push(params);
      return {
        total: 1,
        page: 1,
        pageSize: 20,
        stats: {
          totalCount: 1,
          runningCount: 0,
          approvedCount: 1,
          rejectedCount: 0,
          approvedDays: 2,
          totalDays: 2,
        },
        items: [
          {
            id: 'lvr_1',
            tenantId: 't_demo',
            recordNo: 'LV-202612-ABCDEF',
            procInstId: 'pi_1',
            procDefKey: 'leave_multi_form_demo',
            applicantId: 'm_lixiao',
            applicantName: '李肖',
            applicantI18nName: { zh_cn: '李肖', en_us: 'Li Xiao', ja_jp: '李肖' },
            deptId: 'd_rd',
            deptName: '研发部',
            deptI18nName: { zh_cn: '研发部', en_us: 'R&D Dept', ja_jp: '研究開発部' },
            leaveType: 'annual',
            startDate: '2026-12-29',
            endDate: '2026-12-30',
            days: 2,
            reason: 'Family trip',
            approvalStatus: 'APPROVED',
            currentNode: null,
            submittedAt: '2026-12-28T08:00:00.000Z',
            completedAt: '2026-12-28T09:00:00.000Z',
            createdAt: '2026-12-28T08:00:00.000Z',
            updatedAt: '2026-12-28T09:00:00.000Z',
          },
        ],
      };
    },
  };

  const spiRegistry = new KernelSpiRegistry();
  const contributor = new HrLeaveAiContributorService(mockLeaveService, spiRegistry);
  contributor.onModuleInit();

  const contribution = contributor.getAiContribution();
  const tool = contribution.tools[0];
  assert.equal(tool.name, 'hr_leave_ledger_query');
  assert.equal(tool.requiredOpCode, HR_LEAVE_PERMISSIONS.LEDGER_VIEW);

  const enRes = await tool.execute(
    { leaveType: 'annual' },
    {
      tenantId: 't_demo',
      userId: 'm_lixiao',
      locale: 'en-US',
      permissions: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW],
    },
  );
  assert.equal(captured[0].canViewAll, false);
  assert.equal(enRes.items[0].applicantName, 'Li Xiao');
  assert.equal(enRes.items[0].deptName, 'R&D Dept');
  assert.equal(enRes.items[0].leaveTypeLabel, 'Annual Leave');
  assert.equal(enRes.items[0].statusLabel, 'Approved');

  await tool.execute(
    {},
    {
      tenantId: 't_demo',
      userId: 'm_admin',
      locale: 'ja-JP',
      permissions: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW, HR_LEAVE_PERMISSIONS.LEDGER_VIEW_ALL],
    },
  );
  assert.equal(captured[1].canViewAll, true);
});
