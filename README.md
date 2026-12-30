# 3PL Invoice Auditor CLI

Zero-dependency, deterministic Node.js CLI to audit **ShipBob, ShipMonk, Red Stag, Extensiv, and custom 3PL CSV invoices** in seconds—before your 30-day contractual dispute window expires.

Most DTC e-commerce brands lose **3%–8% of monthly fulfillment spend** to duplicate pick/pack/shipping charges, uncontracted carrier surcharges (`Address Correction`, `Peak Demand`, `Additional Handling`), and rate-card drift.

## Quick Start

Requires Node.js 18+ (zero `npm install` needed):

```bash
node bin/audit.mjs examples/sample-shipbob.csv --first-pick 3.25 --out dispute-pack.csv
```

### What It Checks
1. **Automatic PII Stripping:** Ignores customer name, email, phone, and street address columns.
2. **Duplicate Charges & Duplicate Tracking Numbers:** Catches double-billed `(Order ID, Fee Type, Amount)` pairs and duplicate postage rows.
3. **Uncontracted Accessorials:** Flags `Address Correction`, `Peak Season Demand Surcharge`, `Additional Handling`, `Oversize`, and `DAS` fees.
4. **Rate Card Drift:** Pass `--first-pick 3.25` to flag any First Pick fee billed above your signed contract.
5. **Dispute-Ready CSV Export:** Generates `dispute-pack.csv` with formula-injection protection + exact row numbers for your 3PL billing rep (pair with [templates/dispute-email.md](templates/dispute-email.md)).

## When to Use the Full Web Workbench

This CLI covers fast single-file CSV checks. If you need:
- **Multi-sheet `.xlsx` / `.xls` parsing** (ShipBob, ShipMonk, Red Stag, Extensiv adapters)
- **Shopify Orders CSV cross-check** (catch cancelled & voided ghost orders still billed)
- **DIM-weight inflation math** (SKU master dimensions with `139` or `166` divisor)
- **Cross-month duplicate memory** & **30-day deadline countdowns**
- **One-click dispute email drafts & saved multi-brand rate cards**

Try **[DockCheck](https://dockcheck-sigma.vercel.app/audit)** free on your first invoice (no credit card or WMS integration required).

## License

MIT
