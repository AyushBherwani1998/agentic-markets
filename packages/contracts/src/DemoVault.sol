// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

/// @title DemoVault
/// @notice A plain ERC-4626 vault for testnet demos of yield agents. **Not a real yield
///         source**: the owner sets an advertised rate (`apyBps`) for agents to compare and can
///         add yield by transferring the asset in, which raises the share price.
contract DemoVault is ERC4626, Ownable {
    /// @notice Advertised yearly rate in basis points, for demo agents to compare vaults.
    uint16 public apyBps;

    event ApySet(uint16 apyBps);

    constructor(
        IERC20 asset_,
        string memory name_,
        string memory symbol_,
        uint16 apyBps_,
        address owner_
    ) ERC20(name_, symbol_) ERC4626(asset_) Ownable(owner_) {
        apyBps = apyBps_;
        emit ApySet(apyBps_);
    }

    function setApy(uint16 apyBps_) external onlyOwner {
        apyBps = apyBps_;
        emit ApySet(apyBps_);
    }

    /// @dev Virtual-share offset against the first-depositor inflation attack.
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}
