export * from './lib/utils.js';
export * from './lib/local-name.js';
export * from './lib/permission-labels.js';
export * from './api/session.js';
export * from './http/client.js';
export * from './http/token-refresh.js';
export * from './i18n/index.js';
export * from './hooks/use-language-switch.js';
export * from './hooks/use-theme.js';
export * from './hooks/use-mobile.js';
export * from './stores/auth.store.js';

// UI Primitives
export * from './components/ui/button.js';
export * from './components/ui/input.js';
export * from './components/ui/label.js';
export * from './components/ui/card.js';
export * from './components/ui/alert.js';
export * from './components/ui/dialog.js';
export * from './components/ui/tabs.js';
export * from './components/ui/separator.js';
export * from './components/ui/badge.js';
export * from './components/ui/avatar.js';
export * from './components/ui/tooltip.js';
export * from './components/ui/breadcrumb.js';
export * from './components/ui/dropdown-menu.js';
export * from './components/ui/sheet.js';
export * from './components/ui/sidebar.js';
export * from './components/ui/popover.js';
export * from './components/ui/switch.js';
export * from './components/ui/skeleton.js';
export * from './components/ui/table.js';
export * from './components/ui/select.js';
export * from './components/ui/textarea.js';
export * from './components/ui/checkbox.js';

// Brand & Navigation
export * from './components/BoyunjiLogo.js';
export * from './components/sidebar/NavIcon.js';
export * from './components/sidebar/filterMenuByPermissions.js';
export * from './components/sidebar/defaultNav.js';
export * from './components/sidebar/SidebarNav.js';

// Layout & Pipeline
export * from './layout/resolveBreadcrumbs.js';
export * from './layout/Header.js';
export * from './layout/ThemeSwitcher.js';
export * from './layout/ProviderPipeline.js';
export * from './layout/AppShell.js';

// Router & Guard
export * from './router/RouteGuard.js';
export * from './router/routes.js';

// Views & Pages
export * from './pages/login/LoginPage.js';
export * from './pages/login/useLoginFlow.js';
export * from './pages/login/AuthPortalShell.js';
export * from './pages/login/CredentialUpgradeDialog.js';
export * from './pages/register/RegisterPage.js';
export * from './pages/register/useRegisterFlow.js';
export * from './router/spaNavigate.js';
export * from './pages/system/members/CreateMemberDialog.js';
export * from './pages/system/members/EditMemberDialog.js';
export * from './pages/system/members/MemberDetailSheet.js';
export * from './pages/system/members/MembersListPage.js';
export * from './pages/system/roles/RolesListPage.js';
export * from './pages/system/roles/RoleEditDialog.js';
export * from './pages/system/roles/RolePermissionSheet.js';
export * from './pages/views/ForbiddenView.js';
export * from './pages/views/NotFoundView.js';
export * from './pages/views/PlaceholderView.js';
export * from './pages/views/TenantSwitchErrorView.js';
export * from './pages/views/WorkbenchView.js';

// Root Host App
export * from './AdminApp.js';

// M2-03 Extension Framework & Slots
export * from './framework/extensions/ExtensionRegistry.js';
export * from './framework/extensions/ExtensionContext.js';
export * from './framework/slots/slotPipeline.js';
export * from './framework/slots/SlotErrorBoundary.js';
export * from './framework/slots/PageActionBarSlot.js';
export * from './framework/slots/PageBlockSlot.js';
export * from './framework/router/RouteErrorBoundary.js';
export * from './framework/router/mergeRoutes.js';

// M3-05 Realtime & Routing
export * from './realtime/realtime-client.js';
export * from './realtime/use-realtime-topic.js';
export * from './router/spaNavigate.js';
export * from './router/basePath.js';

export * from './components/common/ModalAlert.js';
export * from './components/common/MemberSelect.js';
export * from './components/common/DepartmentSelect.js';
export * from './components/common/MemberTreeSelectModal.js';
export * from './components/common/OrgDeptTree.js';
export * from './components/common/MultiLangInput.js';
export * from './components/compliance/ComplianceEditor.js';
export * from './pages/system/settings/TenantSettingsPage.js';
export * from './pages/system/settings/SystemSettingsPage.js';
export * from './pages/security/SecurityPage.js';
export * from './pages/system/sessions/SessionsPage.js';
export * from './pages/system/menu-layout/MenuLayoutPage.js';
export * from './pages/register/RegisterPage.js';
export * from './pages/setup/SetupPage.js';
export * from './components/search/GlobalSearchCommand.js';
export * from './pages/platform/PlatformTenantsPage.js';
export * from './pages/platform/PlatformAccountsPage.js';
export * from './pages/platform/PlatformSettingsPage.js';
export * from './hooks/use-modal-form.js';
export * from './hooks/use-field-permission.js';
export * from './components/table/TableCellErrorBoundary.js';
export * from './components/table/useDataTableColumns.js';
export * from './components/table/DataTable.js';
export * from './components/table/PaginationBar.js';
export * from './components/filter/FilterBar.js';
export * from './framework/slots/BulkActionSlot.js';
export * from './components/page/ListPage.js';
export * from './components/page/DetailPage.js';

// Re-exports for plugins
export { toast, Toaster } from 'sonner';
export { useTranslation } from 'react-i18next';


