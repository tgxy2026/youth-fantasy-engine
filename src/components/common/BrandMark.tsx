/**
 * 品牌图标：「展卷星羽」（展开书卷 + 斜扬羽笔 + 四芒幻想星光）。
 *
 * 设计要点：
 * · 下方为双翼般舒展的对称书卷，柔和半透明填充衬出「长篇创作 / 书卷世界」；
 * · 中右为自书心向右上方轻扬的羽笔，含羽轴、羽瓣与精致羽裂，强化文学创作辨识度；
 * · 左上方为四芒幻想星芒（size >= 20 附微星点与书页内折细线），点出「青春幻想 / 灵感星火」；
 * · 全部走 currentColor + opacity（零位图、零硬编码 #hex），自适应 9 套预制主题与纯黑白 mono；
 * · 小尺寸（< 18px）自动精简微星点与次级细线，保持 14/16/19px 清晰锐利。
 */
export default function BrandMark({ size = 16, className = '' }: { size?: number; className?: string }) {
  const fine = size >= 20
  const large = size >= 26
  const strokeWidth = size < 18 ? 1.7 : 1.5

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      {/* 下方展开书卷：双翼弧形对称页，右页略避让羽笔锋 */}
      <path
        d="M2.6 15.2c2.8-.65 6.1-.45 9.4 2.15V20.5c-3-1.85-6.2-2.25-9.4-1.45v-3.85Z"
        fill="currentColor"
        fillOpacity={large ? 0.2 : 0.14}
        strokeWidth={strokeWidth * 0.95}
      />
      <path
        d="M21.4 15.2c-2.8-.65-6.1-.45-9.4 2.15V20.5c3-1.85 6.2-2.25 9.4-1.45v-3.85Z"
        fill="currentColor"
        fillOpacity={large ? 0.14 : 0.09}
        strokeWidth={strokeWidth * 0.95}
      />
      {/* 书卷内页轻盈弧线（仅较大尺寸显示，避免小尺寸糊线） */}
      {fine && (
        <>
          <path d="M5.1 17c2.1-.15 3.9.45 5.4 1.55" strokeWidth={0.95} strokeOpacity={0.5} />
          <path d="M18.9 17c-2.1-.15-3.9.45-5.4 1.55" strokeWidth={0.95} strokeOpacity={0.45} />
        </>
      )}

      {/* 中右斜扬羽笔：笔尖轻落书心，羽瓣舒展向上 */}
      <path
        d="M12.3 14.3c.35-4.3 2.55-8.45 7.95-10.95.3 4.85-2.15 8.5-6.2 9.95l-1.75 1Z"
        fill="currentColor"
        fillOpacity={large ? 0.28 : 0.22}
        strokeWidth={strokeWidth * 0.95}
      />
      {/* 羽轴：从羽梢轻划落至书脊笔锋 */}
      <path
        d="M19.8 3.8c-3.45 3.4-6.05 7.1-7.8 11.95"
        strokeWidth={size < 18 ? 1.65 : 1.45}
      />
      {/* 羽裂切口：点出羽笔层次 */}
      <path
        d="M17.1 7.6l-1.45-.55"
        strokeWidth={size < 18 ? 1.2 : 1.05}
        strokeOpacity={0.8}
      />
      {fine && (
        <path
          d="M15.45 10.1l-1.55-.3"
          strokeWidth={1.0}
          strokeOpacity={0.7}
        />
      )}

      {/* 左上方四芒幻想星芒（实心点睛，呼应「青春幻想 / 灵感星火」） */}
      <path
        d="M7.2 4.1c.2 1.85.85 2.5 2.7 2.7-1.85.2-2.5.85-2.7 2.7-.2-1.85-.85-2.5-2.7-2.7 1.85-.2 2.5-.85 2.7-2.7Z"
        fill="currentColor"
        stroke="none"
      />
      {/* 伴随微星点（仅 >= 20px 呈现） */}
      {fine && (
        <circle cx="4.1" cy="11.1" r={large ? 0.85 : 0.78} fill="currentColor" fillOpacity={0.78} stroke="none" />
      )}
    </svg>
  )
}
