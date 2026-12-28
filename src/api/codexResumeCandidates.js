import { coreFetch } from './coreFetch.js';

export const codexDeepLink = (threadId) => `codex://threads/${threadId}`;

export const groupByProject = (candidates) => [...candidates.reduce((groups, item) => {
  groups.set(item.project, [...(groups.get(item.project) || []), item]);
  return groups;
}, new Map())];

// An older Core has no such route; the column then falls back to the deep link fields.
export async function fetchCodexResumeCandidates() {
  try {
    const res = await coreFetch('/api/codex/desktop-resume/candidates');
    const body = await res.json();
    if (res.ok && body.ok) return { available: body.available, candidates: body.candidates };
  } catch { /* Report as unavailable. */ }
  return { available: false, candidates: [] };
}
