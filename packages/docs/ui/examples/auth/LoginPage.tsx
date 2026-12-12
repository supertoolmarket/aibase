import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  CredentialUpgradeDialog,
  useAuthStore,
  useLoginFlow,
  useTranslation,
  type LoginPageProps,
} from '@supertoolmarket/admin-ui';

const COPY = {
  zh: {
    brandSubtitle: 'Level 2 定制门户',
    badge: 'Headless AIBase 认证引擎 · 整页自由定制',
    heroTitle1: '企业级智能协同中枢，',
    heroTitle2: '由你完全掌控品牌视觉。',
    heroDesc:
      '当前页面完全由消费端自主编写 DOM 与样式，底层通过 useLoginFlow() 无头 Hook 无缝接入账密校验、MFA、强制改密、多租户路由与三方 SSO。',
    feat1Title: '零耦合抽离',
    feat1Desc: '100% 自由排版',
    feat2Title: '全链路状态机',
    feat2Desc: 'MFA / 改密 / 选租户',
    feat3Title: '多语言 + 三方登录',
    feat3Desc: 'i18n / Google SSO',
    welcome: '欢迎回来',
    subtitle: '输入您的企业账号凭据以进入工作台',
    passwordLabel: '登录密码',
    passwordPlaceholder: '请输入密码',
    signingIn: '正在验证身份...',
    signIn: '登录工作台',
    orContinue: '或使用第三方账号登录',
    googleBtn: '使用 Google 账号登录',
    googleDemoNotice:
      '演示提示：此处为 Level 2 自定义 Google OAuth 入口。实际接入时在此跳转企业 SSO / Google OAuth 回调地址即可（当前本地预览未配置 Google Client ID）。',
    noAccount: '还没有企业账号？',
    registerNow: '立即注册',
    mfaTitle: '两步安全验证',
    mfaDesc: '请输入身份验证器中的 6 位动态验证码',
    back: '返回',
    verifying: '验证中...',
    confirm: '确认',
    resetTitle: '首次 / 重置后需修改密码',
    resetDesc: '请设置不少于 8 位且包含字母与数字的新密码',
    newPwd: '新密码',
    confirmPwd: '确认新密码',
    saving: '正在保存...',
    saveAndEnter: '确认修改并进入',
    selectTenantTitle: '选择工作空间',
    selectTenantDesc: '请选择要进入的企业租户',
    noTenantTitle: '暂未加入企业空间',
    noTenantDesc: '请联系企业管理员将您的账号添加为成员。',
    backToLogin: '返回登录',
  },
  en: {
    brandSubtitle: 'Level 2 Custom Portal',
    badge: 'Headless AIBase Auth Engine · Full-Page Custom UI',
    heroTitle1: 'Enterprise AI Workspace,',
    heroTitle2: 'crafted in your own brand.',
    heroDesc:
      'This entire login page is owned by the consumer app while powered by useLoginFlow() for credentials, i18n errors, MFA, forced password reset, and multi-tenant routing.',
    feat1Title: 'Zero UI Coupling',
    feat1Desc: '100% Custom Layout',
    feat2Title: 'Full State Machine',
    feat2Desc: 'MFA / Reset / Tenants',
    feat3Title: 'i18n + Social SSO',
    feat3Desc: 'Multi-lang / Google',
    welcome: 'Welcome back',
    subtitle: 'Sign in with your enterprise credentials to continue',
    passwordLabel: 'Password',
    passwordPlaceholder: 'Enter your password',
    signingIn: 'Signing in...',
    signIn: 'Sign in to Workspace',
    orContinue: 'or continue with',
    googleBtn: 'Continue with Google',
    googleDemoNotice:
      'Preview notice: This demonstrates a Level 2 custom Google OAuth button. Connect it to your enterprise OAuth/OIDC redirect endpoint when Google Client ID is configured.',
    noAccount: "Don't have an account?",
    registerNow: 'Create one',
    mfaTitle: 'Two-Factor Verification',
    mfaDesc: 'Enter the 6-digit code from your authenticator app',
    back: 'Back',
    verifying: 'Verifying...',
    confirm: 'Verify',
    resetTitle: 'Password Update Required',
    resetDesc: 'Set a new password with at least 8 characters including letters and digits',
    newPwd: 'New password',
    confirmPwd: 'Confirm new password',
    saving: 'Saving...',
    saveAndEnter: 'Update & Continue',
    selectTenantTitle: 'Select Workspace',
    selectTenantDesc: 'Choose an organization tenant to enter',
    noTenantTitle: 'No Workspace Assigned',
    noTenantDesc: 'Please contact your administrator to be added as a member.',
    backToLogin: 'Back to Sign In',
  },
  ja: {
    brandSubtitle: 'Level 2 カスタムポータル',
    badge: 'Headless AIBase 認証エンジン · フルページカスタム',
    heroTitle1: 'エンタープライズ AI ハブ、',
    heroTitle2: '自社ブランドで自在に構築。',
    heroDesc:
      'このログイン画面はコンシューマー側で自由にデザインされ、useLoginFlow() により認証・MFA・パスワード変更・マルチテナント選択をシームレスに統合しています。',
    feat1Title: 'UI 完全分離',
    feat1Desc: '自由なレイアウト',
    feat2Title: '完全な状態管理',
    feat2Desc: 'MFA / 初期化 / テナント',
    feat3Title: '多言語 + SSO',
    feat3Desc: 'i18n / Google 連携',
    welcome: 'おかえりなさい',
    subtitle: 'アカウント情報を入力してワークスペースへログイン',
    passwordLabel: 'パスワード',
    passwordPlaceholder: 'パスワードを入力',
    signingIn: '認証中...',
    signIn: 'ワークスペースにログイン',
    orContinue: 'または外部アカウントで続行',
    googleBtn: 'Google でログイン',
    googleDemoNotice:
      'プレビュー案内：Level 2 カスタム Google OAuth ボタンのデモです。本番環境では企業の OAuth/OIDC リダイレクト先を接続してください。',
    noAccount: 'アカウントをお持ちでないですか？',
    registerNow: '新規登録',
    mfaTitle: '二要素認証',
    mfaDesc: '認証アプリの 6 桁コードを入力してください',
    back: '戻る',
    verifying: '確認中...',
    confirm: '確認',
    resetTitle: 'パスワード変更が必要です',
    resetDesc: '英字と数字を含む 8 文字以上の新しいパスワードを設定してください',
    newPwd: '新しいパスワード',
    confirmPwd: '新しいパスワード（確認）',
    saving: '保存中...',
    saveAndEnter: '変更して続行',
    selectTenantTitle: 'ワークスペースを選択',
    selectTenantDesc: 'アクセスする組織テナントを選択してください',
    noTenantTitle: '所属テナントがありません',
    noTenantDesc: '管理者にお問い合わせのうえメンバー追加を依頼してください。',
    backToLogin: 'ログインに戻る',
  },
} as const;

