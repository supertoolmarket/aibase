import React from 'react';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  ShieldCheck,
  Sparkles,
  UserPlus,
} from 'lucide-react';
import {
  useRegisterFlow,
  useTranslation,
  type RegisterPageProps,
} from '@supertoolmarket/admin-ui';

const COPY = {
  zh: {
    brandSubtitle: 'Level 2 定制门户',
    badge: 'Headless AIBase 注册引擎 · 整页自由定制',
    heroTitle1: '快速开通企业账号，',
    heroTitle2: '即刻接入智能工作台。',
    heroDesc:
      '本页面通过 src/auth/RegisterPage.tsx 约定目录自动注入，保留 AIBase 密码强度校验、租户绑定与多语言状态机，视觉样式 100% 独立定制。',
    feature1Title: '标准账号体系',
    feature1Desc: '支持手机号、邮箱或用户名注册，自动校验密码复杂度',
    feature2Title: '租户自动关联',
    feature2Desc: '注册后自动识别所属工作空间并完成安全登录',
    footerLeft: 'Acme Enterprise · Powered by AIBase',
    footerRight: 'src/auth/RegisterPage.tsx 约定加载',
    title: '创建企业账号',
    subtitle: '填写基本信息以完成账号注册',
    disabledTitle: '暂未开放自助注册',
    disabledDesc: '当前平台已关闭自助注册，请联系企业管理员为您开通账号。',
    backToLogin: '返回登录',
    identifierLabel: '手机号 / 邮箱',
    identifierPlaceholder: '13800000000 或 name@company.com',
    displayNameLabel: '显示名称（可选）',
    displayNamePlaceholder: '例如：张明',
    passwordLabel: '登录密码',
    passwordPlaceholder: '至少 8 位，需同时包含字母和数字',
    confirmPasswordLabel: '确认密码',
    confirmPasswordPlaceholder: '再次输入登录密码',
    submit: '立即注册',
    submitting: '正在创建账号...',
    hasAccount: '已有企业账号？',
    loginNow: '返回登录',
  },
  en: {
    brandSubtitle: 'Level 2 Custom Portal',
    badge: 'Headless AIBase Auth Engine · Full-Page Custom UI',
    heroTitle1: 'Create your enterprise account,',
    heroTitle2: 'join your workspace in seconds.',
    heroDesc:
      'Auto-discovered from src/auth/RegisterPage.tsx. Powered by useRegisterFlow for password rules, tenant binding, and i18n while giving you 100% visual control.',
    feature1Title: 'Unified Identity',
    feature1Desc: 'Register with phone or email with built-in password policy validation',
    feature2Title: 'Tenant Binding',
    feature2Desc: 'Automatically routes new accounts to their authorized workspace',
    footerLeft: 'Acme Enterprise · Powered by AIBase',
    footerRight: 'Loaded via src/auth/RegisterPage.tsx',
    title: 'Create your account',
    subtitle: 'Enter your details to get started',
    disabledTitle: 'Self-Registration Disabled',
    disabledDesc: 'Self-service sign up is currently disabled. Please contact your administrator.',
    backToLogin: 'Back to Sign In',
    identifierLabel: 'Phone or Email',
    identifierPlaceholder: 'name@company.com or phone number',
    displayNameLabel: 'Display Name (Optional)',
    displayNamePlaceholder: 'e.g. Alex Chen',
    passwordLabel: 'Password',
    passwordPlaceholder: 'At least 8 chars with letters and numbers',
    confirmPasswordLabel: 'Confirm Password',
    confirmPasswordPlaceholder: 'Re-enter your password',
    submit: 'Create Account',
    submitting: 'Creating account...',
    hasAccount: 'Already have an account?',
    loginNow: 'Sign in',
  },
  ja: {
    brandSubtitle: 'Level 2 カスタムポータル',
    badge: 'Headless AIBase 認証エンジン · フルページカスタムUI',
    heroTitle1: 'エンタープライズアカウント作成、',
    heroTitle2: 'すぐにワークスペースへ参加。',
    heroDesc:
      'src/auth/RegisterPage.tsx から自動検出されます。useRegisterFlow によりパスワード検証・テナント連携・多言語対応を維持したまま自由にUIを構築できます。',
    feature1Title: '統合アカウント基盤',
    feature1Desc: '電話番号またはメールアドレスでの登録とパスワードポリシー検証に対応',
    feature2Title: 'テナント自動連携',
    feature2Desc: '登録後、権限のあるワークスペースへ安全にルーティングします',
    footerLeft: 'Acme Enterprise · Powered by AIBase',
    footerRight: 'src/auth/RegisterPage.tsx で自動読込',
    title: 'アカウントを作成',
    subtitle: '基本情報を入力して登録を完了してください',
    disabledTitle: '新規登録は無効です',
    disabledDesc: '現在セルフ登録は無効になっています。管理者にお問い合わせください。',
    backToLogin: 'ログインへ戻る',
    identifierLabel: '電話番号 / メールアドレス',
    identifierPlaceholder: 'name@company.com または電話番号',
    displayNameLabel: '表示名（任意）',
    displayNamePlaceholder: '例：田中 太郎',
    passwordLabel: 'パスワード',
    passwordPlaceholder: '8文字以上、英字と数字を含む',
    confirmPasswordLabel: 'パスワード（確認）',
    confirmPasswordPlaceholder: 'パスワードを再入力',
    submit: 'アカウント作成',
    submitting: 'アカウント作成中...',
    hasAccount: 'すでにアカウントをお持ちですか？',
    loginNow: 'ログイン',
  },
} as const;

