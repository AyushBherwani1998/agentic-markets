// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ENSv2 Sepolia deployment, ensdomains/contracts-v2 tag v1.0.1
///         (contracts/deployments/sepolia/addresses.md; UserRegistryImpl from `sepolia-adhoc`).
///         Every value can be overridden with the matching ENS_* env var in the scripts.
library EnsSepolia {
    uint256 internal constant CHAIN_ID = 11155111;

    address internal constant UNIVERSAL_RESOLVER = 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe;
    address internal constant ROOT_REGISTRY = 0xB458D6a3a77919449d03e7A6903C26827c1eC43f;
    address internal constant ETH_REGISTRY = 0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4;
    address internal constant ETH_REGISTRAR = 0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3;
    address internal constant MOCK_USDC = 0x240b0316Df57887DBBE58b586508b19e633a14aa;
    address internal constant VERIFIABLE_FACTORY = 0xDa70306C98E97eCe36F997a21368e53298572991;
    /// @dev Current UserRegistry implementation (deployed 2026-11-11, `sepolia-adhoc`). The older
    ///      0x9bd8a88719068d09ecee662f36c0e3856708366a is rejected by the ENS explorer.
    address internal constant USER_REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;
    address internal constant PERMISSIONED_RESOLVER_IMPL =
        0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    /// @dev v1 ReverseRegistrar (owns addr.reverse). `default.reverse` is unowned on Sepolia.
    address internal constant REVERSE_REGISTRAR = 0xA0a1AbcDAe1a2a4A2EF8e9113Ff0e02DD81DC0C6;

    address internal constant ENTRY_POINT_V07 = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;
    /// @dev MetaMask delegation framework v1.3.0 (what @metamask/smart-accounts-kit 2.0.0 uses).
    address internal constant DELEGATOR_SIMPLE_FACTORY = 0x69Aa2f9fe1572F1B640E1bbc512f5c3a734fc77c;
    address internal constant HYBRID_DELEGATOR_IMPL = 0x48dBe696A4D990079e039489bA2053B36E8FFEC4;
}
