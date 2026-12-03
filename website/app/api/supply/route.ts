import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const FALLBACK_TOTAL_MINTED = 10771800000;
const FALLBACK_COLD_STORAGE = 9742439000;
const MAX_SUPPLY = 50000000000;

export async function GET(_req: NextRequest) {
  try {
    const res = await fetch('https://explorer.tarcoin.org/api/supply', {
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const live = await res.json();
      if (live && typeof live.circulating === 'number') {
        return NextResponse.json({
          ...live,
          units: 'TAR',
        }, {
          headers: {
            'Cache-Control': 'public, max-age=30',
          },
        });
      }
    }
  } catch (_err) {
    // Fall through to fallback snapshot if explorer is temporarily unreachable
  }

  return NextResponse.json({
    totalSupply: MAX_SUPPLY,
    totalMinted: FALLBACK_TOTAL_MINTED,
    circulating: FALLBACK_TOTAL_MINTED - FALLBACK_COLD_STORAGE,
    coldStorageLocked: FALLBACK_COLD_STORAGE,
    ecosystemTreasuryAllocation: 10000000000,
    publicMiningSupply: 40000000000,
    units: 'TAR',
    lastUpdated: Date.now(),
  }, {
    headers: {
      'Cache-Control': 'public, max-age=30',
    },
  });
}
