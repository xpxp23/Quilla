// Paths from the host filesystem are identifiers, not display labels. Linux
// treats backslash as part of a filename and preserves case.
const hostUsesWindowsPaths =
  typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);

export function pathKey(path: string, windows = hostUsesWindowsPaths): string {
  return windows ? path.replace(/\\/g, "/").toLowerCase() : path;
}

export function isPathWithin(path: string, directory: string): boolean {
  const key = pathKey(path);
  const root = pathKey(directory).replace(/\/+$/, "");
  return key === root || key.startsWith(root + "/");
}
