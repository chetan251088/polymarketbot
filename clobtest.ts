import 'dotenv/config';
import { PolymarketClobAdapter } from './src/server/execution/polymarketClobAdapter';
(async () => {
  const a = new PolymarketClobAdapter();
  const s = await a.initializeAndVerify();
  console.log(JSON.stringify({ mode: s.executionMode, auth: s.authenticated, usdc: s.usdcBalance, err: s.lastError }));
  process.exit(0);
})();
