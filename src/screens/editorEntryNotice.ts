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

/**
 * 进编辑页之前的那一步就是为了进来才做的（检查编号页点「加队形」：加好一个，马上打开它）。
 * 编辑页平常只撤销进来以后的改动，这一步也算它的：不然刚加错的队形，「撤销」是灰的，只能去删。
 */
let ownEdit = false;

export function markEditorEntryEdit(): void {
  ownEdit = true;
}

export function takeEditorEntryEdit(): boolean {
  const value = ownEdit;
  ownEdit = false;
  return value;
}
