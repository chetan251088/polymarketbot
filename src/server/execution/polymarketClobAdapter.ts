import {
  OrderSide,
  createSecureClient,
  type SecureActions,
  type SecureClient,
  type SecureClientOptions,
  type PublicActions,
  type Signer,
} from '@polymarket/client';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import type { PolymarketClobStatus } from '../../shared/types.ts';

const POLYGON_USDCE_ADDRESS = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174' as const;
const POLYGON_PUSD_ADDRESS = '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB' as const;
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
      const [rawUsdce, rawPusd, code] = await Promise.all([
        pc.readContract({
          address: POLYGON_USDCE_ADDRESS,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address],
        }),
        pc.readContract({
          address: POLYGON_PUSD_ADDRESS,
          abi: ERC20_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [address],
        }),
        pc.getCode({ address }),
      ]);
      return {
        balanceUsd: Math.round(((Number(rawUsdce) + Number(rawPusd)) / 1e6) * 100) / 100,
        isContract: Boolean(code && code !== '0x'),
      };
    } catch {
      // Try next public Polygon RPC
    }
  }
  return { balanceUsd: null, isContract: false };
}

/**
 * Real Polymarket CLOB L1/L2 Authentication & Order Execution Adapter.
 * Uses the official @polymarket/client unified SDK + native viem WalletClient signing.
 * Strictly reads credentials from server-side process.env and never leaks
 * private keys, API keys, secrets, or passphrases to clients or logs.
 */
export class PolymarketClobAdapter {
  private client: SecureClient<PublicActions, SecureActions> | null = null;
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
      const wc = createWalletClient({
        account,
        chain: polygon,
        transport: http(POLYGON_RPCS[0]),
      });
      this.status.signerAddressMasked = maskHexAddress(account.address);

      type EvmSig = Awaited<ReturnType<Signer['signTypedData']>>;
      const polySigner: Signer = {
        getAddress: async () => account.address as Awaited<ReturnType<Signer['getAddress']>>,
        signTypedData: async (payload) =>
          (await wc.signTypedData({
            account,
            domain: payload.domain as Parameters<typeof wc.signTypedData>[0]['domain'],
            types: payload.types as Parameters<typeof wc.signTypedData>[0]['types'],
            primaryType: payload.primaryType,
            message: payload.message as Parameters<typeof wc.signTypedData>[0]['message'],
          })) as EvmSig,
        signMessage: async (message) =>
          (await wc.signMessage({
            account,
            message: { raw: message },
          })) as EvmSig,
        sendTransaction: async () => {
          throw new Error('On-chain transactions not supported in CLOB adapter');
        },
      };

      type Creds = NonNullable<SecureClientOptions['credentials']>;
      const client =
        apiKey && apiSecret && apiPassphrase
          ? await createSecureClient({
              signer: polySigner,
              wallet: funder ?? undefined,
              credentials: {
                key: apiKey as Creds['key'],
                secret: apiSecret as Creds['secret'],
                passphrase: apiPassphrase as Creds['passphrase'],
              },
            })
          : await createSecureClient({
              signer: polySigner,
              wallet: funder ?? undefined,
            });

      this.client = client;
      this.status.authenticated = true;
      if (typeof client.account?.walletType === 'number') {
        this.status.signatureType = client.account.walletType;
      }

      const targetWallet = funder ?? account.address;
      const onChainFunder = await fetchOnChainPolygonUsdce(targetWallet);

      this.status.usdcBalance = onChainFunder.balanceUsd ?? 0;
      this.status.usdcAllowance = this.status.usdcAllowance ?? 0;

