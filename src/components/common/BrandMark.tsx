/**
 * 品牌图标：笔记纸页 + 悬锋斜置毛笔（F-04 · 4.0.0 重绘）。
 *
 * 造型要点：
 * · 后景为圆角笔记纸页（右上角微折，衬出「创作手稿 / 笔记」语义）；
 * · 前景为斜置毛笔（呼应桌面端 build/icon.ico 的笔杆—笔箍—弯锋轮廓），笔锋收尖悬一滴墨；
 * · 小尺寸（< 20px）精简横线与笔杆细节，保持 14/16/19px 清晰锐利；
 * · 大尺寸（>= 26px）启用细腻的纸页折角与柔和填充层次；
 * · 全部走 currentColor + opacity（零位图、零裸 #hex），9 套预制主题与纯黑白 mono 自动适配。
 */
export default function BrandMark({ size = 16, className = '' }: { size?: number; className?: string }) {
  const fine = size >= 20
  const large = size >= 26
  const strokeWidth = size < 18 ? 1.85 : 1.65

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
      {/* 后景笔记纸页（左下方留出视觉重心，右上角避让笔杆） */}
      <path
        d="M5.5 4.2h6.8L16 7.9v11.1a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V6.2a2 2 0 0 1 2-2Z"
        fill="currentColor"
        fillOpacity={large ? 0.14 : 0.08}
      />
      {fine && <path d="M12.2 4.3v3.7h3.7" strokeOpacity={0.75} />}
      {/* 纸页正文横线 */}
      <path d="M6.4 10.6h4.2" strokeOpacity={0.75} />
      <path d="M6.4 14.2h5.2" strokeOpacity={0.75} />
      {large && <path d="M6.4 17.5h3.6" strokeOpacity={0.55} />}

      {/* 前景斜置毛笔（右上 → 中下，呼应桌面图标轮廓） */}
      <g>
        {/* 笔杆 */}
        <path
          d="M19.8 3.2 13.8 11.4"
          strokeWidth={size < 18 ? 2.1 : 1.95}
        />
        {/* 笔箍（金属束环） */}
        <path
          d="M12.4 10.5l2.7 2"
          strokeWidth={size < 18 ? 1.8 : 1.5}
        />
        {/* 饱满锥形笔锋（微弧收尖，带墨韵实心填充） */}
        <path
          d="M12.5 11.8c-1.5 1.1-2.1 2.7-2.2 4.4 1.8-.3 3.2-1.2 4.1-2.8l-1.9-1.6Z"
          fill="currentColor"
          fillOpacity={large ? 0.92 : 0.85}
          strokeWidth={1.15}
        />
        {/* 悬锋墨滴 / 笔尖余韵 */}
        <circle cx="9.2" cy="17.8" r={large ? 0.9 : 0.85} fill="currentColor" stroke="none" />
      </g>
    </svg>
  )
}
