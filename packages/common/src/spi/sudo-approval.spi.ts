export const SUDO_APPROVAL_SPI = Symbol.for('@stm/admin:SUDO_APPROVAL_SPI');

export interface SudoApprovalLaunchInput {
  platformTenantId: string;
  applicantUserId: string;
  businessKey: string;
  title: string;
  reason: string;
  targetTenantId: string;
  requestedMinutes?: number | null;
}

export interface SudoApprovalLaunchResult {
  approvalInstId: string | null;
}

export interface SudoApprovalTerminalInfo {
  procInstId: string;
  defCode: string;
  title: string;
  businessKey: string | null;
  applicantId: string | null;
  tenantId: string;
  businessStatus: 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
}

export type SudoApprovalTerminalHandler = (info: SudoApprovalTerminalInfo) => Promise<void>;

/**
 * Sudo 审批流微内核 SPI 契约。
 * 当启用 @stm/admin-plugin-bpmn 时，插件向微内核注册此 SPI 以驱动 approval_sudo 流程；
 * 未启用 BPMN 插件时，微内核自动降级为内置双人互审单。
 */
export interface SudoApprovalProviderSPI {
  launchSudoApproval(input: SudoApprovalLaunchInput): Promise<SudoApprovalLaunchResult>;
}
