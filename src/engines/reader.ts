import type {
  Annotation,
  Locator,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';

export interface ReaderEngine {
  readonly toc: ReaderTocItem[];
  display(target?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  resize(width: number, height: number): void;
  applyStyle(style: ReaderStyle): void;
  /** PDF 专用；EPUB 引擎不实现。 */
  setZoom?(scale: number): void;
  /** 计算并应用适合宽度的缩放，返回实际缩放比例。 */
  fitWidth?(): number;
  /** PDF 专用：检查前几页是否存在可选择的文本层。 */
  hasText?(): Promise<boolean>;
  onLocation(callback: (location: ReaderLocation) => void): () => void;
  onKey(callback: (event: KeyboardEvent) => void): () => void;
  /** 文本/PDF/EPUB 的选区；取消选区会回调 null。 */
  onSelection?(callback: (selection: ReaderSelection | null) => void): () => void;
  /** 点击已有高亮时抛出标注 id。 */
  onAnnotationClick?(callback: (id: string) => void): () => void;
  /** 鼠标进入/离开已有高亮时抛出标注 id 与当前坐标。 */
  onAnnotationHover?(callback: (hover: ReaderAnnotationHover | null) => void): () => void;
  setAnnotations?(annotations: Annotation[]): void;
  clearSelection?(): void;
  destroy(): Promise<void>;
}

export interface OpenEpubOptions {
  data: ArrayBuffer;
  container: HTMLElement;
  style: ReaderStyle;
  initialLocator: Locator | null;
}

export interface OpenPdfOptions {
  /** 整文件数据；与 path 二选一。 */
  data?: ArrayBuffer;
  /** 本地文件路径；优先使用按需范围读取，避免整文件进入内存。 */
  path?: string;
  container: HTMLElement;
  initialLocator: Locator | null;
  initialZoom: number;
}

export interface OpenTextOptions {
  text: string;
  container: HTMLElement;
  style: ReaderStyle;
  initialLocator: Locator | null;
}

export const DEFAULT_READER_STYLE: Omit<ReaderStyle, 'background' | 'foreground' | 'muted' | 'accent'> = {
  fontSize: 18,
  lineHeight: 1.8,
};
