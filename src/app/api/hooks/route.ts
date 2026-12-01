import { getRuntime } from '@/server/runtime/runtime';
import { AppError } from '@/server/errors';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  let status=200;
  try{await getRuntime().observation.receive(request);}catch(error){status=error instanceof AppError?error.status:503;}
  // Observation never returns semantic Claude hook output, including errors.
  return new Response(null,{status,headers:{'Cache-Control':'no-store'}});
}
