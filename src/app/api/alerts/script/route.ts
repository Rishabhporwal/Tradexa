/**
 * BFF script-alert routes — proxies to the gateway (/api/alerts/script →
 * svc-userdata /alerts/script). GET lists, POST {symbol, expression} saves
 * (server runs the whitelist + vm dry-run gate before storing), DELETE
 * /api/alerts/script/:id removes one.
 *
 * Same anonymous device identity model as the other userdata routes:
 * `apex_cid` cookie (or a freshly generated one) forwarded as `x-client-id`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { proxyToGateway } from '@/services/gatewayProxy';

const CID_COOKIE = 'apex_cid';
const ONE_YEAR_S = 60 * 60 * 24 * 365;

function clientIdentity(req: NextRequest): { clientId: string; setCookie: boolean } {
  const existing = req.cookies.get(CID_COOKIE)?.value;
  if (existing) return { clientId: existing, setCookie: false };
  return { clientId: crypto.randomUUID(), setCookie: true };
}

async function proxy(req: NextRequest, gatewayPath: string): Promise<NextResponse> {
  const { clientId, setCookie } = clientIdentity(req);
  const res = await proxyToGateway(req, gatewayPath, { headers: { 'x-client-id': clientId } });
  if (!res) {
    return NextResponse.json({ error: 'user-data service unavailable' }, { status: 502 });
  }
  if (setCookie) {
    res.cookies.set(CID_COOKIE, clientId, {
      httpOnly: false,
      maxAge: ONE_YEAR_S,
      path: '/',
      sameSite: 'lax',
    });
  }
  return res;
}

export async function GET(req: NextRequest) {
  return proxy(req, '/api/alerts/script');
}

export async function POST(req: NextRequest) {
  return proxy(req, '/api/alerts/script');
}

export async function DELETE(req: NextRequest) {
  // The id arrives as the final path segment of /api/alerts/script/:id — Next 16
  // typed routes reject a params declaration on this static route, so parse it
  // from the request URL instead.
  const id = new URL(req.url).pathname.split('/').filter(Boolean).pop() || '';
  return proxy(req, `/api/alerts/script/${encodeURIComponent(id)}`);
}
