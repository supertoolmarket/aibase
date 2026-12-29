import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { AiAdminHttpClient } from '@supertoolmarket/ai-agent-core';
import {
  AiAdminProvider,
  AiForbiddenState,
  AiPermissionGate,
  useAiAdmin,
  useOptionalAiAdmin,
} from '../../src/admin/context/AiAdminContext';
import {
  createAiAdminApi,
  createAiAttachmentApi,
  createAiAuditApi,
  createAiInterventionApi,
  createAiKnowledgeApi,
  createAiMarketplaceApi,
  createAiMcpApi,
  createAiMemoryApi,
  createAiOpsApi,
  createAiProviderApi,
  createAiSessionApi,
  createAiSkillApi,
  useAiAdminApi,
} from '../../src/admin/api';
import {
  AdminToastRegion,
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useAdminToast,
} from '../../src/admin/primitives/AdminPrimitives';

function createMockHttp(): AiAdminHttpClient & {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
} {
  return {
    get: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    delete: vi.fn(async () => ({})),
  };
}

describe('AdminPrimitives, AiAdminContext & 11 Admin API Clients', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders Card, Badge, Button, Input, Label, Alert, Dialog, Sheet, Tabs and useAdminToast', async () => {
    const onDialogOpenChange = vi.fn();
    const onSheetOpenChange = vi.fn();
    const onTabChange = vi.fn();

    function DemoHarness() {
      const [tab, setTab] = React.useState('tab1');
      const [dialogOpen, setDialogOpen] = React.useState(false);
      const [sheetOpen, setSheetOpen] = React.useState(false);
      const { toasts, toast, dismiss } = useAdminToast();
      return (
        <div>
          <Card data-testid="card">
            <Badge variant="success">OK</Badge>
            <Badge variant="warning">WARN</Badge>
            <Badge variant="destructive">ERR</Badge>
            <Badge variant="outline">OUT</Badge>
            <Badge variant="secondary">SEC</Badge>
            <Label htmlFor="inp">Name</Label>
            <Input id="inp" defaultValue="abc" />
            <Button variant="primary" size="sm" onClick={() => toast.success('Saved')}>
              Save
            </Button>
            <Button variant="outline" size="icon" onClick={() => toast.error('ErrMsg')}>
              Err
            </Button>
            <Button onClick={() => setDialogOpen(true)}>OpenDialog</Button>
            <Button onClick={() => setSheetOpen(true)}>OpenSheet</Button>
          </Card>

          <Alert variant="destructive" role="alert">
            <AlertTitle>Error Title</AlertTitle>
            <AlertDescription>Error Desc</AlertDescription>
          </Alert>

          <Dialog
            open={dialogOpen}
            onOpenChange={(v) => {
              setDialogOpen(v);
              onDialogOpenChange(v);
            }}
          >
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Modal Title</DialogTitle>
              </DialogHeader>
              <DialogFooter>Footer</DialogFooter>
            </DialogContent>
          </Dialog>

          <Sheet
            open={sheetOpen}
            onOpenChange={(v) => {
              setSheetOpen(v);
              onSheetOpenChange(v);
            }}
          >
            <SheetContent>
              <SheetHeader>
                <SheetTitle>Sheet Title</SheetTitle>
                <SheetDescription>Sheet Desc</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>

          <Tabs
            value={tab}
            onValueChange={(v) => {
              setTab(v);
              onTabChange(v);
            }}
          >
            <TabsList>
              <TabsTrigger value="tab1">Tab 1</TabsTrigger>
              <TabsTrigger value="tab2">Tab 2</TabsTrigger>
            </TabsList>
            <TabsContent value="tab1">Content 1</TabsContent>
            <TabsContent value="tab2">Content 2</TabsContent>
          </Tabs>

          <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
        </div>
      );
    }

    render(<DemoHarness />);

    expect(screen.getByTestId('card')).toBeDefined();
    expect(screen.getByText('Content 1')).toBeDefined();

    // Switch Tabs
    fireEvent.click(screen.getByText('Tab 2'));
    expect(onTabChange).toHaveBeenCalledWith('tab2');
    expect(screen.getByText('Content 2')).toBeDefined();

    // Toast push & dismiss
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Saved')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Err' }));
    expect(screen.getByText('ErrMsg')).toBeDefined();
    const statusNodes = screen.getAllByRole('status');
    const dismissBtn = statusNodes[0].querySelector('button');
    if (dismissBtn) {
      fireEvent.click(dismissBtn);
    }

    // Open Dialog & close with Escape
    fireEvent.click(screen.getByRole('button', { name: 'OpenDialog' }));
    expect(screen.getByText('Modal Title')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onDialogOpenChange).toHaveBeenCalledWith(false);

    // Open Sheet & close with Escape
    fireEvent.click(screen.getByRole('button', { name: 'OpenSheet' }));
    expect(screen.getByText('Sheet Title')).toBeDefined();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onSheetOpenChange).toHaveBeenCalledWith(false);
  });

  it('covers AiAdminContext hooks, gate, forbidden state and useAiAdminApi', () => {
    function OutsideProbe() {
      const opt = useOptionalAiAdmin();
      expect(opt).toBeNull();
      return <span>outside</span>;
    }
    render(<OutsideProbe />);

    function ThrowProbe() {
      useAiAdmin();
      return null;
    }
    expect(() => render(<ThrowProbe />)).toThrow('useAiAdmin() must be used inside <AiAdminProvider>');

    const http = createMockHttp();
    function InsideProbe() {
      const api = useAiAdminApi();
      const ctx = useAiAdmin();
      return (
        <div>
          <span data-testid="locale">{ctx.locale}</span>
          <AiPermissionGate permission="ai:ops:view" fallback={<span data-testid="denied">denied</span>}>
            <span>allowed</span>
          </AiPermissionGate>
          <AiForbiddenState requiredPermission="ai:ops:view" />
          <button type="button" onClick={() => ctx.onNavigate('/ai-agent/ops')}>
            nav
          </button>
          <button type="button" onClick={() => void api.listAiProviders()}>
            call
          </button>
        </div>
      );
    }

    const onNavigate = vi.fn();
    render(
      <AiAdminProvider
        auth={{ user: { id: 'u1' }, hasPermission: () => false }}
        httpClient={http}
        onNavigate={onNavigate}
      >
        <InsideProbe />
      </AiAdminProvider>,
    );

    expect(screen.getByTestId('denied')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'nav' }));
    expect(onNavigate).toHaveBeenCalledWith('/ai-agent/ops');
    fireEvent.click(screen.getByRole('button', { name: 'call' }));
    expect(http.get).toHaveBeenCalledWith('/ai-agent/providers');
  });

  it('calls every method across all 11 admin API modules', async () => {
    const http = createMockHttp();
    const api = createAiAdminApi(http, {
      apiBaseUrl: '/api/',
      getHeaders: async () => ({ Authorization: 'Bearer t' }),
    });

    // 1. Provider
    await api.listAiProviders();
    await api.createAiProvider({
      providerId: 'ds',
      displayName: 'DeepSeek',
      driverType: 'deepseek',
      defaultModelId: 'deepseek-chat',
    });
    await api.updateAiProvider('ds', { displayName: 'DS2' });
    await api.setDefaultAiProvider('ds');
    await api.deleteAiProvider('ds');
    await api.testAiProviderConnection('ds');

    // 2. Intervention
    await api.listAiInterventionTickets({ status: 'OPEN', page: 1 });
    await api.getAiInterventionTicket('t-1');
    await api.resolveAiInterventionTicket('t-1', 'fixed');
    await api.dismissAiInterventionTicket('t-1', 'dup');

    // 3. Audit (including downloadAiAuditExport)
    await api.listAiAuditLogs({ page: 1 });
    await api.getAiAuditLogDetail('a-1');
    await api.listAiAuditEpochs();
    await api.verifyAiAuditChain('ep-1');
    await api.verifyAiAuditChain();
    await api.rolloverAiAuditEpoch('manual');
    await api.rolloverAiAuditEpoch();
    await api.getAiAuditRetentionRule();
    await api.updateAiAuditRetentionRule({ retentionDays: 90, archiveBeforeDrop: true });

    const prevFetch = globalThis.fetch;
    const createObjUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revokeObjUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    globalThis.fetch = vi.fn(async () => new Response('id,event\n1,test', { status: 200 })) as any;
    await api.downloadAiAuditExport(
      { eventType: 'tool_call', outcome: 'SUCCESS', toolName: 't', taskRunId: 'r', from: '2026-01-01', to: '2026-01-02' },
      'csv',
    );
    expect(createObjUrl).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
    expect(revokeObjUrl).toHaveBeenCalled();

    globalThis.fetch = vi.fn(async () => new Response('err', { status: 500 })) as any;
    await expect(api.downloadAiAuditExport({}, 'json')).rejects.toThrow('导出失败 (HTTP 500)');
    globalThis.fetch = prevFetch;

    // 4. Knowledge
    await api.listAiKnowledgeDocuments({ categoryId: 'c1', keyword: 'k' });
    await api.ingestAiKnowledgeDocument({ title: 'Doc', text: 'hello' });
    await api.ingestAiKnowledgeDocument({
      documentId: 'd1',
      categoryId: 'c1',
      title: 'DocFile',
      file: new File(['hi'], 'doc.txt', { type: 'text/plain' }),
    });
    await api.deleteAiKnowledgeDocument('d1');
    await api.searchAiKnowledge({ query: 'hello' });

    // 5. Skill
    await api.listAiSkills('s1');
    await api.listAiSkills();
    await api.updateSessionSkillOverrides('s1', { disabledSkillIds: ['x'] });
    await api.listStudioSkills();
    await api.listAvailableSkillTools();
    await api.createCustomSkill({
      skillKey: 'sk1',
      name: 'Skill 1',
      description: 'Desc',
      instructionPrompt: 'Prompt',
      triggerKeywords: ['k'],
    });
    await api.updateCustomSkill('sk1', { name: 'Skill 2' });
    await api.updateCustomSkillStatus('sk1', 'published');
    await api.deleteCustomSkill('sk1');
    await api.listCustomSkillVersions('sk1');
    await api.rollbackCustomSkillVersion('sk1', 1, 'revert');
    await api.updateTenantSkillPolicy('sk1', { mode: 'optional' });

    // 6. Marketplace
    await api.listMarketplacePlugins();
    await api.installMarketplacePlugin('p1', { serverUrl: 'https://mcp.local' });
    await api.toggleMarketplacePlugin('p1', true);
    await api.uninstallMarketplacePlugin('p1');

    // 7. Ops
    await api.getAiOpsSummary(7);
    await api.listAiOpsTraces({ status: 'ok', limit: 10 });
    await api.getAiOpsTraceDetail('tr-1');
    await api.updateAiOpsBudget({ monthlyBudgetCny: 100, budgetWarnRatio: 80, budgetHardCapEnabled: true });
    await api.submitAiMessageFeedback({ messageId: 'm1', rating: 'up' });
    await api.listAiOpsFeedback({ rating: 'down', limit: 10 });

    // 8. Session
    await api.listAiSessions({ page: 1 });
    await api.createAiSession({ title: 'S1' });
    await api.getAiSession('s1');
    await api.updateAiSession('s1', { title: 'S2' });
    await api.archiveAiSession('s1', true);
    await api.archiveAiSession('s1', false);
    await api.autoTitleAiSession('s1', 'hello');
    await api.clearAiSessions();
    await api.deleteAiSession('s1');
    await api.listAiSessionMessages('s1');
    await api.forkAiSession('s1', { fromMessageId: 'm1' });
    await api.listAiSessionBranches('s1');
    await api.createAiSessionShare('s1', { expiresInDays: 7 });
    await api.createAiSessionShare('s1');
    await api.listAiSessionShares('s1');
    await api.getSharedAiSessionSnapshot('tok');
    await api.revokeAiSessionShare('sh1');

    // 9. Memory
    await api.listAiMemories({ category: 'preference' });
    await api.restoreAiMemory('mem1');
    await api.getMemoryGovernancePolicy();
    await api.updateMemoryGovernancePolicy({ halfLifeDays: 30 });
    await api.runMemoryGovernance({ dryRun: true });
    await api.runMemoryGovernance();
    await api.createAiMemory({ content: 'Prefers concise' });
    await api.updateAiMemory('mem1', { isPinned: true });
    await api.deleteAiMemory('mem1');
    await api.clearAiMemories();
    await api.updateAiMemorySettings({ enabled: true });

    // 10. MCP
    await api.listMcpServers();
    await api.upsertMcpServer({ serverKey: 'm1', name: 'M1', transport: 'sse', url: 'https://m1' } as any);
    await api.deleteMcpServer('m1');
    await api.reconnectMcpServer('m1');
    await api.oauthRefreshMcpServer('m1', 'tok', 'req1');
    await api.listMcpResources('m1');
    await api.readMcpResource('m1', 'res://1');
    await api.listMcpPrompts('m1');
    await api.getMcpPrompt('m1', 'p1', { a: '1' });
    await api.respondMcpElicitation('el1', { action: 'accept', content: {} });

    // 11. Attachment
    await api.parseAiAttachment(new File(['abc'], 'a.txt', { type: 'text/plain' }));

    expect(http.get).toHaveBeenCalled();
    expect(http.post).toHaveBeenCalled();
    expect(http.put).toHaveBeenCalled();
    expect(http.patch).toHaveBeenCalled();
    expect(http.delete).toHaveBeenCalled();
  });
});
