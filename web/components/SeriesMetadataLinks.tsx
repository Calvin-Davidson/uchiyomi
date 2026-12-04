'use client';
import Link from 'next/link';
import { metadataHref } from '@/lib/metadataFilters';
import { t as tr } from '@/lib/i18n';

/** These links open the same filters used by the Library sidebar and saved lists. */
export function SeriesMetadataLinks({ tags = [], characters = [] }: { tags?: string[]; characters?: string[] }) {
  return <>{(['tags', 'characters'] as const).map((kind) => {
    const values = kind === 'tags' ? tags : characters;
    if (!values.length) return null;
    return <div key={kind} className="space-y-1.5" data-series-metadata={kind}>
      <h3 className="text-xs font-medium text-fog-500">{kind === 'tags' ? tr('Tags') : tr('Characters')}</h3>
      <div data-lenis-prevent-horizontal className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] lg:flex-wrap lg:overflow-visible">
        {values.map((value) => <Link key={value} href={metadataHref(kind, value)}
          className="chip shrink-0 text-xs transition hover:border-accent/50 hover:text-fog-100"><bdi>{value}</bdi></Link>)}
      </div>
    </div>;
  })}</>;
}
