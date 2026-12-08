import React, { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import AssessmentSheets from '@/components/assessment-sheets';

/*
 * Tender Notes — the saved Tender Assessment Sheets (made on a tender's Assessment page).
 * The older "Generate Note" notes and their list were removed on 8 Dec 2026.
 */
export default function TenderNotesPage() {
  // arriving from an Assessment page's Save / Save as final: that sheet is highlighted
  const savedTenderId = useLocation().state?.savedTenderId || null;
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [sheetCount, setSheetCount] = useState(null);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="min-w-0">
        <h1 className="text-xl font-bold text-gray-900 sm:text-2xl">Tender Notes</h1>
        <p className="mt-1 text-sm text-gray-500">
          {sheetCount !== null && `${sheetCount} assessment sheet${sheetCount === 1 ? '' : 's'}`}
        </p>
      </div>

      {/* Search and filter bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex-1">
          <Input
            placeholder="Search by tender title, reference or sheet no..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            leftIcon={<Search className="h-4 w-4" />}
            rightIcon={
              search ? (
                <button onClick={() => setSearch('')} className="pointer-events-auto cursor-pointer">
                  <X className="h-4 w-4" />
                </button>
              ) : undefined
            }
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="block rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200"
        >
          <option value="">All Statuses</option>
          <option value="draft">Draft</option>
          <option value="final">Final</option>
        </select>
      </div>

      {/* Saved Tender Assessment Sheets (from a tender's Assessment page) */}
      <AssessmentSheets search={search} status={statusFilter} onCount={setSheetCount} highlight={savedTenderId} />
    </div>
  );
}
