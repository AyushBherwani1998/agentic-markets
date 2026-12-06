// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

import {DemoVault} from "../src/DemoVault.sol";
import {JobMandates} from "../src/JobMandates.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {JobMarketEnforcer, Execution} from "../src/JobMarketEnforcer.sol";
import {Caveat, Delegation} from "../src/interfaces/IDelegationManager.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {JobStack} from "./utils/JobStack.sol";

/// @notice Mandates: one delegation, many runs. Any contract may be called; the enforcer bounds
///         what leaves the buyer's idle balance per run and charges every drop in total value to
///         the loss budget. Fees stream and buy the agent token through JobHook.
contract JobMandatesTest is JobStack {
    uint128 constant FEE_PER_DAY = 24e18; // 1 USDC an hour
    uint128 constant CAP = 500e18;
    uint128 constant MAX_LOSS = 1e18;
    uint32 constant MIN_INTERVAL = 60;
    uint64 constant DURATION = 1 days;

    DemoVault internal vaultB;

    function setUp() public override {
        super.setUp();
        _registerSeller();
        vm.prank(seller);
        mandates.listMandates(FEE_PER_DAY);
        // A vault nobody registered anywhere: any ERC-4626 vault works.
        vaultB = new DemoVault(IERC20(address(usdc)), "Vault B", "vB", 900, owner);
    }

    // ---------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------

    function _mandateDelegation(bytes memory terms) internal returns (Delegation memory d) {
        d = _rootDelegation(executor, ++saltNonce);
        Caveat[] memory c = new Caveat[](1);
        c[0] = Caveat({enforcer: address(enforcer), terms: terms, args: ""});
        d.caveats = c;
    }

    function _mandateParams(bytes32 delegationHash)
        internal
        view
        returns (JobMandates.CreateMandateParams memory)
    {
        return JobMandates.CreateMandateParams({
            agentId: AGENT_ID,
            executor: executor,
            executorTokenId: EXECUTOR_TOKEN_ID,
            asset: address(usdc),
            cap: CAP,
            maxLoss: MAX_LOSS,
            ends: uint64(block.timestamp) + DURATION,
            minInterval: MIN_INTERVAL,
            delegationHash: delegationHash,
            maxFee: FEE_PER_DAY
        });
    }

    function _mandate() internal returns (bytes32 id, bytes memory ctx) {
        Delegation memory d = _mandateDelegation(hex"01");
        ctx = _context(d);
        vm.startPrank(address(buyer));
        usdc.approve(address(mandates), FEE_PER_DAY);
        id = mandates.createMandate(_mandateParams(dm.getDelegationHash(d)));
        vm.stopPrank();
    }

    function _deposit(IERC4626 v, uint256 amount) internal view returns (Execution[] memory c) {
        c = new Execution[](2);
        c[0] = Execution(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(v), amount)));
        c[1] = Execution(address(v), 0, abi.encodeCall(IERC4626.deposit, (amount, address(buyer))));
    }

    /// @dev Moves the buyer's whole position from `from` into `to`.
    function _rebalance(IERC4626 from, IERC4626 to) internal view returns (bytes memory) {
        uint256 shares = from.balanceOf(address(buyer));
        uint256 assets = from.previewRedeem(shares);
        Execution[] memory c = new Execution[](3);
        c[0] = Execution(
            address(from),
            0,
            abi.encodeCall(IERC4626.redeem, (shares, address(buyer), address(buyer)))
        );
        Execution[] memory dep = _deposit(to, assets);
        c[1] = dep[0];
        c[2] = dep[1];
        return abi.encode(c);
    }

    function _value() internal view returns (uint256) {
        return usdc.balanceOf(address(buyer))
            + vault.convertToAssets(vault.balanceOf(address(buyer)))
            + vaultB.convertToAssets(vaultB.balanceOf(address(buyer)));
    }

    // ---------------------------------------------------------------------------------------
    // Create
    // ---------------------------------------------------------------------------------------

    function test_createEscrowsTheWholeFee() public {
        uint256 before = usdc.balanceOf(address(buyer));
        (bytes32 id,) = _mandate();
        JobMandates.Mandate memory m = mandates.getMandate(id);
        assertEq(m.fee, FEE_PER_DAY);
        assertEq(uint8(m.status), uint8(JobMandates.Status.Active));
        assertEq(before - usdc.balanceOf(address(buyer)), FEE_PER_DAY);
        assertEq(usdc.balanceOf(address(mandates)), FEE_PER_DAY);
        assertTrue(mandates.isActive(id));
    }

    function test_createRejects() public {
        Delegation memory d = _mandateDelegation(hex"01");
        JobMandates.CreateMandateParams memory p = _mandateParams(dm.getDelegationHash(d));
        vm.startPrank(address(buyer));
        usdc.approve(address(mandates), type(uint256).max);

        p.maxFee = FEE_PER_DAY - 1;
        vm.expectRevert(
            abi.encodeWithSelector(JobMandates.FeeAboveMax.selector, FEE_PER_DAY, FEE_PER_DAY - 1)
        );
        mandates.createMandate(p);
        p.maxFee = FEE_PER_DAY;

        p.ends = uint64(block.timestamp + 5 minutes);
        vm.expectRevert(JobMandates.InvalidMandate.selector);
        mandates.createMandate(p);
        p.ends = uint64(block.timestamp) + DURATION;

        p.executor = stranger;
        vm.expectRevert(JobMandates.ExecutorNotOwner.selector);
        mandates.createMandate(p);
        p.executor = executor;

        mandates.createMandate(p);
        vm.expectRevert(JobMandates.DelegationUsed.selector);
        mandates.createMandate(p);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(JobMandates.NotSeller.selector);
        mandates.listMandates(1);
    }

    // ---------------------------------------------------------------------------------------
    // Runs
    // ---------------------------------------------------------------------------------------

    function test_oneDelegationManagesThePositionOverTime() public {
        (bytes32 id, bytes memory ctx) = _mandate();
        uint256 start = _value();

        // Run 1: idle USDC into vault A.
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 300e18)));
        assertApproxEqAbs(vault.convertToAssets(vault.balanceOf(address(buyer))), 300e18, 1);

        // Run 2, later: vault B pays more; move everything there.
        vm.warp(block.timestamp + MIN_INTERVAL);
        _redeem(ctx, BATCH, _rebalance(vault, vaultB));
        assertEq(vault.balanceOf(address(buyer)), 0);
        assertApproxEqAbs(vaultB.convertToAssets(vaultB.balanceOf(address(buyer))), 300e18, 2);

        // Run 3: part of it back to idle.
        vm.warp(block.timestamp + MIN_INTERVAL);
        Execution[] memory w = new Execution[](1);
        w[0] = Execution(
            address(vaultB),
            0,
            abi.encodeCall(IERC4626.withdraw, (100e18, address(buyer), address(buyer)))
        );
        _redeem(ctx, BATCH, abi.encode(w));

        JobMandates.Mandate memory m = mandates.getMandate(id);
        assertEq(m.runs, 3);
        assertEq(mandates.agentRuns(AGENT_ID), 3);
        assertLe(m.lossUsed, 3);
        assertApproxEqAbs(_value(), start, 3);
    }

    function test_runsMustBeMinIntervalApart() public {
        (, bytes memory ctx) = _mandate();
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 10e18)));
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMandates.TooSoon.selector, uint64(block.timestamp) + MIN_INTERVAL
            )
        );
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 10e18)));
    }

    function test_takingTheBuyersMoneyBreaksTheLossBudget() public {
        (, bytes memory ctx) = _mandate();
        // A plain transfer to the seller.
        bytes memory steal = abi.encodePacked(
            address(usdc), uint256(0), abi.encodeCall(IERC20.transfer, (seller, 10e18))
        );
        vm.expectRevert(
            abi.encodeWithSelector(JobMandates.LossBudgetExceeded.selector, 10e18, MAX_LOSS)
        );
        _redeem(ctx, SINGLE, steal);

        // A deposit whose shares go to the seller.
        Execution[] memory c = _deposit(vault, 10e18);
        c[1] = Execution(address(vault), 0, abi.encodeCall(IERC4626.deposit, (10e18, seller)));
        vm.expectRevert(
            abi.encodeWithSelector(JobMandates.LossBudgetExceeded.selector, 10e18, MAX_LOSS)
        );
        _redeem(ctx, BATCH, abi.encode(c));

        // Redeeming the buyer's shares to the seller.
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 10e18)));
        vm.warp(block.timestamp + MIN_INTERVAL);
        uint256 shares = vault.balanceOf(address(buyer));
        bytes memory redeemToSeller = abi.encodePacked(
            address(vault),
            uint256(0),
            abi.encodeCall(IERC4626.redeem, (shares, seller, address(buyer)))
        );
        vm.expectPartialRevert(JobMandates.LossBudgetExceeded.selector);
        _redeem(ctx, SINGLE, redeemToSeller);
    }

    function test_aRunMovesAtMostTheCap() public {
        (, bytes memory ctx) = _mandate();
        vm.expectRevert(
            abi.encodeWithSelector(JobMarketEnforcer.SpentTooMuch.selector, CAP + 1, CAP)
        );
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, CAP + 1)));
    }

    function test_smallLossesAddUpAgainstTheBudget() public {
        (bytes32 id, bytes memory ctx) = _mandate();
        // 0.6 USDC sent away twice: the first fits the 1 USDC budget, the second doesn't.
        bytes memory leak = abi.encodePacked(
            address(usdc), uint256(0), abi.encodeCall(IERC20.transfer, (seller, 0.6e18))
        );
        _redeem(ctx, SINGLE, leak);
        assertEq(mandates.getMandate(id).lossUsed, 0.6e18);
        vm.warp(block.timestamp + MIN_INTERVAL);
        vm.expectRevert(
            abi.encodeWithSelector(JobMandates.LossBudgetExceeded.selector, 1.2e18, MAX_LOSS)
        );
        _redeem(ctx, SINGLE, leak);
    }

    function test_termsMustMatch() public {
        // Unknown caveat terms.
        Delegation memory bad = _mandateDelegation(hex"02");
        vm.expectRevert(JobMarketEnforcer.BadTerms.selector);
        _redeem(_context(bad), BATCH, abi.encode(_deposit(vault, 1e18)));

        // A one-off order's delegation re-labelled as a mandate finds no mandate.
        Delegation memory d = _mandateDelegation(hex"01");
        _create(_params(10e18, 1, dm.getDelegationHash(d)));
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, bytes32(0), JobMarketEnforcer.Check.Order
            )
        );
        _redeem(_context(d), BATCH, abi.encode(_deposit(vault, 1e18)));

        vm.expectRevert(JobMandates.NotEnforcer.selector);
        mandates.onManaged(address(buyer), bytes32(0), 0, 0);
    }

    function test_noRunsAfterTheEnd() public {
        (bytes32 id, bytes memory ctx) = _mandate();
        vm.warp(block.timestamp + DURATION);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, id, JobMarketEnforcer.Check.Order
            )
        );
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 1e18)));
    }

    // ---------------------------------------------------------------------------------------
    // Fees
    // ---------------------------------------------------------------------------------------

    function test_feeStreamsAndBuysTheAgentToken() public {
        (bytes32 id,) = _mandate();
        vm.warp(block.timestamp + DURATION / 4);
        assertEq(mandates.collectable(id), FEE_PER_DAY / 4);
        mandates.collect(id);
        (uint128 revenueUsdc,,, uint64 revenueSwaps,) = hook.stats(AGENT_ID);
        assertEq(revenueUsdc, FEE_PER_DAY / 4);
        assertEq(revenueSwaps, 1);

        vm.expectRevert(JobMandates.NothingToCollect.selector);
        mandates.collect(id);

        // Past the end, the rest is earned.
        vm.warp(block.timestamp + DURATION);
        mandates.collect(id);
        (revenueUsdc,,,,) = hook.stats(AGENT_ID);
        assertApproxEqAbs(revenueUsdc, FEE_PER_DAY, 1);
        assertEq(mandates.getMandate(id).feeCollected, FEE_PER_DAY);
    }

    function test_cancelRefundsTheUnearnedFeeAndStopsRuns() public {
        (bytes32 id, bytes memory ctx) = _mandate();
        vm.warp(block.timestamp + DURATION / 2);
        vm.prank(stranger);
        vm.expectRevert(JobMandates.NotBuyer.selector);
        mandates.cancelMandate(id);

        vm.prank(address(buyer));
        mandates.cancelMandate(id);
        assertEq(mandates.claimable(address(usdc), address(buyer)), FEE_PER_DAY / 2);
        assertEq(mandates.collectable(id), FEE_PER_DAY / 2);

        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, id, JobMarketEnforcer.Check.Order
            )
        );
        _redeem(ctx, BATCH, abi.encode(_deposit(vault, 1e18)));

        // The earned half still goes to the seller; the buyer claims the rest.
        vm.warp(block.timestamp + DURATION);
        mandates.collect(id);
        assertEq(mandates.collectable(id), 0);
        uint256 before = usdc.balanceOf(address(buyer));
        vm.prank(address(buyer));
        mandates.claim(address(usdc));
        assertEq(usdc.balanceOf(address(buyer)) - before, FEE_PER_DAY / 2);
    }

    function test_anyoneCancelsForAnInactiveSeller() public {
        (bytes32 id,) = _mandate();
        vm.prank(seller);
        market.unlistService();
        vm.prank(stranger);
        mandates.cancelMandate(id);
        assertEq(mandates.claimable(address(usdc), address(buyer)), FEE_PER_DAY);
    }

    // ---------------------------------------------------------------------------------------
    // One-off orders: any vault
    // ---------------------------------------------------------------------------------------

    function test_vaultOrderMeasuresWhicheverVaultTheSellerPicks() public {
        Delegation memory d = _rootDelegation(executor, ++saltNonce);
        JobMarket.CreateOrderParams memory p = _params(100e18, 99e18, dm.getDelegationHash(d));
        p.outcome = IJobMarket.Outcome.VaultValue;
        p.tokenOut = address(usdc);
        bytes32 orderId = _create(p);
        // vaultB was never registered anywhere.
        _redeem(_context(d), BATCH, abi.encode(_deposit(vaultB, 100e18)));
        JobMarket.Order memory o = market.getOrder(orderId);
        assertEq(uint8(o.status), uint8(IJobMarket.OrderStatus.Filled));
        assertApproxEqAbs(o.amountOut, 100e18, 1);
    }
}
