import {
  OrderSide,
  OrderType,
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

export interface LivePolymarketPosition {
  tokenId: string;
  conditionId: string;
  title: string;
  slug: string;
  side: 'YES' | 'NO';
  outcome: string;
  shares: number;
  avgPrice: number;
  currentPrice: number;
  initialValueUsd: number;
  currentValueUsd: number;
  unrealizedPnlUsd: number;
  percentPnl: number;
  redeemable: boolean;
}

export interface LivePortfolioSnapshot {
  ok: boolean;
  wallet: string | null;
  positions: LivePolymarketPosition[];
  positionsValueUsd: number;
  error?: string;
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Real Polymarket CLOB L1/L2 Authentication & Order Execution Adapter.
 * Uses the official @polymarket/client unified SDK + native viem WalletClient signing.
 * Strictly reads credentials from server-side process.env and never leaks
 * private keys, API keys, secrets, or passphrases to clients or logs.
 */
export class PolymarketClobAdapter {
  private client: SecureClient<PublicActions, SecureActions> | null = null;
  private activeWalletAddress: `0x${string}` | null = null;
  private lastRedeemAttemptByKey = new Map<string, number>();
  private redeemInFlight = false;
  private maxOrderUsd = 10;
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
    positionsValueUsd: null,
    portfolioValueUsd: null,
    openPositionsCount: 0,
    redeemableCount: 0,
    lastRedeemAt: null,
    totalRedeemedUsd: 0,
    openClobOrders: 0,
    geoBlocked: null,
    geoCountry: null,
    lastError: null,
    lastCheckedAt: null,
  };

  public getStatus(): PolymarketClobStatus {
    return { ...this.status };
  }

  public getMaxOrderUsd(): number {
    return this.maxOrderUsd;
  }

  public setMaxOrderUsd(usd: number): number {
    const clamped = Math.round(Math.max(1, Math.min(500, usd)) * 100) / 100;
    this.maxOrderUsd = clamped;
    return this.maxOrderUsd;
  }

  public async fetchLivePortfolio(): Promise<LivePortfolioSnapshot> {
    const wallet = this.activeWalletAddress;
    if (!wallet) {
      return { ok: false, wallet: null, positions: [], positionsValueUsd: 0, error: 'Wallet not initialized' };
    }

    try {
      const [posRes, valRes] = await Promise.all([
        fetch(
          `https://data-api.polymarket.com/v2/positions?user=${encodeURIComponent(wallet)}&status=OPEN&limit=100`,
          { signal: AbortSignal.timeout(5000) },
        ),
        fetch(
          `https://data-api.polymarket.com/v2/value?user=${encodeURIComponent(wallet)}`,
          { signal: AbortSignal.timeout(5000) },
        ),
      ]);

      if (!posRes.ok) {
        return {
          ok: false,
          wallet: maskHexAddress(wallet),
          positions: [],
          positionsValueUsd: 0,
          error: `Data API v2 positions HTTP ${posRes.status}`,
        };
      }

      const posPayload = (await posRes.json()) as {
        data?: Array<Record<string, unknown>>;
      };
      const rawRows = Array.isArray(posPayload?.data)
        ? posPayload.data
        : Array.isArray(posPayload)
          ? (posPayload as Array<Record<string, unknown>>)
          : [];

      const positions: LivePolymarketPosition[] = [];
      for (const row of rawRows) {
        if (row.archived === true) continue;
        const shares = toFiniteNumber(row.current_size ?? row.currentSize ?? row.size, 0);
        if (shares <= 0.0001) continue;

        const tokenId = String(row.token_id ?? row.tokenId ?? row.asset ?? '').trim();
        if (!tokenId) continue;

        const conditionId = String(row.condition_id ?? row.conditionId ?? '').trim();
        const title = String(row.title ?? row.market_title ?? row.question ?? 'Polymarket Position').trim();
        const slug = String(row.slug ?? row.market_slug ?? conditionId ?? tokenId).trim();
        const outcomeRaw = String(row.outcome ?? '').trim();
        const outcomeLower = outcomeRaw.toLowerCase();
        const outcomeIndex = toFiniteNumber(row.outcome_index ?? row.outcomeIndex, -1);
        const side: 'YES' | 'NO' =
          outcomeLower === 'no' || outcomeLower === 'down' || outcomeIndex === 1 ? 'NO' : 'YES';

        const avgPrice = Math.min(0.999, Math.max(0.001, toFiniteNumber(row.avg_price ?? row.avgPrice, 0.5)));
        const currentPrice = Math.min(
          0.999,
          Math.max(0.001, toFiniteNumber(row.current_price ?? row.curPrice ?? row.currentPrice, avgPrice)),
        );
        const initialValueUsd =
          Math.round(
            toFiniteNumber(
              row.total_cost_usdc ?? row.entry_cost_usdc ?? row.initial_value ?? row.initialValue,
              shares * avgPrice,
            ) * 100,
          ) / 100;
        const currentValueUsd =
          Math.round(toFiniteNumber(row.current_value ?? row.currentValue, shares * currentPrice) * 100) / 100;
        const rawUnrealized = row.unrealized_pnl ?? row.unrealizedPnl ?? row.cash_pnl ?? row.cashPnl;
        const unrealizedPnlUsd =
          rawUnrealized !== undefined && rawUnrealized !== null
            ? Math.round(toFiniteNumber(rawUnrealized, currentValueUsd - initialValueUsd) * 100) / 100
            : Math.round((currentValueUsd - initialValueUsd) * 100) / 100;
        const percentPnl = toFiniteNumber(
          row.percent_pnl ?? row.percentPnl,
          initialValueUsd > 0 ? (unrealizedPnlUsd / initialValueUsd) * 100 : 0,
        );

        positions.push({
          tokenId,
          conditionId,
          title,
          slug,
          side,
          outcome: outcomeRaw || side,
          shares: Math.round(shares * 100) / 100,
          avgPrice: Math.round(avgPrice * 10000) / 10000,
          currentPrice: Math.round(currentPrice * 10000) / 10000,
          initialValueUsd,
          currentValueUsd,
          unrealizedPnlUsd,
          percentPnl: Math.round(percentPnl * 100) / 100,
          redeemable: Boolean(row.redeemable),
        });
      }

      const summedPositionsUsd =
        Math.round(positions.reduce((acc, p) => acc + p.currentValueUsd, 0) * 100) / 100;

      let positionsValueUsd = summedPositionsUsd;
      if (valRes.ok) {
        try {
          const valPayload = (await valRes.json()) as {
            data?: { value?: number | string } | Array<{ value?: number | string }>;
            value?: number | string;
          };
          const rawVal = Array.isArray(valPayload?.data)
            ? valPayload.data[0]?.value
            : valPayload?.data?.value ?? valPayload?.value;
          const parsedVal = toFiniteNumber(rawVal, NaN);
          if (Number.isFinite(parsedVal) && parsedVal >= 0) {
            positionsValueUsd = Math.round(parsedVal * 100) / 100;
          }
        } catch {
          // fallback to summed open position values
        }
      }

      this.status.positionsValueUsd = positionsValueUsd;
      this.status.openPositionsCount = positions.length;
      this.status.redeemableCount = positions.filter((p) => p.redeemable).length;
      if (typeof this.status.usdcBalance === 'number') {
        this.status.portfolioValueUsd =
          Math.round((this.status.usdcBalance + positionsValueUsd) * 100) / 100;
      }

      return {
        ok: true,
        wallet: maskHexAddress(wallet),
        positions,
        positionsValueUsd,
      };
    } catch (err) {
      return {
        ok: false,
        wallet: maskHexAddress(wallet),
        positions: [],
        positionsValueUsd: this.status.positionsValueUsd ?? 0,
        error: err instanceof Error ? err.message : 'Failed to fetch Polymarket Data API v2 portfolio',
      };
    }
  }

  public async refreshOnChainBalance(): Promise<number | null> {
    if (!this.activeWalletAddress) return this.status.usdcBalance;
    const onChain = await fetchOnChainPolygonUsdce(this.activeWalletAddress);
    if (typeof onChain.balanceUsd === 'number') {
      this.status.usdcBalance = onChain.balanceUsd;
      this.status.portfolioValueUsd =
        Math.round((onChain.balanceUsd + (this.status.positionsValueUsd ?? 0)) * 100) / 100;
      this.status.lastCheckedAt = Date.now();
    }
    return this.status.usdcBalance;
  }

  /**
   * Automatically redeems resolved winning CTF positions back into USDC.e/pUSD
   * using @polymarket/client's gasless relayer / wallet redemption workflow,
   * then refreshes on-chain collateral balance so trading capital stays up-to-date.
   */
  public async redeemResolvedPositions(
    positionsInput?: LivePolymarketPosition[],
  ): Promise<{ redeemedCount: number; redeemedUsd: number; errors: string[] }> {
    if (!this.client || !this.status.authenticated || this.status.executionMode !== 'live') {
      return { redeemedCount: 0, redeemedUsd: 0, errors: [] };
    }
    if (this.redeemInFlight) {
      return { redeemedCount: 0, redeemedUsd: 0, errors: [] };
    }

    this.redeemInFlight = true;
    let redeemedCount = 0;
    let redeemedUsd = 0;
    const errors: string[] = [];

    try {
      const positions = positionsInput ?? (await this.fetchLivePortfolio()).positions;
      const redeemable = positions.filter((p) => p.redeemable && p.shares > 0.0001);
      this.status.redeemableCount = redeemable.length;
      if (redeemable.length === 0) {
        return { redeemedCount: 0, redeemedUsd: 0, errors: [] };
      }

      const now = Date.now();
      const processedKeys = new Set<string>();

      for (const pos of redeemable) {
        const key = pos.conditionId || pos.tokenId;
        if (!key || processedKeys.has(key)) continue;
        processedKeys.add(key);

        const lastAttempt = this.lastRedeemAttemptByKey.get(key) ?? 0;
        if (now - lastAttempt < 120_000) continue; // 2-minute cooldown per resolved condition
        this.lastRedeemAttemptByKey.set(key, now);

        try {
          const handle = pos.conditionId
            ? await this.client.redeemPositions({
                conditionId: pos.conditionId,
                metadata: `PolyPulse auto-redeem ${pos.slug}`,
              })
            : await this.client.redeemPositions({
                positionId: pos.tokenId,
                metadata: `PolyPulse auto-redeem ${pos.slug}`,
              });

          if (handle && typeof handle.wait === 'function') {
            await Promise.race([
              handle.wait(),
              new Promise((resolve) => setTimeout(resolve, 15_000)),
            ]);
          }
          redeemedCount += 1;
          redeemedUsd = Math.round((redeemedUsd + Math.max(0, pos.currentValueUsd)) * 100) / 100;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Redemption failed';
          errors.push(`${pos.title.slice(0, 42)}: ${msg}`);
        }
      }

      if (redeemedCount > 0) {
        this.status.lastRedeemAt = Date.now();
        this.status.totalRedeemedUsd =
          Math.round(((this.status.totalRedeemedUsd ?? 0) + redeemedUsd) * 100) / 100;
        await Promise.all([this.refreshOnChainBalance(), this.fetchLivePortfolio()]);
      }
    } finally {
      this.redeemInFlight = false;
    }

    return { redeemedCount, redeemedUsd, errors };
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
      this.activeWalletAddress = null;
      this.status.lastError = 'POLYMARKET_PRIVATE_KEY not set in server Secrets (Paper Mode active)';
      return this.getStatus();
    }

    const normalizedKey = normalizePrivateKey(rawKey);
    if (!normalizedKey) {
      this.status.authenticated = false;
      this.activeWalletAddress = null;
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
      type TxHandle = Awaited<ReturnType<Signer['sendTransaction']>>;
      type TxOutcome = Awaited<ReturnType<TxHandle['wait']>>;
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
        sendTransaction: async (tx) => {
          const hash = await wc.sendTransaction({
            account,
            to: tx.to as `0x${string}`,
            data: tx.data as `0x${string}` | undefined,
            value: tx.value !== undefined ? BigInt(tx.value) : undefined,
          });
          const txHash = hash as unknown as NonNullable<TxHandle['transactionHash']>;
          const handle: TxHandle = {
            transactionHash: txHash,
            transactionId: null,
            wait: async () => {
              const pc = createPublicClient({
                chain: polygon,
                transport: http(POLYGON_RPCS[0]),
              });
              await pc.waitForTransactionReceipt({ hash });
              return {
                transactionHash: txHash,
                transactionId: null,
              } as TxOutcome;
            },
          };
          return handle;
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

      const sdkWallet = client.account?.wallet
        ? normalizeAddress(String(client.account.wallet))
        : null;
      const targetWallet = funder ?? sdkWallet ?? account.address;
      this.activeWalletAddress = targetWallet;
      if (!this.status.funderAddressMasked && targetWallet) {
        this.status.funderAddressMasked = maskHexAddress(targetWallet);
      }

      const [onChainFunder, livePortfolio] = await Promise.all([
        fetchOnChainPolygonUsdce(targetWallet),
        this.fetchLivePortfolio(),
      ]);

      this.status.usdcBalance = onChainFunder.balanceUsd ?? 0;
      this.status.usdcAllowance = this.status.usdcAllowance ?? 0;
      if (livePortfolio.ok) {
        this.status.positionsValueUsd = livePortfolio.positionsValueUsd;
        this.status.openPositionsCount = livePortfolio.positions.length;
        this.status.portfolioValueUsd =
          Math.round((this.status.usdcBalance + livePortfolio.positionsValueUsd) * 100) / 100;
      } else {
        const prevPosVal = this.status.positionsValueUsd ?? 0;
        this.status.portfolioValueUsd =
          Math.round((this.status.usdcBalance + prevPosVal) * 100) / 100;
      }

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
   * Strictly verifies fill execution for BOTH BUY and SELL orders and cancels unfilled
   * resting limit orders so PolyPulse state never diverges from Polymarket Portfolio.
   */
  public async submitLiveOrder(params: {
    tokenId: string;
    side: 'BUY' | 'SELL';
    price: number;
    sizeUsd: number;
    shares?: number;
    postOnly?: boolean;
    urgentClose?: boolean;
    useMarketOrder?: boolean;
    cancelAfterMs?: number;
  }): Promise<{
    ok: boolean;
    orderId?: string;
    shares?: number;
    price?: number;
    partial?: boolean;
    reason?: string;
  }> {
    if (!this.client || !this.status.authenticated || this.status.executionMode !== 'live') {
      return { ok: false, reason: 'Live CLOB execution not armed' };
    }
    if (!/^\d{10,}$/.test(params.tokenId)) {
      return { ok: false, reason: 'Contract uses synthetic window token ID — skipped in live mode' };
    }
    try {
      const basePrice = Math.min(0.99, Math.max(0.01, Math.round(params.price * 100) / 100));
      // For urgent stop-loss / instant flip closes, allow sweeping 4 ticks below bid via FAK market order
      const clampedPrice =
        params.side === 'SELL' && params.urgentClose
          ? Math.max(0.01, Math.round((basePrice - 0.04) * 100) / 100)
          : basePrice;

      // Global configurable max order cap on every live BUY order (default $10)
      const HARD_MAX_ORDER_USD = this.maxOrderUsd;
      const cappedSizeUsd =
        params.side === 'BUY'
          ? Math.min(HARD_MAX_ORDER_USD, Math.max(0, params.sizeUsd))
          : params.sizeUsd;

      // Polymarket CLOB enforces a minimum order size of 5 shares on most binary markets
      const rawShares =
        typeof params.shares === 'number' && params.shares > 0
          ? params.shares
          : cappedSizeUsd / basePrice;
      const maxSharesForCap =
        params.side === 'BUY'
          ? Math.floor((HARD_MAX_ORDER_USD / basePrice) * 100) / 100
          : Number.POSITIVE_INFINITY;
      const roundedShares = Math.floor(Math.min(rawShares, maxSharesForCap) * 100) / 100;
      if (params.side === 'SELL' && roundedShares < 5) {
        return {
          ok: false,
          reason: `Position size (${roundedShares} shares) is below Polymarket 5-share minimum`,
        };
      }
      const shares = params.side === 'BUY' ? Math.max(5, roundedShares) : roundedShares;
      const effectiveCost = Math.round(shares * basePrice * 100) / 100;
      if (params.side === 'BUY' && effectiveCost > HARD_MAX_ORDER_USD + 0.01) {
        return {
          ok: false,
          reason: `Blocked by hard $${HARD_MAX_ORDER_USD} max order cap (order cost $${effectiveCost.toFixed(2)})`,
        };
      }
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

      const useFakMarket =
        (params.side === 'SELL' && (params.urgentClose || params.useMarketOrder)) ||
        (params.side === 'BUY' && Boolean(params.useMarketOrder) && !params.postOnly);

      let response: Awaited<ReturnType<SecureClient<PublicActions, SecureActions>['placeLimitOrder']>>;

      if (useFakMarket) {
        if (params.side === 'SELL') {
          response = await this.client.placeMarketOrder({
            assetId: params.tokenId,
            side: OrderSide.SELL,
            shares,
            minPrice: clampedPrice,
            orderType: OrderType.FAK,
          });
        } else {
          const maxBuyPrice = Math.min(0.99, Math.round((basePrice + 0.01) * 100) / 100);
          const safeMaxSpend = Math.min(
            HARD_MAX_ORDER_USD,
            Math.round(effectiveCost * 1.02 * 100) / 100,
          );
          response = await this.client.placeMarketOrder({
            assetId: params.tokenId,
            side: OrderSide.BUY,
            amount: Math.min(HARD_MAX_ORDER_USD, effectiveCost),
            maxSpend: safeMaxSpend,
            maxPrice: maxBuyPrice,
            orderType: OrderType.FAK,
          });
        }
      } else {
        response = await this.client.placeLimitOrder({
          assetId: params.tokenId,
          price: clampedPrice,
          side: params.side === 'BUY' ? OrderSide.BUY : OrderSide.SELL,
          size: shares,
          postOnly: params.side === 'SELL' ? false : Boolean(params.postOnly),
        });
      }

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

      // Strictly verify actual fill on Polymarket CLOB for BOTH BUY and SELL
      const statusStr = String(response.status ?? '').toLowerCase();
      let filledShares = shares;
      let filledPrice = basePrice;
      let partial = false;

      if (statusStr === 'matched') {
        const making = Number(response.makingAmount ?? 0);
        const taking = Number(response.takingAmount ?? 0);
        if (params.side === 'BUY') {
          if (Number.isFinite(taking) && taking > 0) {
            filledShares = Math.round(taking * 100) / 100;
            if (Number.isFinite(making) && making > 0) {
              const implied = making / taking;
              if (implied >= 0.01 && implied <= 0.99) {
                filledPrice = Math.round(implied * 10000) / 10000;
              }
            }
          }
        } else {
          if (Number.isFinite(making) && making > 0) {
            filledShares = Math.round(making * 100) / 100;
            if (Number.isFinite(taking) && taking > 0) {
              const implied = taking / making;
              if (implied >= 0.01 && implied <= 0.99) {
                filledPrice = Math.round(implied * 10000) / 10000;
              }
            }
          }
        }
        partial = filledShares < shares * 0.96;
      } else {
        const waitMs = useFakMarket
          ? 250
          : params.side === 'BUY'
            ? Math.min(2000, Math.max(450, params.cancelAfterMs ?? 900))
            : 900;
        await new Promise((r) => setTimeout(r, waitMs));
        try {
          const orderInfo = await this.client.fetchOrder({ orderId });
          const matched = Number(orderInfo?.sizeMatched ?? 0);
          const orderState = String(orderInfo?.status ?? '').toLowerCase();
          const infoPrice = Number((orderInfo as { price?: string | number } | null)?.price ?? NaN);
          if (Number.isFinite(infoPrice) && infoPrice >= 0.01 && infoPrice <= 0.99) {
            filledPrice = Math.round(infoPrice * 10000) / 10000;
          }

          if (matched > 0) {
            filledShares = Math.round(matched * 100) / 100;
            partial = filledShares < shares * 0.96;
            if (orderState === 'live' && matched < shares) {
              await this.client.cancelOrder({ orderId }).catch(() => {});
            }
          } else {
            // Unfilled after waitMs — cancel resting order so wallet/book stays clean
            await this.client.cancelOrder({ orderId }).catch(() => {});
            return {
              ok: false,
              reason:
                params.side === 'BUY'
                  ? `${useFakMarket ? 'FAK' : 'GTC'} BUY #${orderId.slice(0, 8)} did not fill within ${waitMs}ms (cancelled)`
                  : `${useFakMarket ? 'FAK' : 'GTC'} SELL #${orderId.slice(0, 8)} @ $${clampedPrice.toFixed(2)} did not fill against CLOB bids (position remains open)`,
            };
          }
        } catch (verifyErr) {
          // Never assume a fill if verification fails — attempt cancel and report unverified
          await this.client.cancelOrder({ orderId }).catch(() => {});
          const msg = verifyErr instanceof Error ? verifyErr.message : 'fetchOrder failed';
          return {
            ok: false,
            reason: `Could not confirm ${params.side} fill for #${orderId.slice(0, 8)} (${msg}) — cancelled`,
          };
        }
      }

      if (params.side === 'BUY') {
        this.status.openClobOrders = Math.max(0, this.status.openClobOrders);
      }
      return { ok: true, orderId, shares: filledShares, price: filledPrice, partial };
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
