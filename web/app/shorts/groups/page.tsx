'use client';
import { Suspense } from 'react';
import { ShortGroupsScreen } from '@/components/ShortGroups';

export default function ShortGroupsPage() {
  return <Suspense fallback={<div className="min-h-screen-d" />}><ShortGroupsScreen /></Suspense>;
}
