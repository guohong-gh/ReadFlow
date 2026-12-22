import type {
  Annotation,
  Locator,
  ReaderAnnotationHover,
  ReaderLocation,
  ReaderSelection,
  ReaderStyle,
  ReaderTocItem,
} from '@/types';

/** 文本定位的候选命中；`target` 可直接喂给 `display()`。 */
export interface LocateHit {
  /** 归一化后的跳转目标：CFI / `offset:N` / `page:N` */
  target: string;
  chapterTitle: string | null;
  /** 全书百分比 0~1 */
  percent: number | null;
  /** 命中前后各 24 字上下文（空白已折叠） */
  excerpt: string;
  score: number;
  exact: boolean;
  /** 引擎内部坐标下的命中区间，供 `flash()` 精确闪烁，不参与跳转 */
  span?: { start: number; end: number };
  /** excerpt 内命中部分的区间，供面板加粗 */
  excerptSpan?: { start: number; end: number };
  /** PDF 命中页码（1 基） */
  page?: number | null;
  /** EPUB 命中章节 href，供引用跳转优先按锚点选中 */
  href?: string | null;
  /** 无命中时的相近段落，面板据此提示「可能出自第 X 章」 */
  nearMiss?: boolean;
}

export interface LocateOptions {
  scope: 'book' | 'chapter';
  limit?: number;
  /** 首次建立文本索引时的进度回调：done/total 对 PDF 是页、对 EPUB 是章。 */
  onProgress?: (done: number, total: number) => void;
  /** 单本首次建索引的细节文案（如当前读取到第几页/哪一章）。 */
  onDetail?: (label: string) => void;
  /** 取消标记：逐页/逐章检查，取消后停止抽取且不写缓存。 */
  signal?: { aborted: boolean };
}

export type ReaderFlow = 'paginated' | 'scroll';

export interface ReaderEngine {
  readonly toc: ReaderTocItem[];
  display(target?: string): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  resize(width: number, height: number): void;
  applyStyle(style: ReaderStyle): void;
  /** EPUB 专用：切换分页/连续滚动。 */
  setFlow?(flow: ReaderFlow): void;
  /** EPUB 连续滚动模式：按像素滚动一段距离。 */
  scrollBy?(delta: number): void;
  /** PDF 专用；EPUB 引擎不实现。 */
  setZoom?(scale: number): void;
  /** 计算并应用适合宽度的缩放，返回实际缩放比例。 */
  fitWidth?(): number;
  /** PDF 专用：检查前几页是否存在可选择的文本层。 */
  hasText?(): Promise<boolean>;
  /** 在书中查找一段原文，返回按可信度排序的候选（P0 文本定位）。无命中时最多返回 3 条 nearMiss 供兜底。 */
  locateText?(query: string, options: LocateOptions): Promise<LocateHit[]>;
  /** 跳到全书百分比位置；三种格式的换算差异留在引擎内。 */
  locatePercent?(percent: number): Promise<LocateHit | null>;
  /** 命中处闪烁提示；PDF 的矩形高亮留到 P1。 */
  flash?(hit: LocateHit): void;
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
  /** 初始翻页方式；默认分页。 */
  flow?: ReaderFlow;
  /** 文本定位缓存键（书名+内容哈希生成，只用 [A-Za-z0-9_-]）；缺省则不落盘缓存。 */
  cacheKey?: string;
}

export interface OpenPdfOptions {
  /** 整文件数据；与 path 二选一。 */
  data?: ArrayBuffer;
  /** 本地文件路径；优先使用按需范围读取，避免整文件进入内存。 */
  path?: string;
  container: HTMLElement;
  initialLocator: Locator | null;
  initialZoom: number;
  /** 文本定位缓存键（PDF 文本 + item 坐标落盘）；缺省则不落盘缓存。 */
  cacheKey?: string;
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
