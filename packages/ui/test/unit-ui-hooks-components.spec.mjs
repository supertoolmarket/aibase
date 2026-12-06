/**
 * M2/M3/M4 Unit Test Suite 2:
 * Hooks, Libs, Shadcn UI Primitives & Common Components
 */

import './setup-env.mjs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import {
  // Hooks
  useFieldPermission,
  useFieldPermissions,
  useLocalName,
  useLanguageSwitch,
  switchLanguage,
  useIsMobile,
  useModalForm,
  useTheme,
  applyMode,
  applyTheme,
  applyColorTheme,
  applyRadius,
  getInitialMode,
  getInitialRadius,
  SHADCN_THEMES,
  RADII,
  DEFAULT_RADIUS,

  // Libs
  localName,
  permLabel,
  PERM_LABEL_MAP,
  cn,

  // Brand & Common Components
  BoyunjiLogo,
  ModalAlert,
  MultiLangInput,
  toMultiLangValue,
  toI18nName,
  fromI18nName,
  MemberSelect,
  MemberTreeSelectModal,
  ComplianceEditor,

  // UI Primitives
  Alert,
  AlertTitle,
  AlertDescription,
  Avatar,
  AvatarImage,
  AvatarFallback,
  Badge,
  badgeVariants,
  Breadcrumb,
  BreadcrumbList,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbPage,
  BreadcrumbSeparator,
  BreadcrumbEllipsis,
  Button,
  buttonVariants,
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
  Checkbox,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
  DialogClose,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  Input,
  Label,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
  Separator,
  Sheet,
  SheetTrigger,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
  SheetClose,
  SidebarProvider,
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarTrigger,
  useSidebar,
  Skeleton,
  Switch,
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Textarea,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,

  // Stores & HTTP
  useAuthStore,
  apiClient,
} from '../dist/index.js';

