export const HR_LEAVE_PERMISSIONS = {
  /** View own leave ledger records (and all records when paired with LEDGER_VIEW_ALL). */
  LEDGER_VIEW: 'hr:leave:ledger:view',
  /** View all tenant employees' leave ledger records and original forms. */
  LEDGER_VIEW_ALL: 'hr:leave:ledger:view_all',
  /** Trigger manual synchronization from BPMN workflow instances. */
  LEDGER_SYNC: 'hr:leave:ledger:sync',
} as const;

export const HR_LEAVE_PROCESS_KEY = 'leave_multi_form_demo';
