import { toFunctionSelector } from "viem";

export type PowerCategory = "mint" | "blacklist" | "fee" | "pause" | "limits" | "router" | "fee_exempt" | "trading_gate";

// Owner powers seen in rug tokens, by signature. Selectors are derived with keccak at load time,
// so no hand-typed selector can drift from its signature.
const SIGNATURES: Record<PowerCategory, readonly string[]> = {
  mint: ["mint(address,uint256)", "mint(uint256)", "mintTo(address,uint256)", "issue(uint256)", "mint(address,uint256,bytes)"],
  blacklist: [
    "blacklist(address)",
    "blacklist(address,bool)",
    "addToBlacklist(address)",
    "addBlackList(address)",
    "setBlacklist(address,bool)",
    "blacklistAddress(address,bool)",
    "addToBlocklist(address)",
    "setBlocked(address,bool)",
    "blockAddress(address)",
    "setBot(address,bool)",
    "setBots(address[],bool)",
    "addBots(address[])",
    "isBlacklisted(address)",
  ],
  fee: [
    "setFee(uint256)",
    "setFees(uint256,uint256)",
    "setTaxFee(uint256)",
    "setTax(uint256)",
    "setTaxes(uint256,uint256)",
    "setBuyFee(uint256)",
    "setSellFee(uint256)",
    "setBuyTax(uint256)",
    "setSellTax(uint256)",
    "updateFees(uint256,uint256)",
    "setFeePercent(uint256)",
    "setTransferFee(uint256)",
    "setTaxFeePercent(uint256)",
    "setLiquidityFeePercent(uint256)",
    "updateBuyFees(uint256,uint256,uint256)",
    "updateSellFees(uint256,uint256,uint256)",
  ],
  pause: ["pause()", "unpause()", "setPaused(bool)", "setPause(bool)"],
  limits: [
    "setMaxTxAmount(uint256)",
    "setMaxTxPercent(uint256)",
    "setMaxTx(uint256)",
    "setMaxWallet(uint256)",
    "setMaxWalletSize(uint256)",
    "setMaxWalletAmount(uint256)",
    "setMaxTransactionAmount(uint256)",
    "updateMaxTxnAmount(uint256)",
    "updateMaxWalletAmount(uint256)",
  ],
  router: ["setRouter(address)", "setRouterAddress(address)", "updateRouter(address)", "setSwapRouter(address)", "setPair(address)", "setPairAddress(address)", "setAutomatedMarketMakerPair(address,bool)"],
  fee_exempt: ["excludeFromFee(address)", "includeInFee(address)", "excludeFromFees(address,bool)", "setExcludedFromFee(address,bool)", "setIsFeeExempt(address,bool)", "setFeeExempt(address,bool)"],
  trading_gate: ["enableTrading()", "openTrading()", "setTradingEnabled(bool)", "setTradingStatus(bool)", "setTrading(bool)"],
};

export interface DangerousSelector {
  selector: string;
  signature: string;
  category: PowerCategory;
}

export const DANGEROUS_SELECTORS: readonly DangerousSelector[] = Object.entries(SIGNATURES).flatMap(([category, sigs]) =>
  sigs.map((signature) => ({ selector: toFunctionSelector(signature), signature, category: category as PowerCategory })),
);

export const OWNER_SELECTORS = {
  owner: toFunctionSelector("owner()"),
  getOwner: toFunctionSelector("getOwner()"),
} as const;

export const ROLE_SELECTORS = {
  grantRole: toFunctionSelector("grantRole(bytes32,address)"),
  hasRole: toFunctionSelector("hasRole(bytes32,address)"),
  getRoleMemberCount: toFunctionSelector("getRoleMemberCount(bytes32)"),
} as const;

export function findDangerous(selectors: ReadonlySet<string>): DangerousSelector[] {
  return DANGEROUS_SELECTORS.filter((d) => selectors.has(d.selector));
}
