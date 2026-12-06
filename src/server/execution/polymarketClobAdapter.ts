import {
  AssetType,
  Chain,
  ClobClient,
  OrderType,
  Side,
  SignatureTypeV2,
} from '@polymarket/clob-client-v2';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import type { PolymarketClobStatus } from '../../shared/types.ts';

const CLOB_HOST = 'https://clob.polymarket.com';
const POLYGON_USDCE_ADDRESS = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174' as const;
const POLYGON_RPCS = [
  'https://polygon-bor-rpc.publicnode.com',
  'https://polygon-rpc.com',
];
const ERC20_BALANCE_ABI = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
]);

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

function normalizeAddress(raw: string): `0x${string}` | null {
  const trimmed = raw.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) return null;
  return trimmed as `0x${string}`;
}

function toSignatureTypeV2(sigType: number): SignatureTypeV2 {
  if (sigType === 0) return SignatureTypeV2.EOA;
  if (sigType === 2) return SignatureTypeV2.POLY_GNOSIS_SAFE;
  return SignatureTypeV2.POLY_PROXY;
}

/**
 * Polymarket CLOB returns USDC.e collateral in 6-decimal integer micro-units
 * (e.g. "50000000" = $50.00). Handle both integer micro-units and decimal strings safely.
 */
function parseUsdcUnits(raw: unknown): number {
  if (raw === null || raw === undefined) return 0;
  const str = String(raw).trim();
  if (!str) return 0;
  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const usd = str.includes('.') ? num : num / 1e6;
  return Math.round(usd * 100) / 100;
}

function parseAllowanceResponse(bal: {
  balance?: string;
  allowance?: string;
  allowances?: Record<string, string>;
}): { balanceUsd: number; allowanceUsd: number } {
  const balanceUsd = parseUsdcUnits(bal?.balance);
  let allowanceUsd = parseUsdcUnits(bal?.allowance);
  if (allowanceUsd === 0 && bal?.allowances && typeof bal.allowances === 'object') {
    for (const val of Object.values(bal.allowances)) {
      const parsed = parseUsdcUnits(val);
      if (parsed > allowanceUsd) allowanceUsd = parsed;
    }
  }
  return { balanceUsd, allowanceUsd };
}

async function fetchOnChainPolygonUsdce(
  address: `0x${string}`,
): Promise<{ balanceUsd: number | null; isContract: boolean }> {
  for (const rpc of POLYGON_RPCS) {
    try {
      const pc = createPublicClient({
        chain: polygon,
        transport: http(rpc, { timeout: 4000 }),
      });
      const [rawBal, code] = await Promise.all([
        pc.readContract({
          address: POLYGON_USDCE_ADDRESS,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address],
        }),
        pc.getCode({ address }),
      ]);
      return {
        balanceUsd: Math.round((Number(rawBal) / 1e6) * 100) / 100,
        isContract: Boolean(code && code !== '0x'),
      };
    } catch {
      // Try next public Polygon RPC
    }
  }
  return { balanceUsd: null, isContract: false };
}

