import React, { useCallback, useEffect, useState } from 'react';
import {
  AI_PERMISSIONS,
  type AiKnowledgeDocument,
  type HybridSearchResult,
} from '@supertoolmarket/ai-agent-core';
import {
  BookOpen,
  FileText,
  Layers,
  OctagonAlert,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AiForbiddenState,
  AiPermissionGate,
  fmtCopy,
  useAdminLocale,
  useAiAdmin,
  type AdminLocaleKey,
} from '../context/AiAdminContext';
import { useAiAdminApi } from '../api';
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

const COPY = {
  zh: {
    categories: [
      { value: 'general', label: '通用制度 (general)' },
      { value: 'finance', label: '财务报销 (finance)' },
      { value: 'hr', label: '人事考勤 (hr)' },
      { value: 'procurement', label: '采购合规 (procurement)' },
      { value: 'it', label: 'IT 与安全 (it)' },
    ],
    loadError: '加载企业知识库文档失败',
    errNoFileOrText: '请选择要上传的制度文档文件，或直接粘贴制度正文文本',
    errMissingTitle: '直接粘贴文本入库时必须填写文档标题',
    toastUpdated: '文档《{t}》已原子更新至 v{v}（父块 {p} / 子块 {ch}）',
    toastCreated: '文档《{t}》入库成功（父块 {p} / 子块 {ch}）',
    errIngest: '知识库文档入库失败，请检查文件格式与内容',
    toastDeleted: '已硬删除《{t}》及全部关联切片',
    errDelete: '删除文档失败',
    errSearch: '知识库混合检索失败',
    title: 'AI 企业知识库与父子切片治理',
    subtitle: '支持制度文档多格式解析、父子层级切分、双路 RRF 混合检索与原子版本更新/级联硬删除。',
    refresh: '刷新',
    uploadDoc: '上传制度文档',
    statDocs: '已入库文档',
    statParents: '父级上下文段落 (~1000t)',
    statChildren: '子级检索切片 (~200t)',
    searchPlaceholder: '输入问题或精确单据编号测试双路混合检索（如：高铁票报销标准 / #BX-2026-088）',
    allCategories: '全部分类',
    searching: '检索中...',
    searchBtn: '混合检索测试',
    searchHit: '命中 {n} 条父段落',
    searchMiss: '未命中（触发拒答兜底）',
    loadAlertTitle: '加载知识库失败',
    colTitle: '文档标题 / 文件名',
    colCategory: '知识分类',
    colVersion: '版本',
    colChunks: '父 / 子切片',
    colUpdatedAt: '更新时间',
    colActions: '操作',
    loadingDocs: '正在加载知识库文档...',
    emptyDocs: '暂未上传企业知识库文档，点击右上角「上传制度文档」开始入库',
    chunkCounts: '{p} 父 / {ch} 子',
    updateVersion: '更新版本',
    deleteLabel: '删除',
    readOnly: '只读',
    dialogUpdateTitle: '原子更新文档版本 · {t}',
    dialogUploadTitle: '上传企业制度文档入库',
    labelTitle: '文档标题 *',
    placeholderTitle: '如：2026 差旅报销制度',
    labelCategory: '知识分类',
    labelFile: '上传文件（PDF / DOCX / XLSX / CSV / MD / TXT，≤ 10MB）',
    labelRawText: '或直接粘贴制度文本（未选文件时生效）',
    placeholderRawText: '# 第一章 差旅报销标准\n员工出差乘坐高铁默认报销二等座，一线城市住宿标准每晚不超过 500 元。',
    cancel: '取消',
    ingesting: '切片入库中...',
    ingestBtn: '解析并入库',
    forbiddenTitle: '无权访问 AI 企业知识库',
  },
  en: {
    categories: [
      { value: 'general', label: 'General Policy (general)' },
      { value: 'finance', label: 'Finance & Expense (finance)' },
      { value: 'hr', label: 'HR & Attendance (hr)' },
      { value: 'procurement', label: 'Procurement & Compliance (procurement)' },
      { value: 'it', label: 'IT & Security (it)' },
    ],
    loadError: 'Failed to load enterprise knowledge base documents',
    errNoFileOrText: 'Please select a document file to upload, or paste the policy text directly',
    errMissingTitle: 'Document title is required when pasting text directly',
    toastUpdated: 'Document "{t}" atomically updated to v{v} ({p} parent / {ch} child chunks)',
    toastCreated: 'Document "{t}" ingested ({p} parent / {ch} child chunks)',
    errIngest: 'Failed to ingest knowledge document; please check file format and content',
    toastDeleted: 'Hard-deleted "{t}" and all associated chunks',
    errDelete: 'Failed to delete document',
    errSearch: 'Knowledge base hybrid search failed',
    title: 'AI Knowledge Base & Parent-Child Chunking',
    subtitle: 'Multi-format policy parsing, parent-child hierarchical chunking, dual-path RRF hybrid retrieval, and atomic version update / cascade hard delete.',
    refresh: 'Refresh',
    uploadDoc: 'Upload Document',
    statDocs: 'Ingested Documents',
    statParents: 'Parent Context Chunks (~1000t)',
    statChildren: 'Child Retrieval Chunks (~200t)',
    searchPlaceholder: 'Enter a question or exact ID to test hybrid search (e.g. rail reimbursement / #BX-2026-088)',
    allCategories: 'All Categories',
    searching: 'Searching...',
    searchBtn: 'Test Hybrid Search',
    searchHit: 'Matched {n} parent chunk(s)',
    searchMiss: 'No match (refusal fallback triggered)',
    loadAlertTitle: 'Failed to Load Knowledge Base',
    colTitle: 'Title / Filename',
    colCategory: 'Category',
    colVersion: 'Version',
    colChunks: 'Parent / Child',
    colUpdatedAt: 'Updated At',
    colActions: 'Actions',
    loadingDocs: 'Loading knowledge base documents...',
    emptyDocs: 'No documents uploaded yet. Click "Upload Document" in the top right to ingest.',
    chunkCounts: '{p} P / {ch} C',
    updateVersion: 'Update Version',
    deleteLabel: 'Delete',
    readOnly: 'Read-only',
    dialogUpdateTitle: 'Atomic Version Update · {t}',
    dialogUploadTitle: 'Upload Enterprise Policy Document',
    labelTitle: 'Document Title *',
    placeholderTitle: 'e.g. 2026 Travel & Expense Policy',
    labelCategory: 'Category',
    labelFile: 'Upload File (PDF / DOCX / XLSX / CSV / MD / TXT, ≤ 10MB)',
    labelRawText: 'Or paste policy text directly (used when no file is selected)',
    placeholderRawText: '# Chapter 1 Travel Reimbursement\nSecond-class high-speed rail tickets are reimbursed by default; tier-1 city lodging is capped at 500 CNY/night.',
    cancel: 'Cancel',
    ingesting: 'Chunking & ingesting...',
    ingestBtn: 'Parse & Ingest',
    forbiddenTitle: 'No access to AI Knowledge Base',
  },
  ja: {
    categories: [
      { value: 'general', label: '一般規程 (general)' },
      { value: 'finance', label: '財務・経費精算 (finance)' },
      { value: 'hr', label: '人事・勤怠 (hr)' },
      { value: 'procurement', label: '購買・コンプライアンス (procurement)' },
      { value: 'it', label: 'IT・セキュリティ (it)' },
    ],
    loadError: '企業ナレッジベース文書の読み込みに失敗しました',
    errNoFileOrText: 'アップロードする規程ファイルを選択するか、本文テキストを直接貼り付けてください',
    errMissingTitle: 'テキストを直接貼り付ける場合は文書タイトルの入力が必須です',
    toastUpdated: '文書「{t}」を v{v} へアトミック更新しました（親 {p} / 子 {ch} チャンク）',
    toastCreated: '文書「{t}」を取り込みました（親 {p} / 子 {ch} チャンク）',
    errIngest: '文書の取り込みに失敗しました。ファイル形式と内容を確認してください',
    toastDeleted: '「{t}」および関連するすべてのチャンクを完全削除しました',
    errDelete: '文書の削除に失敗しました',
    errSearch: 'ナレッジベースのハイブリッド検索に失敗しました',
    title: 'AI 企業ナレッジベース＆親子チャンク管理',
    subtitle: '規程文書のマルチフォーマット解析、親子階層チャンク分割、デュアルパス RRF ハイブリッド検索、アトミック版更新・カスケード完全削除に対応します。',
    refresh: '更新',
    uploadDoc: '規程文書をアップロード',
    statDocs: '登録済み文書',
    statParents: '親コンテキストチャンク (~1000t)',
    statChildren: '子検索チャンク (~200t)',
    searchPlaceholder: '質問または正確な伝票番号を入力してハイブリッド検索をテスト（例：新幹線精算基準 / #BX-2026-088）',
    allCategories: 'すべてのカテゴリ',
    searching: '検索中...',
    searchBtn: 'ハイブリッド検索テスト',
    searchHit: '{n} 件の親チャンクにヒット',
    searchMiss: '該当なし（回答拒否フォールバック発動）',
    loadAlertTitle: 'ナレッジベースの読み込みに失敗しました',
    colTitle: '文書タイトル / ファイル名',
    colCategory: 'カテゴリ',
    colVersion: 'バージョン',
    colChunks: '親 / 子チャンク',
    colUpdatedAt: '更新日時',
    colActions: '操作',
    loadingDocs: 'ナレッジベース文書を読み込み中...',
    emptyDocs: '企業ナレッジベース文書がまだありません。右上の「規程文書をアップロード」から登録してください。',
    chunkCounts: '親 {p} / 子 {ch}',
    updateVersion: 'バージョン更新',
    deleteLabel: '削除',
    readOnly: '読み取り専用',
    dialogUpdateTitle: 'アトミックバージョン更新 · {t}',
    dialogUploadTitle: '企業規程文書のアップロード登録',
    labelTitle: '文書タイトル *',
    placeholderTitle: '例：2026 出張旅費精算規程',
    labelCategory: 'カテゴリ',
    labelFile: 'ファイルを選択（PDF / DOCX / XLSX / CSV / MD / TXT、≤ 10MB）',
    labelRawText: 'または規程テキストを直接貼り付け（ファイル未選択時に有効）',
    placeholderRawText: '# 第1章 出張旅費基準\n出張時の新幹線は普通車指定席を基準とし、主要都市の宿泊費上限は1泊あたり500元とします。',
    cancel: 'キャンセル',
    ingesting: '分割・登録中...',
    ingestBtn: '解析して登録',
    forbiddenTitle: 'AI 企業ナレッジベースへのアクセス権限がありません',
  },
} as const satisfies Record<AdminLocaleKey, Record<string, unknown>>;

