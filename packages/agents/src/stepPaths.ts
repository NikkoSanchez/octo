/**
 * A path inside the working directory, shown relative to it; anything else as reported. Pure
 * string handling: steps describe what the agent reported, not what is on disk.
 */
export function relativePath(path: string, directory: string | undefined): string {
  if (!directory || !path.startsWith("/")) return path;
  const root = directory.endsWith("/") ? directory : `${directory}/`;
  return path.startsWith(root) ? path.slice(root.length) || path : path;
}
