// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice The part of a Compound III market (Comet) the vault uses.
interface IComet {
    function baseToken() external view returns (address);
    function supply(address asset, uint256 amount) external;
    function withdraw(address asset, uint256 amount) external;
    /// @notice The account's base-token balance at present value (grows with interest).
    function balanceOf(address account) external view returns (uint256);
    function getUtilization() external view returns (uint256);
    /// @notice Supply rate per second, scaled by 1e18.
    function getSupplyRate(uint256 utilization) external view returns (uint64);
    function isSupplyPaused() external view returns (bool);
    function isWithdrawPaused() external view returns (bool);
}

/// @title CompoundUSDCVault
/// @notice An ERC-4626 vault over a Compound III market: deposits of the market's base token
///         (Circle USDC on Sepolia) are supplied to Compound, and earn its real supply rate. It
///         gives Compound the shape JobHook's checks and yield agents use for every vault: the
///         asset is USDC, `convertToAssets` values a position, and `apyBps` is the live rate.
///
/// No owner, no fees: shares are a pro-rata claim on the vault's Compound balance (plus any USDC
/// it holds). Withdrawals are capped at the cash the Compound market holds (`maxWithdraw`), since
/// a market lent out above 100% can't pay out more than that.
contract CompoundUSDCVault is ERC4626 {
    using SafeERC20 for IERC20;

    IComet public immutable COMET;

    constructor(IComet comet, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        ERC4626(IERC20(comet.baseToken()))
    {
        COMET = comet;
    }

    /// @notice The vault's assets: its Compound balance (present value) plus any idle USDC.
    function totalAssets() public view override returns (uint256) {
        return COMET.balanceOf(address(this)) + IERC20(asset()).balanceOf(address(this));
    }

    /// @notice Compound's current supply rate as a yearly rate in basis points (simple, not
    ///         compounded), capped at the uint16 range the yield agents read.
    function apyBps() external view returns (uint16) {
        uint256 perSecond = COMET.getSupplyRate(COMET.getUtilization());
        uint256 bps = (perSecond * 365 days * 10_000) / 1e18;
        return uint16(Math.min(bps, type(uint16).max));
    }

    function maxDeposit(address receiver) public view override returns (uint256) {
        return COMET.isSupplyPaused() ? 0 : super.maxDeposit(receiver);
    }

    function maxMint(address receiver) public view override returns (uint256) {
        return COMET.isSupplyPaused() ? 0 : super.maxMint(receiver);
    }

    /// @notice What `owner` can withdraw now: its assets, capped at the cash Compound holds.
    function maxWithdraw(address owner) public view override returns (uint256) {
        if (COMET.isWithdrawPaused()) return 0;
        return Math.min(super.maxWithdraw(owner), _cash());
    }

    function maxRedeem(address owner) public view override returns (uint256) {
        if (COMET.isWithdrawPaused()) return 0;
        return Math.min(super.maxRedeem(owner), _convertToShares(_cash(), Math.Rounding.Floor));
    }

    function _deposit(address caller, address receiver, uint256 assets, uint256 shares)
        internal
        override
    {
        super._deposit(caller, receiver, assets, shares);
        IERC20 usdc = IERC20(asset());
        usdc.forceApprove(address(COMET), assets);
        COMET.supply(address(usdc), assets);
    }

    function _withdraw(
        address caller,
        address receiver,
        address owner,
        uint256 assets,
        uint256 shares
    ) internal override {
        uint256 idle = IERC20(asset()).balanceOf(address(this));
        if (assets > idle) COMET.withdraw(asset(), assets - idle);
        super._withdraw(caller, receiver, owner, assets, shares);
    }

    /// @dev Virtual shares against the first-depositor inflation attack (as in DemoVault).
    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    /// @dev USDC the Compound market can pay out now, plus what the vault holds itself.
    function _cash() internal view returns (uint256) {
        return IERC20(asset()).balanceOf(address(COMET)) + IERC20(asset()).balanceOf(address(this));
    }
}
