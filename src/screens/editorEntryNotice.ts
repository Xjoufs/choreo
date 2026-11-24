/**
 * 进编辑页时要带进去的一句话（例如「已采用识别出的队形」）。
 * 发起的页面先放下，编辑页打开时取走并显示在它自己的提示条里；只显示一次。
 */
let pending: string | null = null;

export function queueEditorEntryNotice(text: string): void {
  pending = text;
}

export function takeEditorEntryNotice(): string | null {
  const text = pending;
  pending = null;
  return text;
}
