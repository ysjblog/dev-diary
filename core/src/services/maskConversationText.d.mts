export function maskConversationText(value: string | null | undefined): { ok: true; value: string } | { ok: false };
export function maskOrDrop(value: string | null | undefined): string;
export function maskAndTruncate(value: string | null | undefined, max: number): string;
