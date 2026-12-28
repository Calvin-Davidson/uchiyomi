'use client';
// Admin → Sources' repository filter: all repositories, or one, whose extensions and their sources are then the only
// ones listed. One control for both views -- over the list of Your sources, and beside the language of Add sources'
// catalogue -- with one choice between them (components/SourcesPanel.tsx holds it). Nothing at all with fewer than two
// repositories (lib/extensions.ts repoOptions).
import { t as tr } from '@/lib/i18n';
import type { RepoOption } from '@/lib/extensions';

export function ExtensionRepoSelect({ options, value, onChange }: {
  options: readonly RepoOption[];
  /** The chosen repository's address, '' for every repository. */
  value: string;
  onChange: (url: string) => void;
}) {
  if (!options.length) return null;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={tr('Repository')} className="field sm:w-56" data-ext-repo-filter>
      <option value="">{tr('All repositories')}</option>
      {options.map((o) => <option key={o.url} value={o.url}>{o.label}</option>)}
    </select>
  );
}
