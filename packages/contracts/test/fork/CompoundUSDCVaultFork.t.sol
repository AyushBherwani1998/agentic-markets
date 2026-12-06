// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {CompoundUSDCVault, IComet} from "../../src/CompoundUSDCVault.sol";
import {JobHookSepolia} from "../../script/base/JobHookSepolia.sol";

/// @notice CompoundUSDCVault against the real Compound III cUSDCv3 market on a Sepolia fork:
///         deposits are supplied to Compound, earn its supply rate, and come back out.
///         Skipped without SEPOLIA_RPC_URL (or a Sepolia --fork-url).
contract CompoundUSDCVaultForkTest is Test {
    IComet constant COMET = IComet(JobHookSepolia.COMPOUND_USDC_COMET);
    IERC20 constant USDC = IERC20(JobHookSepolia.USDC);

    CompoundUSDCVault internal vault;
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    function setUp() public {
        if (block.chainid != 11155111) {
            string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
            if (bytes(rpc).length == 0) {
                vm.skip(true);
                return;
            }
            vm.createSelectFork(rpc);
        }
        vault = new CompoundUSDCVault(COMET, "JobHook Compound USDC (testnet)", "jhcUSDC");
        deal(address(USDC), alice, 1_000e6);
        deal(address(USDC), bob, 1_000e6);
    }

    function _deposit(address who, uint256 assets) internal returns (uint256 shares) {
        vm.startPrank(who);
        USDC.approve(address(vault), assets);
        shares = vault.deposit(assets, who);
        vm.stopPrank();
    }

    function test_fork_isAUsdcVaultOverCompound() public view {
        assertEq(vault.asset(), address(USDC));
        assertEq(address(vault.COMET()), address(COMET));
        assertEq(vault.decimals(), 12); // 6 + the inflation-guard offset
    }

    function test_fork_depositsAreSuppliedToCompound() public {
        uint256 before = COMET.balanceOf(address(vault));
        _deposit(alice, 100e6);
        // Compound rounds present value down by at most a unit.
        assertApproxEqAbs(COMET.balanceOf(address(vault)) - before, 100e6, 2);
        assertEq(USDC.balanceOf(address(vault)), 0, "nothing idle");
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(alice)), 100e6, 2);
    }

    function test_fork_positionEarnsCompoundsRate() public {
        _deposit(alice, 1_000e6);
        uint256 start = vault.convertToAssets(vault.balanceOf(alice));
        uint16 apy = vault.apyBps();
        vm.warp(block.timestamp + 30 days);
        uint256 later = vault.convertToAssets(vault.balanceOf(alice));
        assertGt(later, start, "interest accrued");
        // About apy * 30/365 of the principal (simple rate; Compound compounds per second).
        uint256 expected = (start * apy * 30) / (10_000 * 365);
        assertApproxEqRel(later - start, expected, 0.05e18);
    }

    function test_fork_apyBpsIsCompoundsSupplyRate() public view {
        uint256 perSecond = COMET.getSupplyRate(COMET.getUtilization());
        assertEq(vault.apyBps(), uint16((perSecond * 365 days * 10_000) / 1e18));
        assertGt(vault.apyBps(), 0);
    }

    function test_fork_withdrawAndRedeemComeBackFromCompound() public {
        _deposit(alice, 200e6);
        vm.startPrank(alice);
        vault.withdraw(50e6, alice, alice);
        assertEq(USDC.balanceOf(alice), 850e6);
        vault.redeem(vault.balanceOf(alice), alice, alice);
        vm.stopPrank();
        assertEq(vault.balanceOf(alice), 0);
        assertApproxEqAbs(USDC.balanceOf(alice), 1_000e6, 3);
    }

    function test_fork_sharesSplitInterestProRata() public {
        _deposit(alice, 300e6);
        vm.warp(block.timestamp + 7 days);
        _deposit(bob, 300e6);
        vm.warp(block.timestamp + 7 days);
        uint256 a = vault.convertToAssets(vault.balanceOf(alice));
        uint256 b = vault.convertToAssets(vault.balanceOf(bob));
        assertGt(a, b, "earlier depositor earned more");
        assertGt(b, 300e6 - 2);
    }

    function test_fork_withdrawalsAreCappedAtCompoundsCash() public {
        _deposit(alice, 500e6);
        uint256 cash = USDC.balanceOf(address(COMET));
        assertLe(vault.maxWithdraw(alice), cash);
        assertLe(vault.convertToAssets(vault.maxRedeem(alice)), cash);
    }

    function test_fork_pausesAreRespected() public {
        vm.mockCall(address(COMET), abi.encodeCall(IComet.isSupplyPaused, ()), abi.encode(true));
        vm.mockCall(address(COMET), abi.encodeCall(IComet.isWithdrawPaused, ()), abi.encode(true));
        assertEq(vault.maxDeposit(alice), 0);
        assertEq(vault.maxWithdraw(alice), 0);
        assertEq(vault.maxRedeem(alice), 0);
    }
}
