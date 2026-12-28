export function checkoutOf(dir: string): { top: string; identity: string } | null;
export function fileKey(identity: string, path: string): string;
export function locateFile(file: string, cwd?: string | null): { identity: string; path: string } | null;
