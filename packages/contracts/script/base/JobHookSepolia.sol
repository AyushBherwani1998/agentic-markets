// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Third-party contracts JobHook uses on Ethereum Sepolia, checked against each
///         project's official deployment list (docs/design.md, section 15). Every value can be
///         overridden with the matching env var in the scripts.
library JobHookSepolia {
    // Uniswap v4 (developers.uniswap.org/docs/protocols/v4/deployments)
    address internal constant POOL_MANAGER = 0xE03A1074c86CFeDd5C142C4F04F1a1536e203543;

    // MetaMask Delegation Framework v1.3.0 (delegation-framework documents/Deployments.md)
    address internal constant DELEGATION_MANAGER = 0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3;
    address internal constant ALLOWED_TARGETS_ENFORCER = 0x7F20f61b1f09b08D970938F6fa563634d65c4EeB;
    address internal constant ALLOWED_METHODS_ENFORCER = 0x2c21fD0Cb9DC8445CB3fb0DC5E7Bb0Aca01842B5;
    address internal constant ALLOWED_CALLDATA_ENFORCER =
        0xc2b0d624c1c4319760C96503BA27C347F3260f55;
    address internal constant ERC20_TRANSFER_AMOUNT_ENFORCER =
        0xf100b0819427117EcF76Ed94B358B1A5b5C6D2Fc;
    address internal constant TIMESTAMP_ENFORCER = 0x1046bb45C8d673d4ea75321280DB34899413c069;
    address internal constant LIMITED_CALLS_ENFORCER = 0x04658B29F6b82ed55274221a06Fc97D318E25416;
    address internal constant REDEEMER_ENFORCER = 0xE144b0b2618071B4E56f746313528a669c7E65c5;

    // ERC-8004 v2.0.0 (erc-8004/erc-8004-contracts)
    address internal constant IDENTITY_REGISTRY = 0x8004A818BFB912233c491871b3d84c89A494BD9e;

    // Tokens and feeds
    address internal constant USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238; // Circle, 6 decimals
    address internal constant WETH = 0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14;
    address internal constant CHAINLINK_ETH_USD = 0x694AA1769357215DE4FAC081bf1f309aDC325306; // 8 decimals
}
