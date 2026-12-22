# Coinbase Integration Specification

## Overview

Coinbase is a cryptocurrency exchange platform that allows users to buy, sell, store, and manage digital assets. This integration focuses on Coinbase App wallet APIs, Advanced Trade trading and market data APIs, and Coinbase Commerce charge management.

## Authentication

This integration supports Coinbase App OAuth2 for Coinbase App and Advanced Trade
tools, plus Coinbase Commerce API key authentication for Commerce charge tools.
Coinbase also supports CDP API key JWT authentication for own-account server
automation, but this integration's App and Advanced Trade tools are OAuth-based.

### 1. OAuth2 ("Sign in with Coinbase")

The Sign In With Coinbase API supports the OAuth2 protocol so that developers can let Coinbase users grant a 3rd party application full or partial access to their account, without sharing the account's API key or login credentials.

- **Authorization URL:** `https://login.coinbase.com/oauth2/auth`
- **Token URL:** `https://login.coinbase.com/oauth2/token`
- **Grant Type:** Authorization Code
- **Scopes:** Permissions are specified via a `scope` parameter. Multiple permissions are separated with commas (e.g., `&scope=wallet:accounts:read,wallet:transactions:read`). Common scopes used by this integration include:
  - `wallet:user:read`, `wallet:user:email` — Read user profile and email
  - `wallet:accounts:read`, `wallet:accounts:create`, `wallet:accounts:update`, `wallet:accounts:delete` — Account management
  - `wallet:transactions:read`, `wallet:transactions:send` — View and send transactions
  - `wallet:buys:read`, `wallet:buys:create` — Buy crypto
  - `wallet:sells:read`, `wallet:sells:create` — Sell crypto
  - `wallet:deposits:read`, `wallet:deposits:create` — Deposits
  - `wallet:withdrawals:read`, `wallet:withdrawals:create` — Withdrawals
  - `wallet:addresses:read`, `wallet:addresses:create` — Wallet addresses
  - `wallet:payment-methods:read` — Payment methods
  - `wallet:trades:read`, `wallet:trades:create` — Advanced Trade reads, previews, and order creation
  - `offline_access` — Return a refresh token for token renewal
- **Token Refresh:** When first authenticating with `offline_access`, the app receives an access token and a refresh token. The access token expires in one hour. Refresh tokens can be exchanged once for a new access/refresh token pair and must be preserved after each rotation.

### 2. Coinbase Commerce API Key

Coinbase Commerce charges use `X-CC-Api-Key` and `X-CC-Version` headers against `https://api.commerce.coinbase.com`. Commerce tools are scoped to the `commerce_api_key` auth method and are not available under Coinbase App OAuth.

## Features

### Account Management

View and manage cryptocurrency wallets and accounts on Coinbase. List all accounts, check balances per currency, and create or update wallets. Each account represents a different currency wallet.

### Trading (Advanced Trade)

Preview and automate market, limit, and stop-limit orders through the Advanced Trade REST API. Manage orders (preview, create, cancel, list, get), view fills, inspect transaction summary/fee tier data, list payment methods, and access portfolio breakdowns.

### Transactions

Send and receive cryptocurrency. Create transactions to send crypto to external addresses or other Coinbase users. View transaction history including buys, sells, sends, receives, deposits, and withdrawals. Transactions involving sends may require two-factor authentication.

### Buy, Sell, Deposit, and Withdraw

Programmatically buy and sell cryptocurrency using linked payment methods. Deposit fiat currency from bank accounts and withdraw fiat to bank accounts. Supports multiple fiat currencies.

### Market Data

Access real-time and historical prices, exchange rates, order books, market trades, candles, and product/trading pair information. Retrieve spot prices, buy/sell prices, and currency information.

### Coinbase Commerce (Payments)

Accept cryptocurrency payments from customers with Commerce charges. Create, list, get, cancel, and resolve fixed-price or no-price charges. Track payment status through charge lifecycle states (NEW, PENDING, COMPLETED, EXPIRED, etc.).

### User Profile

Retrieve the authenticated user's profile information including name, email, time zone, native currency, and avatar. Access current user's payment methods.

## Events

Enable `transaction_created` in **Account Transaction Events** with Coinbase App OAuth and select one authorized account. Required grants are `wallet:user:read`, `wallet:accounts:read`, and `wallet:transactions:read`. Coinbase [retired outbound App notifications](https://docs.cdp.coinbase.com/coinbase-app/introduction/changelog#2025-feb-03); this trigger checks [transaction pages](https://docs.cdp.coinbase.com/coinbase-app/track-apis/transactions#list-transactions) every 15 minutes instead.

The first check records the latest existing transaction without returning history. Later checks read in ascending order from the last seen transaction ID and can take multiple checks to catch up. This is not a payment completion event; it includes pending records and does not report later status changes. Records inserted behind the cursor, removed from history, or lost after the cursor expires cannot be recovered by this trigger.

Example: `{"accountId":"2bbf394c-193b-5b2a-9155-3b4732659ede","transactionId":"4117f7d6-5694-5b36-bc8f-847509850ea4","transactionType":"buy","status":"pending","amount":{"amount":"486.34313725","currency":"BTC"},"createdAt":"2015-03-26T23:44:08-07:00"}`. The event ID combines account ID and transaction ID and is stable on retry.

### Coinbase Commerce webhooks (not used by this trigger)

Webhooks for crypto payment processing, notifying you of charge lifecycle events like creation, confirmation, and failure.

- Event types include: `charge:created`, `charge:confirmed`, `charge:failed`, `charge:pending`, `charge:delayed`, `charge:resolved`.
- Webhook payloads are signed, and you should verify the signature to ensure the webhook is genuine. Verification uses the `X-CC-Webhook-Signature` header with HMAC-SHA256.
