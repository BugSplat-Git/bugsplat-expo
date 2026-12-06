/**
 * Converts a `file://` URI (the form expo-file-system returns) to a plain
 * absolute path for the native SDKs. Plain paths pass through unchanged.
 *
 * @throws if the result is not an absolute path or contains a line break
 */
export function toNativePath(pathOrUri: string): string {
  let path = pathOrUri;
  if (path.startsWith('file://')) {
    path = path.slice('file://'.length);
    if (path.startsWith('localhost/')) {
      path = path.slice('localhost'.length);
    }
    try {
      path = decodeURIComponent(path);
    } catch {
      // Not percent-encoded; use as is.
    }
  }
  if (!path.startsWith('/') || /[\r\n]/.test(path)) {
    throw new Error(
      `[@bugsplat/expo] Attachment must be an absolute file path or file:// URI: ${pathOrUri}`
    );
  }
  return path;
}

/**
 * Converts every entry with {@link toNativePath}, dropping (with a warning)
 * entries that are not valid so a bad path cannot make `init()` fail.
 */
export function toNativePaths(pathsOrUris: string[]): string[] {
  const result: string[] = [];
  for (const entry of pathsOrUris) {
    try {
      result.push(toNativePath(entry));
    } catch (e) {
      console.warn(e instanceof Error ? e.message : String(e));
    }
  }
  return result;
}
