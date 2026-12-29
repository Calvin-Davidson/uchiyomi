'use client';
import { Suspense } from 'react';
import { ShortsScreen } from '@/components/ShortsScreen';

export default function ShortsPage() {
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-ink-950" />}>
      <ShortsScreen />
    </Suspense>
  );
}
