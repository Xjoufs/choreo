/** 只认 .dance 文件（file:// 或文件提供方给的路径）；别的链接（例如应用自己的 scheme）不管。 */
export function isDanceFileUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const path = url.split(/[?#]/)[0].toLowerCase();
  return path.endsWith(".dance");
}