type LangKey = keyof typeof COPY;

function resolveLang(raw: string | undefined): LangKey {
  if (raw?.startsWith('en')) return 'en';
  if (raw?.startsWith('ja')) return 'ja';
  return 'zh';
}

export default function RegisterPage({ onSuccess }: RegisterPageProps) {
  const flow = useRegisterFlow({ onSuccess });
  const { i18n } = useTranslation();
  const lang = resolveLang(i18n.resolvedLanguage || i18n.language);
  const c = COPY[lang];

  const brandName = flow.platformBranding?.platformName || 'Acme AI Studio';

  const switchLanguage = (next: LangKey) => {
    void i18n.changeLanguage(next);
  };

  return (
    <div className="min-h-screen w-full grid lg:grid-cols-12 bg-zinc-950 text-zinc-100">
      {/* Left Brand Showcase */}
      <aside className="relative hidden lg:flex lg:col-span-6 flex-col justify-between overflow-hidden p-12 bg-gradient-to-br from-slate-950 via-indigo-950 to-zinc-950 border-r border-white/10">
        <div className="pointer-events-none absolute -top-24 -left-24 h-96 w-96 rounded-full bg-indigo-500/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -right-24 h-96 w-96 rounded-full bg-cyan-500/15 blur-3xl" />

        <div className="relative flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20 backdrop-blur">
            <Building2 className="h-5 w-5 text-indigo-300" />
          </div>
          <div>
            <div className="text-base font-semibold tracking-tight text-white">{brandName}</div>
            <div className="text-xs text-indigo-200/70">{c.brandSubtitle}</div>
          </div>
        </div>

        <div className="relative space-y-6 max-w-lg">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-400/25 bg-indigo-500/10 px-3 py-1 text-xs text-indigo-200">
            <Sparkles className="h-3.5 w-3.5" />
            <span>{c.badge}</span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight text-white leading-tight">
            {c.heroTitle1}
            <br />
            <span className="bg-gradient-to-r from-indigo-300 via-cyan-200 to-white bg-clip-text text-transparent">
              {c.heroTitle2}
            </span>
          </h1>
          <p className="text-sm leading-relaxed text-zinc-300/85">{c.heroDesc}</p>

          <div className="grid grid-cols-2 gap-4 pt-2">
            <div className="rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur-sm">
              <ShieldCheck className="h-4 w-4 text-emerald-400 mb-2" />
              <div className="text-xs font-medium text-white">{c.feature1Title}</div>
              <div className="text-[11px] text-zinc-400 mt-1">{c.feature1Desc}</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/5 p-4 backdrop-blur-sm">
              <CheckCircle2 className="h-4 w-4 text-cyan-400 mb-2" />
              <div className="text-xs font-medium text-white">{c.feature2Title}</div>
              <div className="text-[11px] text-zinc-400 mt-1">{c.feature2Desc}</div>
            </div>
          </div>
        </div>

        <div className="relative flex items-center justify-between text-xs text-zinc-400">
          <span>{c.footerLeft}</span>
          <span>{c.footerRight}</span>
        </div>
      </aside>

      {/* Right Register Panel */}
      <main className="relative lg:col-span-6 flex items-center justify-center bg-white text-zinc-900 px-6 py-12">
        <div className="absolute top-5 right-6 flex items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 p-1 text-xs">
          <Globe className="h-3.5 w-3.5 text-zinc-400 ml-1.5 mr-0.5" />
          {(
            [
              ['zh', '中文'],
              ['en', 'EN'],
              ['ja', '日本語'],
            ] as const
          ).map(([code, label]) => (
            <button
              key={code}
              type="button"
              onClick={() => switchLanguage(code)}
              className={`rounded-full px-2.5 py-1 font-medium transition cursor-pointer ${
                lang === code
                  ? 'bg-zinc-950 text-white shadow-2xs'
                  : 'text-zinc-600 hover:text-zinc-950'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="w-full max-w-[400px] space-y-7">
          {!flow.allowRegister ? (
            <div className="space-y-5 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600">
                <UserPlus className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-xl font-semibold text-zinc-950">{c.disabledTitle}</h2>
                <p className="text-sm text-zinc-500">{c.disabledDesc}</p>
              </div>
              <button
                type="button"
                onClick={flow.goToLogin}
                className="w-full rounded-xl bg-zinc-950 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 cursor-pointer"
              >
                {c.backToLogin}
              </button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <h2 className="text-2xl font-semibold tracking-tight text-zinc-950">{c.title}</h2>
                <p className="text-sm text-zinc-500">{c.subtitle}</p>
              </div>

              {flow.errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-700"
                >
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-500" />
                  <span>{flow.errorMsg}</span>
                </div>
              )}

              <form onSubmit={flow.submitRegister} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">
                    {c.identifierLabel}
                  </label>
                  <input
                    value={flow.identifier}
                    onChange={(e) => flow.setIdentifier(e.target.value)}
                    placeholder={c.identifierPlaceholder}
                    required
                    className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-2xs transition focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">
                    {c.displayNameLabel}
                  </label>
                  <input
                    value={flow.displayName}
                    onChange={(e) => flow.setDisplayName(e.target.value)}
                    placeholder={c.displayNamePlaceholder}
                    className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-2xs transition focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">
                    {c.passwordLabel}
                  </label>
                  <div className="relative">
                    <input
                      type={flow.showPassword ? 'text' : 'password'}
                      value={flow.password}
                      onChange={(e) => flow.setPassword(e.target.value)}
                      placeholder={c.passwordPlaceholder}
                      required
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 pr-10 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-2xs transition focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                    />
                    <button
                      type="button"
                      onClick={() => flow.setShowPassword(!flow.showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                    >
                      {flow.showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-700">
                    {c.confirmPasswordLabel}
                  </label>
                  <div className="relative">
                    <input
                      type={flow.showConfirmPassword ? 'text' : 'password'}
                      value={flow.confirmPassword}
                      onChange={(e) => flow.setConfirmPassword(e.target.value)}
                      placeholder={c.confirmPasswordPlaceholder}
                      required
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 pr-10 text-sm text-zinc-900 placeholder:text-zinc-400 shadow-2xs transition focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10"
                    />
                    <button
                      type="button"
                      onClick={() => flow.setShowConfirmPassword(!flow.showConfirmPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 cursor-pointer"
                    >
                      {flow.showConfirmPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={flow.loading}
                  className="group w-full flex items-center justify-center gap-2 rounded-xl bg-zinc-950 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-zinc-800 disabled:opacity-60 cursor-pointer"
                >
                  <span>{flow.loading ? c.submitting : c.submit}</span>
                  {!flow.loading && (
                    <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                  )}
                </button>
              </form>

              <div className="pt-1 text-center text-xs text-zinc-500">
                {c.hasAccount}
                <button
                  type="button"
                  onClick={flow.goToLogin}
                  className="ml-1.5 font-medium text-zinc-950 underline underline-offset-4 hover:opacity-75 cursor-pointer"
                >
                  {c.loginNow}
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