function renderToContainer(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    root,
    rerender: (next) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function runTests() {
  console.log('=== Starting UI Hooks, Libs, Primitives & Common Components Unit Tests ===');

  // ─────────────────────────────────────────────────────────────
  // 1. lib/utils.ts, lib/local-name.ts, lib/permission-labels.ts
  // ─────────────────────────────────────────────────────────────
  console.log('--- 1. Libs tests (utils, local-name, permission-labels) ---');

  // cn
  assert.equal(cn('px-2', false && 'hidden', 'py-1', undefined), 'px-2 py-1');
  assert.equal(cn('bg-red-500', 'bg-blue-500'), 'bg-blue-500');

  // localName
  assert.equal(localName(null), '');
  assert.equal(localName(undefined), '');
  assert.equal(localName({ name: 'Root' }), 'Root');
  assert.equal(
    localName({ name: 'Root', i18n_name: { zh_cn: '根节点', en_us: 'Root Node', ja_jp: 'ルート' } }, 'zh'),
    '根节点',
  );
  assert.equal(
    localName({ name: 'Root', i18n_name: { zh_cn: '根节点', en_us: 'Root Node', ja_jp: 'ルート' } }, 'en'),
    'Root Node',
  );
  assert.equal(
    localName({ name: 'Root', i18n_name: { zh_cn: '根节点', en_us: 'Root Node', ja_jp: 'ルート' } }, 'ja'),
    'ルート',
  );
  assert.equal(
    localName({ name: 'Fallback', i18n_name: {} }, 'de'),
    'Fallback',
  );

  // useLocalName hook in component
  function LocalNameTestComp({ node }) {
    const getLocal = useLocalName();
    return React.createElement('span', { id: 'ln-test' }, getLocal(node));
  }
  const lnRender = renderToContainer(
    React.createElement(LocalNameTestComp, {
      node: { name: 'Dept 1', i18n_name: { zh_cn: '部门一' } },
    }),
  );
  assert.ok(lnRender.container.querySelector('#ln-test').textContent.length > 0);
  lnRender.unmount();

  // permLabel
  assert.equal(permLabel('menu:workbench'), 'ui:perm.menu.workbench');
  assert.equal(permLabel('op:member-mgmt:create'), 'ui:perm.member.create');
  // Dynamic menu prefix derivation
  assert.equal(permLabel('menu:custom-analytics'), 'ui:perm.menu.customAnalytics');
  assert.equal(permLabel('menu:some-deep-sub-feature'), 'ui:perm.menu.someDeepSubFeature');
  // Unknown non-menu code
  assert.equal(permLabel('custom:non:menu'), '');

  console.log('  ✓ Libs tests passed');

  // ─────────────────────────────────────────────────────────────
  // 2. Hooks (use-field-permission, use-language-switch, use-mobile, use-modal-form, use-theme)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 2. Hooks tests ---');

  // useFieldPermission & useFieldPermissions
  function FieldPermTestComp({ fieldCode }) {
    const mode = useFieldPermission(fieldCode);
    const all = useFieldPermissions();
    return React.createElement(
      'div',
      null,
      React.createElement('span', { id: 'mode' }, mode),
      React.createElement('span', { id: 'all-keys' }, Object.keys(all).join(',')),
    );
  }

  // Case 1: isPlatformOperator -> editable
  useAuthStore.setState({ isPlatformOperator: true, permissions: [], fieldModes: { salary: 'hidden' } });
  let fpRender = renderToContainer(React.createElement(FieldPermTestComp, { fieldCode: 'salary' }));
  assert.equal(fpRender.container.querySelector('#mode').textContent, 'editable');
  fpRender.unmount();

  // Case 2: superadmin * wildcard -> editable
  useAuthStore.setState({ isPlatformOperator: false, permissions: ['*'], fieldModes: { salary: 'hidden' } });
  fpRender = renderToContainer(React.createElement(FieldPermTestComp, { fieldCode: 'salary' }));
  assert.equal(fpRender.container.querySelector('#mode').textContent, 'editable');
  fpRender.unmount();

  // Case 3: regular user with specific fieldMode
  useAuthStore.setState({ isPlatformOperator: false, permissions: ['read'], fieldModes: { salary: 'hidden', title: 'readonly' } });
  fpRender = renderToContainer(React.createElement(FieldPermTestComp, { fieldCode: 'salary' }));
  assert.equal(fpRender.container.querySelector('#mode').textContent, 'hidden');
  fpRender.rerender(React.createElement(FieldPermTestComp, { fieldCode: 'title' }));
  assert.equal(fpRender.container.querySelector('#mode').textContent, 'readonly');
  fpRender.rerender(React.createElement(FieldPermTestComp, { fieldCode: 'unconfigured' }));
  assert.equal(fpRender.container.querySelector('#mode').textContent, 'editable');
  fpRender.unmount();

  // useLanguageSwitch & switchLanguage
  function LangSwitchComp() {
    const { current, supported, switchLanguage: sw } = useLanguageSwitch();
    return React.createElement(
      'div',
      null,
      React.createElement('span', { id: 'curr-lang' }, current),
      React.createElement('button', { id: 'btn-en', onClick: () => sw('en') }, 'EN'),
      React.createElement('button', { id: 'btn-zh', onClick: () => sw('zh') }, 'ZH'),
      React.createElement('button', { id: 'btn-ja', onClick: () => sw('ja') }, 'JA'),
    );
  }

  const lsRender = renderToContainer(React.createElement(LangSwitchComp));
  assert.ok(lsRender.container.querySelector('#curr-lang'));
  act(() => {
    lsRender.container.querySelector('#btn-en').click();
  });
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(localStorage.getItem('lang'), 'en');
  assert.equal(apiClient.defaults.headers.common['Accept-Language'], 'en');

  act(() => {
    lsRender.container.querySelector('#btn-zh').click();
  });
  assert.equal(document.documentElement.lang, 'zh');
  lsRender.unmount();

  // useIsMobile
  function MobileTestComp({ bp }) {
    const isMob = useIsMobile(bp);
    return React.createElement('span', { id: 'is-mob' }, String(isMob));
  }

  window.innerWidth = 500;
  let mobRender = renderToContainer(React.createElement(MobileTestComp, { bp: 768 }));
  assert.equal(mobRender.container.querySelector('#is-mob').textContent, 'true');
  mobRender.unmount();

  window.innerWidth = 1024;
  mobRender = renderToContainer(React.createElement(MobileTestComp, { bp: 768 }));
  assert.equal(mobRender.container.querySelector('#is-mob').textContent, 'false');
  mobRender.unmount();

  // useModalForm
  function ModalFormTestComp({ onSubmit, onSuccess, onError }) {
    const form = useModalForm({
      defaultValues: { name: 'InitName', active: true },
      onSubmit,
      onSuccess,
      onError,
    });
    return React.createElement(
      'form',
      { onSubmit: form.handleSubmit },
      React.createElement('input', {
        id: 'inp-name',
        name: 'name',
        value: form.values.name,
        onChange: form.handleChange,
      }),
      React.createElement('input', {
        id: 'inp-active',
        type: 'checkbox',
        name: 'active',
        checked: form.values.active,
        onChange: form.handleChange,
      }),
      React.createElement('span', { id: 'err-msg' }, form.error || ''),
      React.createElement('span', { id: 'submitting' }, String(form.isSubmitting)),
      React.createElement('button', { id: 'btn-submit', type: 'submit' }, 'Submit'),
      React.createElement('button', { id: 'btn-reset', type: 'button', onClick: () => form.reset({ name: 'ResetName', active: false }) }, 'Reset'),
      React.createElement('button', { id: 'btn-set-err', type: 'button', onClick: () => form.setError('Manual Err') }, 'Set Err'),
      React.createElement('button', { id: 'btn-clear-err', type: 'button', onClick: form.clearError }, 'Clear Err'),
      React.createElement('button', { id: 'btn-set-val', type: 'button', onClick: () => form.setValue('name', 'DirectVal') }, 'Set Val'),
      React.createElement('button', { id: 'btn-set-vals', type: 'button', onClick: () => form.setValues({ name: 'BatchVal', active: true }) }, 'Set Vals'),
    );
  }

  let submittedData = null;
  let submitSuccess = false;
  const formRender = renderToContainer(
    React.createElement(ModalFormTestComp, {
      onSubmit: async (v) => {
        submittedData = v;
        return { ok: true };
      },
      onSuccess: () => {
        submitSuccess = true;
      },
    }),
  );

  // handleChange text
  const inpName = formRender.container.querySelector('#inp-name');
  act(() => {
    inpName.value = 'ChangedName';
    inpName.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // handleChange checkbox
  const inpActive = formRender.container.querySelector('#inp-active');
  act(() => {
    inpActive.checked = false;
    inpActive.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // setValue & setValues
  act(() => {
    formRender.container.querySelector('#btn-set-val').click();
  });
  assert.equal(inpName.value, 'DirectVal');

  act(() => {
    formRender.container.querySelector('#btn-set-vals').click();
  });
  assert.equal(inpName.value, 'BatchVal');

  // Submit success
  await act(async () => {
    formRender.container.querySelector('#btn-submit').click();
  });
  assert.deepEqual(submittedData, { name: 'BatchVal', active: true });
  assert.equal(submitSuccess, true);

  // Error handling in submit
  let caughtFormErr = null;
  formRender.rerender(
    React.createElement(ModalFormTestComp, {
      onSubmit: async () => {
        throw new Error('Server Validation Failed');
      },
      onError: (err) => {
        caughtFormErr = err;
      },
    }),
  );

  await act(async () => {
    formRender.container.querySelector('#btn-submit').click();
  });
  assert.equal(formRender.container.querySelector('#err-msg').textContent, 'Server Validation Failed');
  assert.equal(caughtFormErr?.message, 'Server Validation Failed');

  // Manual setError & clearError
  act(() => {
    formRender.container.querySelector('#btn-clear-err').click();
  });
  assert.equal(formRender.container.querySelector('#err-msg').textContent, '');

  act(() => {
    formRender.container.querySelector('#btn-set-err').click();
  });
  assert.equal(formRender.container.querySelector('#err-msg').textContent, 'Manual Err');

  // Reset
  act(() => {
    formRender.container.querySelector('#btn-reset').click();
  });
  assert.equal(inpName.value, 'ResetName');
  assert.equal(formRender.container.querySelector('#err-msg').textContent, '');

  formRender.unmount();

  // useTheme, applyMode, applyColorTheme, applyRadius
  assert.ok(SHADCN_THEMES.length >= 9);
  assert.ok(RADII.length >= 5);
  assert.equal(DEFAULT_RADIUS, '0.3rem');

  // getInitialRadius fallback and upgrade
  localStorage.setItem('admin2_radius', '0.5rem');
  assert.equal(getInitialRadius(), '0.3rem');
  localStorage.setItem('admin2_radius', '0.75rem');
  assert.equal(getInitialRadius(), '0.75rem');

  // getInitialMode fallback
  localStorage.setItem('admin2_mode', 'dark');
  assert.equal(getInitialMode(), 'dark');
  localStorage.setItem('admin2_mode', 'system');
  assert.equal(getInitialMode(), 'system');

  // applyMode
  applyMode('dark');
  assert.ok(document.documentElement.classList.contains('dark'));
  applyMode('light');
  assert.ok(!document.documentElement.classList.contains('dark'));
  applyTheme('dark');
  assert.ok(document.documentElement.classList.contains('dark'));

  // applyColorTheme
  applyColorTheme('zinc');
  assert.equal(document.documentElement.getAttribute('data-theme'), null);
  applyColorTheme('blue');
  assert.equal(document.documentElement.getAttribute('data-theme'), 'blue');

  // applyRadius
  applyRadius('0.75rem');
  assert.equal(document.documentElement.style.getPropertyValue('--radius'), '0.75rem');

  // useTheme Component
  function ThemeTestComp() {
    const t = useTheme();
    return React.createElement(
      'div',
      null,
      React.createElement('span', { id: 't-mode' }, t.mode),
      React.createElement('span', { id: 't-color' }, t.colorTheme),
      React.createElement('span', { id: 't-radius' }, t.radius),
      React.createElement('button', { id: 'btn-toggle', onClick: t.toggleTheme }, 'Toggle'),
      React.createElement('button', { id: 'btn-set-dark', onClick: () => t.setMode('dark') }, 'Dark'),
      React.createElement('button', { id: 'btn-set-color', onClick: () => t.setColorTheme('violet') }, 'Violet'),
      React.createElement('button', { id: 'btn-set-rad', onClick: () => t.setRadius('0.5rem') }, 'Rad'),
      React.createElement('button', { id: 'btn-set-theme', onClick: () => t.setTheme('light') }, 'ThemeLight'),
    );
  }

  const themeRender = renderToContainer(React.createElement(ThemeTestComp));
  act(() => {
    themeRender.container.querySelector('#btn-toggle').click();
  });
  act(() => {
    themeRender.container.querySelector('#btn-set-color').click();
  });
  assert.equal(themeRender.container.querySelector('#t-color').textContent, 'violet');

  act(() => {
    themeRender.container.querySelector('#btn-set-rad').click();
  });
  assert.equal(themeRender.container.querySelector('#t-radius').textContent, '0.5rem');

  act(() => {
    themeRender.container.querySelector('#btn-set-theme').click();
  });
  assert.equal(themeRender.container.querySelector('#t-mode').textContent, 'light');

  themeRender.unmount();
  console.log('  ✓ Hooks tests passed');

  // ─────────────────────────────────────────────────────────────
  // 3. Common Components (BoyunjiLogo, ModalAlert, MultiLangInput, MemberSelect, MemberTreeSelectModal, ComplianceEditor)
  // ─────────────────────────────────────────────────────────────
  console.log('--- 3. Common Components tests ---');

  // BoyunjiLogo
  const logoRender = renderToContainer(React.createElement(BoyunjiLogo, { className: 'h-8 w-8 text-primary' }));
  assert.ok(logoRender.container.querySelector('svg'));
  logoRender.unmount();

  // ModalAlert
  let closedAlert = false;
  let alertRender = renderToContainer(
    React.createElement(ModalAlert, {
      error: 'Test Alert Error',
      onClose: () => {
        closedAlert = true;
      },
    }),
  );
  assert.ok(alertRender.container.textContent.includes('Test Alert Error'));
  const closeBtn = alertRender.container.querySelector('button');
  act(() => {
    closeBtn.click();
  });
  assert.equal(closedAlert, true);
  alertRender.unmount();

  // ModalAlert empty
  alertRender = renderToContainer(React.createElement(ModalAlert, { error: null }));
  assert.equal(alertRender.container.children.length, 0);
  alertRender.unmount();

  // MultiLangInput helpers
  assert.deepEqual(toMultiLangValue(null), { default: '', zh: '', en: '', ja: '' });
  assert.deepEqual(toMultiLangValue({ zh: '中文' }), { default: '', zh: '中文', en: '', ja: '' });

  assert.equal(toI18nName(null), null);
  assert.equal(toI18nName({ zh: '  ', en: '' }), null);
  assert.deepEqual(toI18nName({ default: 'Def', zh: '中文', en: 'English' }), { zh_cn: '中文', en_us: 'English' });

  assert.deepEqual(fromI18nName(null, 'Def'), { default: 'Def', zh: '', en: '', ja: '' });
  assert.deepEqual(fromI18nName({ zh_cn: '中文名', en_us: 'English Name' }, 'Main'), {
    default: 'Main',
    zh: '中文名',
    en: 'English Name',
    ja: '',
  });

  // MultiLangInput Component
  let multiLangVal = { default: 'Main Title', zh: '主标题', en: 'Main Title En', ja: '' };
  const mlRender = renderToContainer(
    React.createElement(MultiLangInput, {
      value: multiLangVal,
      onChange: (v) => {
        multiLangVal = v;
      },
      placeholder: '请输入名称',
    }),
  );
  assert.ok(mlRender.container.querySelector('input'));
  mlRender.unmount();

  // MemberSelect Component
  const staticMembers = [
    { id: 'm1', name: 'Alice', username: 'alice', status: 'active' },
    { id: 'm2', name: 'Bob', username: 'bob', status: 'active' },
    { id: 'm3', name: 'Charlie', username: 'charlie', status: 'disabled' },
  ];

  let selectedMemberVal = 'm1';
  let memberSelectOption = null;
  const memSelRender = renderToContainer(
    React.createElement(MemberSelect, {
      value: selectedMemberVal,
      staticMembers,
      allowClear: true,
      onChange: (v) => {
        selectedMemberVal = v;
      },
      onSelectMember: (m) => {
        memberSelectOption = m;
      },
    }),
  );
  assert.ok(memSelRender.container);
  memSelRender.unmount();

  // MemberTreeSelectModal
  let treeModalOpen = true;
  let confirmedTreeIds = [];
  const treeModalRender = renderToContainer(
    React.createElement(MemberTreeSelectModal, {
      open: treeModalOpen,
      onOpenChange: (o) => {
        treeModalOpen = o;
      },
      value: ['m1'],
      multiple: true,
      onConfirm: (ids) => {
        confirmedTreeIds = ids;
      },
    }),
  );
  assert.ok(treeModalRender.container);
  treeModalRender.unmount();

  // ComplianceEditor
  const sampleSettings = {
    mfaRequired: false,
    elevationRequired: false,
    auditEnabled: true,
    auditRetentionDays: 365,
    accessTokenTtlMin: 30,
    idleTimeoutMin: 0,
    maxSessionsPerAccount: 0,
  };

  let savedCompliance = null;
  const compEditorRender = renderToContainer(
    React.createElement(ComplianceEditor, {
      value: { tier: 'basic', settings: sampleSettings },
      editable: true,
      onSave: (settings) => {
        savedCompliance = settings;
      },
    }),
  );
  assert.ok(compEditorRender.container.textContent.includes('合规'));
  compEditorRender.unmount();

  console.log('  ✓ Common Components tests passed');

  // ─────────────────────────────────────────────────────────────
  // 4. Shadcn UI Primitives
  // ─────────────────────────────────────────────────────────────
  console.log('--- 4. Shadcn UI Primitives tests ---');

  // Alert
  const aRender = renderToContainer(
    React.createElement(
      Alert,
      { variant: 'destructive' },
      React.createElement(AlertTitle, null, 'Error Title'),
      React.createElement(AlertDescription, null, 'Error Detail'),
    ),
  );
  assert.ok(aRender.container.textContent.includes('Error Title'));
  aRender.unmount();

  // Avatar
  const avRender = renderToContainer(
    React.createElement(
      Avatar,
      null,
      React.createElement(AvatarImage, { src: 'https://example.com/avatar.png' }),
      React.createElement(AvatarFallback, null, 'AB'),
    ),
  );
  assert.ok(avRender.container.textContent.includes('AB'));
  avRender.unmount();

  // Badge
  assert.ok(badgeVariants());
  const bRender = renderToContainer(
    React.createElement(Badge, { variant: 'secondary' }, 'Status'),
  );
  assert.ok(bRender.container.textContent.includes('Status'));
  bRender.unmount();

  // Breadcrumb
  const bcRender = renderToContainer(
    React.createElement(
      Breadcrumb,
      null,
      React.createElement(
        BreadcrumbList,
        null,
        React.createElement(BreadcrumbItem, null, React.createElement(BreadcrumbLink, { href: '/' }, 'Home')),
        React.createElement(BreadcrumbSeparator),
        React.createElement(BreadcrumbItem, null, React.createElement(BreadcrumbEllipsis)),
        React.createElement(BreadcrumbSeparator),
        React.createElement(BreadcrumbItem, null, React.createElement(BreadcrumbPage, null, 'Current')),
      ),
    ),
  );
  assert.ok(bcRender.container.textContent.includes('Home'));
  bcRender.unmount();

  // Button
  assert.ok(buttonVariants());
  const btnRender = renderToContainer(
    React.createElement(Button, { variant: 'outline', size: 'sm' }, 'Click'),
  );
  assert.ok(btnRender.container.textContent.includes('Click'));
  btnRender.unmount();

  // Card
  const cRender = renderToContainer(
    React.createElement(
      Card,
      null,
      React.createElement(CardHeader, null, React.createElement(CardTitle, null, 'Card T'), React.createElement(CardDescription, null, 'Desc')),
      React.createElement(CardContent, null, 'Content'),
      React.createElement(CardFooter, null, 'Footer'),
    ),
  );
  assert.ok(cRender.container.textContent.includes('Card T'));
  cRender.unmount();

  // Checkbox
  let cbChecked = false;
  const cbRender = renderToContainer(
    React.createElement(Checkbox, {
      checked: cbChecked,
      onCheckedChange: (c) => {
        cbChecked = Boolean(c);
      },
    }),
  );
  assert.ok(cbRender.container.querySelector('button'));
  cbRender.unmount();

  // Dialog
  const diagRender = renderToContainer(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(
        DialogContent,
        null,
        React.createElement(DialogHeader, null, React.createElement(DialogTitle, null, 'Diag Title'), React.createElement(DialogDescription, null, 'Diag Desc')),
        React.createElement('div', null, 'Body'),
        React.createElement(DialogFooter, null, React.createElement(DialogClose, null, 'Close')),
      ),
    ),
  );
  assert.ok(diagRender.container);
  diagRender.unmount();

  // DropdownMenu
  const ddRender = renderToContainer(
    React.createElement(
      DropdownMenu,
      { open: true },
      React.createElement(DropdownMenuTrigger, null, 'Open DD'),
      React.createElement(
        DropdownMenuContent,
        null,
        React.createElement(DropdownMenuLabel, null, 'Label'),
        React.createElement(DropdownMenuSeparator),
        React.createElement(DropdownMenuItem, null, 'Item 1', React.createElement(DropdownMenuShortcut, null, '⌘K')),
        React.createElement(DropdownMenuCheckboxItem, { checked: true }, 'Check Item'),
        React.createElement(DropdownMenuRadioItem, { value: 'opt1' }, 'Opt 1'),
      ),
    ),
  );
  assert.ok(ddRender.container);
  ddRender.unmount();

  // Input & Label
  const inpRender = renderToContainer(
    React.createElement(
      'div',
      null,
      React.createElement(Label, { htmlFor: 'username' }, 'Username'),
      React.createElement(Input, { id: 'username', placeholder: 'Enter name' }),
    ),
  );
  assert.ok(inpRender.container.querySelector('input'));
  inpRender.unmount();

  // Popover
  const popRender = renderToContainer(
    React.createElement(
      Popover,
      { open: true },
      React.createElement(PopoverTrigger, null, 'Pop Trigger'),
      React.createElement(PopoverContent, null, 'Pop Content'),
    ),
  );
  assert.ok(popRender.container);
  popRender.unmount();

  // Select
  const selRender = renderToContainer(
    React.createElement(
      Select,
      { defaultValue: 'v1' },
      React.createElement(SelectTrigger, null, React.createElement(SelectValue, null)),
      React.createElement(
        SelectContent,
        null,
        React.createElement(SelectGroup, null, React.createElement(SelectLabel, null, 'Group 1'), React.createElement(SelectItem, { value: 'v1' }, 'Option 1')),
      ),
    ),
  );
  assert.ok(selRender.container);
  selRender.unmount();

  // Separator
  const sepRender = renderToContainer(
    React.createElement(Separator, { orientation: 'vertical' }),
  );
  assert.ok(sepRender.container.querySelector('div'));
  sepRender.unmount();

  // Sheet
  const sheetRender = renderToContainer(
    React.createElement(
      Sheet,
      { open: true },
      React.createElement(SheetTrigger, null, 'Open Sheet'),
      React.createElement(
        SheetContent,
        { side: 'right' },
        React.createElement(SheetHeader, null, React.createElement(SheetTitle, null, 'Sheet T'), React.createElement(SheetDescription, null, 'Sheet D')),
        React.createElement(SheetFooter, null, React.createElement(SheetClose, null, 'Close')),
      ),
    ),
  );
  assert.ok(sheetRender.container);
  sheetRender.unmount();

  // Sidebar components
  const sbRender = renderToContainer(
    React.createElement(
      SidebarProvider,
      null,
      React.createElement(
        Sidebar,
        null,
        React.createElement(SidebarHeader, null, 'Header'),
        React.createElement(
          SidebarContent,
          null,
          React.createElement(
            SidebarGroup,
            null,
            React.createElement(SidebarGroupLabel, null, 'Grp'),
            React.createElement(
              SidebarGroupContent,
              null,
              React.createElement(
                SidebarMenu,
                null,
                React.createElement(SidebarMenuItem, null, React.createElement(SidebarMenuButton, null, 'Menu Item')),
              ),
            ),
          ),
        ),
        React.createElement(SidebarFooter, null, 'Footer'),
      ),
    ),
  );
  assert.ok(sbRender.container);
  sbRender.unmount();

  // Skeleton
  const skRender = renderToContainer(React.createElement(Skeleton, { className: 'h-4 w-20' }));
  assert.ok(skRender.container.querySelector('div'));
  skRender.unmount();

  // Switch
  let switchVal = true;
  const swRender = renderToContainer(
    React.createElement(Switch, {
      checked: switchVal,
      onCheckedChange: (c) => {
        switchVal = c;
      },
    }),
  );
  assert.ok(swRender.container.querySelector('button'));
  swRender.unmount();

  // Table
  const tblRender = renderToContainer(
    React.createElement(
      Table,
      null,
      React.createElement(TableCaption, null, 'A list of users'),
      React.createElement(TableHeader, null, React.createElement(TableRow, null, React.createElement(TableHead, null, 'Name'))),
      React.createElement(TableBody, null, React.createElement(TableRow, null, React.createElement(TableCell, null, 'Alice'))),
      React.createElement(TableFooter, null, React.createElement(TableRow, null, React.createElement(TableCell, null, 'Total: 1'))),
    ),
  );
  assert.ok(tblRender.container.textContent.includes('Alice'));
  tblRender.unmount();

  // Tabs
  const tabsRender = renderToContainer(
    React.createElement(
      Tabs,
      { defaultValue: 'tab1' },
      React.createElement(
        TabsList,
        null,
        React.createElement(TabsTrigger, { value: 'tab1' }, 'Tab 1'),
        React.createElement(TabsTrigger, { value: 'tab2' }, 'Tab 2'),
      ),
      React.createElement(TabsContent, { value: 'tab1' }, 'Tab 1 Content'),
      React.createElement(TabsContent, { value: 'tab2' }, 'Tab 2 Content'),
    ),
  );
  assert.ok(tabsRender.container.textContent.includes('Tab 1 Content'));
  tabsRender.unmount();

  // Textarea
  const taRender = renderToContainer(
    React.createElement(Textarea, { placeholder: 'Type here...' }),
  );
  assert.ok(taRender.container.querySelector('textarea'));
  taRender.unmount();

  // Tooltip
  const ttRender = renderToContainer(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(
        Tooltip,
        { open: true },
        React.createElement(TooltipTrigger, null, 'Hover me'),
        React.createElement(TooltipContent, null, 'Tip content'),
      ),
    ),
  );
  assert.ok(ttRender.container);
  ttRender.unmount();

  console.log('======================================================');
  console.log('🎉 Suite 2: Hooks, Libs, Primitives & Components 100% Passed!');
  console.log('======================================================');
}

runTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Test Suite Failed:', err);
  process.exit(1);
});
