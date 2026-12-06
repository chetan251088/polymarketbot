import 'dotenv/config';
import { PolymarketClobAdapter } from './src/server/execution/polymarketClobAdapter';
(async () => {
  const a = new PolymarketClobAdapter();
  const s = await a.initializeAndVerify();
  const client: any = (a as any).client;
  const out: any = { trades: [] };
  // try the documented methods
  for (const m of ['listTrades','listAccountTrades']) {
    try {
      const res = await client[m]({ limit: 100 });
      const arr = Array.isArray(res) ? res : (res?.data ?? res?.trades ?? []);
      console.log(m, '->', Array.isArray(arr) ? arr.length : 'obj');
      if (Array.isArray(arr) && arr.length) {
        for (const t of arr.slice(0, 100)) {
          out.trades.push({
            id: t.id ?? t.tradeId, ts: t.timestamp ?? t.createdAt, market: t.market ?? t.marketSlug ?? t.title,
            side: t.side, price: t.price ?? t.avgPrice, size: t.size, amount: t.amount ?? t.sizeUsd,
            token: t.assetId ?? t.tokenId, status: t.status
          });
        }
        break;
      }
    } catch (e: any) { console.log(m, 'ERR', (e?.message||'').slice(0,80)); }
  }
  const fs = await import('fs'); fs.writeFileSync('/tmp/real_trades.json', JSON.stringify(out, null, 1));
  console.log('saved', out.trades.length);
  process.exit(0);
})();
