# Rewards localization follow-up — 16 December 2026

Fixed the gaps identified in the module localization report:

- Analytics headings, range descriptions, empty states, chart series, rank tooltips, and manager comparison labels use the existing translation helper.
- Theme controls expose translated accessible names while keeping the stored `light`, `dark`, and `system` values.
- Notification sentences translate at render time. Names, recognition messages, award reasons, and anonymity remain intact when switching languages.
- Action errors translate known server messages or show a localized action-specific fallback. English retains the original server explanation. Push-test notifications preserve the reported device counts.
- Added missing dashboard empty states, edit/delete confirmations, user-ID fallbacks, validation copy, and success-message templates.
- Language switching updates the page without remounting the authentication gate or discarding Kudos form drafts.
- Disabled namespace splitting for this flat source-key catalog so labels ending with colons, such as `Visibility:`, resolve correctly.

The catalog now contains 694 keys in each of nine languages: English, Spanish, German, French, Portuguese, Hindi, Japanese, Chinese, and Arabic. The 81 new translation groups were authored locally; no translation endpoint was used. Existing resource values were retained.

## Verification

- Production client build passed.
- All 33 browser regressions passed using isolated mocked APIs. They cover all nine languages, analytics empty states and range request values, accessible theme names, draft preservation, unchanged Kudos payloads, localized service failures, live notifications, and anonymity. Populated analytics and push-test messages are checked in Spanish, Japanese, and Arabic.
- Source/resource audit found no flagged interface literals, missing keys, or mismatched interpolation tokens.
- Compared 103 API calls and 216 control attributes against the original checkout: no contract changes.
- Backend code, recognition-point logic, database schemas, and dependencies are unchanged. Browser tests do not send production recognition or push notifications. Runtime organization content is displayed as supplied; native-language editorial review is not included.

Run from the repository root:

```sh
node scripts/apply-localization-followup.cjs
node scripts/audit-localization.cjs
pnpm exec playwright test --config playwright.localization.config.ts
pnpm --filter @emp-rewards/client build
```

The stable local catalog is `scripts/localization-followup.json`. The application script validates duplicate keys and interpolation tokens before adding missing resource entries.
