import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const FALLBACK_TOTAL_MINTED = 10747000000;
const COLD_STORAGE_LOCKED = 9742439000;
const FALLBACK_CIRCULATING = FALLBACK_TOTAL_MINTED - COLD_STORAGE_LOCKED;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const format = searchParams.get('format');
  const accept = req.headers.get('accept') || '';

  let payload: Record<string, any> = {
    circulating: FALLBACK_CIRCULATING,
    circulatingSupply: FALLBACK_CIRCULATING,
    totalMinted: FALLBACK_TOTAL_MINTED,
    coldStorageLocked: COLD_STORAGE_LOCKED,
    maxSupply: 50000000000,
    units: 'TAR',
  };

  try {
    const res = await fetch('https://explorer.tarcoin.org/api/supply/circulating', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const live = await res.json();
      if (typeof live?.circulating === 'number') {
        payload = { ...live, maxSupply: 50000000000, units: 'TAR' };
      }
    }
  } catch {
    // Fallback to static estimate if explorer is temporarily unreachable
  }

  // Return plain number if requested by aggregator scraper (CoinMarketCap / CoinGecko standard)
  if (format === 'plain' || format === 'text' || accept.includes('text/plain')) {
    return new Response(payload.circulating.toString(), {
      status: 200,
      headers: {
        'Content-Type': 'text/plain',
        'Cache-Control': 'public, max-age=60',
      },
    });
  }

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'public, max-age=60',
    },
  });
}
