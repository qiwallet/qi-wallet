// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {CalldataReader} from "./CalldataReader.sol";

/// @title Classifier for permit-type EIP-712 structs
/// @notice Given the preimage of an EIP-712 struct hash (`typeHash || encodeData`), tells whether it
/// grants a spending permission and to whom. Anything not listed here is reported as not a permit;
/// callers must then require the co-signer, never treat the payload as safe.
/// @dev The allowance-transfer, signature-transfer and marketplace order type strings were checked
/// against bytecode deployed on chain 4663 on 2026-12-08. A struct of a known type with the wrong
/// length or a dirty address word is reported as malformed so the caller refuses it.
library TypedDataClassifier {
    using CalldataReader for bytes;

    /// @dev EIP-2612 token permit.
    bytes32 internal constant TOKEN_PERMIT_TYPEHASH =
        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");

    /// @dev Older boolean permit that grants or revokes an unlimited allowance.
    bytes32 internal constant LEGACY_PERMIT_TYPEHASH =
        keccak256("Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)");

    /// @dev EIP-4494 NFT permit.
    bytes32 internal constant NFT_PERMIT_TYPEHASH =
        keccak256("Permit(address spender,uint256 tokenId,uint256 nonce,uint256 deadline)");

    bytes32 internal constant ALLOWANCE_PERMIT_SINGLE_TYPEHASH = keccak256(
        "PermitSingle(PermitDetails details,address spender,uint256 sigDeadline)"
        "PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"
    );

    bytes32 internal constant ALLOWANCE_PERMIT_BATCH_TYPEHASH = keccak256(
        "PermitBatch(PermitDetails[] details,address spender,uint256 sigDeadline)"
        "PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"
    );

    bytes32 internal constant TRANSFER_PERMIT_TYPEHASH = keccak256(
        "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)"
        "TokenPermissions(address token,uint256 amount)"
    );

    bytes32 internal constant TRANSFER_PERMIT_BATCH_TYPEHASH = keccak256(
        "PermitBatchTransferFrom(TokenPermissions[] permitted,address spender,uint256 nonce,uint256 deadline)"
        "TokenPermissions(address token,uint256 amount)"
    );

    /// @dev Marketplace order. The marketplace that later checks the signature is the party that
    /// moves the assets, so the spender is the ERC-1271 caller rather than a struct field.
    bytes32 internal constant MARKET_ORDER_TYPEHASH = keccak256(
        "OrderComponents(address offerer,address zone,OfferItem[] offer,ConsiderationItem[] consideration,"
        "uint8 orderType,uint256 startTime,uint256 endTime,bytes32 zoneHash,uint256 salt,bytes32 conduitKey,"
        "uint256 counter)"
        "ConsiderationItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,"
        "uint256 endAmount,address recipient)"
        "OfferItem(uint8 itemType,address token,uint256 identifierOrCriteria,uint256 startAmount,uint256 endAmount)"
    );

    /// @param structPreimage `abi.encode(typeHash, field1, field2, ...)` as hashed into the struct hash.
    /// @param caller The contract that asked the account to check the signature.
    /// @return malformed True for a known type whose preimage cannot be what its verifier hashed.
    /// @return isPermit True when the struct grants a spending permission.
    /// @return spender The party that receives the permission when `isPermit` is true.
    function classify(bytes calldata structPreimage, address caller)
        internal
        pure
        returns (bool malformed, bool isPermit, address spender)
    {
        (bool found, bytes32 typeHash) = structPreimage.word(0);
        if (!found) return (true, false, address(0));

        uint256 words;
        uint256 spenderIndex;
        if (typeHash == TOKEN_PERMIT_TYPEHASH || typeHash == LEGACY_PERMIT_TYPEHASH) {
            (words, spenderIndex) = (6, 2);
        } else if (typeHash == NFT_PERMIT_TYPEHASH) {
            (words, spenderIndex) = (5, 1);
        } else if (
            typeHash == ALLOWANCE_PERMIT_SINGLE_TYPEHASH || typeHash == ALLOWANCE_PERMIT_BATCH_TYPEHASH
        ) {
            (words, spenderIndex) = (4, 2);
        } else if (typeHash == TRANSFER_PERMIT_TYPEHASH || typeHash == TRANSFER_PERMIT_BATCH_TYPEHASH) {
            (words, spenderIndex) = (5, 2);
        } else if (typeHash == MARKET_ORDER_TYPEHASH) {
            if (structPreimage.length != 12 * 32) return (true, false, address(0));
            return (false, true, caller);
        } else {
            return (false, false, address(0));
        }

        if (structPreimage.length != words * 32) return (true, false, address(0));
        (bool clean, address field) = structPreimage.addressAt(spenderIndex);
        if (!clean) return (true, false, address(0));
        return (false, true, field);
    }
}
