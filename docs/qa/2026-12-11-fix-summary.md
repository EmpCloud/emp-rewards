# Rewards QA fixes

The fixes are split into issue-focused commits on `fix/rewards-qa-findings` for one pull request.

| Audited issue | Resolution |
| --- | --- |
| Unreadable catalog badges and broken images | Explicit theme colors and an image error fallback; consistent card action alignment. |
| Celebrations API failures | Fetch tenant-scoped employee profiles through the configured EmpCloud connection instead of a hardcoded cross-schema join. |
| Leaderboard API failures | Aggregate Rewards data locally, attach active employee profiles separately, and calculate personal and department ranks from the same period rankings. |
| Analytics API failures | Separate identity queries from Rewards queries and use `reporting_manager_id` from the identity schema. |
| Fabricated rankings after failures | Remove leaderboard and manager demo fallbacks; show a retryable error. |
| Failures shown as empty analytics/celebrations | Report loading failures, name failed analytics panels, preserve successful panels, and allow retry. |
| Incorrect dashboard personal totals | Load totals from personal sent/received endpoints independently of the recent public feed. |
| Private recognition missing from My Kudos | Fetch and paginate personal endpoints rather than filtering the public feed. |
| Catalog search limited to one page | Search name/description before counting and pagination on the server; reset page on search and ignore obsolete responses. |
| Challenge detail/leaderboard failures | Load participant identity through the EmpCloud connection. |
| Server failures shown as missing challenges | Distinguish an actual 404 from other failed requests and provide retry. |
| Expired challenges shown as active | Derive an inclusive date-window status, provide an Ended tab, reject expired joins, and retain admin completion to award results. Saved completed/cancelled states are preserved. |
| Invalid challenge pagination | Use the shared positive, bounded pagination validator. |
| Unsupported catalog sorting | Validate supported sort fields before calling the service. |
| Negative balance | Preserve the ledger balance and explain point debt. Source inspection established that reversal of previously spent kudos credits intentionally allows debt. No historical balance or ledger was modified. |
| Redemption/refund integrity | Lock stock and balances within one transaction; write exact redemption references; serialize approval, cancellation, rejection, and fulfillment. Point earning/spending/adjustments use balance locks too. |

## Validation

- `npm run build --workspace=@emp-rewards/server` — passed.
- `npm run build --workspace=@emp-rewards/client` — passed.
- `npm run test --workspace=@emp-rewards/server -- src/services tests/qa-routes.test.ts` — 80 tests passed.
- `node_modules/.bin/playwright.cmd test e2e/reward-catalog-ui.spec.ts e2e/qa-regressions.spec.ts` — 12 tests passed against the local client with mocked APIs.
- `git diff --check` — passed.
- GitHub CI also passed its full 119-test backend suite, including three real MySQL tests for last-item redemption concurrency, duplicate cancellation, and rollback after a ledger insert failure.

Backend regressions cover identity-independent Rewards queries, active employee ranking, manager relationships, department event deduplication, expired joins, validation responses, private personal workflows, transactional lock use, and propagation of ledger failures to the transaction boundary. Browser tests cover personal totals, private kudos, catalog search, errors without demo data, partial analytics failures, and catalog contrast/image behavior across themes and viewport sizes.

## Deployment verification

The configured local database host `mysql` is not reachable from this environment. Real MySQL concurrency and rollback behavior were verified using CI's disposable MySQL 8 service. Unit tests use mocked database adapters; browser tests use local API fixtures. Corrected endpoints still need verification against the deployment's identity schema and configuration after deployment to a test environment. No live configuration, records, balances, or reward submissions were changed, and this branch was not deployed.

Ended is a derived read state: it does not automatically finalize challenges or grant rewards. Administrators retain the existing completion operation. This avoids silently finalizing historical challenges during a read request.
