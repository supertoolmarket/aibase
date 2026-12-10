/**
 * AI 助手前端展示形态
 * - drawer: 传统右侧弹出式抽屉，带 Portal 与背景遮罩 (适合快速咨询)
 * - sidebar: 右侧固定内嵌分栏，无遮罩，主内容区让出宽度 (适合伴随式审批作业)
 * - fullscreen: 全屏沉浸式工作台 (适合深度业务分析、流程设计辅助)
 */
export type AgentDisplayMode = 'drawer' | 'sidebar' | 'fullscreen';

/**
 * 响应式形态与尺寸契约
 */
export interface AgentResponsiveViewState {
  /** 用户主动选择的形态 */
  userMode: AgentDisplayMode;
  /** 经过视口断点计算后的实际生效形态（窄屏 < 768px 自动为 'drawer'） */
  effectiveMode: AgentDisplayMode;
  /** 侧边栏当前宽度（像素，默认 420） */
  sidebarWidth: number;
  /** 是否处于移动端/小屏状态（< 768px） */
  isMobile: boolean;
}

/**
 * 快捷键配置项
 */
export interface AgentShortcutConfig {
  /** 快捷键主键（默认 'j'，大小写不敏感） */
  key?: string;
  /** 是否需要 MetaKey (Mac 下为 Cmd) 或 CtrlKey (Win 下为 Ctrl)，默认 true */
  mod?: boolean;
  /** 是否需要 AltKey / OptionKey，默认 false */
  alt?: boolean;
  /** 是否需要 ShiftKey，默认 false */
  shift?: boolean;
  /** 在输入框/富文本聚焦时是否允许触发（默认 false，防表单录入冲突） */
  allowInInput?: boolean;
  /** 是否自动阻止默认事件 preventDefault (默认 true) */
  preventDefault?: boolean;
}

/**
 * 未读消息状态契约
 */
export interface AgentUnreadState {
  /** 未读助手消息计数 */
  unreadCount: number;
  /** 最后阅读的消息 ID（用于去重对齐） */
  lastReadMessageId?: string;
}

/** 默认侧栏宽度 (px) */
export const DEFAULT_SIDEBAR_WIDTH = 420;

/** 移动端折叠断点 (px) */
export const MOBILE_VIEWPORT_BREAKPOINT = 768;

/** 默认快捷键主键 */
export const DEFAULT_SHORTCUT_KEY = 'j';
