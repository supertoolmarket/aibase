import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AI_PERMISSIONS,
  type CustomSkillRecord,
  type CustomSkillStatus,
  type ResolvedSkillView,
  type SkillGovernancePolicy,
  type SkillVersionRecord,
} from '@supertoolmarket/ai-agent-core';
import {
  History,
  OctagonAlert,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  type AdminLocaleKey,
} from '../context/AiAdminContext';
import { useAiAdminApi, type StudioToolMeta } from '../api';
import { extractErrorMessage } from '../../utils/error';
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
  useAdminToast,
} from '../primitives/AdminPrimitives';

type StatusFilter = 'all' | CustomSkillStatus;

interface SkillFormState {
  id: string;
  name: string;
  category: string;
  description: string;
  triggerKeywordsText: string;
  instructionPrompt: string;
  requiredTools: string[];
  allowedRoleCodesText: string;
  boundKbCategoryIdsText: string;
  status: CustomSkillStatus;
  changeNote: string;
}

const EMPTY_FORM: SkillFormState = {
  id: '',
  name: '',
  category: 'custom',
  description: '',
  triggerKeywordsText: '',
  instructionPrompt: '',
  requiredTools: [],
  allowedRoleCodesText: '',
  boundKbCategoryIdsText: '',
  status: 'published',
  changeNote: '',
};

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const COPY = {
  zh: {
    statusPublished: '已发布',
    statusDraft: '草稿',
    statusDisabled: '已停用',
    loadError: '加载技能工作室数据失败',
    errMissingRequired: '请完整填写技能名称、能力描述与专属系统提示词',
    errInvalidId: '技能编码仅允许小写字母、数字与连字符（如 invoice-dedup）',
    errMissingKeywords: '请至少填写 1 个触发关键词',
    toastUpdated: '技能「{name}」已更新并发布新版本',
    toastCreated: '自定义技能「{name}」创建成功',
    errSave: '保存失败，请检查输入或安全提示词规范',
    toastEnabled: '技能已发布启用',
    toastDisabled: '技能已停用',
    errToggleStatus: '切换技能状态失败',
    toastDeleted: '技能「{name}」已删除',
    errDelete: '删除技能失败',
    errLoadVersions: '读取版本历史失败',
    rollbackNote: '工作室回滚自 v{v}',
    toastRollback: '已成功回滚至 v{v}（生成 v{nextV} 生效）',
    errRollback: '版本回滚失败',
    toastPolicyUpdated: '租户技能策略已更新',
    errUpdatePolicy: '更新技能策略失败',
    title: 'AI 技能工作室与权限治理中心',
    subtitle: '可视化创建租户专属技能、配置角色编码 RBAC 白名单、校验提示词防越狱注入并支持秒级版本回滚。',
    refresh: '刷新',
    newSkill: '新建自定义技能',
    editSkill: '编辑自定义技能',
    searchPlaceholder: '搜索技能名称、编码或描述...',
    filterAll: '全部',
    customSectionTitle: '租户自定义技能（{count}）',
    customEmpty: '暂无符合条件的自定义技能，点击右上角「新建自定义技能」即可零代码编排发版。',
    allRoles: '全员可用',
    disable: '停用',
    enable: '启用',
    edit: '编辑',
    versions: '版本',
    deleteLabel: '删除',
    builtinSectionTitle: '系统内置技能策略（{count}）',
    builtinBadge: '内置',
    tenantPolicyLabel: '租户策略：',
    policyOptional: '可选',
    policyMandatory: '强制',
    policyDisabled: '禁用',
    validationFailed: '校验未通过',
    labelId: '技能编码（唯一标识）',
    placeholderId: '例如：invoice-dedup',
    labelName: '技能名称',
    placeholderName: '例如：发票查重专家',
    labelCategory: '业务分类',
    placeholderCategory: 'finance / approval / custom',
    labelStatus: '发布状态',
    optPublished: '立即发布 (published)',
    optDraft: '保存草稿 (draft)',
    optDisabled: '停用 (disabled)',
    labelDescription: '能力描述',
    placeholderDescription: '简述该技能解决的业务问题与适用场景',
    labelKeywords: '触发关键词（逗号分隔）',
    placeholderKeywords: '查重, 发票, 报销核验',
    labelPrompt: '专属系统提示词 (Instruction Prompt)',
    placeholderPrompt: '输入该技能激活时注入大模型的专业规范与步骤指导（严禁包含越狱/覆盖系统安全规则指令）...',
    labelRoles: '允许角色编码白名单（逗号分隔，留空全员可用）',
    placeholderRoles: '例如：finance, tenant_admin',
    labelKb: '绑定知识库分类 ID（逗号分隔）',
    placeholderKb: '例如：kb_finance_policy',
    labelTools: '挂载合法工具池（多选）',
    labelChangeNote: '版本变更说明',
    placeholderChangeNote: '简要说明本次修订内容（写入版本历史）',
    cancel: '取消',
    saving: '校验并保存中...',
    saveNewVersion: '保存新版本',
    createAndPublish: '创建并发布',
    historyTitle: '版本历史：{name}（当前 v{v}）',
    operationFailed: '操作失败',
    loadingVersions: '加载版本历史中...',
    noVersions: '暂无版本记录',
    defaultChangeNote: '版本修订',
    currentVersion: '当前版本',
    rollingBack: '回滚中...',
    rollbackToThis: '回滚到此版本',
    forbiddenTitle: '无权访问 AI 技能工作室',
  },
  en: {
    statusPublished: 'Published',
    statusDraft: 'Draft',
    statusDisabled: 'Disabled',
    loadError: 'Failed to load Skill Studio data',
    errMissingRequired: 'Please fill in skill name, description, and instruction prompt',
    errInvalidId: 'Skill ID may only contain lowercase letters, digits, and hyphens (e.g. invoice-dedup)',
    errMissingKeywords: 'Please enter at least 1 trigger keyword',
    toastUpdated: 'Skill "{name}" updated and published as a new version',
    toastCreated: 'Custom skill "{name}" created',
    errSave: 'Failed to save; please check your input or prompt safety rules',
    toastEnabled: 'Skill published and enabled',
    toastDisabled: 'Skill disabled',
    errToggleStatus: 'Failed to switch skill status',
    toastDeleted: 'Skill "{name}" deleted',
    errDelete: 'Failed to delete skill',
    errLoadVersions: 'Failed to load version history',
    rollbackNote: 'Studio rollback from v{v}',
    toastRollback: 'Rolled back to v{v} (active as v{nextV})',
    errRollback: 'Failed to roll back version',
    toastPolicyUpdated: 'Tenant skill policy updated',
    errUpdatePolicy: 'Failed to update skill policy',
    title: 'AI Skill Studio & Governance',
    subtitle: 'Visually author tenant-specific skills, configure role-code RBAC allowlists, validate prompts against jailbreak injection, and roll back versions in seconds.',
    refresh: 'Refresh',
    newSkill: 'New Custom Skill',
    editSkill: 'Edit Custom Skill',
    searchPlaceholder: 'Search skill name, ID, or description...',
    filterAll: 'All',
    customSectionTitle: 'Tenant Custom Skills ({count})',
    customEmpty: 'No matching custom skills. Click "New Custom Skill" in the top right to create and publish without code.',
    allRoles: 'All roles',
    disable: 'Disable',
    enable: 'Enable',
    edit: 'Edit',
    versions: 'Versions',
    deleteLabel: 'Delete',
    builtinSectionTitle: 'Built-in Skill Policies ({count})',
    builtinBadge: 'Built-in',
    tenantPolicyLabel: 'Tenant policy:',
    policyOptional: 'Optional',
    policyMandatory: 'Mandatory',
    policyDisabled: 'Disabled',
    validationFailed: 'Validation Failed',
    labelId: 'Skill ID (Unique)',
    placeholderId: 'e.g. invoice-dedup',
    labelName: 'Skill Name',
    placeholderName: 'e.g. Invoice Dedup Expert',
    labelCategory: 'Category',
    placeholderCategory: 'finance / approval / custom',
    labelStatus: 'Status',
    optPublished: 'Publish immediately (published)',
    optDraft: 'Save as draft (draft)',
    optDisabled: 'Disabled (disabled)',
    labelDescription: 'Description',
    placeholderDescription: 'Briefly describe the business problem and use cases for this skill',
    labelKeywords: 'Trigger Keywords (comma-separated)',
    placeholderKeywords: 'dedup, invoice, expense check',
    labelPrompt: 'Instruction Prompt',
    placeholderPrompt: 'Enter domain guidelines and step-by-step instructions injected when this skill activates (must not contain jailbreak or system-override directives)...',
    labelRoles: 'Allowed Role Codes (comma-separated, empty for all)',
    placeholderRoles: 'e.g. finance, tenant_admin',
    labelKb: 'Bound KB Category IDs (comma-separated)',
    placeholderKb: 'e.g. kb_finance_policy',
    labelTools: 'Allowed Tool Pool (multi-select)',
    labelChangeNote: 'Version Change Note',
    placeholderChangeNote: 'Briefly describe this revision (recorded in version history)',
    cancel: 'Cancel',
    saving: 'Validating & saving...',
    saveNewVersion: 'Save New Version',
    createAndPublish: 'Create & Publish',
    historyTitle: 'Version History: {name} (Current v{v})',
    operationFailed: 'Operation Failed',
    loadingVersions: 'Loading version history...',
    noVersions: 'No version records',
    defaultChangeNote: 'Version revision',
    currentVersion: 'Current',
    rollingBack: 'Rolling back...',
    rollbackToThis: 'Roll back to this version',
    forbiddenTitle: 'No access to AI Skill Studio',
  },
  ja: {
    statusPublished: '公開済み',
    statusDraft: '下書き',
    statusDisabled: '無効',
    loadError: 'スキルスタジオのデータの読み込みに失敗しました',
    errMissingRequired: 'スキル名、説明、システムプロンプトをすべて入力してください',
    errInvalidId: 'スキル ID は小文字の英数字とハイフンのみ使用できます（例：invoice-dedup）',
    errMissingKeywords: 'トリガーキーワードを 1 つ以上入力してください',
    toastUpdated: 'スキル「{name}」を更新し、新しいバージョンを公開しました',
    toastCreated: 'カスタムスキル「{name}」を作成しました',
    errSave: '保存に失敗しました。入力内容またはプロンプトの安全ルールを確認してください',
    toastEnabled: 'スキルを公開して有効にしました',
    toastDisabled: 'スキルを無効にしました',
    errToggleStatus: 'スキルステータスの切り替えに失敗しました',
    toastDeleted: 'スキル「{name}」を削除しました',
    errDelete: 'スキルの削除に失敗しました',
    errLoadVersions: 'バージョン履歴の読み込みに失敗しました',
    rollbackNote: 'スタジオから v{v} へロールバック',
    toastRollback: 'v{v} へロールバックしました（v{nextV} として有効化）',
    errRollback: 'バージョンのロールバックに失敗しました',
    toastPolicyUpdated: 'テナントスキルポリシーを更新しました',
    errUpdatePolicy: 'スキルポリシーの更新に失敗しました',
    title: 'AI スキルスタジオ＆権限ガバナンス',
    subtitle: 'テナント専用スキルを視覚的に作成し、ロールコード RBAC ホワイトリスト設定、ジェイルブレイク防止検証、即時バージョンロールバックに対応します。',
    refresh: '更新',
    newSkill: '新規カスタムスキル',
    editSkill: 'カスタムスキルを編集',
    searchPlaceholder: 'スキル名、ID、説明を検索...',
    filterAll: 'すべて',
    customSectionTitle: 'テナントカスタムスキル（{count}）',
    customEmpty: '条件に一致するカスタムスキルがありません。右上の「新規カスタムスキル」からノーコードで作成・公開できます。',
    allRoles: '全ユーザー利用可',
    disable: '無効化',
    enable: '有効化',
    edit: '編集',
    versions: 'バージョン',
    deleteLabel: '削除',
    builtinSectionTitle: '組み込みスキルポリシー（{count}）',
    builtinBadge: '組み込み',
    tenantPolicyLabel: 'テナントポリシー：',
    policyOptional: '任意',
    policyMandatory: '必須',
    policyDisabled: '無効',
    validationFailed: '検証に失敗しました',
    labelId: 'スキル ID（一意）',
    placeholderId: '例：invoice-dedup',
    labelName: 'スキル名',
    placeholderName: '例：請求書重複チェック',
    labelCategory: 'カテゴリ',
    placeholderCategory: 'finance / approval / custom',
    labelStatus: '公開ステータス',
    optPublished: '即時公開 (published)',
    optDraft: '下書き保存 (draft)',
    optDisabled: '無効 (disabled)',
    labelDescription: '説明',
    placeholderDescription: 'このスキルが解決する業務課題と適用シーンを簡潔に入力',
    labelKeywords: 'トリガーキーワード（カンマ区切り）',
    placeholderKeywords: '重複チェック, 請求書, 経費精算',
    labelPrompt: '専用システムプロンプト (Instruction Prompt)',
    placeholderPrompt: 'このスキル有効時にモデルへ注入する専門規範や手順を入力（ジェイルブレイクやシステム安全ルールの上書き指示は禁止）...',
    labelRoles: '許可ロールコード（カンマ区切り、空欄で全員可）',
    placeholderRoles: '例：finance, tenant_admin',
    labelKb: '紐付けナレッジカテゴリ ID（カンマ区切り）',
    placeholderKb: '例：kb_finance_policy',
    labelTools: '許可ツールプール（複数選択）',
    labelChangeNote: 'バージョン変更メモ',
    placeholderChangeNote: '今回の改訂内容を簡潔に入力（バージョン履歴に記録）',
    cancel: 'キャンセル',
    saving: '検証して保存中...',
    saveNewVersion: '新バージョンを保存',
    createAndPublish: '作成して公開',
    historyTitle: 'バージョン履歴：{name}（現在 v{v}）',
    operationFailed: '操作に失敗しました',
    loadingVersions: 'バージョン履歴を読み込み中...',
    noVersions: 'バージョン記録がありません',
    defaultChangeNote: 'バージョン改訂',
    currentVersion: '現在のバージョン',
    rollingBack: 'ロールバック中...',
    rollbackToThis: 'このバージョンに戻す',
    forbiddenTitle: 'AI スキルスタジオへのアクセス権限がありません',
  },
} as const satisfies Record<AdminLocaleKey, Record<string, unknown>>;

