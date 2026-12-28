import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { z } from 'zod';
import type {
  PluginAiContribution,
  PluginAiContributorSPI,
} from '@supertoolmarket/admin-common';
import { KernelSpiRegistry } from '@supertoolmarket/admin-core';
import {
  defineServerTool,
  type ServerToolManifest,
} from '@supertoolmarket/ai-agent-core';
import { HR_LEAVE_PERMISSIONS } from '../permissions.js';
import { HrLeaveService } from './hr-leave.service.js';

type Lang = 'zh' | 'en' | 'ja';

function normalizeLang(locale?: string): Lang {
  const lower = (locale || 'zh').toLowerCase();
  if (lower.startsWith('en')) return 'en';
  if (lower.startsWith('ja')) return 'ja';
  return 'zh';
}

function pickLocalizedName(
  i18nMap: Record<string, string> | null,
  fallback: string,
  lang: Lang,
): string {
  if (!i18nMap) return fallback;
  const candidate =
    lang === 'en'
      ? i18nMap.en_us ?? i18nMap.en ?? i18nMap.default ?? i18nMap.zh_cn ?? i18nMap.ja_jp
      : lang === 'ja'
        ? i18nMap.ja_jp ?? i18nMap.ja ?? i18nMap.en_us ?? i18nMap.default ?? i18nMap.zh_cn
        : i18nMap.zh_cn ?? i18nMap.zh ?? i18nMap.default ?? i18nMap.en_us ?? i18nMap.ja_jp;
  return candidate || fallback;
}

const LEAVE_TYPE_LABELS: Record<string, Record<Lang, string>> = {
  annual: { zh: '年假', en: 'Annual Leave', ja: '年次有給休暇' },
  comp: { zh: '调休', en: 'Comp Time', ja: '代休' },
  personal: { zh: '事假', en: 'Personal Leave', ja: '私用休暇' },
  sick: { zh: '病假', en: 'Sick Leave', ja: '病気休暇' },
  other: { zh: '婚/产/其他', en: 'Other', ja: 'その他' },
};

const STATUS_LABELS: Record<string, Record<Lang, string>> = {
  RUNNING: { zh: '审批中', en: 'Pending', ja: '承認待ち' },
  APPROVED: { zh: '已通过', en: 'Approved', ja: '承認済み' },
  REJECTED: { zh: '已驳回', en: 'Rejected', ja: '却下' },
  WITHDRAWN: { zh: '已撤回', en: 'Withdrawn', ja: '取下げ' },
  TERMINATED: { zh: '已终止', en: 'Terminated', ja: '中止' },
};

