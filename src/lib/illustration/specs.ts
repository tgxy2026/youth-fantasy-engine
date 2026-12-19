/**
 * AI 插图工坊 · 槽位规格（4.0 · Phase E）—— 单一真源
 *
 * 🔴 数值全部从既有媒体规格常量引用（与手册 `image-spec.ts` 同源）：
 *    策展口径是「生成用推荐尺寸、落库走既有压缩管线」，封面则是本轮新增的强制压缩件
 *    （800×1200 · ≤300KB，见 `lib/illustration/coverImage.ts`）。
 */
import type { IllustrationSlot } from '@/lib/illustration/types'
import { PORTRAIT_SIZE, PORTRAIT_TARGET_BYTES } from '@/lib/media/portraitSpec'
import { AVATAR_SIZE } from '@/lib/media/imageAvatar'
import { MAP_IMAGE_MAX_SIDE } from '@/lib/media/mapImage'
import { ATLAS_IMAGE_MAX_EDGE, ATLAS_IMAGE_TARGET_BYTES } from '@/lib/atlas/image'

/** 项目封面：生成 / 应用前强制压到的规格（与 `image-spec.ts` 手册一致） */
export const COVER_SPEC = {
  w: 800,
  h: 1200,
  maxBytes: 300 * 1024,
  qualitySteps: [0.86, 0.78, 0.7, 0.62, 0.55] as const,
} as const

export interface IllustrationSlotSpec {
  slot: IllustrationSlot
  label: string
  ratio: string
  /** 请求后端时的默认生成尺寸（实际落库仍按既有槽位规格压缩） */
  genW: number
  genH: number
  specText: string
}

export const ILLUSTRATION_SLOTS: Record<IllustrationSlot, IllustrationSlotSpec> = {
  portrait: {
    slot: 'portrait', label: '角色立绘', ratio: '9:16', genW: 720, genH: 1280,
    specText: `落库 ${PORTRAIT_SIZE.w}×${PORTRAIT_SIZE.h} · ≤${Math.round(PORTRAIT_TARGET_BYTES / 1024)}KB（等比不裁切）`,
  },
  avatar: {
    slot: 'avatar', label: '头像', ratio: '1:1', genW: 512, genH: 512,
    specText: `落库 ${AVATAR_SIZE}×${AVATAR_SIZE}（居中裁方）`,
  },
  atlas: {
    slot: 'atlas', label: '图鉴主图', ratio: '4:3', genW: 1024, genH: 768,
    specText: `落库长边 ≤${ATLAS_IMAGE_MAX_EDGE}px · ≤${Math.round(ATLAS_IMAGE_TARGET_BYTES / 1024)}KB（保留透明）`,
  },
  map: {
    slot: 'map', label: '地图底图', ratio: '横向', genW: 1600, genH: 1000,
    specText: `落库长边 ≤${MAP_IMAGE_MAX_SIDE}px · ≤800KB（不裁切）`,
  },
  cover: {
    slot: 'cover', label: '项目封面', ratio: '2:3', genW: COVER_SPEC.w, genH: COVER_SPEC.h,
    specText: `应用前强制压到 ${COVER_SPEC.w}×${COVER_SPEC.h} · ≤${Math.round(COVER_SPEC.maxBytes / 1024)}KB`,
  },
}

export function slotSpec(slot: IllustrationSlot): IllustrationSlotSpec {
  return ILLUSTRATION_SLOTS[slot] ?? ILLUSTRATION_SLOTS.portrait
}
