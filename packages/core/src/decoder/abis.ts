import { parseAbi } from "viem";

export const TOKEN_ABI = parseAbi([
  "function approve(address spender, uint256 amount)",
  "function increaseAllowance(address spender, uint256 addedValue)",
  "function transfer(address to, uint256 amount)",
  "function transferFrom(address from, address to, uint256 amountOrId)",
  "function setApprovalForAll(address operator, bool approved)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 tokenId, bytes data)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
  "function safeBatchTransferFrom(address from, address to, uint256[] ids, uint256[] amounts, bytes data)",
]);

export const PERMIT2_ABI = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function lockdown((address token, address spender)[] approvals)",
]);

export const BATCH_ABI = parseAbi([
  "function multicall(bytes[] data)",
  "function multicall(uint256 deadline, bytes[] data)",
  "function aggregate((address target, bytes callData)[] calls)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls)",
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
  "function aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[] calls)",
  "function execute(bytes32 mode, bytes executionCalldata)",
  "function execute(address dest, uint256 value, bytes func)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
  "function executeBatch(address[] dest, uint256[] value, bytes[] func)",
]);

export const SELECTORS = {
  approve: "0x095ea7b3",
  increaseAllowance: "0x39509351",
  transfer: "0xa9059cbb",
  transferFrom: "0x23b872dd",
  setApprovalForAll: "0xa22cb465",
  safeTransferFrom721: "0x42842e0e",
  safeTransferFrom721Data: "0xb88d4fde",
  safeTransferFrom1155: "0xf242432a",
  safeBatchTransferFrom1155: "0x2eb2c2d6",
  permit2Approve: "0x87517c45",
  permit2Lockdown: "0xcc53287f",
  multicall: "0xac9650d8",
  multicallDeadline: "0x5ae401dc",
  aggregate: "0x252dba42",
  tryAggregate: "0xbce38bd7",
  aggregate3: "0x82ad56cb",
  aggregate3Value: "0x174dea71",
  execute7579: "0xe9ae5c53",
  executeAccount: "0xb61d27f6",
  executeBatchTuple: "0x34fcd5be",
  executeBatchArrays: "0x47e1da2a",
} as const;
