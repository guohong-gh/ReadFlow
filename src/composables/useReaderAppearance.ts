import { computed, ref, type ComputedRef } from 'vue';
import { Coffee, Moon, Sun } from 'lucide-vue-next';
import { PDF_DEFAULT_ZOOM, PDF_MAX_ZOOM, PDF_MIN_ZOOM } from '@/engines/pdf';
import type { ReaderFlow, ReaderEngine } from '@/engines/reader';
import { readSetting, writeSetting } from '@/services/settingsService';
import { useUiStore, type Theme } from '@/stores/ui';
import { errorMessage } from '@/utils/error';
import type { ReaderStyle } from '@/types';

export const MIN_FONT = 14;
export const MAX_FONT = 28;

const THEME_MAP: Record<Theme, Omit<ReaderStyle, 'fontSize' | 'lineHeight'>> = {
  light: { background: '#f7f7f5', foreground: '#252525', muted: '#858585', accent: '#647d75' },
  dark: { background: '#191a1c', foreground: '#e7e6e2', muted: '#9c9c98', accent: '#7e9a90' },
  warm: { background: '#f5f1ea', foreground: '#2b2721', muted: '#857a69', accent: '#6f8477' },
};

export interface ReaderThemeOption {
  key: Theme;
  label: string;
  icon: typeof Sun;
}

const themes: ReaderThemeOption[] = [
  { key: 'light', label: '明亮', icon: Sun },
  { key: 'dark', label: '暗色', icon: Moon },
  { key: 'warm', label: '暖色', icon: Coffee },
];

const lineHeights = [1.6, 1.8, 2.0];

function clampFont(value: number): number {
  return Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(value)));
}

interface ReaderAppearanceOptions {
  engine: () => ReaderEngine | null;
  isPdf: ComputedRef<boolean>;
  isText: ComputedRef<boolean>;
  cfi: () => string | undefined;
}

/** 阅读器外观偏好：字号、行高、主题与 PDF 缩放，统一负责持久化。 */
export function useReaderAppearance(options: ReaderAppearanceOptions) {
  const ui = useUiStore();
  const fontSize = ref(18);
  const lineHeight = ref(1.8);
  const pdfZoom = ref(PDF_DEFAULT_ZOOM);
  const flowMode = ref<ReaderFlow>('paginated');

  const readerStyle = computed<ReaderStyle>(() => ({
    ...THEME_MAP[ui.theme],
    fontSize: fontSize.value,
    lineHeight: lineHeight.value,
  }));

  const readerVars = computed<Record<string, string>>(() => ({
    '--reader-bg': readerStyle.value.background,
    '--reader-fg': readerStyle.value.foreground,
    '--reader-muted': readerStyle.value.muted,
    '--reader-accent': readerStyle.value.accent,
  }));

  const zoomPercent = computed(() => Math.round(pdfZoom.value * 100));

  async function readReaderSettings() {
    const [size, height, zoom, flow] = await Promise.all([
      readSetting<number>('readerFontSize', 18),
      readSetting<number>('readerLineHeight', 1.8),
      readSetting<number>('pdfZoom', PDF_DEFAULT_ZOOM),
      readSetting<string>('readerFlow', 'paginated'),
    ]);
    fontSize.value = clampFont(size);
    lineHeight.value = Math.min(2.2, Math.max(1.5, height));
    pdfZoom.value = Number.isFinite(zoom)
      ? Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, zoom))
      : PDF_DEFAULT_ZOOM;
    flowMode.value = flow === 'scroll' ? 'scroll' : 'paginated';
  }

  function applyReaderStyle(keepPosition = true) {
    void keepPosition;
    const reader = options.engine();
    if (!reader) return;
    // EPUB 的 applyStyle 内部保留 CFI 并重排；TXT/MD/PDF 各自保持滚动位置或页码。
    reader.applyStyle(readerStyle.value);
  }

  function chooseFlowMode(value: ReaderFlow) {
    if (flowMode.value === value) return;
    flowMode.value = value;
    options.engine()?.setFlow?.(value);
    void writeSetting('readerFlow', value).catch(() => {});
  }

  function changeFont(delta: number) {
    const next = clampFont(fontSize.value + delta);
    if (next === fontSize.value) return;
    fontSize.value = next;
    applyReaderStyle();
    void writeSetting('readerFontSize', next).catch(() => {});
  }

  function changeZoom(delta: number) {
    if (!options.engine() || !options.isPdf.value) return;
    const next = Math.round(Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, pdfZoom.value + delta)) * 10) / 10;
    if (Math.abs(next - pdfZoom.value) < 0.001) return;
    pdfZoom.value = next;
    options.engine()?.setZoom?.(next);
    void writeSetting('pdfZoom', next).catch(() => {});
  }

  function fitPdfWidth() {
    if (!options.engine() || !options.isPdf.value) return;
    const scale = options.engine()?.fitWidth?.();
    if (!scale) return;
    pdfZoom.value = scale;
    void writeSetting('pdfZoom', scale).catch(() => {});
  }

  function chooseLineHeight(value: number) {
    if (lineHeight.value === value) return;
    lineHeight.value = value;
    applyReaderStyle();
    void writeSetting('readerLineHeight', value).catch(() => {});
  }

  async function chooseTheme(value: Theme) {
    if (ui.theme === value) return;
    try {
      await ui.setTheme(value);
      applyReaderStyle();
    } catch (err) {
      ui.toast(`主题切换失败：${errorMessage(err)}`, 'error');
    }
  }

  return {
    fontSize,
    lineHeight,
    pdfZoom,
    themes,
    lineHeights,
    readerStyle,
    readerVars,
    zoomPercent,
    flowMode,
    readReaderSettings,
    applyReaderStyle,
    changeFont,
    changeZoom,
    fitPdfWidth,
    chooseLineHeight,
    chooseTheme,
    chooseFlowMode,
  };
}