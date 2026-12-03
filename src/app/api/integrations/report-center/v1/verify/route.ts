import type { NextRequest } from 'next/server';
import { verifyReportCenter } from '../../../../../../server/report-center-auth';

export function POST(request: NextRequest): Promise<Response> {
  return verifyReportCenter(request);
}