function AiKnowledgeManagerInner() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  const { hasPermission } = useAiAdmin();
  const api = useAiAdminApi();
  const { toasts, toast, dismiss } = useAdminToast();
  const canManageKnowledge = hasPermission(AI_PERMISSIONS.KNOWLEDGE_MANAGE);

  const [docs, setDocs] = useState<AiKnowledgeDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchCategory, setSearchCategory] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<HybridSearchResult | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [updatingDoc, setUpdatingDoc] = useState<AiKnowledgeDocument | null>(null);
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('finance');
  const [file, setFile] = useState<File | null>(null);
  const [rawText, setRawText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    setPageError(null);
    try {
      const list = await api.listAiKnowledgeDocuments();
      setDocs(list);
    } catch (err: any) {
      setPageError(extractErrorMessage(err, c.loadError));
    } finally {
      setLoading(false);
    }
  }, [api, c.loadError]);

  useEffect(() => {
    void fetchDocuments();
  }, [fetchDocuments]);

  const openUploadDialog = (target?: AiKnowledgeDocument) => {
    setUpdatingDoc(target || null);
    setTitle(target?.title || '');
    setCategoryId(target?.categoryId || 'finance');
    setFile(null);
    setRawText('');
    setDialogError(null);
    setDialogOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDialogError(null);

    if (!file && !rawText.trim()) {
      setDialogError(c.errNoFileOrText);
      return;
    }
    if (!title.trim() && !file) {
      setDialogError(c.errMissingTitle);
      return;
    }

    setSubmitting(true);
    try {
      const saved = await api.ingestAiKnowledgeDocument({
        documentId: updatingDoc?.id,
        categoryId,
        title: title.trim() || undefined,
        file: file || undefined,
        text: file ? undefined : rawText.trim(),
      });
      toast.success(
        updatingDoc
          ? fmtCopy(c.toastUpdated, {
              t: saved.title,
              v: saved.version,
              p: saved.parentChunkCount,
              ch: saved.childChunkCount,
            })
          : fmtCopy(c.toastCreated, {
              t: saved.title,
              p: saved.parentChunkCount,
              ch: saved.childChunkCount,
            }),
      );
      setDialogOpen(false);
      await fetchDocuments();
    } catch (err: any) {
      setDialogError(extractErrorMessage(err, c.errIngest));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (doc: AiKnowledgeDocument) => {
    try {
      await api.deleteAiKnowledgeDocument(doc.id);
      toast.success(fmtCopy(c.toastDeleted, { t: doc.title }));
      await fetchDocuments();
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errDelete));
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await api.searchAiKnowledge({
        query: searchQuery.trim(),
        categoryIds: searchCategory ? [searchCategory] : undefined,
        topK: 5,
      });
      setSearchResult(res);
    } catch (err: any) {
      toast.error(extractErrorMessage(err, c.errSearch));
    } finally {
      setSearching(false);
    }
  };

  const totalParents = docs.reduce((acc, d) => acc + (d.parentChunkCount || 0), 0);
  const totalChildren = docs.reduce((acc, d) => acc + (d.childChunkCount || 0), 0);

  return (
    <div className="stm-agent-root p-6 space-y-5" data-testid="ai-knowledge-page">
      <AdminToastRegion toasts={toasts} onDismiss={dismiss} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-primary" />
            <span>{c.title}</span>
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {c.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void fetchDocuments()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 mr-1 ${loading ? 'animate-spin' : ''}`} />
            {c.refresh}
          </Button>
          {canManageKnowledge && (
            <Button size="sm" onClick={() => openUploadDialog()}>
              <Plus className="w-4 h-4 mr-1" />
              {c.uploadDoc}
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground">{c.statDocs}</div>
            <div className="text-2xl font-semibold mt-1">{docs.length}</div>
          </div>
          <FileText className="w-7 h-7 text-primary/80" />
        </Card>
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground">{c.statParents}</div>
            <div className="text-2xl font-semibold mt-1">{totalParents}</div>
          </div>
          <Layers className="w-7 h-7 text-emerald-600/80" />
        </Card>
        <Card className="p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-muted-foreground">{c.statChildren}</div>
            <div className="text-2xl font-semibold mt-1">{totalChildren}</div>
          </div>
          <Search className="w-7 h-7 text-amber-500/80" />
        </Card>
      </div>

      <Card className="p-4 space-y-3">
        <form onSubmit={(e) => void handleSearch(e)} className="flex flex-wrap items-center gap-2">
          <Input
            className="flex-1 min-w-[240px]"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={c.searchPlaceholder}
          />
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            value={searchCategory}
            onChange={(e) => setSearchCategory(e.target.value)}
          >
            <option value="">{c.allCategories}</option>
            {c.categories.map((cat) => (
              <option key={cat.value} value={cat.value}>
                {cat.label}
              </option>
            ))}
          </select>
          <Button type="submit" size="sm" disabled={searching || !searchQuery.trim()}>
            <Search className="w-4 h-4 mr-1" />
            {searching ? c.searching : c.searchBtn}
          </Button>
        </form>

        {searchResult && (
          <div className="rounded-lg border border-border bg-muted/20 p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Badge variant={searchResult.grounded ? 'default' : 'secondary'}>
                  {searchResult.grounded
                    ? fmtCopy(c.searchHit, { n: searchResult.citations.length })
                    : c.searchMiss}
                </Badge>
                <span className="font-mono text-[11px] text-muted-foreground">
                  Tier: {searchResult.tier}
                </span>
              </div>
            </div>

            {!searchResult.grounded ? (
              <p className="text-muted-foreground">{searchResult.fallbackMessage}</p>
            ) : (
              <div className="space-y-2">
                {searchResult.citations.map((cit) => (
                  <div
                    key={cit.parentChunkId}
                    className="rounded border border-border bg-background p-2.5 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">
                        [{cit.index}] 《{cit.documentTitle}》
                        {cit.sectionTitle ? ` · ${cit.sectionTitle}` : ''}
                        {cit.pageNumber ? ` (P.${cit.pageNumber})` : ''}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline" className="text-[10px]">
                          {cit.matchType}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          RRF {cit.score}
                        </span>
                      </div>
                    </div>
                    <p className="text-muted-foreground whitespace-pre-wrap leading-relaxed">
                      {cit.parentContent}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Card>

      {pageError && (
        <Alert variant="destructive">
          <OctagonAlert className="w-4 h-4 shrink-0" />
          <div>
            <AlertTitle>{c.loadAlertTitle}</AlertTitle>
            <AlertDescription>{pageError}</AlertDescription>
          </div>
        </Alert>
      )}

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-muted/50 border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-3 px-4 font-medium">{c.colTitle}</th>
                <th className="py-3 px-4 font-medium">{c.colCategory}</th>
                <th className="py-3 px-4 font-medium">{c.colVersion}</th>
                <th className="py-3 px-4 font-medium">{c.colChunks}</th>
                <th className="py-3 px-4 font-medium">{c.colUpdatedAt}</th>
                <th className="py-3 px-4 font-medium text-right">{c.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {docs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    {loading ? c.loadingDocs : c.emptyDocs}
                  </td>
                </tr>
              ) : (
                docs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-muted/30 transition-colors">
                    <td className="py-3 px-4 align-top">
                      <div className="font-medium">{doc.title}</div>
                      <div className="font-mono text-xs text-muted-foreground mt-0.5">
                        {doc.fileName}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <Badge variant="outline">{doc.categoryId}</Badge>
                    </td>
                    <td className="py-3 px-4 align-top">
                      <Badge variant="secondary" className="font-mono">
                        v{doc.version}
                      </Badge>
                    </td>
                    <td className="py-3 px-4 align-top font-mono text-xs">
                      {fmtCopy(c.chunkCounts, {
                        p: doc.parentChunkCount,
                        ch: doc.childChunkCount,
                      })}
                    </td>
                    <td className="py-3 px-4 align-top text-xs text-muted-foreground">
                      {new Date(doc.updatedAt).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 align-top text-right">
                      {canManageKnowledge ? (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openUploadDialog(doc)}
                          >
                            <Upload className="w-3.5 h-3.5 mr-1" />
                            {c.updateVersion}
                          </Button>
                          <Button variant="ghost" size="sm" aria-label={c.deleteLabel} onClick={() => void handleDelete(doc)}>
                            <Trash2 className="w-3.5 h-3.5 text-destructive" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">{c.readOnly}</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) setDialogError(null);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {updatingDoc
                ? fmtCopy(c.dialogUpdateTitle, { t: updatingDoc.title })
                : c.dialogUploadTitle}
            </DialogTitle>
          </DialogHeader>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {dialogError && (
              <Alert variant="destructive">
                <OctagonAlert className="w-4 h-4 shrink-0" />
                <AlertDescription>{dialogError}</AlertDescription>
              </Alert>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="kb-title">{c.labelTitle}</Label>
                <Input
                  id="kb-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={c.placeholderTitle}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-cat">{c.labelCategory}</Label>
                <select
                  id="kb-cat"
                  className="w-full h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  {c.categories.map((cat) => (
                    <option key={cat.value} value={cat.value}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-file">
                {c.labelFile}
              </Label>
              <Input
                id="kb-file"
                type="file"
                accept=".pdf,.docx,.xlsx,.xls,.csv,.md,.markdown,.txt,.json"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setFile(f);
                  if (f && !title.trim()) {
                    setTitle(f.name.replace(/\.[^.]+$/, ''));
                  }
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-text">{c.labelRawText}</Label>
              <textarea
                id="kb-text"
                rows={5}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={c.placeholderRawText}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-ring"
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                {c.cancel}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? c.ingesting : c.ingestBtn}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AiKnowledgeManager() {
  const lang = useAdminLocale();
  const c = COPY[lang];
  return (
    <AiPermissionGate
      permission={[AI_PERMISSIONS.KNOWLEDGE_VIEW, AI_PERMISSIONS.KNOWLEDGE_MANAGE]}
      fallback={
        <AiForbiddenState
          requiredPermission={[AI_PERMISSIONS.KNOWLEDGE_VIEW, AI_PERMISSIONS.KNOWLEDGE_MANAGE]}
          title={c.forbiddenTitle}
        />
      }
    >
      <AiKnowledgeManagerInner />
    </AiPermissionGate>
  );
}