type LangKey = keyof typeof COPY;

function resolveLang(raw?: string): LangKey {
  const l = (raw || 'zh').toLowerCase();
  if (l.startsWith('en')) return 'en';
  if (l.startsWith('ja')) return 'ja';
  return 'zh';
}

function GoogleIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export default function LoginPage({ onSuccess }: LoginPageProps) {
  const { i18n } = useTranslation();
  const flow = useLoginFlow({ onSuccess });
  const [googleNotice, setGoogleNotice] = useState(false);

  const lang = resolveLang(i18n.language);
  const c = COPY[lang];

  const switchLang = (next: LangKey) => {
    void i18n.changeLanguage(next);
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-zinc-50 text-zinc-900">
      {/* Left: Deep Obsidian Brand Showcase */}
      <aside className="relative hidden lg:flex lg:col-span-7 flex-col justify-between overflow-hidden bg-[#090D16] p-12 text-zinc-100">
        <div
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(255,255,255,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.06) 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />
        <div
          className="pointer-events-none absolute -top-32 -left-32 h-[480px] w-[480px] rounded-full blur-3xl opacity-25"
          style={{ background: 'radial-gradient(circle, #6366f1 0%, transparent 70%)' }}
        />
        <div
          className="pointer-events-none absolute -bottom-40 right-0 h-[420px] w-[420px] rounded-full blur-3xl opacity-20"
          style={{ background: 'radial-gradient(circle, #f59e0b 0%, transparent 70%)' }}
        />

        <div className="relative z-10 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 border border-white/15 backdrop-blur-sm">
            <Sparkles className="h-5 w-5 text-amber-300" />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-wide text-white">AURORA ENTERPRISE</div>
            <div className="text-[11px] uppercase tracking-[0.2em] text-zinc-400">{c.brandSubtitle}</div>
          </div>
        </div>

        <div className="relative z-10 max-w-xl space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 py-1 text-xs text-zinc-300 backdrop-blur-sm">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            <span>{c.badge}</span>
          </div>

          <h1 className="text-4xl xl:text-5xl font-semibold tracking-tight leading-[1.15] text-white">
            {c.heroTitle1}
            <span className="block text-transparent bg-clip-text bg-gradient-to-r from-amber-200 via-amber-100 to-indigo-200 mt-1">
              {c.heroTitle2}
            </span>
          </h1>

          <p className="text-sm leading-relaxed text-zinc-400 max-w-md">{c.heroDesc}</p>

          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-white/10">
            <div>
              <div className="text-xs font-medium text-white">{c.feat1Title}</div>
              <div className="text-[11px] text-zinc-400 mt-1">{c.feat1Desc}</div>
            </div>
            <div>
              <div className="text-xs font-medium text-white">{c.feat2Title}</div>
              <div className="text-[11px] text-zinc-400 mt-1">{c.feat2Desc}</div>
            </div>
            <div>
              <div className="text-xs font-medium text-white">{c.feat3Title}</div>
              <div className="text-[11px] text-zinc-400 mt-1">{c.feat3Desc}</div>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between text-xs text-zinc-500">
          <span>© 2026 Aurora Workspace · Powered by AIBase</span>
          <span className="font-mono">Headless Auth Preview</span>
        </div>
      </aside>

      {/* Right: Crisp Architectural Form Surface */}
      <main className="lg:col-span-5 relative flex items-center justify-center p-6 sm:p-10 bg-white">
        {/* Top-Right Language Switcher */}
        <div className="absolute top-5 right-5 flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50/80 p-1 text-xs">
          <Globe className="ml-1.5 h-3.5 w-3.5 text-zinc-400" />
          {(['zh', 'en', 'ja'] as const).map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => switchLang(code)}
              className={`rounded-full px-2.5 py-1 font-medium transition cursor-pointer ${
                lang === code
                  ? 'bg-zinc-950 text-white shadow-xs'
                  : 'text-zinc-600 hover:text-zinc-950'
              }`}
            >
              {code === 'zh' ? '中文' : code === 'en' ? 'EN' : '日本語'}
            </button>
          ))}
        </div>

        <div className="w-full max-w-[380px] space-y-6 pt-8 lg:pt-0">
          <div className="flex lg:hidden items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-950 text-amber-300">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="font-semibold text-sm tracking-wide">AURORA ENTERPRISE</span>
          </div>

          {flow.step === 'credentials' && (
            <>
              <div className="space-y-2">
                <h2 className="text-2xl font-semibold tracking-tight text-zinc-950">{c.welcome}</h2>
                <p className="text-sm text-zinc-500">{c.subtitle}</p>
              </div>

              {flow.errorMessage && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/80 px-3.5 py-3 text-xs text-red-700"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
                  <span className="leading-relaxed font-medium">{flow.errorMessage}</span>
                </div>
              )}

              <form onSubmit={flow.submitLogin} className="space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="custom-identifier" className="block text-xs font-medium text-zinc-700">
                    {flow.identifierLabel}
                  </label>
                  <input
                    id="custom-identifier"
                    value={flow.identifier}
                    onChange={(e) => flow.setIdentifier(e.target.value)}
                    placeholder={flow.identifierPlaceholder}
                    autoComplete="username"
                    disabled={flow.loading}
                    required
                    className="w-full rounded-xl border border-zinc-200 bg-zinc-50/50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 transition focus:border-zinc-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="custom-password" className="block text-xs font-medium text-zinc-700">
                    {c.passwordLabel}
                  </label>
                  <div className="relative">
                    <input
                      id="custom-password"
                      type={flow.showPassword ? 'text' : 'password'}
                      value={flow.password}
                      onChange={(e) => flow.setPassword(e.target.value)}
                      placeholder={c.passwordPlaceholder}
                      autoComplete="current-password"
                      disabled={flow.loading}
                      required
                      className="w-full rounded-xl border border-zinc-200 bg-zinc-50/50 pl-3.5 pr-10 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 transition focus:border-zinc-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                    />
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => flow.setShowPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                    >
                      {flow.showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={flow.loading}
                  className="group w-full flex items-center justify-center gap-2 rounded-xl bg-zinc-950 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-800 disabled:opacity-60 cursor-pointer"
                >
                  <span>{flow.loading ? c.signingIn : c.signIn}</span>
                  {!flow.loading && (
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  )}
                </button>
              </form>

              {/* Social SSO Divider & Google Button */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t border-zinc-200" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
                  <span className="bg-white px-3 text-zinc-400">{c.orContinue}</span>
                </div>
              </div>

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setGoogleNotice((v) => !v)}
                  className="w-full flex items-center justify-center gap-2.5 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-sm font-medium text-zinc-800 shadow-2xs transition hover:bg-zinc-50 hover:border-zinc-300 cursor-pointer"
                >
                  <GoogleIcon />
                  <span>{c.googleBtn}</span>
                </button>

                {googleNotice && (
                  <div className="flex items-start gap-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2.5 text-xs text-indigo-800">
                    <Info className="h-4 w-4 shrink-0 mt-0.5 text-indigo-600" />
                    <span className="leading-relaxed">{c.googleDemoNotice}</span>
                  </div>
                )}
              </div>

              {flow.allowRegister && (
                <div className="pt-1 text-center text-xs text-zinc-500">
                  {c.noAccount}
                  <button
                    type="button"
                    onClick={flow.goToRegister}
                    className="ml-1.5 font-medium text-zinc-950 underline underline-offset-4 hover:opacity-75 cursor-pointer"
                  >
                    {c.registerNow}
                  </button>
                </div>
              )}
            </>
          )}

          {flow.step === 'mfa' && (
            <div className="space-y-5">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <KeyRound className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-xl font-semibold text-zinc-950">{c.mfaTitle}</h2>
                <p className="text-sm text-zinc-500">{c.mfaDesc}</p>
              </div>
              {flow.mfaError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {flow.mfaError}
                </div>
              )}
              <form onSubmit={flow.submitMfa} className="space-y-4">
                <input
                  inputMode="numeric"
                  maxLength={6}
                  value={flow.mfaCode}
                  onChange={(e) => flow.setMfaCode(e.target.value.replace(/\D/g, ''))}
                  placeholder="000000"
                  autoFocus
                  required
                  className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-center font-mono text-lg tracking-[0.4em] focus:border-zinc-900 focus:outline-none"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={flow.cancelMfa}
                    className="flex-1 rounded-xl border border-zinc-200 py-2.5 text-sm font-medium text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                  >
                    {c.back}
                  </button>
                  <button
                    type="submit"
                    disabled={flow.verifying}
                    className="flex-1 rounded-xl bg-zinc-950 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 cursor-pointer"
                  >
                    {flow.verifying ? c.verifying : c.confirm}
                  </button>
                </div>
              </form>
            </div>
          )}

          {flow.step === 'password_reset' && (
            <div className="space-y-5">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                <Lock className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-xl font-semibold text-zinc-950">{c.resetTitle}</h2>
                <p className="text-sm text-zinc-500">{c.resetDesc}</p>
              </div>
              {flow.resetError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {flow.resetError}
                </div>
              )}
              <form onSubmit={flow.submitPasswordReset} className="space-y-4">
                <input
                  type="password"
                  value={flow.newPwd}
                  onChange={(e) => flow.setNewPwd(e.target.value)}
                  placeholder={c.newPwd}
                  required
                  className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm focus:border-zinc-900 focus:outline-none"
                />
                <input
                  type="password"
                  value={flow.newPwd2}
                  onChange={(e) => flow.setNewPwd2(e.target.value)}
                  placeholder={c.confirmPwd}
                  required
                  className="w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm focus:border-zinc-900 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={flow.resetting}
                  className="w-full rounded-xl bg-zinc-950 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 cursor-pointer"
                >
                  {flow.resetting ? c.saving : c.saveAndEnter}
                </button>
              </form>
            </div>
          )}

          {flow.step === 'select_tenant' && (
            <div className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-xl font-semibold text-zinc-950">{c.selectTenantTitle}</h2>
                <p className="text-sm text-zinc-500">{c.selectTenantDesc}</p>
              </div>
              {flow.tenantSelectError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {flow.tenantSelectError}
                </div>
              )}
              <div className="space-y-2">
                {flow.tenantsToDisplay.map((tenant) => (
                  <button
                    key={tenant.tenantId}
                    type="button"
                    disabled={flow.selectingTenant}
                    onClick={() => void flow.selectTenant(tenant.tenantId)}
                    className="w-full flex items-center justify-between rounded-xl border border-zinc-200 p-3.5 text-left transition hover:border-zinc-900 hover:bg-zinc-50 cursor-pointer"
                  >
                    <div className="flex items-center gap-3">
                      <Building2 className="h-4 w-4 text-zinc-500" />
                      <div>
                        <div className="text-sm font-medium text-zinc-900">{tenant.name}</div>
                        <div className="text-xs font-mono text-zinc-400">{tenant.tenantId}</div>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-zinc-400" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {flow.step === 'no_tenant' && (
            <div className="space-y-4">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700">
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <h2 className="text-xl font-semibold text-zinc-950">{c.noTenantTitle}</h2>
              <p className="text-sm text-zinc-500">{c.noTenantDesc}</p>
              <button
                type="button"
                onClick={flow.dismissNoTenant}
                className="w-full rounded-xl bg-zinc-950 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                {c.backToLogin}
              </button>
            </div>
          )}
        </div>
      </main>

      <CredentialUpgradeDialog
        open={flow.upgradeRequired}
        tenantId={flow.upgradeTargetTenantId}
        onCancel={() => useAuthStore.getState().cancelCredentialUpgrade()}
        onSuccess={async () => {
          if (flow.upgradeTargetTenantId) {
            await flow.onCredentialUpgraded(flow.upgradeTargetTenantId);
          }
        }}
      />
    </div>
  );
}