      try {
        const openPage = await client.listOpenOrders().firstPage();
        this.status.openClobOrders = Array.isArray(openPage?.items) ? openPage.items.length : 0;
      } catch {
        // non-fatal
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
   * Submits a real signed CLOB order ONLY when authenticated, liveTradingEnabled=true,
   * not geoblocked, and tokenId is a genuine numeric Polymarket CLOB token ID.
   * Verifies fill status and cancels resting unfilled GTC entry orders after cancelAfterMs.
   */
  public async submitLiveOrder(params: {
    tokenId: string;
    side: 'BUY' | 'SELL';
    price: number;
    sizeUsd: number;
    shares?: number;
    postOnly?: boolean;
    urgentClose?: boolean;
    cancelAfterMs?: number;
  }): Promise<{ ok: boolean; orderId?: string; shares?: number; price?: number; reason?: string }> {
    if (!this.client || !this.status.authenticated || this.status.executionMode !== 'live') {
      return { ok: false, reason: 'Live CLOB execution not armed' };
    }
    if (!/^\d{10,}$/.test(params.tokenId)) {
      return { ok: false, reason: 'Contract uses synthetic window token ID — skipped in live mode' };
    }
    try {
      const basePrice = Math.min(0.99, Math.max(0.01, Math.round(params.price * 100) / 100));
      // For urgent stop-loss / barrier closes, step 1 tick below bid to cross the spread and fill immediately
      const clampedPrice =
        params.side === 'SELL' && params.urgentClose
          ? Math.max(0.01, Math.round((basePrice - 0.01) * 100) / 100)
          : basePrice;

      // Polymarket CLOB enforces a minimum order size of 5 shares on most binary markets
      const rawShares =
        typeof params.shares === 'number' && params.shares > 0
          ? params.shares
          : params.sizeUsd / clampedPrice;
      const roundedShares = Math.floor(rawShares * 100) / 100;
      if (params.side === 'SELL' && roundedShares < 5) {
        return {
          ok: false,
          reason: `Position size (${roundedShares} shares) is below Polymarket 5-share minimum`,
        };
      }
      const shares = params.side === 'BUY' ? Math.max(5, roundedShares) : roundedShares;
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

      const response = await this.client.placeLimitOrder({
        assetId: params.tokenId,
        price: clampedPrice,
        side: params.side === 'BUY' ? OrderSide.BUY : OrderSide.SELL,
        size: shares,
        postOnly: Boolean(params.postOnly),
      });

      if (!response?.ok) {
        const rej = response as { error?: string; errorMsg?: string; message?: string };
        return {
          ok: false,
          reason: rej?.error || rej?.errorMsg || rej?.message || 'Polymarket CLOB rejected order',
        };
      }

      const orderId = response.orderId;
      if (!orderId) {
        return { ok: false, reason: 'Polymarket CLOB returned no orderId' };
      }

      // Verify actual fill on Polymarket CLOB instead of assuming a resting GTC order filled
      const statusStr = String(response.status ?? '').toLowerCase();
      let filledShares = shares;
      if (statusStr !== 'matched') {
        const waitMs = params.side === 'BUY' ? Math.min(2000, Math.max(400, params.cancelAfterMs ?? 900)) : 600;
        await new Promise((r) => setTimeout(r, waitMs));
        try {
          const orderInfo = await this.client.fetchOrder({ orderId });
          const matched = Number(orderInfo?.sizeMatched ?? 0);
          const orderState = String(orderInfo?.status ?? '').toLowerCase();
          if (matched > 0) {
            filledShares = Math.round(matched * 100) / 100;
            if (orderState === 'live' && matched < shares) {
              await this.client.cancelOrder({ orderId }).catch(() => {});
            }
          } else if (params.side === 'BUY') {
            await this.client.cancelOrder({ orderId }).catch(() => {});
            return {
              ok: false,
              reason: `GTC BUY order #${orderId.slice(0, 8)} did not fill within ${waitMs}ms (cancelled)`,
            };
          }
        } catch {
          // If fetchOrder fails, keep conservative check
        }
      } else if (params.side === 'BUY' && response?.takingAmount) {
        const taken = Number(response.takingAmount);
        if (Number.isFinite(taken) && taken > 0) {
          filledShares = Math.round(taken * 100) / 100;
        }
      }

      if (params.side === 'BUY') {
        this.status.openClobOrders += 1;
      }
      return { ok: true, orderId, shares: filledShares, price: clampedPrice };
    } catch (err: unknown) {
      const anyErr = err as { cause?: { message?: string }; message?: string };
      const apiReason = anyErr?.cause?.message || (err instanceof Error ? err.message : 'CLOB order submission error');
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
