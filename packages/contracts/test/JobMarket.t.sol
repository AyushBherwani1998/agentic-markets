// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

import {JobHookRecords} from "../src/JobHookRecords.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {SellerVerifier} from "../src/SellerVerifier.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {RegistryRolesLib, ResolverRolesLib} from "../src/interfaces/ens/IENSv2.sol";
import {AgentRegistrationLib} from "../src/libraries/AgentRegistrationLib.sol";
import {JobStack} from "./utils/JobStack.sol";

contract JobMarketTest is JobStack {
    uint128 constant AMOUNT_IN = 100e18;
    uint128 constant MIN_OUT = 90e18;

    // ---------------------------------------------------------------------------------------
    // Registration and the verifier
    // ---------------------------------------------------------------------------------------

    function test_registerLocksBondAndResetsPlantedRecords() public {
        assertEq(resolver.textOf(sellerNode(), "jobhook.score"), "999");
        _registerSeller();

        JobMarket.Seller memory s = market.getSeller(AGENT_ID);
        assertEq(s.account, seller);
        assertEq(s.bond, MIN_BOND);
        assertEq(s.label, LABEL);
        assertEq(s.fee, FEE);
        assertEq(s.stake, MIN_STAKE);
        assertTrue(s.listed);
        assertTrue(market.isSellerActive(AGENT_ID));
        assertEq(usdc.balanceOf(address(market)), MIN_BOND);
        assertEq(_agentToken().balanceOf(address(market)), MIN_STAKE);
        (bool registered, uint256 agentId) = market.sellerOf(seller);
        assertTrue(registered);
        assertEq(agentId, AGENT_ID);
        // registerSeller overwrote what the seller planted at resolver deployment.
        assertEq(resolver.textOf(sellerNode(), "jobhook.score"), "0");
        assertEq(resolver.textOf(sellerNode(), "jobhook.fills"), "0");
        assertEq(resolver.textOf(sellerNode(), "jobhook.disputes"), "0");
    }

    function test_registeredButUnlistedIsInactive() public {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        vm.stopPrank();
        assertFalse(market.isSellerActive(AGENT_ID));
    }

    function test_cannotRegisterTwice() public {
        _registerSeller();
        vm.prank(seller);
        vm.expectRevert(JobMarket.AlreadySeller.selector);
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        // Another account can't take the same agentId either.
        identity.setAuthorized(AGENT_ID, stranger, true);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(JobMarket.AgentIdTaken.selector, AGENT_ID));
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
    }

    function test_verifier_agentOwner() public {
        identity.setAuthorized(AGENT_ID, seller, false);
        _expectRegisterFails(SellerVerifier.Check.AgentOwner);
    }

    function test_verifier_labelWithDot() public {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        vm.expectRevert(
            abi.encodeWithSelector(SellerVerifier.CheckFailed.selector, SellerVerifier.Check.Label)
        );
        market.registerSeller(AGENT_ID, "a.b", address(resolver), address(executorRegistry));
        vm.stopPrank();
    }

    function test_verifier_nameOwner() public {
        ethRegistry.set(LABEL, stranger, address(resolver), address(executorRegistry));
        _expectRegisterFails(SellerVerifier.Check.NameOwner);
    }

    function test_verifier_resolverMismatch() public {
        ethRegistry.set(LABEL, seller, stranger, address(executorRegistry));
        _expectRegisterFails(SellerVerifier.Check.Resolver);
    }

    function test_verifier_resolverNotVerified() public {
        factory.setImpl(address(resolver), stranger);
        _expectRegisterFails(SellerVerifier.Check.ResolverVerified);
    }

    function test_verifier_sellerHoldsTextRole() public {
        resolver.setRootRoles(seller, ResolverRolesLib.ROLE_SET_TEXT);
        _expectRegisterFails(SellerVerifier.Check.SellerResolverRoles);
    }

    function test_verifier_sellerHoldsLinkOrUpgradeRole() public {
        resolver.setRootRoles(seller, ResolverRolesLib.ROLE_LINK);
        _expectRegisterFails(SellerVerifier.Check.SellerResolverRoles);
        resolver.setRootRoles(seller, ResolverRolesLib.ROLE_UPGRADE_ADMIN);
        _expectRegisterFails(SellerVerifier.Check.SellerResolverRoles);
    }

    function test_verifier_recordsWriterMissingRole() public {
        resolver.setRootRoles(address(records), ResolverRolesLib.ROLE_SET_TEXT);
        _expectRegisterFails(SellerVerifier.Check.RecordsWriterRoles);
    }

    function test_verifier_agentRegistrationRecord() public {
        resolver.setTextByNode(sellerNode(), registrationKey(), "0");
        _expectRegisterFails(SellerVerifier.Check.AgentRegistration);
    }

    function test_verifier_executorRegistryMismatch() public {
        ethRegistry.set(LABEL, seller, address(resolver), stranger);
        _expectRegisterFails(SellerVerifier.Check.ExecutorRegistry);
    }

    function test_verifier_executorRegistryNotVerified() public {
        factory.setImpl(address(executorRegistry), stranger);
        _expectRegisterFails(SellerVerifier.Check.ExecutorRegistryVerified);
    }

    function test_verifier_sellerCanUpgradeRegistry() public {
        executorRegistry.setRootRoles(seller, RegistryRolesLib.ROLE_UPGRADE);
        _expectRegisterFails(SellerVerifier.Check.SellerRegistryRoles);
    }

    function test_verifier_checklistReportsEveryItem() public {
        bool[11] memory ok =
            verifier.check(seller, AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        for (uint256 i; i < ok.length; ++i) {
            assertTrue(ok[i]);
        }
        resolver.setRootRoles(seller, ResolverRolesLib.ROLE_SET_TEXT);
        identity.setAuthorized(AGENT_ID, seller, false);
        ok = verifier.check(seller, AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        assertFalse(ok[uint256(SellerVerifier.Check.AgentOwner)]);
        assertFalse(ok[uint256(SellerVerifier.Check.SellerResolverRoles)]);
        assertTrue(ok[uint256(SellerVerifier.Check.NameOwner)]);
        // Garbage input never reverts.
        ok = verifier.check(address(0), 0, "", address(0), address(0));
        assertFalse(ok[uint256(SellerVerifier.Check.Label)]);
    }

    function test_ensip25KeyMatchesTheSellerSdk() public pure {
        // packages/seller-sdk/test/encoding.test.ts: the Sepolia IdentityRegistry's ERC-7930 address.
        assertEq(
            AgentRegistrationLib.key(11155111, 0x8004A818BFB912233c491871b3d84c89A494BD9e, 11749),
            "agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][11749]"
        );
    }

    function test_marketRejectsAVerifierForAnotherRecordsWriter() public {
        JobHookRecords otherRecords = new JobHookRecords(owner);
        vm.expectRevert(JobMarket.InvalidConfig.selector);
        new JobMarket(
            owner,
            JobMarket.Deps({
                bondToken: IERC20(address(usdc)), verifier: verifier, records: otherRecords
            }),
            defaultConfig()
        );
    }

    // ---------------------------------------------------------------------------------------
    // Listing, bond and exit
    // ---------------------------------------------------------------------------------------

    function test_feeAboveMaxIsRefused() public {
        _registerSeller();
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(JobMarket.FeeTooHigh.selector, uint128(101e18)));
        market.listService(101e18);
    }

    function test_stakeIsRequiredAndNeedsALaunchedToken() public {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        vm.expectRevert(JobMarket.NoAgentToken.selector);
        market.addStake(1);
        market.listService(FEE);
        vm.stopPrank();
        assertFalse(market.isSellerActive(AGENT_ID)); // listed and bonded, but not staked

        vm.startPrank(seller);
        agentTokens.launch(AGENT_ID, "Trader Agent", "TRADER");
        _agentToken().approve(address(market), MIN_STAKE);
        market.addStake(MIN_STAKE);
        vm.stopPrank();
        assertTrue(market.isSellerActive(AGENT_ID));
    }

    function test_unlistStopsNewOrders() public {
        _registerSeller();
        vm.prank(seller);
        market.unlistService();
        vm.prank(address(buyer));
        vm.expectRevert(abi.encodeWithSelector(JobMarket.SellerNotActive.selector, AGENT_ID));
        market.createOrder(_params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1))));
    }

    function test_exitWaitsForDelayAndOpenOrders() public {
        _registerSeller();
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(seller);
        market.requestExit();
        assertFalse(market.isSellerActive(AGENT_ID));
        uint64 exitAt = uint64(block.timestamp) + EXIT_DELAY;

        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(JobMarket.ExitNotReady.selector, exitAt, uint32(1)));
        market.withdrawBond();

        vm.warp(exitAt);
        market.expireOrder(orderId); // the open order's deadline has passed
        assertEq(market.claimable(address(usdc), address(buyer)), FEE); // fee refunded
        vm.prank(seller);
        market.withdrawBond();
        assertEq(market.claimable(address(usdc), seller), MIN_BOND);
        assertEq(market.claimable(address(_agentToken()), seller), MIN_STAKE);
        (bool registered,) = market.sellerOf(seller);
        assertFalse(registered);

        vm.prank(seller);
        market.claim(address(usdc));
        assertEq(usdc.balanceOf(seller), 100e18);
        // The seller can come back.
        _registerSeller();
        assertTrue(market.isSellerActive(AGENT_ID));
    }

    function test_addBondAndRaisedMinimum() public {
        _registerSeller();
        JobMarket.Config memory c = defaultConfig();
        c.minBond = MIN_BOND * 2;
        vm.prank(owner);
        market.setConfig(c);
        assertFalse(market.isSellerActive(AGENT_ID)); // below the new minimum
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        market.addBond(MIN_BOND);
        vm.stopPrank();
        assertTrue(market.isSellerActive(AGENT_ID));
    }

    // ---------------------------------------------------------------------------------------
    // Orders
    // ---------------------------------------------------------------------------------------

    function test_createOrderRecordsTermsAndFee() public {
        _registerSeller();
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        JobMarket.Order memory o = market.getOrder(orderId);
        assertEq(o.buyer, address(buyer));
        assertEq(o.executor, executor);
        assertEq(o.fee, FEE);
        assertEq(uint8(o.status), uint8(IJobMarket.OrderStatus.Open));
        // Same encoding as the seller agent's termsHash (packages/seller-sdk/src/agent/terms.ts).
        assertEq(
            o.termsHash,
            keccak256(
                abi.encode(
                    uint8(0),
                    address(usdc),
                    address(weth),
                    uint256(AMOUNT_IN),
                    uint256(MIN_OUT),
                    o.deadline
                )
            )
        );
        assertEq(market.getSeller(AGENT_ID).activeOrders, 1);
        assertEq(market.nonces(address(buyer)), 1);
        // The fee is escrowed at creation.
        assertEq(usdc.balanceOf(address(market)), MIN_BOND + FEE);
        assertEq(market.orderOf(address(buyer), o.delegationHash), orderId);
        // Keyed by the buyer: the same hash under another account finds nothing.
        assertEq(market.orderOf(stranger, o.delegationHash), bytes32(0));

        IJobMarket.ExecutionTerms memory t = market.executionTerms(address(buyer), o.delegationHash);
        assertEq(t.orderId, orderId);
        assertTrue(t.sellerActive);
        assertEq(t.sellerLabel, LABEL);
        assertEq(t.executorTokenId, EXECUTOR_TOKEN_ID);
        assertEq(t.executorRegistry, address(executorRegistry));
    }

    function test_termsHashMatchesTheSellerSdkVector() public view {
        // packages/seller-sdk/test/abi.test.ts pins the same value.
        assertEq(
            market.termsHash(
                IJobMarket.Outcome.Balance,
                0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238,
                0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14,
                100_000_000,
                30_000_000_000_000_000,
                1_800_000_000
            ),
            0x0f9a0984c12a945d8770dde28f3fd04739012de4bbe88a54d63059b7a4e342b2
        );
    }

    function test_feeIsFlat() public {
        _registerSeller();
        assertEq(market.quoteFee(AGENT_ID), FEE);
    }

    function test_createOrderValidation() public {
        _registerSeller();
        JobMarket.CreateOrderParams memory p = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));

        JobMarket.CreateOrderParams memory bad = p;
        bad.tokenIn = address(weth);
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(0, MIN_OUT, bytes32(uint256(1)));
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(AMOUNT_IN, 0, bytes32(uint256(1)));
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(0));
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.deadline = uint64(block.timestamp);
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad.deadline = uint64(block.timestamp + 31 days);
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.executor = stranger;
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.ExecutorNotOwner.selector));
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.maxFee = 1;
        _expectCreateFails(
            bad, abi.encodeWithSelector(JobMarket.FeeAboveMax.selector, uint256(FEE), uint128(1))
        );
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.outcome = IJobMarket.Outcome.VaultValue;
        bad.tokenOut = address(0); // a vault outcome needs the vaults' asset
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.tokenIn = address(0); // the buyer spends an ERC-20
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.InvalidOrder.selector));

        // Native ETH out and a vault deposit (tokenIn == the vaults' asset) are both fine.
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1)));
        bad.tokenOut = address(0);
        _create(bad);
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(2)));
        bad.outcome = IJobMarket.Outcome.VaultValue;
        bad.tokenOut = address(usdc);
        _create(bad);
        // One order per delegation.
        bad = _params(AMOUNT_IN, MIN_OUT, bytes32(uint256(2)));
        vm.prank(address(buyer));
        usdc.approve(address(market), FEE);
        _expectCreateFails(bad, abi.encodeWithSelector(JobMarket.DelegationUsed.selector));
    }

    function test_onlyBuyerCancelsAndOnlyAfterDeadlineExpires() public {
        _registerSeller();
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        vm.expectRevert(JobMarket.NotBuyer.selector);
        market.cancelOrder(orderId);
        vm.expectRevert(JobMarket.NotExpired.selector);
        market.expireOrder(orderId);

        vm.prank(address(buyer));
        market.cancelOrder(orderId);
        assertEq(market.getSeller(AGENT_ID).activeOrders, 0);
        assertEq(market.claimable(address(usdc), address(buyer)), FEE); // fee refunded
        vm.expectRevert(
            abi.encodeWithSelector(JobMarket.WrongStatus.selector, IJobMarket.OrderStatus.Cancelled)
        );
        market.expireOrder(orderId);
    }

    function test_executionTermsOfUnknownDelegationAreEmpty() public view {
        IJobMarket.ExecutionTerms memory t =
            market.executionTerms(address(buyer), bytes32(uint256(123)));
        assertEq(t.orderId, bytes32(0));
        assertEq(uint8(t.status), uint8(IJobMarket.OrderStatus.None));
        assertFalse(t.sellerActive);
    }

    function test_onlyTheEnforcerReportsExecutions() public {
        _registerSeller();
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        bytes32 h = market.getOrder(orderId).delegationHash;
        address b = address(buyer);
        vm.expectRevert(JobMarket.NotEnforcer.selector);
        market.onExecuted(b, h, AMOUNT_IN, MIN_OUT);
        vm.startPrank(address(enforcer));
        vm.expectRevert(JobMarket.UnknownDelegation.selector);
        market.onExecuted(b, bytes32(uint256(7)), AMOUNT_IN, MIN_OUT);
        vm.expectRevert(JobMarket.UnknownDelegation.selector);
        market.onExecuted(stranger, h, AMOUNT_IN, MIN_OUT); // right hash, wrong delegator
        vm.expectRevert(JobMarket.FillMismatch.selector);
        market.onExecuted(b, h, AMOUNT_IN + 1, MIN_OUT);
        vm.expectRevert(JobMarket.FillMismatch.selector);
        market.onExecuted(b, h, AMOUNT_IN, MIN_OUT - 1);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------------------------------
    // Disputes
    // ---------------------------------------------------------------------------------------

    function test_disputeBuyerWinsWithSlash() public {
        bytes32 orderId = _filledOrder();
        _openDispute(orderId);
        // Someone bought the token first, so the pool has USDC to buy the slashed stake.
        usdc.mint(stranger, 50e18);
        _trade(stranger, true, 50e18);
        vm.prank(owner); // the default dispute resolver
        market.resolveDispute(orderId, true, 4e18);

        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Refunded));
        // Fee back, dispute bond back, the USDC slash and the stake's sale, all claimable USDC.
        (, uint128 penaltyUsdc,,, uint64 penaltySwaps) = hook.stats(AGENT_ID);
        assertGt(penaltyUsdc, 0);
        assertEq(penaltySwaps, 1);
        assertEq(
            market.claimable(address(usdc), address(buyer)), FEE + DISPUTE_BOND + 4e18 + penaltyUsdc
        );
        assertEq(market.getSeller(AGENT_ID).stake, MIN_STAKE / 2);
        assertEq(market.getSeller(AGENT_ID).bond, MIN_BOND - 4e18);
        assertEq(market.getSeller(AGENT_ID).disputesLost, 1);
        assertFalse(market.isSellerActive(AGENT_ID)); // bond now below the minimum
        assertEq(resolver.textOf(sellerNode(), "jobhook.disputes"), "1");
        assertEq(resolver.textOf(sellerNode(), "jobhook.score"), "0");
    }

    function test_slashIsCappedAtTheBond() public {
        bytes32 orderId = _filledOrder();
        _openDispute(orderId);
        vm.prank(owner);
        market.resolveDispute(orderId, true, type(uint128).max);
        assertEq(market.getSeller(AGENT_ID).bond, 0);
        // The pool had no USDC yet, so the slashed stake couldn't sell: the buyer gets the tokens.
        assertEq(market.claimable(address(usdc), address(buyer)), FEE + DISPUTE_BOND + MIN_BOND);
        assertEq(market.claimable(address(_agentToken()), address(buyer)), MIN_STAKE / 2);
    }

    function test_disputeSellerWins() public {
        bytes32 orderId = _filledOrder();
        _openDispute(orderId);
        uint256 tokensBefore = _agentToken().balanceOf(seller);
        vm.prank(owner);
        market.resolveDispute(orderId, false, 1e18); // slash ignored when the seller wins
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
        // The fee bought the agent token for the seller; the dispute bond is paid in USDC.
        assertEq(market.claimable(address(usdc), seller), DISPUTE_BOND);
        assertGt(_agentToken().balanceOf(seller), tokensBefore);
        assertEq(market.getSeller(AGENT_ID).bond, MIN_BOND);
        assertEq(market.getSeller(AGENT_ID).settledJobs, 1);
    }

    function test_disputeTimeoutRefundsBuyerWithoutSlash() public {
        bytes32 orderId = _filledOrder();
        _openDispute(orderId);
        uint64 ends = market.getOrder(orderId).disputeEnds;
        vm.expectRevert(abi.encodeWithSelector(JobMarket.DisputeOpen.selector, ends));
        market.finalizeDispute(orderId);
        vm.warp(ends + 1);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(JobMarket.DisputeExpired.selector, ends));
        market.resolveDispute(orderId, false, 0);

        market.finalizeDispute(orderId);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Refunded));
        assertEq(market.claimable(address(usdc), address(buyer)), FEE + DISPUTE_BOND);
        assertEq(market.getSeller(AGENT_ID).bond, MIN_BOND);
        assertEq(market.getSeller(AGENT_ID).stake, MIN_STAKE); // no slash by default
        assertEq(market.getSeller(AGENT_ID).disputesLost, 0);
    }

    function test_disputeGuards() public {
        bytes32 orderId = _filledOrder();
        vm.expectRevert(JobMarket.NotBuyer.selector);
        market.openDispute(orderId, bytes32(0));
        _openDispute(orderId);
        vm.prank(stranger);
        vm.expectRevert(JobMarket.NotDisputeResolver.selector);
        market.resolveDispute(orderId, true, 0);
        // Settlement waits for the ruling.
        vm.warp(block.timestamp + WINDOW_NEW);
        vm.expectRevert(
            abi.encodeWithSelector(JobMarket.WrongStatus.selector, IJobMarket.OrderStatus.Disputed)
        );
        market.settle(orderId);
    }

    function test_noDisputeAfterTheWindow() public {
        bytes32 orderId = _filledOrder();
        uint64 ends = market.getOrder(orderId).challengeEnds;
        vm.warp(ends);
        vm.startPrank(address(buyer));
        usdc.approve(address(market), DISPUTE_BOND);
        vm.expectRevert(abi.encodeWithSelector(JobMarket.WindowClosed.selector, ends));
        market.openDispute(orderId, bytes32(0));
        vm.stopPrank();
    }

    function test_settleSurvivesARecordsFailure() public {
        bytes32 orderId = _filledOrder();
        resolver.setRootRoles(address(records), 0); // writer lost its role
        vm.warp(block.timestamp + WINDOW_NEW);
        vm.expectEmit(true, false, false, false, address(market));
        emit JobMarket.ScoreRecordsFailed(AGENT_ID);
        market.settle(orderId);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
        (uint128 revenueUsdc,,,,) = hook.stats(AGENT_ID);
        assertEq(revenueUsdc, FEE);
    }

    function test_claimNothingReverts() public {
        vm.expectRevert(JobMarket.NothingToClaim.selector);
        market.claim(address(usdc));
    }

    // ---------------------------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------------------------

    function test_enforcerAndAgentTokensAreSetOnce() public {
        vm.startPrank(owner);
        vm.expectRevert(JobMarket.AlreadySet.selector);
        market.setEnforcer(stranger);
        vm.expectRevert(JobMarket.AlreadySet.selector);
        market.setAgentTokens(stranger);
        vm.stopPrank();
    }

    function test_adminIsOwnerOnly() public {
        vm.startPrank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        market.pause();
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        market.setDisputeResolver(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        market.delistSeller(AGENT_ID, "");
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        market.setConfig(defaultConfig());
        vm.stopPrank();
    }

    function test_configBounds() public {
        JobMarket.Config memory c = defaultConfig();
        c.maxFee = market.MAX_FEE_CAP() + 1;
        _expectBadConfig(c);
        c = defaultConfig();
        c.slashStakeBps = 10_001;
        _expectBadConfig(c);
        c = defaultConfig();
        c.windowTrusted = c.windowNew + 1;
        _expectBadConfig(c);
        c = defaultConfig();
        c.windowTrusted = 59 seconds;
        _expectBadConfig(c);
        c = defaultConfig();
        c.minBond = 0;
        _expectBadConfig(c);
        c = defaultConfig();
        c.exitDelay = c.windowNew - 1;
        _expectBadConfig(c);
        c = defaultConfig();
        c.disputeTimeout = 59 minutes;
        _expectBadConfig(c);
    }

    function test_pauseBlocksNewRiskButNotExits() public {
        bytes32 orderId = _filledOrder();
        vm.prank(owner);
        market.pause();
        vm.prank(address(buyer));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        market.createOrder(_params(AMOUNT_IN, MIN_OUT, bytes32(uint256(1))));
        // Settlement still works while paused.
        vm.warp(block.timestamp + WINDOW_NEW);
        market.settle(orderId);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
    }

    function test_ownershipIsTwoStep() public {
        vm.prank(owner);
        market.transferOwnership(stranger);
        assertEq(market.owner(), owner);
        vm.prank(stranger);
        market.acceptOwnership();
        assertEq(market.owner(), stranger);
    }

    // ---------------------------------------------------------------------------------------
    // JobHookRecords
    // ---------------------------------------------------------------------------------------

    function test_recordsWriterOnlyAcceptsTheMarketAndJobHookKeys() public {
        string[] memory keys = new string[](1);
        string[] memory values = new string[](1);
        keys[0] = "jobhook.score";
        values[0] = "100";
        bytes memory name = hex"0c7472616465722d6167656e740365746800";

        vm.expectRevert(abi.encodeWithSelector(JobHookRecords.NotMarket.selector, address(this)));
        records.writeRecords(address(resolver), name, keys, values);

        keys[0] = "avatar";
        vm.prank(address(market));
        vm.expectRevert(abi.encodeWithSelector(JobHookRecords.NotJobHookKey.selector, "avatar"));
        records.writeRecords(address(resolver), name, keys, values);

        assertFalse(records.isJobHookKey("jobhook."));
        assertFalse(records.isJobHookKey("jobhoo"));
        assertTrue(records.isJobHookKey("jobhook.x"));

        vm.prank(owner);
        records.setMarket(address(0)); // disables all writes
        keys[0] = "jobhook.score";
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(JobHookRecords.NotMarket.selector, address(0)));
        records.writeRecords(address(resolver), name, keys, values);
    }

    // ---------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------

    function _expectRegisterFails(SellerVerifier.Check check) internal {
        vm.startPrank(seller);
        usdc.approve(address(market), MIN_BOND);
        vm.expectRevert(abi.encodeWithSelector(SellerVerifier.CheckFailed.selector, check));
        market.registerSeller(AGENT_ID, LABEL, address(resolver), address(executorRegistry));
        vm.stopPrank();
    }

    function _expectCreateFails(JobMarket.CreateOrderParams memory p, bytes memory err) internal {
        vm.prank(address(buyer));
        vm.expectRevert(err);
        market.createOrder(p);
    }

    function _expectBadConfig(JobMarket.Config memory c) internal {
        vm.prank(owner);
        vm.expectRevert(JobMarket.InvalidConfig.selector);
        market.setConfig(c);
    }

    function _filledOrder() internal returns (bytes32 orderId) {
        _registerSeller();
        bytes memory ctx;
        (orderId, ctx) = _order(AMOUNT_IN, MIN_OUT);
        _fill(orderId, ctx);
    }

    function _openDispute(bytes32 orderId) internal {
        usdc.mint(address(buyer), DISPUTE_BOND);
        vm.startPrank(address(buyer));
        usdc.approve(address(market), DISPUTE_BOND);
        market.openDispute(orderId, keccak256("evidence"));
        vm.stopPrank();
    }
}
