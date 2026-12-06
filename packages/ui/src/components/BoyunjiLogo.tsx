/**
 * STM 品牌 Logo 组件（根据设计稿矢量化，使用 currentColor 跟随主题自动变色）
 */

function StmGlyph({ strokeWidth = 17 }: { strokeWidth?: number }) {
  return (
    <g stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      {/* S 连续连接顶部横线并过渡到 M 右腿 */}
      <path d="M 25 154 L 78 154 A 14.5 14.5 0 0 0 78 125 L 40 125 A 14.5 14.5 0 0 1 40 96 L 154 96 Q 163 96 168 102 L 181 116 Q 185 120 189 116 L 204 101 Q 210 96 216 96 Q 225 96 225 105 L 225 154" />
      {/* T 竖笔 */}
      <path d="M 120 96 L 120 154" />
      {/* M 左侧胶囊立柱 */}
      <path d="M 155 126 L 155 154" />
    </g>
  );
}

/** STM Logo — 使用 currentColor 跟随主题自动变色 */
export function BoyunjiLogo({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 250" className={className} fill="none">
      <StmGlyph strokeWidth={17} />
    </svg>
  );
}

/** STM Logo（带圆角方框，自适应主题色） */
export function BoyunjiLogoBoxed({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 250 250" className={className} fill="none">
      <rect
        x="8"
        y="8"
        width="234"
        height="234"
        rx="52"
        ry="52"
        stroke="currentColor"
        strokeWidth="8"
        fill="none"
        opacity="0.22"
      />
      <g transform="translate(125 125) scale(0.84) translate(-125 -125)">
        <StmGlyph strokeWidth={18} />
      </g>
    </svg>
  );
}
