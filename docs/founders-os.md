# Founders OS

## What changed

The existing dashboard already handled incoming leads, live conversations, operator takeover, approvals, service availability, price tables, proposals, manual invoice rows and PDF downloads. Its customer profile was session-based, the invoice header was fixed, and there was no separate income ledger or admin task connector. The support agent and its public tool set remain separate from the admin assistant.

## Using the workspace

1. **Customers** → Add customer. Start from a lead or type in a contact. Review the name, company, email and phone before saving. Keep notes, change active/inactive status and check the invoice summary. Suggested intake and conversation matches use contact details and company names; they aren't verified identities. An inactive customer remains available for history. Deleting a customer unlinks financial references without deleting the invoices.
2. **Catalog & pricing** → Maintain services, prices, company-size multipliers and default terms. Check these before issuing documents. Catalog price tables and quote approvals are different from invoice creation. Approving quotes can send messages through configured channels.
3. **Invoice** → Check the issuer details and logo first. The defaults follow Company Brain's light logo and website copy. Enter verified billing address, registration or tax details yourself where applicable; none are inferred. New invoices save the issuer snapshot. Prior records use the migration defaults; their historical issuer cannot be reconstructed. Choose a CRM customer to link the invoice, or use a lead or manual details. Combine catalog and custom items, check notes, terms and prices, then save or download. This does not send the invoice. Prices are in INR and computed on the server in paise. Only invoices have paid/pending controls.
4. **Finance** → Paid invoices are counted once. Marking one pending removes its receipt; marking it paid again records a new UTC payment date. Existing paid invoices use the last update as an estimated date because old records lacked payment timestamps. Enter **only non-invoice income** manually. Filter by receipt date and export the filtered ledger as CSV. Outstanding invoices always show the all-time balance. The ledger is a current cash view, not an immutable journal, a partial-payment system or tax accounting.
5. **AI & tasks** → Try `List customers`, `Show pending invoices`, `Income report`, `Open requests` or `List services`. The configured model selects one operation, not arbitrary SQL. Results are rendered from stored records and are not sent to the model. Avoid putting sensitive details in questions. Mock mode supports these example commands and simple searches; use the configured OpenAI-compatible provider for natural-language tool selection. The model has no permission to change billing, customer data or payment status.
6. Configure the [Nextcloud MCP connection](nextcloud.md) in the backend runtime. The editor connection does not provision the app. Use a dedicated account with a private task calendar, appropriate read/write grants and only the data all dashboard admins may access. Select a calendar, then try `Add task: Follow up due 2027-01-10`. Review the plan before confirming. Task completion is also available on the task list. If confirmation is uncertain, refresh before retrying. No background sync is performed.

## Rollout and verification

This is a single-business deployment, with all signed-in admins sharing financial data, branding, and the configured task account. Use separate databases and credentials for separate businesses. Back up PostgreSQL before rollout. The next backend start applies migrations 015–017. The backend build replaces its generated migration directory to remove obsolete scripts from previous builds. If a database has already applied legacy `008_invoices.sql` or `010_invoices.sql`, reconcile its schema on a backup before rollout; rebuilding does not undo database changes. Do not start a second production instance against an active messaging configuration for testing. For an isolated test use an in-memory database, mock LLM, fresh test admin and no channel adapters. No deployment or production migration is required to test.

```sh
DOTENV_CONFIG_PATH=/dev/null npm test -- --exclude-whatsapp --test-concurrency=2
npm run typecheck:all
npm run lint
npm run build && npm run dashboard:build
# Run isolated Playwright checks before evaluation.
EVAL_EXCLUDE_WHATSAPP=true npm run eval
```

The test switch omits entire files containing WhatsApp references, including mixed suites; the eval switch omits the three WhatsApp cases. Neither switch changes the ordinary, unfiltered project defaults. The connector tests use injected MCP responses rather than real task writes.

### Acceptance checks for a fresh, isolated instance

- Sign in with a disposable admin. Create a service and customer; verify that searching and reopening the customer preserves the changes.
- Set invoice branding, issue an invoice to that CRM customer with two custom units at ₹125.25 and download the PDF. The total should be ₹250.50 and the new customer should show one invoice. Change the default issuer and verify the earlier PDF still uses the original identity.
- Mark the invoice paid, then record a separate ₹100 receipt. On a new database both Finance and the assistant's income report should show ₹350.50. Reopening the invoice must leave ₹100 income and ₹250.50 outstanding. Inspect the exported CSV.
- Use a simulated Nextcloud MCP connection. Ensure asking for a new task only gives a preview. Cancel one plan without writing, explicitly confirm a second plan, and check the new task in the list. Never use a production calendar as a test target.
- Verify a web-only support request and human takeover using the isolated instance. Sign out. A new session should be required to access business records.
