// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Toolchain sanity checks
/// @notice Verifies that the Solidity compiler and Hardhat's Solidity test
///         runner work in this repository. Contains no NEXORA business logic.
contract ToolchainTest {
    function test_Arithmetic() public pure {
        uint256 value = 21;
        require(value * 2 == 42, "arithmetic sanity");
    }

    function test_TestContractIsDeployed() public view {
        require(address(this).code.length > 0, "test contract should have code");
    }
}
