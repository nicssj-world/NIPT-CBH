import type { NextRequest } from 'next/server';
import { lookupReportCenter } from '../../../../../../server/report-center-auth';

export function POST(request: NextRequest): Promise<Response> {
  return lookupReportCenter(request);
}