export const LeaveLedgerQueryInputSchema = z.object({
  keyword: z
    .string()
    .optional()
    .describe('Optional keyword matching record number, applicant name, department, or reason.'),
  leaveType: z
    .enum(['annual', 'comp', 'personal', 'sick', 'other'])
    .optional()
    .describe('Filter by leave category.'),
  status: z
    .enum(['RUNNING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'TERMINATED'])
    .optional()
    .describe('Filter by workflow approval status.'),
  startDate: z
    .string()
    .optional()
    .describe('Filter leave records starting or ending on/after YYYY-MM-DD.'),
  endDate: z
    .string()
    .optional()
    .describe('Filter leave records starting on/before YYYY-MM-DD.'),
  mineOnly: z
    .boolean()
    .optional()
    .describe('If true, return only the current user’s own leave records.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Maximum number of records to return (default 20, max 50).'),
});

export const LeaveLedgerQueryOutputSchema = z.object({
  total: z.number(),
  stats: z.object({
    totalCount: z.number(),
    runningCount: z.number(),
    approvedCount: z.number(),
    rejectedCount: z.number(),
    approvedDays: z.number(),
    totalDays: z.number(),
  }),
  items: z.array(
    z.object({
      id: z.string(),
      recordNo: z.string(),
      procInstId: z.string().nullable(),
      applicantName: z.string(),
      deptName: z.string(),
      leaveType: z.string(),
      leaveTypeLabel: z.string(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      days: z.number(),
      reason: z.string(),
      approvalStatus: z.string(),
      statusLabel: z.string(),
      currentNode: z.string().nullable(),
      submittedAt: z.string(),
    }),
  ),
});

export type LeaveLedgerQueryInput = z.infer<typeof LeaveLedgerQueryInputSchema>;
export type LeaveLedgerQueryOutput = z.infer<typeof LeaveLedgerQueryOutputSchema>;

@Injectable()
export class HrLeaveAiContributorService
  implements PluginAiContributorSPI, OnModuleInit, OnModuleDestroy
{
  readonly key = 'hr-leave';

  constructor(
    @Inject(HrLeaveService)
    private readonly leaveService: HrLeaveService,
    @Optional()
    @Inject(KernelSpiRegistry)
    private readonly spiRegistry?: KernelSpiRegistry,
  ) {}

  onModuleInit(): void {
    this.spiRegistry?.registerAiContributor(this);
  }

  onModuleDestroy(): void {
    this.spiRegistry?.unregisterAiContributor(this);
  }

  getToolManifest(): ServerToolManifest<LeaveLedgerQueryInput, LeaveLedgerQueryOutput> {
    return defineServerTool<LeaveLedgerQueryInput, LeaveLedgerQueryOutput>({
      name: 'hr_leave_ledger_query',
      label: '查询请假台账',
      description:
        'Query the HR Leave Ledger (hr_leave_records) for submitted leave requests and aggregate statistics by keyword, applicant, leave type, approval status, or date range.',
      requiredOpCode: HR_LEAVE_PERMISSIONS.LEDGER_VIEW,
      parameters: LeaveLedgerQueryInputSchema,
      outputSchema: LeaveLedgerQueryOutputSchema,
      execute: async (args, ctx) => {
        const tenantId = ctx.tenantId || '';
        const actorMemberId =
          (ctx.extra?.rawContext?.user?.membershipId as string | undefined) || ctx.userId;
        const perms = new Set(Array.isArray(ctx.permissions) ? ctx.permissions : []);
        const canViewAll = perms.has('*') || perms.has(HR_LEAVE_PERMISSIONS.LEDGER_VIEW_ALL);
        const lang = normalizeLang(ctx.locale);

        const res = await this.leaveService.listRecords({
          tenantId,
          actorMemberId,
          canViewAll,
          page: 1,
          pageSize: args.limit ?? 20,
          keyword: args.keyword,
          leaveType: args.leaveType,
          status: args.status,
          startDate: args.startDate,
          endDate: args.endDate,
          mineOnly: args.mineOnly,
        });

        return {
          total: res.total,
          stats: res.stats,
          items: res.items.map((item) => ({
            id: item.id,
            recordNo: item.recordNo,
            procInstId: item.procInstId,
            applicantName: pickLocalizedName(item.applicantI18nName, item.applicantName, lang),
            deptName: pickLocalizedName(item.deptI18nName, item.deptName, lang),
            leaveType: item.leaveType,
            leaveTypeLabel: LEAVE_TYPE_LABELS[item.leaveType]?.[lang] || item.leaveType,
            startDate: item.startDate,
            endDate: item.endDate,
            days: item.days,
            reason: item.reason,
            approvalStatus: item.approvalStatus,
            statusLabel: STATUS_LABELS[item.approvalStatus]?.[lang] || item.approvalStatus,
            currentNode: item.currentNode,
            submittedAt: item.submittedAt,
          })),
        };
      },
    });
  }

  getAiContribution(): PluginAiContribution {
    return {
      tools: [this.getToolManifest()],
      promptFragments: [
        {
          key: 'hr-leave:ledger',
          moduleKey: 'hr-leave',
          requiredPermissions: [HR_LEAVE_PERMISSIONS.LEDGER_VIEW],
          content:
            'When the user asks to check leave records, leave history, who is on leave, or leave duration statistics, call hr_leave_ledger_query and summarize the matching records and stats clearly. Users can view the full original leave form at /hr/leave-ledger.',
        },
      ],
    };
  }
}
