export const SUDO_APPROVAL_SPI = Symbol.for('@supertoolmarket/admin:SUDO_APPROVAL_SPI');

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

export interface SudoApprovalProviderSPI {
  launchSudoApproval(input: SudoApprovalLaunchInput): Promise<SudoApprovalLaunchResult>;
}
