/**
 * 编辑器表面契约（O5-1 / O5-2）
 *
 * 为下游 hooks（提及、斜杠菜单、浮条、工作区滚动保存/恢复、TTS、定位、字数统计等）
 * 提供与底层 CodeMirror 6 View 解耦的统一接口，替代直接依赖 HTMLTextAreaElement + 镜像层。
 */

export interface EditorCoords {
  top: number;
  left: number;
  height: number;
}

export interface EditorSurface {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: 'forward' | 'backward' | 'none' | null;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  scrollTop: number;
  readonly isConnected: boolean;
  readonly fontSize: number;
  readonly lineHeight: number;
  focus(options?: FocusOptions): void;
  setSelectionRange(
    start: number,
    end?: number,
    direction?: 'forward' | 'backward' | 'none',
  ): void;
  replaceRange(
    from: number,
    to: number,
    text: string,
    selStart?: number,
    selEnd?: number,
    isolateUndo?: boolean,
  ): void;
  undo(): boolean;
  redo(): boolean;
  coordsAtOffset(offset: number): EditorCoords | null;
  scrollToOffset(offset: number, align?: 'center' | 'nearest' | 'start'): void;
  containerSize(): { width: number; height: number };
  isFocused(): boolean;
  /** 是否处于输入法（IME）组合态（4.0.6 · T0.2） */
  isComposing?(): boolean;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}