/**
 * Real Polymarket CLOB V2 L1/L2 Authentication & Order Execution Adapter.
 * Uses @polymarket/clob-client-v2 + native viem WalletClient signing.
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
    const rawFunder = (process.env.POLYMARKET_FUNDER_ADDRESS ?? '').trim();
    const funder = normalizeAddress(rawFunder);
    const sigTypeRaw = Number(process.env.POLYMARKET_SIGNATURE_TYPE ?? '1');
    const signatureType =
      Number.isInteger(sigTypeRaw) && sigTypeRaw >= 0 && sigTypeRaw <= 2 ? sigTypeRaw : 1;
    const liveFlag = (process.env.POLYMARKET_LIVE_TRADING ?? 'false').trim().toLowerCase() === 'true';

    const apiKey = (process.env.POLYMARKET_API_KEY ?? '').trim();
    const apiSecret = (process.env.POLYMARKET_API_SECRET ?? '').trim();
    const apiPassphrase = (process.env.POLYMARKET_API_PASSPHRASE ?? '').trim();

    this.status.privateKeyConfigured = Boolean(rawKey);
    this.status.funderConfigured = Boolean(funder);
    this.status.signatureType = signatureType;
    this.status.funderAddressMasked = maskHexAddress(funder || rawFunder || null);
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
        transport: http(POLYGON_RPCS[0]),
      });
      this.status.signerAddressMasked = maskHexAddress(account.address);

      // Step 1: Use provided L2 API credentials or derive from signer via L1 EIP-712 auth
      let creds =
        apiKey && apiSecret && apiPassphrase
          ? { key: apiKey, secret: apiSecret, passphrase: apiPassphrase }
          : null;

      if (!creds) {
        const l1Client = new ClobClient({
          host: CLOB_HOST,
          chain: Chain.POLYGON,
          signer,
        });
        const derived = await l1Client.createOrDeriveApiKey();
        if (!derived?.key || !derived?.secret || !derived?.passphrase) {
          throw new Error('Could not derive Polymarket L2 API credentials');
        }
        creds = derived;
      }

      const funderDiffersFromSigner =
        Boolean(funder) && funder!.toLowerCase() !== account.address.toLowerCase();

      // Step 2: Check real on-chain Polygon USDC.e balance for funder (and signer if different)
      const targetWallet = funder ?? account.address;
      const [onChainFunder, onChainSigner] = await Promise.all([
        fetchOnChainPolygonUsdce(targetWallet),
        funderDiffersFromSigner
          ? fetchOnChainPolygonUsdce(account.address)
          : Promise.resolve({ balanceUsd: null, isContract: false }),
      ]);

      // Probe configured signatureType first; if funder is a distinct proxy returning $0, probe 1 & 2
      const candidateSigTypes: number[] = [signatureType];
      if (funderDiffersFromSigner) {
        if (!candidateSigTypes.includes(1)) candidateSigTypes.push(1);
        if (!candidateSigTypes.includes(2)) candidateSigTypes.push(2);
      }

      let bestClient: ClobClient | null = null;
      let bestSigType = signatureType;
      let bestBalance = 0;
      let bestAllowance = 0;
      let lastBalErr: string | null = null;

      for (const sigCandidate of candidateSigTypes) {
        const clientCandidate = new ClobClient({
          host: CLOB_HOST,
          chain: Chain.POLYGON,
          signer,
          creds,
          signatureType: toSignatureTypeV2(sigCandidate),
          funderAddress: sigCandidate === 0 ? undefined : (funder || undefined),
        });
        if (!bestClient) {
          bestClient = clientCandidate;
          bestSigType = sigCandidate;
        }
        try {
          const bal = (await clientCandidate.getBalanceAllowance({
            asset_type: AssetType.COLLATERAL,
          })) as { balance?: string; allowance?: string; allowances?: Record<string, string> };
          const parsed = parseAllowanceResponse(bal);
          if (
            parsed.balanceUsd > bestBalance ||
            (parsed.balanceUsd === bestBalance && parsed.allowanceUsd > bestAllowance)
          ) {
            bestClient = clientCandidate;
            bestSigType = sigCandidate;
            bestBalance = parsed.balanceUsd;
            bestAllowance = parsed.allowanceUsd;
          }
          if (bestBalance > 0 || !funderDiffersFromSigner) break;
        } catch (balErr) {
          lastBalErr = balErr instanceof Error ? balErr.message : 'Balance query failed';
        }
      }

      if (
        bestBalance === 0 &&
        funderDiffersFromSigner &&
        signatureType === 0 &&
        onChainFunder.isContract
      ) {
        bestSigType = 1;
        bestClient = new ClobClient({
          host: CLOB_HOST,
          chain: Chain.POLYGON,
          signer,
          creds,
          signatureType: SignatureTypeV2.POLY_PROXY,
          funderAddress: funder || undefined,
        });
      }

      this.client = bestClient;
      this.status.signatureType = bestSigType;
      this.status.authenticated = Boolean(bestClient);

      // Sync active CLOB V2 order version from server immediately so first order signs cleanly
      if (this.client) {
        try {
          await this.client.getVersion();
        } catch {
          // SDK automatically recovers version on first order if needed
        }
      }

      const onChainUsd = Math.max(
        onChainFunder.balanceUsd ?? 0,
        !funder ? (onChainSigner.balanceUsd ?? 0) : 0,
      );
      this.status.usdcBalance = bestBalance > 0 ? bestBalance : onChainUsd;
      this.status.usdcAllowance = bestAllowance;

      if (lastBalErr && this.status.usdcBalance === 0) {
        this.status.lastError = `Authenticated, but balance check returned: ${lastBalErr}`;
      }

      // Step 3: Query currently open Polymarket CLOB orders
      if (this.client) {
        try {
          const openOrders = await this.client.getOpenOrders();
          this.status.openClobOrders = Array.isArray(openOrders) ? openOrders.length : 0;
        } catch {
          // non-fatal
        }
      }

      if (liveFlag && this.status.geoBlocked !== true) {
        this.status.executionMode = 'live';
      } else if (liveFlag && this.status.geoBlocked === true) {
        this.status.executionMode = 'paper';
        this.status.lastError = `Server region (${this.status.geoCountry ?? 'unknown'}) is geo-restricted by Polymarket CLOB — safely held in Paper Mode (Wallet USDC.e: $${(this.status.usdcBalance ?? 0).toFixed(2)})`;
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
   * Submits a real signed CLOB V2 order ONLY when authenticated, liveTradingEnabled=true,
   * not geoblocked, and tokenId is a genuine numeric Polymarket CLOB token ID.
   */
  public async submitLiveOrder(params: {
    tokenId: string;
    side: 'BUY' | 'SELL';
    price: number;
    sizeUsd: number;
    postOnly?: boolean;
  }): Promise<{ ok: boolean; orderId?: string; shares?: number; price?: number; reason?: string }> {
    if (!this.client || !this.status.authenticated || this.status.executionMode !== 'live') {
      return { ok: false, reason: 'Live CLOB execution not armed' };
    }
    if (!/^\d{10,}$/.test(params.tokenId)) {
      return { ok: false, reason: 'Contract uses synthetic window token ID — skipped in live mode' };
    }
    try {
      const clampedPrice = Math.min(0.99, Math.max(0.01, Math.round(params.price * 100) / 100));
      // Polymarket CLOB enforces a minimum order size of 5 shares on most binary markets
      const rawShares = params.sizeUsd / clampedPrice;
      const shares = Math.max(5, Math.floor(rawShares * 100) / 100);
      const effectiveCost = shares * clampedPrice;
      if (
        params.side === 'BUY' &&
        typeof this.status.usdcBalance === 'number' &&
        effectiveCost > this.status.usdcBalance + 0.01
      ) {
        return {
          ok: false,
          reason: `Insufficient USDC.e ($${this.status.usdcBalance.toFixed(2)} available, order needs $${effectiveCost.toFixed(2)})`,
        };
      }

      // CLOB V2 signature: createAndPostOrder(userOrder, options, orderType, postOnly, deferExec)
      const response = (await this.client.createAndPostOrder(
        {
          tokenID: params.tokenId,
          price: clampedPrice,
          side: params.side === 'BUY' ? Side.BUY : Side.SELL,
          size: shares,
        },
        undefined,
        OrderType.GTC,
        Boolean(params.postOnly),
        false,
      )) as unknown as {
        orderID?: string;
        id?: string;
        errorMsg?: string;
        error?: string;
        success?: boolean;
        status?: string | number;
      };

      const errMsg = response?.errorMsg || response?.error;
      if (errMsg || response?.success === false) {
        return {
          ok: false,
          reason: errMsg || `Polymarket CLOB rejected order (status ${response?.status ?? 'unknown'})`,
        };
      }
      const orderId = response?.orderID || response?.id;
      if (!orderId) {
        return { ok: false, reason: 'Polymarket CLOB returned no orderID' };
      }
      if (params.side === 'BUY') {
        this.status.openClobOrders += 1;
      }
      return { ok: true, orderId, shares, price: clampedPrice };
    } catch (err: unknown) {
      const anyErr = err as { response?: { data?: { error?: string; errorMsg?: string } }; message?: string };
      const apiReason =
        anyErr?.response?.data?.error ||
        anyErr?.response?.data?.errorMsg ||
        (err instanceof Error ? err.message : 'CLOB order submission error');
      return {
        ok: false,
        reason: String(apiReason),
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
