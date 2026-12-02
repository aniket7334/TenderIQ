import React from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { Badge } from '@/components/ui/badge';

const statusVariant = {
  open: { label: 'Open', variant: 'success' },
  closing_soon: { label: 'Closing Soon', variant: 'warning' },
  closed: { label: 'Closed', variant: 'danger' },
  awarded: { label: 'Awarded', variant: 'info' },
  draft: { label: 'Draft', variant: 'default' },
};

// Short values for the dashboard box: Indian tenders in rupees (lakh / crore: ₹25.9 L, ₹1.2 Cr),
// tenders outside India converted to US dollars ($25K, $1.2M) — same rule as lib/utils formatCurrency.
const TO_USD = {
  USD: 1, INR: 1 / 83, GBP: 1.27, EUR: 1.08, CAD: 0.73, AUD: 0.66,
  SAR: 0.27, AED: 0.27, QAR: 0.27, OMR: 2.6, KWD: 3.25, BHD: 2.65,
};
const formatCurrency = (value, currency = 'INR', country = null) => {
  const cur = String(currency || 'INR').toUpperCase();
  const rate = TO_USD[cur] ?? TO_USD.INR;
  if (cur === 'INR' || /^india$/i.test(String(country || '').trim())) {
    const inr = cur === 'INR' ? value : (value * rate) / TO_USD.INR;
    if (inr >= 1e7) return `₹${(inr / 1e7).toFixed(1)} Cr`;
    if (inr >= 1e5) return `₹${(inr / 1e5).toFixed(1)} L`;
    return `₹${Math.round(inr).toLocaleString('en-IN')}`;
  }
  const usd = value * rate;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}K`;
  return `$${Math.round(usd).toLocaleString()}`;
};

const RecentTenders = ({ tenders, className }) => {
  return (
    <div className={className}>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-gray-200">
              <th className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                Title
              </th>
              <th className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                Source
              </th>
              <th className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                Deadline
              </th>
              <th className="whitespace-nowrap px-4 py-3 text-xs font-semibold uppercase tracking-wider text-gray-500">
                Status
              </th>
              <th className="whitespace-nowrap px-4 py-3 text-right text-xs font-semibold uppercase tracking-wider text-gray-500">
                Est. Value
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {tenders.map((tender) => {
              const statusInfo = statusVariant[tender.status];
              return (
                <tr
                  key={tender.id}
                  className="transition-colors hover:bg-gray-50"
                >
                  <td className="max-w-[240px] truncate px-4 py-3">
                    <Link
                      to={`/tenders/${tender.id}`}
                      className="font-medium text-blue-600 hover:text-blue-800 hover:underline"
                    >
                      {tender.title}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-600">
                    {tender.source}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-600">
                    {format(new Date(tender.submissionDeadline), 'MMM d, yyyy')}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right text-gray-700">
                    {tender.estimatedValue
                      ? formatCurrency(tender.estimatedValue, tender.currency || tender.estimatedCostCurrency || 'INR', tender.country)
                      : '\u2014'}
                  </td>
                </tr>
              );
            })}
            {tenders.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  className="px-4 py-12 text-center text-sm text-gray-500"
                >
                  No recent tenders found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export { RecentTenders };
