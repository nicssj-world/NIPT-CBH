import type { NextRequest } from 'next/server';
import { statusReportCenter } from '../../../../../../server/report-center-auth';

export function POST(request: NextRequest): Promise<Response> {
  return statusReportCenter(request);
}
