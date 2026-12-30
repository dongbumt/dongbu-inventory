// Shared with send-weight-adjustment's lib/weight-mail-center.ts.
// Format only at render time so validation and duplicate checks use the raw code.
export function weightMailCenter(code: string, centers: Record<string, string>) {
  return Object.hasOwn(centers, code) ? `${code} ${centers[code]}센터` : code;
}
