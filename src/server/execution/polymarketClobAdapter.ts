import { AssetType, ClobClient, OrderType, Side } from '@polymarket/clob-client';
import { createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import type { PolymarketClobStatus } from '../../shared/types.ts';

const CLOB_HOST = 'https://clob.polymarket.com';
const POLYGON_CHAIN_ID = 137;

function maskHexAddress(addr: string | null | undefined): string | null {
  if (!addr) return null;
  const clean = addr.trim();
  if (clean.length < 10) return '0x****';
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

function normalizePrivateKey(raw: string): `0x${string}` | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const noPrefix = trimmed.startsWith('0x') || trimmed.startsWith('0X') ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(noPrefix)) return null;
  return `0x${noPrefix}`;
}

/**
 * Real Polymarket CLOB L1/L2 Authentication & Order Execution Adapter.
 * Strictly reads credentials from server-side process.env and never leaks
 * private keys, API keys, secrets, or passphrases to clients or logs.
 */
export class PolymarketClobAdapter {
  private client: ClobClient | null = null;
  private status: PolymarketClobStatus = {
    privateKeyConfigured: false,
    funderConfigured: false,
    authenticated: false,
    liveTradingEnabled: false,
    executionMode: 'paper',
    signerAddressMasked: null,
    funderAddressMasked: null,
    signatureType: 1,
    usdcBalance: null,
    usdcAllowance: null,
    openClobOrders: 0,
    geoBlocked: null,
    geoCountry: null,
    lastError: null,
    lastCheckedAt: null,
  };

  public getStatus(): PolymarketClobStatus {
    return { ...this.status };
  }

  public async initializeAndVerify(): Promise<PolymarketClobStatus> {
    const rawKey = (process.env.POLYMARKET_PRIVATE_KEY ?? '').trim();
    const funder = (process.env.POLYMARKET_FUNDER_ADDRESS ?? '').trim();
    const sigTypeRaw = Number(process.env.POLYMARKET_SIGNATURE_TYPE ?? '1');
    const signatureType = Number.isInteger(sigTypeRaw) && sigTypeRaw >= 0 && sigTypeRaw <= 2 ? sigTypeRaw : 1;
    const liveFlag = (process.env.POLYMARKET_LIVE_TRADING ?? 'false').trim().toLowerCase() === 'true';

    const apiKey = (process.env.POLYMARKET_API_KEY ?? '').trim();
    const apiSecret = (process.env.POLYMARKET_API_SECRET ?? '').trim();
    const apiPassphrase = (process.env.POLYMARKET_API_PASSPHRASE ?? '').trim();

    this.status.privateKeyConfigured = Boolean(rawKey);
    this.status.funderConfigured = Boolean(funder);
    this.status.signatureType = signatureType;
    this.status.funderAddressMasked = maskHexAddress(funder || null);
    this.status.liveTradingEnabled = liveFlag;
    this.status.executionMode = 'paper'; // Only becomes 'live' if authenticated + liveFlag + not geoblocked
    this.status.lastCheckedAt = Date.now();
    this.status.lastError = null;

    // 1. Check Polymarket server-region geo eligibility
    try {
      const geoRes = await fetch('https://polymarket.com/api/geoblock', {
        signal: AbortSignal.timeout(4000),
      });
      if (geoRes.ok) {
        const geo = (await geoRes.json()) as { blocked?: boolean; country?: string };
        this.status.geoBlocked = Boolean(geo.blocked);
        this.status.geoCountry = geo.country ?? null;
      }
    } catch {
      this.status.geoBlocked = null;
    }

    if (!rawKey) {
      this.status.authenticated = false;
      this.status.lastError = 'POLYMARKET_PRIVATE_KEY not set in server Secrets (Paper Mode active)';
      return this.getStatus();
    }

    const normalizedKey = normalizePrivateKey(rawKey);
    if (!normalizedKey) {
      this.status.authenticated = false;
      this.status.lastError = 'POLYMARKET_PRIVATE_KEY format invalid (expected 64 hex chars)';
      return this.getStatus();
    }

    try {
      const account = privateKeyToAccount(normalizedKey);
      const signer = createWalletClient({
        account,
        chain: polygon,
        transport: http('https://polygon-rpc.com'),
      });
      this.status.signerAddressMasked = maskHexAddress(account.address);

      // Step 1: Use provided L2 API credentials or derive from signer via L1 EIP-712 auth
      let creds =
        apiKey && apiSecret && apiPassphrase
          ? { key: apiKey, secret: apiSecret, passphrase: apiPassphrase }
          : null;

      if (!creds) {
        const l1Client = new ClobClient(CLOB_HOST, POLYGON_CHAIN_ID, signer);
        const derived = await l1Client.createOrDeriveApiKey();
        if (!derived?.key || !derived?.secret || !derived?.passphrase) {
          throw new Error('Could not derive Polymarket L2 API credentials');
        }
        creds = derived;
      }

      // Step 2: Instantiate full L2 authenticated ClobClient
      const authedClient = new ClobClient(
        CLOB_HOST,
        POLYGON_CHAIN_ID,
        signer,
        creds,
        signatureType,
        funder || undefined,
      );
      this.client = authedClient;
      this.status.authenticated = true;

      // Step 3: Query real Polygon USDC.e collateral balance & allowance
      try {
        const bal = (await authedClient.getBalanceAllowance({
          asset_type: AssetType.COLLATERAL,
        })) as { balance?: string; allowance?: string };
        const rawBal = Number(bal?.balance ?? 0);
        const rawAllow = Number(bal?.allowance ?? 0);
        // Polymarket returns USDC.e in 6-decimal micro-units
        this.status.usdcBalance = Number.isFinite(rawBal)
          ? Math.round((rawBal > 10000 ? rawBal / 1e6 : rawBal) * 100) / 100
          : 0;
        this.status.usdcAllowance = Number.isFinite(rawAllow)
          ? Math.round((rawAllow > 10000 ? rawAllow / 1e6 : rawAllow) * 100) / 100
          : 0;
      } catch (balErr) {
        const msg = balErr instanceof Error ? balErr.message : 'Balance query failed';
        this.status.lastError = `Authenticated, but balance check returned: ${msg}`;
      }

      // Step 4: Query currently open Polymarket CLOB orders
      try {
        const openOrders = await authedClient.getOpenOrders();
        this.status.openClobOrders = Array.isArray(openOrders) ? openOrders.length : 0;
      } catch {
        // non-fatal
      }

      if (liveFlag && this.status.geoBlocked !== true) {
        this.status.executionMode = 'live';
      } else if (liveFlag && this.status.geoBlocked === true) {
        this.status.executionMode = 'paper';
        this.status.lastError = `Server region (${this.status.geoCountry ?? 'unknown'}) is geo-restricted by Polymarket CLOB — safely held in Paper Mode`;
      }
    } catch (err) {
      this.status.authenticated = false;
      this.client = null;
      this.status.lastError =
        err instanceof Error ? err.message : 'Polymarket CLOB authentication failed';
    }

    this.status.lastCheckedAt = Date.now();
    return this.getStatus();
  }

