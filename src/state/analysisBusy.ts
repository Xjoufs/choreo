/**
 * 三步向导里分析是否正在进行（逐帧找人、点名、停在预检卡）。
 * 根布局收到外部打开的 .dance 时要先问一句（设计稿 M-12、R-28），而分析状态只在向导页里，所以由向导页登记到这里。
 */
let busy = false;

export function setAnalysisBusy(value: boolean): void {
  busy = value;
}

export function isAnalysisBusy(): boolean {
  return busy;
}
