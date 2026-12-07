#!/usr/bin/env tsx
/**
 * PolyPulse Headless CLI for Hermes Agent & VPS Operators.
 *
 * Usage:
 *   npm run cli -- pulse
 *   npm run cli -- manifest
 *   npm run cli -- enter YES 10
 *   npm run cli -- flip
 *   npm run cli -- flip NO 10
 *   npm run cli -- maxorder 15
 *   npm run cli -- redeem
 *   npm run cli -- arm | disarm | stop_entry | kill | reset_kill | flatten
 *   npm run cli -- config --auto-flip=true --flip-ms=450 --quorum=3 --edge=0.011
 *   npm run cli -- strategy btc_latency_scalp on|off
 *   npm run cli -- perp BTC-PERP LONG 5 10
 *   npm run cli -- watch
 */
import 'dotenv/config';

const BASE_URL = (process.env.POLYPULSE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TOKEN = (process.env.AGENT_API_TOKEN || '').trim();

function buildHeaders(hasBody: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (hasBody) h['Content-Type'] = 'application/json';
  if (TOKEN) h['Authorization'] = `Bearer ${TOKEN}`;
  return h;
}

async function execAction(payload: Record<string, unknown>): Promise<void> {
  const res = await fetch(`${BASE_URL}/api/agent/exec`, {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  process.stdout.write(`${text}\n`);
  if (!res.ok) process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = (args[0] || 'pulse').toLowerCase();

  if (cmd === 'pulse') {
    const res = await fetch(`${BASE_URL}/api/agent/pulse`, { headers: buildHeaders(false) });
    process.stdout.write(`${await res.text()}\n`);
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === 'manifest') {
    const res = await fetch(`${BASE_URL}/api/agent/manifest`, { headers: buildHeaders(false) });
    process.stdout.write(`${await res.text()}\n`);
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === 'watch') {
    const res = await fetch(`${BASE_URL}/api/agent/stream`, { headers: buildHeaders(false) });
    if (!res.ok || !res.body) {
      process.stderr.write(`Stream failed: HTTP ${res.status}\n`);
      process.exit(1);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      process.stdout.write(decoder.decode(value, { stream: true }));
    }
    return;
  }

  if (['arm', 'disarm', 'stop_entry', 'kill', 'reset_kill', 'learn_run', 'flush_disk'].includes(cmd)) {
    await execAction({ action: cmd });
    return;
  }

  if (cmd === 'flatten') {
    await execAction({ action: 'flatten_all' });
    return;
  }

  if (cmd === 'maxorder') {
    const val = Number(args[1]);
    if (!Number.isFinite(val) || val < 1 || val > 500) {
      process.stderr.write('Usage: npm run cli -- maxorder <usd> (between 1 and 500)\n');
      process.exit(1);
    }
    await execAction({ action: 'set_max_order', maxOrderUsd: val });
    return;
  }

  if (cmd === 'redeem') {
    await execAction({ action: 'redeem_positions' });
    return;
  }

  if (cmd === 'enter') {
    const side = (args[1] || 'YES').toUpperCase();
    const sizeUsd = args[2] ? Number(args[2]) : undefined;
    await execAction({ action: 'enter_5m', side, ...(sizeUsd ? { sizeUsd } : {}) });
    return;
  }

  if (cmd === 'flip') {
    const maybeSide = args[1]?.toUpperCase();
    const targetSide = maybeSide === 'YES' || maybeSide === 'NO' ? maybeSide : undefined;
    const sizeArg = targetSide ? args[2] : args[1];
    const sizeUsd = sizeArg ? Number(sizeArg) : undefined;
    await execAction({
      action: 'flip_5m',
      ...(targetSide ? { targetSide } : {}),
      ...(sizeUsd ? { sizeUsd } : {}),
    });
    return;
  }

  if (cmd === 'strategy') {
    const strategyId = args[1];
    const enabled = (args[2] || 'on').toLowerCase() !== 'off' && args[2] !== 'false';
    await execAction({ action: 'toggle_strategy', strategyId, enabled });
    return;
  }

  if (cmd === 'perp') {
    const symbol = (args[1] || 'BTC-PERP').toUpperCase();
    const side = (args[2] || 'LONG').toUpperCase();
    const leverage = args[3] ? Number(args[3]) : undefined;
    const marginUsd = args[4] ? Number(args[4]) : undefined;
    await execAction({
      action: 'perp_open',
      symbol,
      side,
      ...(leverage ? { leverage } : {}),
      ...(marginUsd ? { marginUsd } : {}),
    });
    return;
  }

  if (cmd === 'config') {
    const patch: Record<string, unknown> = {};
    for (const flag of args.slice(1)) {
      const [k, v] = flag.replace(/^--/, '').split('=');
      if (k === 'enabled') patch.enabled = v !== 'false';
      if (k === 'auto-flip') patch.dynamicFlipEnabled = v !== 'false';
      if (k === 'quorum') patch.minVenueQuorum = Number(v);
      if (k === 'edge') patch.minMicroEdgePct = Number(v);
      if (k === 'entry-ms') patch.entryCooldownMs = Number(v);
      if (k === 'flip-ms') patch.minFlipIntervalMs = Number(v);
      if (k === 'flip-impulse') patch.flipImpulseUsd = Number(v);
      if (k === 'max-flips') patch.maxFlipsPerWindow = Number(v);
      if (k === 'max-size') patch.maxSizeUsd = Number(v);
    }
    await execAction({ action: 'set_micro_arb', patch });
    return;
  }

  process.stderr.write(
    `Unknown command "${cmd}". Try: pulse | manifest | enter | flip | maxorder | redeem | arm | disarm | kill | flatten | config | strategy | perp | watch\n`,
  );
  process.exit(1);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