  /**
   * Submits a real signed order ONLY when authenticated, liveTradingEnabled=true,
   * not geoblocked, and tokenId is a genuine numeric Polymarket CLOB token ID.
   */
  public async submitLiveOrder(params: {
    tokenId: string;
    side: 'BUY' | 'SELL';
    price: number;
    sizeUsd: number;
  }): Promise<{ ok: boolean; orderId?: string; reason?: string }> {
    if (!this.client || !this.status.authenticated || this.status.executionMode !== 'live') {
      return { ok: false, reason: 'Live CLOB execution not armed' };
    }
    if (!/^\d{10,}$/.test(params.tokenId)) {
      return { ok: false, reason: 'Contract uses synthetic window token ID — paper-matched only' };
    }
    try {
      const shares = Math.max(1, Math.floor((params.sizeUsd / Math.max(0.05, params.price)) * 100) / 100);
      const response = (await this.client.createAndPostOrder(
        {
          tokenID: params.tokenId,
          price: Math.round(params.price * 100) / 100,
          side: params.side === 'BUY' ? Side.BUY : Side.SELL,
          size: shares,
        },
        { tickSize: '0.01', negRisk: false },
        OrderType.GTC,
      )) as { orderID?: string; errorMsg?: string; success?: boolean };

      if (response?.errorMsg) {
        return { ok: false, reason: response.errorMsg };
      }
      return { ok: true, orderId: response?.orderID ?? 'submitted' };
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'CLOB order submission error',
      };
    }
  }

  public async cancelAllLiveOrders(): Promise<void> {
    if (!this.client || !this.status.authenticated) return;
    try {
      await this.client.cancelAll();
      this.status.openClobOrders = 0;
    } catch {
      // non-fatal during kill switch
    }
  }
}