function getStatusBadge(status: CustomSkillStatus, c: (typeof COPY)[AdminLocaleKey]) {
  if (status === 'published') {
    return <Badge className="bg-emerald-600 text-white">{c.statusPublished}</Badge>;
  }
  if (status === 'draft') {
    return <Badge variant="secondary">{c.statusDraft}</Badge>;
  }
  return <Badge variant="destructive">{c.statusDisabled}</Badge>;
}

function AiSkillStudioInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();

  const [builtinSkills, setBuiltinSkills] = useState<ResolvedSkillView[]>([]);
  const [customSkills, setCustomSkills] = useState<CustomSkillRecord[]>([]);
  const [availableTools, setAvailableTools] = useState<StudioToolMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const [formOpen, setFormOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<CustomSkillRecord | null>(null);
  const [form, setForm] = useState<SkillFormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const [historySkill, setHistorySkill] = useState<CustomSkillRecord | null>(null);
  const [versions, setVersions] = useState<SkillVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [rollingBackVersion, setRollingBackVersion] = useState<number | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [studioRes, toolsRes] = await Promise.all([
        api.listStudioSkills(),
        api.listAvailableSkillTools().catch(() => ({ tools: [] as StudioToolMeta[] })),
      ]);
      setBuiltinSkills(studioRes.builtinSkills);
      setCustomSkills(studioRes.customSkills);
      setAvailableTools(toolsRes.tools);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.loadError));
    } finally {
      setLoading(false);
    }
  }, [api, c.loadError]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredCustomSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return customSkills.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [customSkills, searchQuery, statusFilter]);

  const filteredBuiltinSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return builtinSkills;
    return builtinSkills.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q),
    );
  }, [builtinSkills, searchQuery]);

  const openCreateDialog = () => {
    setEditingSkill(null);
    setForm(EMPTY_FORM);
    setDialogError(null);
    setFormOpen(true);
  };

  const openEditDialog = (skill: CustomSkillRecord) => {
    setEditingSkill(skill);
    setForm({
      id: skill.id,
      name: skill.name,
      category: skill.category || 'custom',
      description: skill.description,
      triggerKeywordsText: skill.triggerKeywords.join(', '),
      instructionPrompt: skill.instructionPrompt,
      requiredTools: [...skill.requiredTools],
      allowedRoleCodesText: skill.allowedRoleCodes.join(', '),
      boundKbCategoryIdsText: (skill.boundKbCategoryIds || []).join(', '),
      status: skill.status,
      changeNote: '',
    });
    setDialogError(null);
    setFormOpen(true);
  };

  const toggleTool = (toolName: string) => {
    setForm((prev) => {
      const exists = prev.requiredTools.includes(toolName);
      return {
        ...prev,
        requiredTools: exists
          ? prev.requiredTools.filter((t) => t !== toolName)
          : [...prev.requiredTools, toolName],
      };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDialogError(null);

    const triggerKeywords = splitCsv(form.triggerKeywordsText);
    if (!form.name.trim() || !form.description.trim() || !form.instructionPrompt.trim()) {
      setDialogError(c.errMissingRequired);
      return;
    }
    if (!editingSkill && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(form.id.trim())) {
      setDialogError(c.errInvalidId);
      return;
    }
    if (triggerKeywords.length === 0) {
      setDialogError(c.errMissingKeywords);
      return;
    }

    const allowedRoleCodes = splitCsv(form.allowedRoleCodesText);
    const boundKbCategoryIds = splitCsv(form.boundKbCategoryIdsText);

    setSubmitting(true);
    try {
      if (editingSkill) {
        await api.updateCustomSkill(editingSkill.recordId, {
          name: form.name.trim(),
          category: form.category.trim() || undefined,
          description: form.description.trim(),
          triggerKeywords,
          instructionPrompt: form.instructionPrompt,
          requiredTools: form.requiredTools,
          allowedRoleCodes,
          boundKbCategoryIds,
          status: form.status,
          changeNote: form.changeNote.trim() || undefined,
        });
        toast.success(fmtCopy(c.toastUpdated, { name: form.name.trim() }));
      } else {
        await api.createCustomSkill({
          id: form.id.trim(),
          name: form.name.trim(),
          category: form.category.trim() || undefined,
          description: form.description.trim(),
          triggerKeywords,
          instructionPrompt: form.instructionPrompt,
          requiredTools: form.requiredTools,
          allowedRoleCodes,
          boundKbCategoryIds,
          status: form.status,
        });
        toast.success(fmtCopy(c.toastCreated, { name: form.name.trim() }));
      }
      setFormOpen(false);
      await loadData();
    } catch (err: any) {
      setDialogError(extractErrorMessage(err, c.errSave));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStatus = async (skill: CustomSkillRecord) => {
    const nextStatus: CustomSkillStatus = skill.status === 'published' ? 'disabled' : 'published';
    try {
      await api.updateCustomSkillStatus(skill.recordId, nextStatus);
      toast.success(nextStatus === 'published' ? c.toastEnabled : c.toastDisabled);
      await loadData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errToggleStatus));
    }
  };

  const handleDelete = async (skill: CustomSkillRecord) => {
    try {
      await api.deleteCustomSkill(skill.recordId);
      toast.success(fmtCopy(c.toastDeleted, { name: skill.name }));
      await loadData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errDelete));
    }
  };

  const openVersionHistory = async (skill: CustomSkillRecord) => {
    setHistorySkill(skill);
    setHistoryError(null);
    setLoadingVersions(true);
    setVersions([]);
    try {
      const res = await api.listCustomSkillVersions(skill.recordId);
      setVersions(res.versions || []);
    } catch (err: any) {
      setHistoryError(extractErrorMessage(err, c.errLoadVersions));
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleRollback = async (versionNumber: number) => {
    setHistoryError(null);
    setRollingBackVersion(versionNumber);
    try {
      const updated = await api.rollbackCustomSkillVersion(
        historySkill!.recordId,
        versionNumber,
        fmtCopy(c.rollbackNote, { v: versionNumber }),
      );
      setHistorySkill(updated);
      toast.success(fmtCopy(c.toastRollback, { v: versionNumber, nextV: updated.versionNumber }));
      const res = await api.listCustomSkillVersions(updated.recordId);
      setVersions(res.versions);
      await loadData();
    } catch (err: any) {
      setHistoryError(extractErrorMessage(err, c.errRollback));
    } finally {
      setRollingBackVersion(null);
    }
  };

  const handleBuiltinPolicyChange = async (skillId: string, policy: SkillGovernancePolicy) => {
    try {
      await api.updateTenantSkillPolicy(skillId, policy);
      toast.success(c.toastPolicyUpdated);
      await loadData();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errUpdatePolicy));
    }
  };

  return (
    <div className="stm-agent-root space-y-6 p-6" data-testid="ai-skill-studio">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Sparkles className="h-5 w-5 text-primary" />
            {c.title}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {c.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {c.refresh}
          </Button>
          <Button size="sm" onClick={openCreateDialog}>
            <Plus className="mr-1.5 h-4 w-4" />
            {c.newSkill}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={c.searchPlaceholder}
          className="max-w-xs"
        />
        <div className="flex items-center gap-1.5">
          {(['all', 'published', 'draft', 'disabled'] as const).map((st) => (
            <Button
              key={st}
              size="sm"
              variant={statusFilter === st ? 'default' : 'outline'}
              onClick={() => setStatusFilter(st)}
            >
              {st === 'all' ? c.filterAll : st === 'published' ? c.statusPublished : st === 'draft' ? c.statusDraft : c.statusDisabled}
            </Button>
          ))}
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">
          {fmtCopy(c.customSectionTitle, { count: filteredCustomSkills.length })}
        </h2>
        {filteredCustomSkills.length === 0 ? (
          <Card className="p-8 text-center text-sm text-muted-foreground">
            {c.customEmpty}
          </Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredCustomSkills.map((skill) => (
              <Card key={skill.recordId} className="flex flex-col justify-between p-4 space-y-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{skill.name}</span>
                        <Badge variant="outline" className="text-xs font-mono">
                          v{skill.versionNumber}
                        </Badge>
                      </div>
                      <div className="text-xs font-mono text-muted-foreground">{skill.id}</div>
                    </div>
                    {getStatusBadge(skill.status, c)}
                  </div>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
                  <div className="flex flex-wrap gap-1 pt-1">
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Shield className="h-3 w-3" />
                      {skill.allowedRoleCodes.length > 0
                        ? skill.allowedRoleCodes.join(', ')
                        : c.allRoles}
                    </span>
                  </div>
                  {skill.requiredTools.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {skill.requiredTools.map((t) => (
                        <Badge key={t} variant="secondary" className="text-[11px] font-mono">
                          <Wrench className="mr-1 h-2.5 w-2.5" />
                          {t}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5 border-t pt-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleToggleStatus(skill)}
                  >
                    <Power className="mr-1 h-3.5 w-3.5" />
                    {skill.status === 'published' ? c.disable : c.enable}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => openEditDialog(skill)}>
                    <Pencil className="mr-1 h-3.5 w-3.5" />
                    {c.edit}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void openVersionHistory(skill)}
                  >
                    <History className="mr-1 h-3.5 w-3.5" />
                    {c.versions}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={c.deleteLabel}
                    className="text-destructive"
                    onClick={() => void handleDelete(skill)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">
          {fmtCopy(c.builtinSectionTitle, { count: filteredBuiltinSkills.length })}
        </h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filteredBuiltinSkills.map((skill) => (
            <Card key={skill.id} className="flex flex-col justify-between p-4 space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{skill.name}</span>
                  <Badge variant="outline">{c.builtinBadge}</Badge>
                </div>
                <div className="text-xs font-mono text-muted-foreground">{skill.id}</div>
                <p className="line-clamp-2 text-xs text-muted-foreground">{skill.description}</p>
              </div>
              <div className="flex items-center justify-between border-t pt-3 text-xs">
                <span className="text-muted-foreground">{c.tenantPolicyLabel}</span>
                <div className="flex gap-1">
                  {(['optional', 'mandatory', 'disabled'] as const).map((pol) => (
                    <Button
                      key={pol}
                      size="sm"
                      variant={skill.policy === pol ? 'default' : 'outline'}
                      className="h-7 px-2 text-xs"
                      onClick={() => void handleBuiltinPolicyChange(skill.id, pol)}
                    >
                      {pol === 'optional' ? c.policyOptional : pol === 'mandatory' ? c.policyMandatory : c.policyDisabled}
                    </Button>
                  ))}
                </div>
              </div>
            </Card>
          ))}
        </div>
      </section>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingSkill ? c.editSkill : c.newSkill}</DialogTitle>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            {dialogError && (
              <Alert variant="destructive">
                <OctagonAlert className="h-4 w-4 shrink-0" />
                <div>
                  <AlertTitle>{c.validationFailed}</AlertTitle>
                  <AlertDescription>{dialogError}</AlertDescription>
                </div>
              </Alert>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="skill-id">{c.labelId}</Label>
                <Input
                  id="skill-id"
                  value={form.id}
                  disabled={Boolean(editingSkill)}
                  onChange={(e) => setForm((p) => ({ ...p, id: e.target.value }))}
                  placeholder={c.placeholderId}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="skill-name">{c.labelName}</Label>
                <Input
                  id="skill-name"
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder={c.placeholderName}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="skill-category">{c.labelCategory}</Label>
                <Input
                  id="skill-category"
                  value={form.category}
                  onChange={(e) => setForm((p) => ({ ...p, category: e.target.value }))}
                  placeholder={c.placeholderCategory}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="skill-status">{c.labelStatus}</Label>
                <select
                  id="skill-status"
                  value={form.status}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, status: e.target.value as CustomSkillStatus }))
                  }
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                >
                  <option value="published">{c.optPublished}</option>
                  <option value="draft">{c.optDraft}</option>
                  <option value="disabled">{c.optDisabled}</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="skill-desc">{c.labelDescription}</Label>
              <Input
                id="skill-desc"
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                placeholder={c.placeholderDescription}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="skill-keywords">{c.labelKeywords}</Label>
              <Input
                id="skill-keywords"
                value={form.triggerKeywordsText}
                onChange={(e) => setForm((p) => ({ ...p, triggerKeywordsText: e.target.value }))}
                placeholder={c.placeholderKeywords}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="skill-prompt">{c.labelPrompt}</Label>
              <textarea
                id="skill-prompt"
                rows={4}
                value={form.instructionPrompt}
                onChange={(e) => setForm((p) => ({ ...p, instructionPrompt: e.target.value }))}
                placeholder={c.placeholderPrompt}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="skill-roles">{c.labelRoles}</Label>
                <Input
                  id="skill-roles"
                  value={form.allowedRoleCodesText}
                  onChange={(e) => setForm((p) => ({ ...p, allowedRoleCodesText: e.target.value }))}
                  placeholder={c.placeholderRoles}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="skill-kb">{c.labelKb}</Label>
                <Input
                  id="skill-kb"
                  value={form.boundKbCategoryIdsText}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, boundKbCategoryIdsText: e.target.value }))
                  }
                  placeholder={c.placeholderKb}
                />
              </div>
            </div>

            {availableTools.length > 0 && (
              <div className="space-y-1.5">
                <Label>{c.labelTools}</Label>
                <div className="grid max-h-36 grid-cols-2 gap-2 overflow-y-auto rounded-md border p-2.5">
                  {availableTools.map((tool) => {
                    const checked = form.requiredTools.includes(tool.name);
                    return (
                      <label
                        key={tool.name}
                        className="flex cursor-pointer items-start gap-2 rounded p-1 text-xs hover:bg-muted/50"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTool(tool.name)}
                          className="mt-0.5"
                        />
                        <div>
                          <div className="font-medium">{tool.label}</div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {tool.name}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {editingSkill && (
              <div className="space-y-1.5">
                <Label htmlFor="skill-note">{c.labelChangeNote}</Label>
                <Input
                  id="skill-note"
                  value={form.changeNote}
                  onChange={(e) => setForm((p) => ({ ...p, changeNote: e.target.value }))}
                  placeholder={c.placeholderChangeNote}
                />
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
                {c.cancel}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? c.saving : editingSkill ? c.saveNewVersion : c.createAndPublish}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(historySkill)} onOpenChange={(open) => !open && setHistorySkill(null)}>
        <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {historySkill
                ? fmtCopy(c.historyTitle, { name: historySkill.name, v: historySkill.versionNumber })
                : ''}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {historyError && (
              <Alert variant="destructive">
                <OctagonAlert className="h-4 w-4 shrink-0" />
                <div>
                  <AlertTitle>{c.operationFailed}</AlertTitle>
                  <AlertDescription>{historyError}</AlertDescription>
                </div>
              </Alert>
            )}
            {loadingVersions ? (
              <div className="py-6 text-center text-sm text-muted-foreground">{c.loadingVersions}</div>
            ) : versions.length === 0 ? (
              <div className="py-6 text-center text-sm text-muted-foreground">{c.noVersions}</div>
            ) : (
              versions.map((ver) => (
                <Card key={ver.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="font-mono">
                        v{ver.versionNumber}
                      </Badge>
                      <span className="text-xs text-muted-foreground">
                        {new Date(ver.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <div className="text-xs">{ver.changeNote || c.defaultChangeNote}</div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      rollingBackVersion === ver.versionNumber ||
                      ver.versionNumber === historySkill?.versionNumber
                    }
                    onClick={() => void handleRollback(ver.versionNumber)}
                  >
                    <RotateCcw className="mr-1 h-3.5 w-3.5" />
                    {ver.versionNumber === historySkill?.versionNumber
                      ? c.currentVersion
                      : rollingBackVersion === ver.versionNumber
                        ? c.rollingBack
                        : c.rollbackToThis}
                  </Button>
                </Card>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiSkillStudio() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  return (
    <AiPermissionGate
      permission={AI_PERMISSIONS.SKILL_MANAGE}
      fallback={
        <AiForbiddenState
          requiredPermission={AI_PERMISSIONS.SKILL_MANAGE}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiSkillStudioInner />
    </AiPermissionGate>
  );
}
